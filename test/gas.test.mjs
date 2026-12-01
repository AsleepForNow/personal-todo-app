import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createContext, runInContext } from 'node:vm'

const source = readFileSync(new URL('../gas/Code.gs', import.meta.url), 'utf8')
const manifest = JSON.parse(readFileSync(new URL('../gas/appsscript.json', import.meta.url), 'utf8'))
const origin = 'https://inbox.example.test'
const secret = '9'.repeat(64)

function makeMail(id, subject) {
  return {
    id, internalDate: '1774400000000', labelIds: ['INBOX'],
    payload: {
      mimeType: 'multipart/mixed',
      headers: [{ name: 'Subject', value: subject }, { name: 'From', value: 'Synthetic <nobody@example.test>' }],
      parts: [
        { mimeType: 'text/plain', body: { data: Buffer.from('来源：Claude\n分类：技术\n类型：阅读\n优先级：高\n摘要：测试摘要\n\n正文：\n## 标题\n\ntest').toString('base64url') } },
        { mimeType: 'text/plain', filename: 'note.txt', body: { size: 4, attachmentId: 'small' } },
        { mimeType: 'application/pdf', filename: 'big.pdf', body: { size: 2100000, attachmentId: 'big' } }
      ]
    }
  }
}

function harness(extraMessages = {}) {
  const messages = { aa: makeMail('aa', '【待办事项】合成示例'), bb: makeMail('bb', '普通邮件'), ...extraMessages }
  const properties = new Map([['INBOX_ORIGIN', origin], ['INBOX_GAS_SECRET', secret]])
  const state = { items: new Map(), statuses: [], gets: [], knownIds: [], logs: [], list: [], paths: [], fail: false, expired: false, retries: 0, triggerMinutes: null }
  const dummyResponse = (status, data) => ({ getResponseCode: () => status, getContentText: () => JSON.stringify(data) })
  let triggerId = 0
  let triggers = []
  const context = createContext({
    console: { log: (line) => state.logs.push(line), warn: (line) => state.logs.push(line) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    ScriptApp: {
      getProjectTriggers: () => triggers,
      deleteTrigger: (trigger) => { triggers = triggers.filter((item) => item !== trigger) },
      newTrigger(name) {
        return { timeBased: () => ({ everyMinutes: (minutes) => {
          state.triggerMinutes = minutes
          return { create: () => {
            const id = ++triggerId
            const trigger = { getHandlerFunction: () => name, getUniqueId: () => id }
            triggers.push(trigger)
            return trigger
          } }
        } }) }
      }
    },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (key) => properties.get(key), setProperty: (key, value) => properties.set(key, value)
    }) },
    Utilities: {
      Charset: { UTF_8: 'UTF-8' },
      getUuid: randomUUID,
      computeHmacSha256Signature: (body, key) => [...createHmac('sha256', key).update(body).digest()],
      sleep: () => {},
      base64DecodeWebSafe: (value) => {
        assert.match(value, /^[A-Za-z0-9_-]*={0,2}$/)
        return [...Buffer.from(value, 'base64url')]
      },
      base64Decode: (value) => {
        assert.match(value, /^[A-Za-z0-9+/]*={0,2}$/)
        assert.equal(value.length % 4, 0)
        return [...Buffer.from(value, 'base64')]
      },
      base64Encode: (value) => Buffer.from(value).toString('base64'),
      newBlob: (value) => ({ getDataAsString: () => Buffer.from(value).toString('utf8') })
    },
    Gmail: { Users: {
      getProfile: () => ({ historyId: '100' }),
      History: { list: (_user, args) => {
        if (state.expired) { state.expired = false; throw new Error('404') }
        return args.pageToken ? { historyId: '103' } : { nextPageToken: 'second', historyId: '103', history: [{ messagesAdded: [{ message: { id: 'bb' } }] }] }
      } },
      Messages: {
        list: (_user, args) => {
          state.list.push(args.q)
          return { messages: Object.keys(messages).map((id) => ({ id })) }
        },
        get: (_user, id, options) => {
          state.gets.push([id, options.format])
          return messages[id]
        },
        Attachments: { get: (_user, _id, fileId) => {
          assert.equal(fileId, 'small')
          return { data: Buffer.from('demo').toString('base64url') }
        } }
      }
    } },
    UrlFetchApp: { fetch: (url, options) => {
      const path = new URL(url).pathname
      state.paths.push(path)
      const headers = options.headers
      const body = options.payload
      const expected = createHmac('sha256', secret)
        .update(['v1', headers['X-Inbox-Timestamp'], headers['X-Inbox-Nonce'], 'POST', path, body].join('\n')).digest('hex')
      assert.equal(headers['X-Inbox-Signature'], 'v1=' + expected)
      assert.equal(options.followRedirects, false)
      assert.equal(options.validateHttpsCertificates, true)
      const data = JSON.parse(body)
      if (path.endsWith('/check')) return dummyResponse(200, { requested: 2, handled: 1 })
      if (path.endsWith('/status')) { state.statuses.push(data); return dummyResponse(200, { ok: true }) }
      if (path.endsWith('/known')) {
        state.knownIds.push(...data.ids)
        return dummyResponse(200, { ids: data.ids.filter((id) => state.items.has(id)) })
      }
      if (state.fail) { state.retries++; return dummyResponse(503, {}) }
      state.items.set(data.gmailId, data)
      return dummyResponse(201, { inserted: true })
    } }
  })
  runInContext(source, context)
  return { context, properties, state, countTriggers: () => triggers.length }
}

test('the manifest scopes are read-only and trigger installation is idempotent at five minutes', () => {
  assert.equal(manifest.dependencies.enabledAdvancedServices[0].serviceId, 'gmail')
  assert.deepEqual(manifest.oauthScopes, [
    'https://www.googleapis.com/auth/gmail.readonly',
    'https://www.googleapis.com/auth/script.external_request',
    'https://www.googleapis.com/auth/script.scriptapp'
  ])
  const { context, state, countTriggers } = harness()
  context.installTrigger()
  context.installTrigger()
  assert.equal(state.triggerMinutes, 5)
  assert.equal(countTriggers(), 1)
  context.removeTrigger()
  assert.equal(countTriggers(), 0)
})

test('prior emails are paged through, subject keyword checked, MIME parsed, and cursor committed', () => {
  const { context, properties, state } = harness()
  context.syncNow()
  assert.equal(state.items.size, 1)
  assert.equal(state.items.get('aa').source, 'Claude')
  assert.equal(state.items.get('aa').body, '## 标题\n\ntest')
  assert.equal(state.items.get('aa').attachments[0].contentBase64, 'ZGVtbw==')
  assert.equal(state.items.get('aa').skippedAttachments, 1)
  assert.equal(state.gets.some(([id, format]) => id === 'bb' && format === 'full'), false)
  assert.equal(state.statuses.at(-1).phase, 'success')
  assert.equal(state.statuses.at(-1).requested, 2)
  assert.equal(JSON.parse(properties.get('AI_INBOX_CURSOR_V1')).historyId, '103')
  assert.doesNotMatch(state.logs.join('\n'), /nobody|测试摘要|合成示例/)
})

test('an HTTP failure retries without missing the mail, then a stale history ID backfills', () => {
  const { context, properties, state } = harness()
  state.fail = true
  assert.throws(() => context.scheduledSync(), /server_request/)
  assert.equal(state.retries, 3)
  assert.equal(state.statuses.at(-1).phase, 'error')
  assert.equal(JSON.parse(properties.get('AI_INBOX_CURSOR_V1')).mode, 'search')
  state.fail = false
  context.scheduledSync()
  assert.equal(state.items.size, 1)
  state.expired = true
  context.scheduledSync()
  assert.equal(state.list.length, 3)
  assert.equal(state.items.size, 1)
  assert.equal(state.statuses.at(-1).phase, 'success')
})

test('the IP deployment prefix is included in the HTTPS request and signature', () => {
  const { context, properties, state } = harness()
  properties.set('INBOX_ORIGIN', 'https://198.51.100.81/ai-inbox')
  context.checkConnection()
  assert.deepEqual(state.paths, ['/ai-inbox/api/gas/check'])
})

test('MIME body data is decoded across base64 alphabets, wrapping, and padding', () => {
  const { context } = harness()
  const decode = (data) => Buffer.from(context.mailPartBytes_('aa', { body: { data } }))
  const binary = Buffer.from([251, 255])
  assert.deepEqual(decode('+/8=\r\n'), binary)
  assert.deepEqual(decode('-_8'), binary)
  assert.deepEqual(decode([251, -1]), binary)
  assert.deepEqual(decode('Zg'), Buffer.from('f'))
  assert.throws(() => decode('@@'), /invalid_message/)
})

test('recovery selects the keyword anywhere in titles and sends only matched mail IDs', () => {
  const longSubject = '长'.repeat(930) + '待办事项'
  const { context, state } = harness({
    cc: makeMail('cc', '周会待办事项已更新'),
    dd: makeMail('dd', 'Re: 【待办事项】跟进'),
    ee: makeMail('ee', longSubject),
    ff: makeMail('ff', undefined)
  })
  context.recoverHistory()
  assert.match(state.list[0], /^after:\d+ before:\d+$/)
  assert.equal(state.items.get('aa').title, '合成示例')
  assert.equal(state.items.get('cc').title, '周会待办事项已更新')
  assert.equal(state.items.get('dd').title, 'Re: 【待办事项】跟进')
  assert.equal(state.items.get('ee').subject.length, 900)
  assert.match(state.items.get('ee').subject, /待办事项/)
  assert.equal(state.items.size, 4)
  assert.equal(state.knownIds.includes('bb'), false)
  assert.equal(state.knownIds.includes('ff'), false)
  assert.equal(state.gets.some(([id, format]) => ['bb', 'ff'].includes(id) && format === 'full'), false)
  assert.equal(state.statuses.at(-1).phase, 'success')
})
