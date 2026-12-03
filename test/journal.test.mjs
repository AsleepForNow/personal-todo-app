import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../server/database.mjs'
import { createApp } from '../server/app.mjs'
import { hashPassword } from '../server/security.mjs'
import { startJournalEcho } from '../server/journal.mjs'

async function withServer(options, run) {
  const dir = mkdtempSync(join(tmpdir(), 'ai-inbox-journal-'))
  const db = openDatabase(join(dir, 'inbox.sqlite'))
  const secret = 'b'.repeat(64)
  const origin = 'https://inbox.example'
  const passwordHash = await hashPassword('secret-pass')
  const app = createApp({ db, secret, origin, passwordHash, analysisEnabled: Boolean(options.client) })
  const stopEcho = startJournalEcho(db, { client: options.client, interval: 25 })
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
    await run({ request })
  } finally {
    await stopEcho()
    await new Promise((resolve) => server.close(resolve))
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

test('journal entries stay isolated from tasks, stay silent by default, and generate an echo only when requested', async () => {
  let calls = 0
  const client = {
    async streamResponse({ input }) {
      calls++
      assert.match(input, /今晚有点想安静待一会儿/)
      return {
        model: 'gpt-6.2-sol',
        effort: 'low',
        text: '能把这些攒在心里的想法说出来，本身就是给自己松了口气。今晚不必急着想明白什么，安静歇一会就好。'
      }
    }
  }

  await withServer({ client }, async ({ request }) => {
    const created = await request('/api/journal', {
      method: 'POST',
      body: { content: '今晚有点想安静待一会儿，不想对谁解释，只想记在这里。' }
    })
    assert.equal(created.status, 201)
    assert.equal(created.data.echo.state, 'idle')
    assert.equal(created.data.echo.text, '')
    assert.equal(calls, 0)

    const tasks = await request('/api/tasks?view=all')
    assert.equal(tasks.status, 200)
    assert.equal(tasks.data.items.length, 0)

    const queued = await request('/api/journal/' + created.data.id + '/echo', { method: 'POST' })
    assert.equal(queued.status, 202)

    let entry
    for (let i = 0; i < 40; i++) {
      const list = await request('/api/journal')
      entry = list.data.items[0]
      if (entry.echo.state === 'succeeded') break
      await new Promise(r => setTimeout(r, 30))
    }
    assert.equal(calls, 1)
    assert.equal(entry.echo.state, 'succeeded')
    assert.match(entry.echo.text, /安静歇一会/)
    assert.equal(entry.echo.stale, false)

    const edited = await request('/api/journal/' + created.data.id, {
      method: 'PATCH',
      body: { content: '今晚有点想安静待一会儿，顺便把后面的想法也补上。', starred: true }
    })
    assert.equal(edited.status, 200)
    assert.equal(edited.data.starred, true)
    assert.equal(edited.data.echo.stale, true)

    const cleared = await request('/api/journal/' + created.data.id + '/echo', { method: 'DELETE' })
    assert.equal(cleared.status, 200)
    assert.equal(cleared.data.echo.text, '')
    assert.equal(cleared.data.echo.state, 'idle')

    const removed = await request('/api/journal/' + created.data.id, { method: 'DELETE' })
    assert.equal(removed.status, 204)
    const after = await request('/api/journal')
    assert.equal(after.data.items.length, 0)
  })
})
