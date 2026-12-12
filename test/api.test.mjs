import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../server/app.mjs'
import { getTask, listTasks, openDatabase } from '../server/database.mjs'
import { localDay, suggestSchedule } from '../server/planning.mjs'
import { hashPassword, hashToken, sign, token } from '../server/security.mjs'
import { startTaskAnalysis } from '../server/task-analysis.mjs'
import { readInvestigation, syncInvestigation } from '../server/investigations.mjs'

const origin = 'https://inbox.example.test'
const secret = token()
const password = token()
const bridgeToken = token()
let db, server, base, directory, cookie
const fixture = {
  gmailId: '1a2b', subject: '周会待办事项合成测试', title: '阅读清单', source: 'ChatGPT',
  category: '学习', kind: '阅读', priority: '高', summary: '虚构摘要',
  body: '', sender: 'Demo <demo@example.test>', receivedAt: 1774444123123, originFormat: 'html',
  html: '<h2>合成内容</h2><script>hidden</script><p onclick="no()">学习笔记</p><img src="https://external.example.test/pixel"><a href="javascript:noop()">链接</a><a href="https://example.test/">文档</a>',
  skippedAttachments: 1, attachments: [{ name: '测试.txt', contentBase64: Buffer.from('fake attachment').toString('base64') }]
}

before(async () => {
  directory = mkdtempSync(join(tmpdir(), 'ai-inbox-tests-'))
  db = openDatabase(join(directory, 'inbox.sqlite'))
  server = createApp({ db, secret, origin, passwordHash: await hashPassword(password), analysisEnabled: true,
    investigationTokenHash: hashToken(bridgeToken) }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  base = 'http://127.0.0.1:' + server.address().port
  const result = await request('/api/login', { method: 'POST', data: { password }, origin })
  assert.equal(result.status, 200)
  assert.match(result.headers.get('set-cookie'), /^__Host-ai_inbox=.*HttpOnly; Secure; SameSite=Strict/)
  cookie = result.headers.get('set-cookie').split(';')[0]
})

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve))
  db?.close()
  if (directory) rmSync(directory, { recursive: true })
})

function request(path, options = {}) {
  const headers = { ...options.headers }
  if (options.data !== undefined) headers['Content-Type'] = 'application/json'
  if (options.origin) headers.Origin = options.origin
  if (options.cookie) headers.Cookie = options.cookie
  return fetch(base + path, {
    method: options.method ?? 'GET', headers,
    body: options.data === undefined ? options.body : JSON.stringify(options.data)
  })
}

function owner(path, method = 'GET', data) {
  return request('/api' + path, { method, data, origin, cookie })
}

async function waitForAnalysis(path, state) {
  const deadline = Date.now() + 3500
  while (Date.now() < deadline) {
    const result = await (await owner(path)).json()
    if (result.state === state) return result
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.fail('Analysis did not reach ' + state)
}

function signed(path, value, options = {}) {
  const fullPath = '/api/gas' + path
  const body = JSON.stringify(value)
  const nonce = options.nonce ?? token(16)
  const timestamp = options.timestamp ?? String(Math.floor(Date.now() / 1000))
  return request(fullPath, {
    method: 'POST', body: options.otherBody ?? body,
    headers: { 'Content-Type': 'application/json', 'X-Inbox-Timestamp': timestamp,
      'X-Inbox-Nonce': nonce, 'X-Inbox-Signature': 'v1=' + sign(secret, timestamp, nonce, fullPath, body) }
  })
}

test('Gmail resend versions appear as one task and keep their original mail and attachments', async () => {
  const lead = '这是北港观景路线操作手册全文，供协调人员按照计划安排使用'
  const shared = '# 北港观景路线操作手册\n\n' + '请从北门沿海岸步道前往观景台，检查活动公告、开放时间及装备清单。'.repeat(9)
  const baseMail = { ...fixture, title: '待办事项', subject: '待办事项', summary: '', html: '', originFormat: 'markdown',
    sender: 'Demo <resend@example.test>', skippedAttachments: 0, attachments: [] }
  const cover = { ...baseMail, gmailId: '2d001', body: lead + '，详见附件。', attachments: fixture.attachments }
  const excerpt = { ...baseMail, gmailId: '2d002', body: lead + '。详见下文。\n\n' + shared + '\n\n（节选）',
    receivedAt: baseMail.receivedAt + 43000 }
  const full = { ...baseMail, gmailId: '2d003', body: lead + '。\n\n' + shared + '\n\n' + '更新北门接送人员和应急联络安排。'.repeat(8),
    receivedAt: baseMail.receivedAt + 73000 }
  const unrelated = { ...full, gmailId: '2d004', body: lead + '。\n\n# 北港观景路线操作手册\n\n' + '这是另一个独立的待办正文。'.repeat(25) }
  const before = (await (await owner('/tasks?view=all')).json()).counts.total
  assert.equal((await signed('/message', cover)).status, 201)
  const first = db.prepare('SELECT id FROM tasks WHERE gmail_id=?').get(cover.gmailId).id
  assert.equal((await owner('/tasks/' + first, 'PATCH', { status: 'completed', starred: true, body: '已手动修改正文' })).status, 200)

  const results = await Promise.all([signed('/message', excerpt), signed('/message', full)])
  assert.deepEqual(results.map(result => result.status), [200, 200])
  assert.deepEqual(await Promise.all(results.map(result => result.json())), [{ inserted: false }, { inserted: false }])
  assert.equal((await signed('/message', full)).status, 200)
  assert.deepEqual(await (await signed('/known', { ids: [cover.gmailId, excerpt.gmailId, full.gmailId] })).json(),
    { ids: [cover.gmailId, excerpt.gmailId, full.gmailId] })
  assert.equal((await signed('/message', unrelated)).status, 201)
  assert.equal((await signed('/message', { ...full, gmailId: '2d005', sender: 'Other <other@example.test>' })).status, 201)
  assert.equal((await signed('/message', { ...full, gmailId: '2d006', receivedAt: full.receivedAt + 360000 })).status, 201)

  const all = await (await owner('/tasks?view=all')).json()
  assert.equal(all.counts.total, before + 4)
  const task = await (await owner('/tasks/' + first)).json()
  assert.equal(task.status, 'completed')
  assert.equal(task.starred, 1)
  assert.equal(task.body, '已手动修改正文')
  assert.deepEqual(task.relatedMail.map(mail => mail.gmailId), [full.gmailId, excerpt.gmailId])
  assert.equal(task.attachments.length, 1)
  assert.equal((await owner('/tasks/' + first, 'DELETE')).status, 204)
  assert.equal((await signed('/message', { ...full, gmailId: '2d007' })).status, 200)
  assert.equal(db.prepare('SELECT count(*) AS count FROM tasks WHERE (id=? OR duplicate_of=?) AND deleted_at IS NULL').get(first, first).count, 0)
})

test('a related cover email keeps its attachment accessible from the main task', async () => {
  const lead = '这是云山徒步线路维护操作说明全文，供志愿者按计划使用'
  const main = { ...fixture, gmailId: '2d101', title: '云山徒步线路维护操作说明', subject: '待办事项',
    sender: 'Demo <mountain@example.test>', originFormat: 'markdown', skippedAttachments: 0, attachments: [],
    body: lead + '。\n\n# 云山徒步线路维护操作说明\n\n' + '先检查入口指示牌，再依次检查山道的路标、平台和排水沟。'.repeat(12) }
  const cover = { ...main, gmailId: '2d102', body: lead + '，详见附件。', attachments: fixture.attachments }
  assert.equal((await signed('/message', main)).status, 201)
  assert.equal((await signed('/message', cover)).status, 200)
  const id = db.prepare('SELECT id FROM tasks WHERE gmail_id=?').get(main.gmailId).id
  const detail = await (await owner('/tasks/' + id)).json()
  const file = await owner('/tasks/' + id + '/attachments/' + detail.attachments[0].id)
  assert.equal(await file.text(), 'fake attachment')
  assert.equal((await owner('/tasks/' + detail.relatedMail[0].id)).status, 404)
})

test('owner routes require a valid session, and writes require the configured origin', async () => {
  assert.equal((await request('/api/healthz')).status, 200)
  assert.equal((await request('/api/tasks')).status, 401)
  assert.equal((await request('/api/sync')).status, 401)
  assert.equal((await request('/api/login', { method: 'POST', origin, data: { password: 'incorrect' } })).status, 401)
  assert.equal((await request('/api/tasks', { method: 'POST', origin: 'https://wrong.example.test', cookie, data: { title: 'Synthetic' } })).status, 403)
  assert.equal((await owner('/session')).headers.get('cache-control'), 'no-store')
})

test('signed endpoints reject modified bodies, expired timestamps, and concurrent nonce reuse', async () => {
  assert.equal((await request('/api/gas/check', { method: 'POST', data: {} })).status, 401)
  assert.equal((await signed('/check', {}, { otherBody: '{"modified":true}' })).status, 401)
  assert.equal((await signed('/check', {}, { timestamp: String(Math.floor(Date.now() / 1000) - 301) })).status, 401)
  const nonce = token(16)
  const statuses = await Promise.all([signed('/check', {}, { nonce }), signed('/check', {}, { nonce })])
  assert.deepEqual(statuses.map((response) => response.status).sort(), [200, 409])
})

test('Gmail source fallback is consistent in the list, detail, search and source filter', () => {
  const database = openDatabase(':memory:')
  try {
    const insert = database.prepare("INSERT INTO tasks (gmail_id, source, title, category, kind, priority, received_at) VALUES (?, ?, '合成任务', '未分类', '阅读', '普通', 1)")
    const olderMail = Number(insert.run('mail-1', '未知来源').lastInsertRowid)
    const taggedMail = Number(insert.run('mail-2', 'ChatGPT').lastInsertRowid)
    const legacyMail = Number(insert.run('mail-3', 'Gmail').lastInsertRowid)
    const manual = Number(insert.run(null, '未知来源').lastInsertRowid)
    const list = (options = {}) => listTasks(database, { view: 'pending', offset: 0, ...options })

    assert.deepEqual(list().sources, ['ChatGPT', 'Gmail', '未知来源'])
    assert.deepEqual(list({ source: 'Gmail', category: '未分类' }).items.map((task) => task.id), [legacyMail, olderMail])
    assert.deepEqual(list({ query: 'gmail' }).items.map((task) => task.id), [legacyMail, olderMail])
    assert.deepEqual(list({ source: '未知来源' }).items.map((task) => task.id), [manual])
    assert.equal(getTask(database, olderMail).source, 'Gmail')
    assert.equal(getTask(database, olderMail).sourceFromGmail, 1)
    assert.equal(getTask(database, taggedMail).source, 'ChatGPT')
    assert.equal(getTask(database, taggedMail).sourceFromGmail, 0)
    assert.equal(database.prepare('SELECT source FROM tasks WHERE id=?').get(olderMail).source, '未知来源')
  } finally {
    database.close()
  }
})

test('timing suggestions distinguish a dated task, a long-term read, and an unconfirmed time window', () => {
  const receivedAt = Date.parse('2026-11-28T17:30:00Z')
  assert.equal(suggestSchedule('今天提交简报', '', receivedAt), '2026-11-29')
  assert.equal(suggestSchedule('读书计划', '截止日期：2026年12月2日', receivedAt), '2026-12-02')
  assert.equal(suggestSchedule('读一本书', '', receivedAt), 'long')
  assert.equal(suggestSchedule('A股开盘决策', '', receivedAt), 'timed')
  assert.equal(suggestSchedule('今日市场回顾', '', receivedAt), 'unplanned')
  assert.equal(suggestSchedule('查资料', '截止日期：2026年2月31日', receivedAt), 'unplanned')
})

test('importance and timing filters honor overrides and completion notes preserve task fields', async () => {
  const fields = { title: '紧急修复发布阻塞', body: '要保留的合成正文', source: '合成来源', category: '项目验收分类', kind: '技术' }
  const created = await (await owner('/tasks', 'POST', { ...fields, planning: localDay(), autoPriority: true })).json()
  assert.equal(created.effectivePriority, '高')
  assert.equal(created.schedule, localDay())
  const listed = async (plan, view = 'pending') => (await (await owner('/tasks?plan=' + plan + '&view=' + view)).json()).items.some(task => task.id === created.id)
  assert.equal(await listed('today'), true)
  assert.equal(await listed('important'), true)
  const overridden = await (await owner('/tasks/' + created.id, 'PATCH', { priority: '低', planning: 'long' })).json()
  assert.equal(overridden.effectivePriority, '低')
  assert.equal(overridden.schedule, 'long')
  assert.equal(await listed('long'), true)
  assert.equal(await listed('important'), false)

  const finished = await (await owner('/tasks/' + created.id, 'PATCH', { status: 'completed', completionNote: '学习记录\n保留换行' })).json()
  assert.equal(finished.status, 'completed')
  assert.equal(finished.completionNote, '学习记录\n保留换行')
  assert.equal(finished.schedule, 'long')
  assert.equal(finished.effectivePriority, '低')
  for (const [name, value] of Object.entries(fields)) assert.equal(finished[name], value)
  const fromDetail = await (await owner('/tasks/' + created.id)).json()
  assert.equal(fromDetail.completionNote, finished.completionNote)
  assert.equal(await listed('long', 'completed'), true)
  const withoutNote = await (await owner('/tasks', 'POST', { title: '直接完成流程' })).json()
  const directlyFinished = await (await owner('/tasks/' + withoutNote.id, 'PATCH', { status: 'completed' })).json()
  assert.equal(directlyFinished.status, 'completed')
  assert.equal(directlyFinished.completionNote, '')
  assert.equal((await owner('/tasks/' + created.id, 'DELETE')).status, 204)
  assert.equal((await owner('/tasks/' + withoutNote.id, 'DELETE')).status, 204)
})

test('type filtering composes with existing filters and leaves category data intact', async () => {
  const title = '类型筛选验收'
  const reading = await (await owner('/tasks', 'POST', { title, category: '旧分组', kind: '阅读' })).json()
  const action = await (await owner('/tasks', 'POST', { title, kind: '执行' })).json()
  const completed = await (await owner('/tasks', 'POST', { title, kind: '阅读' })).json()
  await owner('/tasks/' + completed.id, 'PATCH', { status: 'completed' })
  const path = '/tasks?' + new URLSearchParams({ q: title, view: 'pending', kind: '阅读' })
  const result = await (await owner(path)).json()
  assert.deepEqual(result.items.map(item => item.id), [reading.id])
  assert.equal(result.items[0].category, '旧分组')
  assert.equal((await owner('/tasks?kind=unknown')).status, 400)

  await owner('/tasks/' + reading.id, 'PATCH', { kind: '执行' })
  const edited = await (await owner('/tasks/' + reading.id)).json()
  assert.equal(edited.kind, '执行')
  assert.equal(edited.category, '旧分组')
  assert.deepEqual((await (await owner(path)).json()).items, [])
  for (const item of [reading, action, completed]) await owner('/tasks/' + item.id, 'DELETE')
})

test('completing and creating a follow-up keeps the progress and one linked successor', async () => {
  const parent = await (await owner('/tasks', 'POST', {
    title: '研究资料', category: '学习', kind: '执行', planning: '2026-11-23'
  })).json()
  const path = '/tasks/' + parent.id
  assert.equal((await owner(path + '/follow-up', 'POST', { title: '   ' })).status, 400)
  assert.equal((await (await owner(path)).json()).status, 'pending')
  const input = { title: '整理实测结果', planning: '2026-12-01', completionNote: '已完成前期资料收集' }
  const attempts = await Promise.all([owner(path + '/follow-up', 'POST', input), owner(path + '/follow-up', 'POST', input)])
  assert.deepEqual(attempts.map(response => response.status).sort(), [200, 201])
  const [first, retry] = await Promise.all(attempts.map(response => response.json()))
  assert.equal(first.id, retry.id)
  assert.equal(first.status, 'pending')
  assert.equal(first.body, input.completionNote)
  assert.equal(first.planning, input.planning)
  assert.equal(first.category, parent.category)
  assert.equal(first.kind, parent.kind)
  assert.deepEqual(first.previousTask, { id: parent.id, title: parent.title })
  const completed = await (await owner(path)).json()
  assert.equal(completed.status, 'completed')
  assert.equal(completed.completionNote, input.completionNote)
  assert.deepEqual(completed.nextTask, { id: first.id, title: first.title })
  assert.equal((await owner(path + '/follow-up', 'POST', { title: '另一个下一步' })).status, 409)
  assert.equal((await owner('/tasks/' + first.id, 'DELETE')).status, 204)
  assert.equal((await (await owner(path)).json()).nextTask, null)
  assert.equal((await owner(path, 'DELETE')).status, 204)

  const optOutParent = await (await owner('/tasks', 'POST', { title: '不带入正文测试' })).json()
  const longNote = '# 方案\n\n' + '长备注内容。'.repeat(1200)
  const optOutNext = await (await owner('/tasks/' + optOutParent.id + '/follow-up', 'POST', {
    title: '下一步不含备注', completionNote: longNote, copyNoteToBody: false
  })).json()
  assert.equal(optOutNext.body, '')
  const optOutDone = await (await owner('/tasks/' + optOutParent.id)).json()
  assert.equal(optOutDone.completionNote, longNote)
  assert.equal((await owner('/tasks/' + optOutNext.id, 'DELETE')).status, 204)
  assert.equal((await owner('/tasks/' + optOutParent.id, 'DELETE')).status, 204)
})

test('a follow-up can use the completion note and preserve its full text', async () => {
  const parent = await (await owner('/tasks', 'POST', { title: '整理资料' })).json()
  const path = '/tasks/' + parent.id
  assert.equal((await owner(path + '/follow-up', 'POST', { completionNote: '  ' })).status, 400)
  assert.equal((await (await owner(path)).json()).status, 'pending')

  const firstLine = '长'.repeat(299)
  const completionNote = firstLine + '📝\n接着补全资料'
  const input = { completionNote, planning: '2026-12-02' }
  const responses = await Promise.all([owner(path + '/follow-up', 'POST', input), owner(path + '/follow-up', 'POST', input)])
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 201])
  const [next, retry] = await Promise.all(responses.map(response => response.json()))
  assert.equal(next.id, retry.id)
  assert.equal(next.status, 'pending')
  assert.equal(next.title, firstLine)
  assert.equal(next.body, completionNote)
  assert.equal(next.planning, input.planning)
  assert.deepEqual(next.previousTask, { id: parent.id, title: parent.title })
  const completed = await (await owner(path)).json()
  assert.equal(completed.status, 'completed')
  assert.equal(completed.completionNote, completionNote)
  assert.deepEqual(completed.nextTask, { id: next.id, title: firstLine })
  assert.equal((await owner('/tasks/' + next.id, 'DELETE')).status, 204)
  assert.equal((await owner(path, 'DELETE')).status, 204)
})

test('task analysis reads the whole linked timeline and preserves the last successful result', async (t) => {
  const oldest = await (await owner('/tasks', 'POST', { title: '更早的待办' })).json()
  const parent = await (await owner('/tasks/' + oldest.id + '/follow-up', 'POST', { title: '上一步验收' })).json()
  const child = await (await owner('/tasks/' + parent.id + '/follow-up', 'POST', {
    title: '当前待办验收', completionNote: '已比较两个版本'
  })).json()
  const latest = await (await owner('/tasks/' + child.id + '/follow-up', 'POST', {
    title: '后续验收', completionNote: '已经提交本轮材料'
  })).json()
  const unrelated = await (await owner('/tasks', 'POST', { title: '链外待办' })).json()
  const path = '/tasks/' + child.id + '/analysis'
  const fromOldest = (await (await owner('/tasks/' + oldest.id)).json()).timeline
  const fromLatest = (await (await owner('/tasks/' + latest.id)).json()).timeline
  assert.deepEqual(fromOldest, fromLatest)
  assert.deepEqual(fromLatest.map(step => step.id), [oldest.id, parent.id, child.id, latest.id])
  assert.equal(fromLatest[2].completedAt, fromLatest[3].receivedAt)
  assert.equal(fromLatest[2].completionNote, '已经提交本轮材料')
  assert.equal(fromLatest[3].completedAt, null)
  const body = '分析正文\n' + '正文。'.repeat(2200) + '\n保留正文尾部'
  await owner('/tasks/' + child.id, 'PATCH', { body })
  await owner('/tasks/' + parent.id + '/annotations', 'POST', { note: '批注中强调版本差异', anchor: null })

  const attachment = db.prepare('INSERT INTO attachments(task_id,name,content) VALUES(?,?,?)')
  const textId = Number(attachment.run(child.id, '明细.csv', Buffer.from('版本,数量\nA,2')).lastInsertRowid)
  attachment.run(child.id, '截图.png', Buffer.from('synthetic image fixture'))
  const zipId = Number(attachment.run(parent.id, '上一步材料.zip', Buffer.from('synthetic indexed archive')).lastInsertRowid)
  db.prepare('INSERT INTO archive_index(attachment_id,ignored) VALUES(?,?)').run(zipId, 1)
  db.prepare("INSERT INTO archive_entry(attachment_id,path,kind,mime,size,text) VALUES(?,'分析.txt','text','text/plain',20,?)")
    .run(zipId, '来自上一步附件的材料')

  assert.equal((await request('/api' + path)).status, 401)
  assert.deepEqual(await (await owner(path)).json(), { enabled: true, state: 'idle', error: null, result: null })
  const requests = await Promise.all([owner(path, 'POST'), owner(path, 'POST')])
  assert.deepEqual(requests.map(result => result.status), [202, 202])
  assert.deepEqual(await Promise.all(requests.map(async result => (await result.json()).state)), ['queued', 'queued'])
  let calls = 0, modelRequest, currentSnapshot
  let finish
  const stop = startTaskAnalysis(db, { interval: 10, client: {
    async streamResponse({ model, reasoningEffort, input, signal }) {
      modelRequest = { model, reasoningEffort }
      currentSnapshot = JSON.parse(input)
      calls += 1
      if (calls === 2) throw Object.assign(new Error('fixture exhausted allowance'), { code: 'subscription_sharing_usage_limit_exceeded' })
      await new Promise((resolve, reject) => {
        finish = resolve
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
      return { model, effort: reasoningEffort, text: JSON.stringify({
        conclusion: '完成一轮版本对比', evidence: [
          { detail: '已对比版本和明细', sourceIds: ['T2', 'F' + textId] },
          { detail: '虚构引文不能进入结果', sourceIds: ['other'] }
        ], questions: ['差异是否仍存在？'], nextSteps: ['核对版本差异']
      }) }
    }
  } })
  t.after(stop)

  await waitForAnalysis(path, 'running')
  assert.equal((await (await owner(path, 'POST')).json()).state, 'running')
  assert.deepEqual(modelRequest, { model: 'gpt-6.2-sol', reasoningEffort: 'xhigh' })
  assert.deepEqual(currentSnapshot.focus, { sourceId: 'T3', position: 3, title: child.title })
  assert.deepEqual(currentSnapshot.tasks.map(task => task.title), [oldest.title, parent.title, child.title, latest.title])
  assert.equal(currentSnapshot.tasks[2].body.content, body)
  assert.equal(currentSnapshot.tasks[1].completionNote, '已比较两个版本')
  assert.equal(currentSnapshot.tasks[1].annotations[0].note, '批注中强调版本差异')
  assert.deepEqual(currentSnapshot.attachments.map(item => item.text), ['来自上一步附件的材料', '版本,数量\nA,2'])
  finish()
  const success = (await waitForAnalysis(path, 'succeeded')).result
  assert.equal(calls, 1)
  assert.equal(success.stale, false)
  assert.equal(success.effort, 'xhigh')
  assert.match(success.investigationId, /^INV-[a-f0-9]{24}$/)
  assert.equal(success.evidence.length, 1)
  assert.deepEqual(success.timeline, { count: 4, position: 3 })
  assert.deepEqual(success.evidence[0].sources, ['第 2 步 · ' + parent.title, '第 3 步 · 当前待办 · 明细.csv'])
  assert.equal(success.read.length, 2)
  assert.ok(success.unread.some(item => item.label.endsWith('截图.png')))
  assert.ok(success.unread.some(item => item.reason === '1 个 ZIP 条目未提取'))

  const newest = await (await owner('/tasks/' + latest.id + '/follow-up', 'POST', { title: '追加一步' })).json()
  assert.equal((await (await owner(path)).json()).result.stale, true)
  assert.equal((await owner(path, 'POST')).status, 202)
  const failed = await waitForAnalysis(path, 'failed')
  assert.equal(currentSnapshot.tasks.at(-1).title, newest.title)
  assert.equal(failed.error, 'analysis_limit')
  assert.deepEqual(failed.result, { ...success, stale: true })

  assert.equal((await owner('/tasks/' + child.id, 'DELETE')).status, 204)
  assert.equal((await owner(path)).status, 404)
  assert.equal(db.prepare('SELECT 1 FROM task_analysis WHERE task_id=?').get(child.id), undefined)
  assert.equal((await owner('/tasks/' + newest.id, 'DELETE')).status, 204)
  assert.equal((await owner('/tasks/' + latest.id, 'DELETE')).status, 204)
  assert.equal((await owner('/tasks/' + unrelated.id, 'DELETE')).status, 204)
  assert.equal((await owner('/tasks/' + parent.id, 'DELETE')).status, 204)
  assert.equal((await owner('/tasks/' + oldest.id, 'DELETE')).status, 204)
})

test('investigation IDs backfill and the authorized server command shares versioned updates with the report', async () => {
  const first = await (await owner('/tasks', 'POST', { title: '调查素材', body: '先核对合成测试材料。' })).json()
  const second = await (await owner('/tasks/' + first.id + '/follow-up', 'POST', { title: '调查验收' })).json()
  const path = '/tasks/' + second.id + '/analysis'
  const report = { conclusion: '模型给出的原结论', evidence: [], questions: [], nextSteps: [], read: [], unread: [] }
  const completedAt = Date.now()
  db.prepare(`INSERT INTO task_analysis(task_id,state,queued_at,completed_at,report)
    VALUES (?,'succeeded',?,?,?)`).run(second.id, completedAt, completedAt, JSON.stringify(report))
  const dbPath = join(directory, 'inbox.sqlite')
  openDatabase(dbPath).close()
  const initial = (await (await owner(path)).json()).result
  const id = initial.investigationId
  assert.match(id, /^INV-[a-f0-9]{24}$/)
  assert.equal((await request('/api' + path)).status, 401)
  assert.equal(initial.discussion, null)
  const run = (command, input) => spawnSync(process.execPath, ['server/index.mjs', 'investigation', command, id], {
    env: { ...process.env, INBOX_DB_PATH: dbPath }, encoding: 'utf8', input: input === undefined ? undefined : JSON.stringify(input)
  })
  const read = run('read')
  assert.equal(read.status, 0, read.stderr)
  const context = JSON.parse(read.stdout)
  assert.equal(context.report.conclusion, report.conclusion)
  assert.deepEqual(context.context.tasks.map(task => task.title), [first.title, second.title])
  const update = { baseVersion: context.version, summary: '讨论后明确了验收条件。', conclusion: '按新条件验收。', nextSteps: ['运行一次验收'] }
  const sync = run('sync', update)
  assert.equal(sync.status, 0, sync.stderr)
  const updated = (await (await owner(path)).json()).result
  assert.equal(updated.conclusion, report.conclusion)
  assert.equal(updated.discussion.conclusion, update.conclusion)
  assert.throws(() => syncInvestigation(db, id, update), { code: 'investigation_changed' })

  await owner('/tasks/' + first.id, 'PATCH', { body: '验收条件又一次变更。' })
  assert.throws(() => syncInvestigation(db, id, { ...update, baseVersion: JSON.parse(sync.stdout).version }), { code: 'investigation_changed' })
  const bridgePath = '/api/chat-investigations'
  const bridgeHeaders = { Authorization: 'Bearer ' + bridgeToken }
  const bridge = data => request(bridgePath, { method: 'POST', headers: bridgeHeaders, data })
  assert.equal((await request(bridgePath, { method: 'POST', origin, cookie, data: { action: 'read', id } })).status, 401)
  assert.equal((await request('/api/tasks', { headers: bridgeHeaders })).status, 401)
  const refresh = await (await bridge({ action: 'read', id })).json()
  assert.equal(refresh.data.context.tasks.length, 2)
  assert.equal(refresh.data.discussion[0].conclusion, update.conclusion)
  assert.equal((await bridge({ action: 'sync', id, update })).status, 409)
  const synced = await bridge({ action: 'sync', id, update: { ...update, baseVersion: refresh.version, conclusion: '更新后的结论。' } })
  assert.equal(synced.status, 200)
  assert.equal(readInvestigation(db, id).discussion.length, 2)
  assert.equal((await (await owner(path)).json()).result.discussion.conclusion, '更新后的结论。')

  const longBody = '材料页🙂'.repeat(6200)
  assert.equal((await owner('/tasks/' + first.id, 'PATCH', { body: longBody })).status, 200)
  const overview = await (await bridge({ action: 'read', id })).json()
  assert.ok(overview.sections.includes('timeline'))
  let offset = 0, parts = ''
  do {
    const page = await (await bridge({ action: 'read', id, section: 'timeline', offset, version: overview.version })).json()
    parts += page.fragment
    offset = page.nextOffset
  } while (offset)
  assert.equal(JSON.parse(parts)[0].body.content, longBody)
  openDatabase(dbPath).close()
  assert.equal((await (await owner(path)).json()).result.investigationId, id)
  assert.equal((await owner('/tasks/' + second.id, 'DELETE')).status, 204)
  assert.throws(() => readInvestigation(db, id), { code: 'investigation_not_found' })
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM investigation_updates WHERE task_id=?').get(second.id).count, 0)
  await owner('/tasks/' + first.id, 'DELETE')
})

test('long timeline analysis sends every body segment and merges the chronological digests', async (t) => {
  const start = await (await owner('/tasks', 'POST', {
    title: '长时间线开始', body: '源头标记\n' + '首段。'.repeat(51_000) + '首段尾标'
  })).json()
  const end = await (await owner('/tasks/' + start.id + '/follow-up', 'POST', { title: '长时间线末尾' })).json()
  const latestBody = '最后一步开头\n' + '复核。'.repeat(51_000) + '最后一步末尾'
  await owner('/tasks/' + end.id, 'PATCH', { body: latestBody })
  const path = '/tasks/' + start.id + '/analysis'
  const sections = new Map()
  let digestCount = 0, inputs = []
  const stop = startTaskAnalysis(db, { interval: 10, client: {
    async streamResponse({ model, reasoningEffort, input }) {
      const context = JSON.parse(input)
      inputs.push({ model, reasoningEffort, size: Buffer.byteLength(input) })
      if (context.segments) {
        digestCount += 1
        for (const section of context.segments.filter(section => section.kind === 'body')) {
          sections.set(section.sourceId, (sections.get(section.sourceId) ?? '') + section.text)
        }
        return { model, effort: reasoningEffort, text: JSON.stringify({ notes: 'T1、T2 · 材料段 ' + digestCount }) }
      }
      assert.deepEqual(context.focus, { sourceId: 'T1', position: 1, title: start.title })
      assert.equal(context.summaries.length, digestCount)
      assert.equal(context.totalSteps, 2)
      return { model, effort: reasoningEffort, text: JSON.stringify({
        conclusion: '两步均已纳入', evidence: [{ detail: '来自首末两步', sourceIds: ['T1', 'T2'] }],
        questions: [], nextSteps: []
      }) }
    }
  } })
  t.after(stop)
  assert.equal((await owner(path, 'POST')).status, 202)
  const result = (await waitForAnalysis(path, 'succeeded')).result
  assert.equal(sections.get('T1'), start.body)
  assert.equal(sections.get('T2'), latestBody)
  assert.ok(digestCount > 1)
  assert.ok(inputs.every(input => input.model === 'gpt-6.2-sol' && input.reasoningEffort === 'xhigh' && input.size < 180_000))
  assert.deepEqual(result.timeline, { count: 2, position: 1 })
  assert.deepEqual(result.evidence[0].sources, ['第 1 步 · 当前待办 · ' + start.title, '第 2 步 · ' + end.title])
  assert.equal((await owner('/tasks/' + end.id, 'DELETE')).status, 204)
  assert.equal((await owner('/tasks/' + start.id, 'DELETE')).status, 204)
})

test('archiving saves an optional note independently of the completion note', async () => {
  const task = await (await owner('/tasks', 'POST', { title: '归档备注验收' })).json()
  const path = '/tasks/' + task.id
  assert.equal(task.archiveNote, '')

  const completed = await (await owner(path, 'PATCH', { status: 'completed', completionNote: '完成时的记录' })).json()
  assert.equal(completed.completionNote, '完成时的记录')
  assert.equal((await owner(path, 'PATCH', { status: 'archived', archiveNote: '长'.repeat(4001) })).status, 400)
  assert.equal((await (await owner(path)).json()).status, 'completed')

  const archived = await (await owner(path, 'PATCH', { status: 'archived' })).json()
  assert.equal(archived.status, 'archived')
  assert.equal(archived.archiveNote, '')
  await owner(path, 'PATCH', { status: 'pending' })

  const note = '暂时搁置\n下次复查'
  const saved = await (await owner(path, 'PATCH', { status: 'archived', archiveNote: note })).json()
  assert.equal(saved.status, 'archived')
  assert.equal(saved.archiveNote, note)
  assert.equal(saved.completionNote, '完成时的记录')
  assert.equal((await (await owner(path)).json()).archiveNote, note)
  const restored = await (await owner(path, 'PATCH', { status: 'pending' })).json()
  assert.equal(restored.archiveNote, note)
  assert.equal((await owner(path, 'DELETE')).status, 204)
})

test('mail imports are idempotent, sanitized, searchable and available only to the owner', async () => {
  assert.equal((await signed('/message', { ...fixture, subject: '普通邮件' })).status, 400)
  assert.equal((await signed('/message', fixture)).status, 201)
  const list = await (await owner('/tasks?q=学习笔记&category=学习&source=ChatGPT')).json()
  assert.equal(list.items.length, 1)
  const { id } = list.items[0]
  const detail = await (await owner('/tasks/' + id)).json()
  assert.match(detail.html, /<h2>合成内容<\/h2>/)
  assert.match(detail.html, /rel="noopener noreferrer"/)
  assert.doesNotMatch(detail.html, /script|onclick|external|hidden/)
  assert.equal(detail.attachments.length, 1)
  const path = '/tasks/' + id + '/attachments/' + detail.attachments[0].id
  assert.equal((await request('/api' + path)).status, 401)
  const attachment = await owner(path)
  assert.equal(attachment.headers.get('content-type'), 'application/octet-stream')
  assert.match(attachment.headers.get('content-disposition'), /^attachment;/)
  assert.equal(await attachment.text(), 'fake attachment')
  assert.equal((await owner('/tasks/' + id, 'PATCH', { status: 'completed', starred: true })).status, 200)
  assert.deepEqual(await (await signed('/message', { ...fixture, title: '重复邮件不会覆盖修改' })).json(), { inserted: false })
  assert.equal((await (await owner('/tasks/' + id)).json()).title, '阅读清单')
  assert.equal((await (await owner('/tasks?view=completed')).json()).items[0].status, 'completed')
  assert.equal((await (await owner('/tasks?view=starred')).json()).items[0].id, id)
  assert.equal((await owner('/tasks/' + id, 'DELETE')).status, 204)
  assert.deepEqual(await (await signed('/known', { ids: [fixture.gmailId] })).json(), { ids: [fixture.gmailId] })
  assert.equal((await owner(path)).status, 404)
  assert.deepEqual(await (await signed('/message', fixture)).json(), { inserted: false })
})

test('attachment limits allow boundary values and reject invalid or oversized file batches', async () => {
  const block = Buffer.alloc(2 * 1024 * 1024).toString('base64')
  const file = { name: 'synthetic.bin', contentBase64: block }
  const second = { ...fixture, gmailId: '1a2c', attachments: [file, file] }
  assert.equal((await signed('/message', second)).status, 201)
  assert.equal((await signed('/message', { ...second, gmailId: '1a2d', attachments: [file, file, { ...file, contentBase64: 'QQ==' }] })).status, 400)
  assert.equal((await signed('/message', { ...second, attachments: [{ ...file, contentBase64: '====' }] })).status, 400)
  const tooLarge = Buffer.alloc(2 * 1024 * 1024 + 1).toString('base64')
  assert.equal((await signed('/message', { ...second, attachments: [{ ...file, contentBase64: tooLarge }] })).status, 400)
})

test('manual tasks support edits and archiving, with SQLite persistence', async () => {
  const created = await (await owner('/tasks', 'POST', { title: '手动任务', body: '# Markdown' })).json()
  const changed = await (await owner('/tasks/' + created.id, 'PATCH', { title: '更新后的标题', status: 'archived' })).json()
  assert.equal(changed.status, 'archived')
  const reopened = openDatabase(join(directory, 'inbox.sqlite'))
  try {
    assert.equal(reopened.prepare('SELECT title FROM tasks WHERE id=?').get(changed.id).title, '更新后的标题')
  } finally {
    reopened.close()
  }
})

test('a web sync request coalesces, survives a failed run, and is acknowledged on success', async () => {
  const first = await (await owner('/sync/request', 'POST')).json()
  assert.equal((await (await owner('/sync/request', 'POST')).json()).requested, first.requested)
  let check = await (await signed('/check', {})).json()
  assert.equal(check.requested, first.requested)
  assert.equal((await signed('/status', { phase: 'error', requested: check.requested, error: 'gmail_request' })).status, 200)
  let state = await (await owner('/sync')).json()
  assert.equal(state.error, 'gmail_request')
  assert.equal(state.handled, check.handled)
  assert.equal((await signed('/status', { phase: 'success', requested: check.requested })).status, 200)
  state = await (await owner('/sync')).json()
  assert.equal(state.lastSuccess > 0, true)
  assert.equal(state.handled, first.requested)
  assert.equal(state.error, null)
})

test('reading annotations persist independently of task status and are scoped to the task', async () => {
  const body = '开头。这一段值得再读。结尾。'
  const created = await (await owner('/tasks', 'POST', { title: '批注合成测试', body })).json()
  const other = await (await owner('/tasks', 'POST', { title: '另一条批注合成测试' })).json()
  const path = '/tasks/' + created.id + '/annotations'
  const anchor = { quote: '这一段值得再读', start: 3, prefix: '开头。', suffix: '。结尾。' }
  assert.equal((await request('/api' + path)).status, 401)
  assert.deepEqual(await (await owner(path)).json(), [])
  assert.equal((await owner(path, 'POST', { note: '  ', anchor })).status, 400)
  assert.equal((await owner(path, 'POST', { note: '无效摘录', anchor: { ...anchor, start: -1 } })).status, 400)
  const result = await owner(path, 'POST', { note: '  读到这里的想法  ', anchor })
  assert.equal(result.status, 201)
  const inline = await result.json()
  assert.equal(inline.note, '读到这里的想法')
  assert.deepEqual(inline.anchor, anchor)
  assert.equal((await (await owner('/tasks/' + created.id)).json()).status, 'pending')
  await owner('/tasks/' + created.id, 'PATCH', { status: 'completed', completionNote: '已读完' })
  const whole = await (await owner(path, 'POST', { note: '整篇想法', anchor: null })).json()
  assert.equal(whole.anchor, null)
  assert.deepEqual((await (await owner(path)).json()).map(note => note.id), [whole.id, inline.id])
  const wrongTask = '/tasks/' + other.id + '/annotations/' + inline.id
  assert.equal((await owner(wrongTask, 'PATCH', { note: '不属于此待办' })).status, 404)
  assert.equal((await owner(wrongTask, 'DELETE')).status, 404)
  const updated = await (await owner(path + '/' + inline.id, 'PATCH', { note: '补充想法' })).json()
  assert.deepEqual(updated, { ...inline, note: '补充想法' })
  assert.equal((await owner(path + '/' + whole.id, 'DELETE')).status, 204)
  await owner('/tasks/' + created.id, 'PATCH', { status: 'archived', archiveNote: '已存档' })
  assert.deepEqual(await (await owner(path)).json(), [updated])
  const item = await (await owner('/tasks/' + created.id)).json()
  assert.equal(item.status, 'archived')
  assert.equal(item.body, body)
  assert.equal(item.completionNote, '已读完')
  assert.equal(item.archiveNote, '已存档')
  assert.equal((await owner('/tasks/' + created.id, 'DELETE')).status, 204)
  assert.equal((await owner(path)).status, 404)
  assert.equal((await owner(path, 'POST', { note: '已删除任务', anchor: null })).status, 404)
  assert.equal(db.prepare('SELECT count(*) AS count FROM task_annotations WHERE task_id=?').get(created.id).count, 0)
  assert.equal((await owner('/tasks/' + other.id, 'DELETE')).status, 204)
})

test('logout revokes a session', async () => {
  assert.equal((await owner('/logout', 'POST')).status, 200)
  assert.equal((await owner('/tasks')).status, 401)
})

test('shared-IP routing requires an explicit login token and signs the deployed path', async () => {
  const isolated = openDatabase(':memory:')
  const prefix = '/ai-inbox'
  const listener = createApp({ db: isolated, origin, secret, passwordHash: await hashPassword(password), pathPrefix: prefix }).listen(0, '127.0.0.1')
  await once(listener, 'listening')
  try {
    const address = 'http://127.0.0.1:' + listener.address().port
    const loggedIn = await fetch(address + '/api/login', {
      method: 'POST', body: JSON.stringify({ password }), headers: { Origin: origin, 'Content-Type': 'application/json' }
    })
    assert.equal(loggedIn.status, 200)
    assert.equal(loggedIn.headers.get('set-cookie'), null)
    assert.equal(loggedIn.headers.get('cross-origin-opener-policy'), 'same-origin')
    const { session } = await loggedIn.json()
    assert.match(session, /^[a-f0-9]{64}$/)
    assert.equal((await fetch(address + '/api/tasks', { headers: { Cookie: '__Host-ai_inbox=' + session } })).status, 401)
    assert.equal((await fetch(address + '/api/tasks', { headers: { Authorization: 'Bearer ' + session } })).status, 200)
    const path = '/api/gas/check'
    for (const [signedPath, expected] of [[path, 401], [prefix + path, 200]]) {
      const nonce = token(16)
      const timestamp = String(Math.floor(Date.now() / 1000))
      const result = await fetch(address + path, { method: 'POST', body: '{}', headers: {
        'Content-Type': 'application/json', 'X-Inbox-Timestamp': timestamp, 'X-Inbox-Nonce': nonce,
        'X-Inbox-Signature': 'v1=' + sign(secret, timestamp, nonce, signedPath, '{}')
      } })
      assert.equal(result.status, expected)
    }
  } finally {
    await new Promise((resolve) => listener.close(resolve))
    isolated.close()
  }
})
