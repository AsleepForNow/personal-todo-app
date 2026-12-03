import { createHash } from 'node:crypto'
import { z } from 'zod'
import { planningTimeZone } from './planning.mjs'

export const echoModel = 'gpt-6.2-sol'
export const echoEffort = 'low'
const leaseMs = 120_000

const echoInstructions = [
  '你是一位安静、真诚、懂分寸的倾听者。用户在自己的私人「随记」里写下了一段此刻的内心想法，并且主动点了「留一句回音」。',
  '请轻轻接住对方文字里的真实情绪与处境：不评判、不说教、不强行灌鸡汤、不把倾诉拆解成待办清单，也不要居高临下地教对方“应该怎么做”。',
  '用自然、克制、有温度的中文回应，像一位深夜安静陪在旁边的老朋友。字数控制在 90 到 220 字左右，最多两小段，给文字留出呼吸感。',
  '不要用“亲爱的”“加油”“一切都会好起来的”这类空泛套话开头或结尾。如果文字里藏着某种拉扯、疲惫或未说透的在意，可以很轻地帮对方照亮那一点感受，仅此而已。',
  '只输出纯中文正文，不要标题、不要引号包裹、不要列表符号、不要 JSON。'
].join('\n')

const createSchema = z.object({
  content: z.string().trim().min(1).max(60000)
}).strict()

const updateSchema = z.object({
  content: z.string().trim().min(1).max(60000).optional(),
  starred: z.boolean().optional()
}).strict().refine(value => Object.keys(value).length > 0, { message: 'empty_update' })

const listSchema = z.object({
  q: z.string().max(150).optional().default(''),
  starred: z.enum(['', '1']).optional().default(''),
  offset: z.coerce.number().int().min(0).max(10000).optional().default(0)
})

const entryFields = `id, content, starred, created_at AS createdAt, updated_at AS updatedAt,
  echo_state AS echoState, echo_completed_at AS echoCompletedAt, echo_text AS echoText,
  echo_input_hash AS echoInputHash, echo_error AS echoError`

const timeContextFormat = new Intl.DateTimeFormat('zh-Hans', {
  timeZone: planningTimeZone, dateStyle: 'full', timeStyle: 'short'
})

function contentHash(text) {
  return createHash('sha256').update(text).digest('hex')
}

function formatEntry(row) {
  if (!row) return null
  const hasEcho = Boolean(row.echoText)
  return {
    id: row.id,
    content: row.content,
    starred: Boolean(row.starred),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    echo: {
      state: row.echoState,
      text: row.echoText || '',
      completedAt: row.echoCompletedAt ?? null,
      error: row.echoError ?? null,
      stale: hasEcho && row.echoInputHash !== contentHash(row.content)
    }
  }
}

function errorCode(error) {
  const code = error?.code
  if (['sign_in_required', 'sharing_not_enabled', 'reauth_required', 'invalid_grant', 'subscription_sharing_invalid_user',
    'chatpass_v2_scope_not_authorized', 'subscription_sharing_user_not_eligible'].includes(code)) return 'analysis_authorization'
  if (code === 'subscription_sharing_usage_limit_exceeded' || error?.status === 429) return 'analysis_limit'
  if (['subscription_sharing_unsupported_capability', 'model_not_found', 'analysis_model'].includes(code) ||
      error?.param?.startsWith('reasoning.')) return 'analysis_model'
  if (code === 'context_length_exceeded') return 'analysis_length'
  if (['cancelled', 'response_incomplete', 'stream_interrupted'].includes(code) || error?.name === 'TimeoutError') return 'analysis_interrupted'
  return 'analysis_failed'
}

export function parseJournalCreate(body) {
  return createSchema.parse(body)
}

export function parseJournalUpdate(body) {
  return updateSchema.parse(body)
}

export function parseJournalList(query) {
  return listSchema.parse(query)
}

export function getJournalEntry(db, id) {
  const row = db.prepare(`SELECT ${entryFields} FROM journal_entries WHERE id=? AND deleted_at IS NULL`).get(id)
  return formatEntry(row)
}

export function listJournalEntries(db, { q = '', starred = '', offset = 0 } = {}, echoEnabled = false) {
  const filters = ['deleted_at IS NULL']
  const values = []
  if (starred === '1') filters.push('starred=1')
  if (q) {
    filters.push("instr(lower(content || ' ' || echo_text), lower(?))>0")
    values.push(q)
  }
  const rows = db.prepare(`SELECT ${entryFields} FROM journal_entries WHERE ${filters.join(' AND ')}
    ORDER BY created_at DESC, id DESC LIMIT 31 OFFSET ?`).all(...values, offset)
  const counts = db.prepare(`SELECT count(*) AS total, count(*) FILTER (WHERE starred=1) AS starred
    FROM journal_entries WHERE deleted_at IS NULL`).get()
  return {
    items: rows.slice(0, 30).map(formatEntry),
    more: rows.length > 30,
    total: counts.total,
    starredCount: counts.starred,
    echoEnabled
  }
}

export function createJournalEntry(db, content) {
  const now = Date.now()
  const result = db.prepare('INSERT INTO journal_entries(content, created_at, updated_at) VALUES (?,?,?)').run(content, now, now)
  return getJournalEntry(db, result.lastInsertRowid)
}

export function updateJournalEntry(db, id, change) {
  const assignments = []
  const values = []
  if ('content' in change) {
    assignments.push('content=?', 'updated_at=?')
    values.push(change.content, Date.now())
  }
  if ('starred' in change) {
    assignments.push('starred=?')
    values.push(Number(change.starred))
  }
  const result = db.prepare(`UPDATE journal_entries SET ${assignments.join(',')} WHERE id=? AND deleted_at IS NULL`).run(...values, id)
  if (!result.changes) return null
  return getJournalEntry(db, id)
}

export function deleteJournalEntry(db, id) {
  const result = db.prepare(
    "UPDATE journal_entries SET deleted_at=?, content='', echo_text='', echo_state='idle', echo_error=NULL, echo_input_hash=NULL WHERE id=? AND deleted_at IS NULL"
  ).run(Date.now(), id)
  return result.changes > 0
}

export function queueJournalEcho(db, id) {
  const result = db.prepare(
    "UPDATE journal_entries SET echo_state='queued', echo_queued_at=?, echo_error=NULL " +
    "WHERE id=? AND deleted_at IS NULL AND echo_state NOT IN ('queued','running')"
  ).run(Date.now(), id)
  return result.changes > 0 || Boolean(getJournalEntry(db, id))
}

export function clearJournalEcho(db, id) {
  const result = db.prepare(
    "UPDATE journal_entries SET echo_state='idle', echo_text='', echo_completed_at=NULL, echo_input_hash=NULL, echo_error=NULL, echo_queued_at=NULL, echo_started_at=NULL " +
    'WHERE id=? AND deleted_at IS NULL'
  ).run(id)
  if (!result.changes) return null
  return getJournalEntry(db, id)
}

export function startJournalEcho(db, { client, interval = 2000 } = {}) {
  if (!client) return async () => {}
  const claim = db.prepare(
    "UPDATE journal_entries SET echo_state='running', echo_started_at=? WHERE id=(" +
    "SELECT id FROM journal_entries WHERE deleted_at IS NULL AND (echo_state='queued' OR (echo_state='running' AND echo_started_at<?)) " +
    'ORDER BY echo_queued_at, id LIMIT 1) RETURNING id, content, created_at AS createdAt, echo_started_at AS attempt'
  )
  const renew = db.prepare("UPDATE journal_entries SET echo_started_at=? WHERE id=? AND echo_state='running' AND echo_started_at=?")
  const complete = db.prepare(
    "UPDATE journal_entries SET echo_state='succeeded', echo_text=?, echo_input_hash=?, echo_completed_at=max(?,coalesce(echo_completed_at,0)+1), echo_error=NULL " +
    "WHERE id=? AND echo_state='running' AND echo_started_at=?"
  )
  const fail = db.prepare("UPDATE journal_entries SET echo_state='failed', echo_error=? WHERE id=? AND echo_state='running' AND echo_started_at=?")
  const release = db.prepare("UPDATE journal_entries SET echo_state='queued', echo_started_at=NULL WHERE id=? AND echo_state='running' AND echo_started_at=?")
  let active, controller, stopped = false

  async function tick() {
    const started = Date.now()
    const job = claim.get(started, started - leaseMs)
    if (!job) return
    const { id, content, createdAt } = job
    let { attempt } = job
    if (!content?.trim()) {
      fail.run('analysis_failed', id, attempt)
      return
    }
    controller = new AbortController()
    try {
      const nextAttempt = Math.max(Date.now(), attempt + 1)
      if (!renew.run(nextAttempt, id, attempt).changes) throw Object.assign(new Error(), { code: 'cancelled' })
      attempt = nextAttempt
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(90_000)])
      const input = `写下时间：${timeContextFormat.format(createdAt)}\n\n随记正文：\n${content.slice(0, 12000)}`
      const result = await client.streamResponse({
        model: echoModel,
        reasoningEffort: echoEffort,
        instructions: echoInstructions,
        input,
        signal
      })
      signal.throwIfAborted()
      const text = (result.text ?? '').trim()
      if (!text) throw Object.assign(new Error(), { code: 'analysis_invalid' })
      complete.run(text.slice(0, 2000), contentHash(content), Date.now(), id, attempt)
    } catch (error) {
      if (stopped) release.run(id, attempt)
      else fail.run(errorCode(error), id, attempt)
    } finally {
      controller = undefined
    }
  }

  function poll() {
    if (!active && !stopped) {
      active = tick().catch(() => console.error('AI Inbox journal echo queue could not advance')).finally(() => { active = undefined })
    }
  }

  const timer = setInterval(poll, interval)
  timer.unref()
  poll()
  return async () => {
    stopped = true
    clearInterval(timer)
    controller?.abort()
    await active
  }
}
