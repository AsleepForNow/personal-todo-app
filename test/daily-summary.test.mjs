import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../server/database.mjs'
import { createApp } from '../server/app.mjs'
import { hashPassword } from '../server/security.mjs'
import { localDay } from '../server/planning.mjs'
import { startDailySummary } from '../server/daily-summary.mjs'

async function withServer(options, run) {
  const dir = mkdtempSync(join(tmpdir(), 'ai-inbox-daily-'))
  const db = openDatabase(join(dir, 'inbox.sqlite'))
  const secret = 'a'.repeat(64)
  const origin = 'https://inbox.example'
  const passwordHash = await hashPassword('secret-pass')
  const app = createApp({ db, secret, origin, passwordHash, analysisEnabled: Boolean(options.client) })
  const stopDaily = startDailySummary(db, { client: options.client, interval: 25 })
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance))
  })
  const base = 'http://127.0.0.1:' + server.address().port
  let cookie = ''
  async function request(path, { method = 'GET', body } = {}) {
    const headers = { Origin: origin }
    if (cookie) headers.Cookie = cookie
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    const setCookie = res.headers.get('set-cookie')
    if (setCookie) cookie = setCookie.split(';')[0]
    const text = await res.text()
    return { status: res.status, data: text ? JSON.parse(text) : null }
  }
  try {
    const login = await request('/api/login', { method: 'POST', body: { password: 'secret-pass' } })
    assert.equal(login.status, 200)
    await run({ request, db })
  } finally {
    await stopDaily()
    await new Promise((resolve) => server.close(resolve))
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

test('daily summary queues, generates structured report, maps task links, and marks stale on new completion', async () => {
  const today = localDay()
  let calls = 0
  let capturedInput
  const client = {
    async streamResponse({ input }) {
      calls++
      capturedInput = JSON.parse(input)
      const firstId = capturedInput.completed[0].id
      return {
        model: 'gpt-6.2-sol',
        effort: 'medium',
        text: JSON.stringify({
          headline: '聚焦 AI Inbox 体验与每日复盘能力落地',
          overview: '今天顺利完成了两项核心技术任务并记录了明确结论。',
          highlights: [{
            theme: '产品体验升级',
            summary: '完成了详情页秒开与每日总结方案。',
            takeaway: '预取与乐观渲染能大幅降低跨境延迟体感。',
            taskIds: [firstId, 999999]
          }],
          tomorrowFocus: ['验证每日总结线上生成效果']
        })
      }
    }
  }

  await withServer({ client }, async ({ request }) => {
    const empty = await request('/api/daily-summaries/' + today, { method: 'POST' })
    assert.equal(empty.status, 400)
    assert.equal(empty.data.error, 'no_completed_tasks')

    const created = await request('/api/tasks', {
      method: 'POST',
      body: { title: '优化 AI Inbox 详情页速度', body: '加入预取', source: '手动添加', category: '技术', kind: '执行' }
    })
    assert.equal(created.status, 201)
    const done = await request('/api/tasks/' + created.data.id, {
      method: 'PATCH',
      body: { status: 'completed', completionNote: '首屏前 4 条预取效果很好' }
    })
    assert.equal(done.status, 200)

    const queued = await request('/api/daily-summaries/' + today, { method: 'POST' })
    assert.equal(queued.status, 202)
    assert.equal(queued.data.taskCount, 1)

    let detail
    for (let i = 0; i < 40; i++) {
      detail = await request('/api/daily-summaries/' + today)
      if (detail.data.state === 'succeeded') break
      await new Promise(r => setTimeout(r, 30))
    }
    assert.equal(calls, 1)
    assert.equal(detail.data.state, 'succeeded')
    assert.equal(detail.data.result.stale, false)
    assert.equal(detail.data.result.headline, '聚焦 AI Inbox 体验与每日复盘能力落地')
    assert.equal(detail.data.result.highlights[0].tasks.length, 1)
    assert.equal(detail.data.result.highlights[0].tasks[0].id, created.data.id)
    assert.equal(capturedInput.completed[0].completionNote, '首屏前 4 条预取效果很好')

    const second = await request('/api/tasks', {
      method: 'POST',
      body: { title: '补充每日总结单测', body: '', source: '手动添加', category: '技术', kind: '执行' }
    })
    await request('/api/tasks/' + second.data.id, { method: 'PATCH', body: { status: 'completed' } })

    const index = await request('/api/daily-summaries')
    assert.equal(index.status, 200)
    assert.equal(index.data.items[today].hasReport, true)
    assert.equal(index.data.items[today].stale, true)
  })
})
