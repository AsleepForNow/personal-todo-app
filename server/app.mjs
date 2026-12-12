import express from 'express'
import { realpathSync } from 'node:fs'
import { z } from 'zod'
import { annotation, annotationNote, cleanHtml, followUp, known, message, plainHtml, safeFilename, syncEvent, task, taskKind, updateTask } from './contracts.mjs'
import { getSync, getTask, getTaskTimeline, listTasks, transaction } from './database.mjs'
import { hashToken, readCookie, token, verifyPassword, verifySignature } from './security.mjs'
import { registerWorkspaceLogin } from './workspace-sso.mjs'
import { archiveChunk, archiveParts, queueReading, registerArchives, saveArchiveChunk } from './archives.mjs'
import { readingEntry, readingInfo } from './reading.mjs'
import { queueTaskAnalysis, taskAnalysisStatus } from './task-analysis.mjs'
import { dailySummaryStatus, listDailySummaries, queueDailySummary, validDay } from './daily-summary.mjs'
import {
  clearJournalEcho, createJournalEntry, deleteJournalEntry, getJournalEntry,
  listJournalEntries, parseJournalCreate, parseJournalList, parseJournalUpdate,
  queueJournalEcho, updateJournalEntry
} from './journal.mjs'
import { describeMailVersion, findMailVersionGroup } from './mail-versions.mjs'
import { registerInvestigationBridge } from './investigation-bridge.mjs'

const ANNOTATION_FIELDS = 'id, note, anchor, created_at AS createdAt'
const ANNOTATION_OWNER = 'task_id=? AND EXISTS (SELECT 1 FROM tasks WHERE id=task_id AND deleted_at IS NULL AND duplicate_of IS NULL)'
const annotationRecord = (row) => ({ ...row, anchor: row.anchor === null ? null : JSON.parse(row.anchor) })
const SESSION_MS = 14 * 86400000
const EDIT_COLUMNS = {
  title: 'title', body: 'body', summary: 'summary', source: 'source', category: 'category',
  kind: 'kind', priority: 'priority', status: 'status', starred: 'starred', html: 'html', format: 'format',
  planning: 'planning', autoPriority: 'auto_priority', completionNote: 'completion_note', archiveNote: 'archive_note'
}
const importMessage = message.safeExtend({archiveParts:archiveParts.optional()})
const login = z.object({ password: z.string().min(1).max(256) }).strict()
const list = z.object({
  view: z.enum(['pending', 'completed', 'archived', 'starred', 'all']).default('pending'),
  q: z.string().trim().max(150).default(''),
  category: z.string().max(32).default(''),
  kind: taskKind.or(z.literal('')).default(''),
  source: z.string().max(80).default(''),
  plan: z.enum(['', 'today', 'overdue', 'scheduled', 'timed', 'long', 'unplanned', 'important']).default(''),
  offset: z.coerce.number().int().min(0).max(1000000).default(0)
})

function parse(schema, value) {
  const result = schema.safeParse(value)
  if (!result.success) throw Object.assign(new Error('invalid_input'), { status: 400 })
  return result.data
}

function validId(value) {
  return /^[1-9][0-9]{0,14}$/.test(value) ? Number(value) : 0
}

export function createApp({ db, secret, origin, passwordHash, dist, trustProxy = false, pathPrefix = '', workspaceLogin, analysisEnabled = false, investigationTokenHash }) {
  const app = express()
  const taskResponse = item => ({ ...item, timeline: getTaskTimeline(db, item) })
  app.disable('x-powered-by')
  if (trustProxy) app.set('trust proxy', 1)
  const secure = origin.startsWith('https://')
  const cookieName = secure ? '__Host-ai_inbox' : 'ai_inbox_local'
  const cookieOptions = { httpOnly: true, secure, sameSite: 'strict', path: '/' }
  const attempts = new Map()
  let passwordChecks = 0
  const sessionHash = (req) => {
    const authorization = req.get('Authorization')
    if (pathPrefix && (authorization || !workspaceLogin)) {
      const bearer = /^Bearer ([a-f0-9]{64})$/.exec(authorization ?? '')
      return bearer ? hashToken(bearer[1]) : ''
    }
    const value = readCookie(req, cookieName)
    return /^[a-f0-9]{64}$/.test(value) ? hashToken(value) : ''
  }
  const issueSession = (req, duration) => {
    const session = token()
    const now = Date.now()
    transaction(db, () => {
      db.prepare('DELETE FROM sessions WHERE expires<=? OR hash=?').run(now, sessionHash(req))
      db.prepare('INSERT INTO sessions VALUES(?, ?)').run(hashToken(session), now + duration)
    })
    return session
  }
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
      'Content-Security-Policy': "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; worker-src 'self'"
    })
    if (pathPrefix) res.set('Cross-Origin-Opener-Policy', 'same-origin')
    if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store')
    next()
  })
  app.get('/api/healthz', (_req, res) => {
    db.prepare('SELECT 1').get()
    res.json({ ok: true })
  })
  registerInvestigationBridge(app, db, investigationTokenHash)

  const gas = express.Router()
  gas.use(express.raw({ type: 'application/json', limit: '8mb', inflate: false }))
  gas.use((req, res, next) => {
    if (req.method !== 'POST' || req.originalUrl !== req.baseUrl + req.path || !Buffer.isBuffer(req.body)) {
      return res.status(400).json({ error: 'invalid_input' })
    }
    const nonce = verifySignature(secret, { get: req.get.bind(req), path: pathPrefix + req.originalUrl, body: req.body })
    if (!nonce) return res.status(401).json({ error: 'invalid_signature' })
    const inserted = transaction(db, () => {
      db.prepare('DELETE FROM nonces WHERE expires<=?').run(Date.now())
      return db.prepare('INSERT OR IGNORE INTO nonces VALUES(?, ?)').run(nonce, Date.now() + 601000).changes
    })
    if (!inserted) return res.status(409).json({ error: 'replayed_request' })
    try {
      req.body = JSON.parse(req.body.toString('utf8'))
    } catch {
      return res.status(400).json({ error: 'invalid_input' })
    }
    next()
  })
  gas.post('/check', (_req, res) => {
    const { requested, handled } = getSync(db)
    const repairs = db.prepare(`SELECT gmail_id AS id FROM tasks t WHERE gmail_id IS NOT NULL AND deleted_at IS NULL
      AND ((skipped_attachments>0 AND archive_scanned=0) OR EXISTS (SELECT 1 FROM archive_upload u
      WHERE u.task_id=t.id AND u.attachment_id IS NULL)) ORDER BY t.id DESC LIMIT 2`).all().map(row=>row.id)
    res.json({ requested, handled, ...(repairs.length ? {repairs} : {}) })
  })
  gas.post('/known', (req, res) => {
    const { ids } = parse(known, req.body)
    const lookup = db.prepare('SELECT 1 FROM tasks t WHERE gmail_id=? AND NOT EXISTS(SELECT 1 FROM archive_upload a WHERE a.task_id=t.id AND a.attachment_id IS NULL)')
    res.json({ ids: ids.filter((id) => lookup.get(id)) })
  })
  gas.post('/message', (req, res) => {
    const item = parse(importMessage, req.body)
    const receipt = transaction(db, () => {
      let target = db.prepare('SELECT id,title,deleted_at,duplicate_of FROM tasks WHERE gmail_id=?').get(item.gmailId)
      let inserted = false
      if (!target) {
        const html = item.originFormat === 'html' ? cleanHtml(item.html) : ''
        const body = item.body || plainHtml(html).slice(0, 240000)
        const subject = item.originalSubject ?? item.subject
        const version = describeMailVersion(item.sender, subject, body,
          item.attachments.length || item.archiveParts?.length || item.skippedAttachments)
        const duplicateOf = findMailVersionGroup(db, item.receivedAt, version)
        const deletedAt = duplicateOf && db.prepare('SELECT deleted_at FROM tasks WHERE id=?').get(duplicateOf).deleted_at
        if (deletedAt) {
          db.prepare(`INSERT INTO tasks (gmail_id, title, source, category, kind, priority, received_at, deleted_at, duplicate_of, mail_version)
            VALUES (?,'','','',?,?,?,?,?,?)`).run(item.gmailId, item.kind, item.priority, item.receivedAt, deletedAt, duplicateOf, JSON.stringify(version))
          return { inserted }
        }
        const result = db.prepare(`INSERT INTO tasks (gmail_id,gmail_thread_id,title,body,summary,html,sender,format,source,category,kind,priority,
          received_at,skipped_attachments,truncated,original_subject,duplicate_of,mail_version) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
          .run(item.gmailId, item.gmailThreadId ?? null, item.title, body, item.summary, html, item.sender, item.originFormat, item.source,
            item.category, item.kind, item.priority, item.receivedAt, item.skippedAttachments, Number(item.truncated), subject, duplicateOf, version && JSON.stringify(version))
        target = { id: result.lastInsertRowid, title: item.title }
        const save = db.prepare('INSERT INTO attachments (task_id,name,content) VALUES (?,?,?)')
        for (const attachment of item.attachments) save.run(target.id, safeFilename(attachment.name), Buffer.from(attachment.contentBase64, 'base64'))
        inserted = !duplicateOf
      }
      if(target.deleted_at)return {inserted}
      if(inserted)queueReading(db,target.id,target.title)
      if(item.archiveParts===undefined)return {inserted}
      db.prepare('UPDATE tasks SET archive_scanned=1,original_subject=COALESCE(original_subject,?) WHERE id=?')
        .run(item.originalSubject??item.subject,target.id)
      const pendingArchives=registerArchives(db,target,item.archiveParts,item.skippedAttachments)
      return {inserted,pendingArchives}
    })
    res.status(receipt.inserted ? 201 : 200).json(receipt)
  })
  gas.post('/archive-part', (req,res) => {
    const input=parse(archiveChunk,req.body)
    res.json(transaction(db,()=>saveArchiveChunk(db,input)))
  })
  gas.post('/status', (req, res) => {
    const event = parse(syncEvent, req.body)
    const now = Date.now()
    db.prepare("UPDATE sync_state SET phase=?,error=?,attempted_at=?," +
      "last_success=CASE WHEN ?='success' THEN ? ELSE last_success END," +
      "handled=CASE WHEN ?='success' THEN max(handled,min(requested,?)) ELSE handled END WHERE id=1")
      .run(event.phase, event.error ?? null, now, event.phase, now, event.phase, event.requested)
    res.json({ ok: true })
  })
  app.use('/api/gas', gas)

  app.use('/api', (req, res, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('Origin') !== origin) {
      return res.status(403).json({ error: 'invalid_origin' })
    }
    next()
  }, express.json({ limit: '1600kb', inflate: false }))

  if (workspaceLogin) {
    registerWorkspaceLogin(app, {
      settings: workspaceLogin, origin, pathPrefix,
      accept: (req, res, duration) => res.cookie(
        cookieName, issueSession(req, duration), { ...cookieOptions, maxAge: duration }
      )
    })
  }

  app.post('/api/login', async (req, res) => {
    const { password } = parse(login, req.body)
    const now = Date.now()
    for (const [address, entry] of attempts) if (entry.expires <= now) attempts.delete(address)
    const address = req.ip
    const entry = attempts.get(address) ?? { count: 0, expires: now + 15 * 60000 }
    if (entry.count >= 6 || passwordChecks >= 3 || (!attempts.has(address) && attempts.size >= 10000)) {
      return res.status(429).json({ error: 'too_many_attempts' })
    }
    entry.count++
    attempts.set(address, entry)
    passwordChecks++
    let verified
    try {
      verified = await verifyPassword(password, passwordHash)
    } finally {
      passwordChecks--
    }
    if (!verified) return res.status(401).json({ error: 'invalid_password' })
    attempts.delete(address)
    const session = issueSession(req, SESSION_MS)
    if (pathPrefix) return res.json({ ok: true, session })
    res.cookie(cookieName, session, { ...cookieOptions, maxAge: SESSION_MS }).json({ ok: true })
  })

  app.use('/api', (req, res, next) => {
    const hash = sessionHash(req)
    if (!hash || !db.prepare('SELECT 1 FROM sessions WHERE hash=? AND expires>?').get(hash, Date.now())) {
      return res.status(401).json({ error: 'login_required' })
    }
    req.sessionHash = hash
    next()
  })

  app.get('/api/session', (_req, res) => res.json({ ok: true }))
  app.post('/api/logout', (req, res) => {
    db.prepare('DELETE FROM sessions WHERE hash=?').run(req.sessionHash)
    if (!pathPrefix || workspaceLogin) res.clearCookie(cookieName, cookieOptions)
    res.json({ ok: true })
  })
  app.get('/api/sync', (_req, res) => res.json(getSync(db)))
  app.post('/api/sync/request', (_req, res) => {
    db.prepare('UPDATE sync_state SET requested=requested+1,requested_at=? WHERE id=1 AND requested=handled').run(Date.now())
    res.status(202).json(getSync(db))
  })

  app.get('/api/tasks', (req, res) => {
    const { view, q, category, kind, source, plan, offset } = parse(list, req.query)
    res.json(listTasks(db, { view, query: q, category, kind, source, plan, offset }))
  })
  app.post('/api/tasks', (req, res) => {
    const item = parse(task, req.body)
    const automatic = item.autoPriority ?? !Object.hasOwn(req.body, 'priority')
    const result = db.prepare('INSERT INTO tasks(title,body,summary,source,category,kind,priority,received_at,planning,auto_priority) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(item.title, item.body, item.summary, item.source, item.category, item.kind, item.priority, Date.now(), item.planning, Number(automatic))
    res.status(201).json(taskResponse(getTask(db, result.lastInsertRowid)))
  })
  app.post('/api/tasks/:id/follow-up', (req, res) => {
    const id = validId(req.params.id)
    const input = parse(followUp, req.body)
    const title = input.title ?? input.completionNote.split(/\r?\n/, 1)[0].slice(0, 300).replace(/[\uD800-\uDBFF]$/, '').trimEnd()
    const body = input.title === undefined
      ? (title !== input.completionNote ? input.completionNote : '')
      : (input.copyNoteToBody && input.completionNote ? input.completionNote : '')
    const result = transaction(db, () => {
      const parent = db.prepare('SELECT status, category, kind, completion_note AS completionNote FROM tasks WHERE id=? AND deleted_at IS NULL AND duplicate_of IS NULL').get(id)
      if (!parent) return { status: 404, error: 'not_found' }
      const existing = db.prepare('SELECT id, title, body, planning FROM tasks WHERE follow_up_of=? AND deleted_at IS NULL').get(id)
      if (existing) {
        if (parent.status === 'completed' && existing.title === title && existing.body === body && existing.planning === input.planning &&
            (input.completionNote === undefined || input.completionNote === parent.completionNote)) {
          return { status: 200, nextId: existing.id }
        }
        return { status: 409, error: 'follow_up_exists' }
      }
      if (parent.status !== 'pending') return { status: 409, error: 'follow_up_not_pending' }
      const completedAt = Date.now()
      db.prepare("UPDATE tasks SET status='completed',completed_at=?,completion_note=COALESCE(?,completion_note) WHERE id=?")
        .run(completedAt, input.completionNote ?? null, id)
      const next = db.prepare("INSERT INTO tasks(title,body,source,category,kind,priority,received_at,planning,follow_up_of) VALUES (?,?,'手动添加',?,?,'普通',?,?,?)")
        .run(title, body, parent.category, parent.kind, completedAt, input.planning, id)
      return { status: 201, nextId: next.lastInsertRowid }
    })
    res.status(result.status).json(result.error ? { error: result.error } : taskResponse(getTask(db, result.nextId)))
  })

  app.get('/api/tasks/:taskId/annotations', (req, res) => {
    const taskId = validId(req.params.taskId)
    if (!db.prepare('SELECT 1 FROM tasks WHERE id=? AND deleted_at IS NULL AND duplicate_of IS NULL').get(taskId)) {
      return res.status(404).json({ error: 'not_found' })
    }
    const rows = db.prepare('SELECT ' + ANNOTATION_FIELDS + ' FROM task_annotations WHERE task_id=? ORDER BY id DESC').all(taskId)
    res.json(rows.map(annotationRecord))
  })
  app.post('/api/tasks/:taskId/annotations', (req, res) => {
    const taskId = validId(req.params.taskId)
    const { note, anchor } = parse(annotation, req.body)
    const row = db.prepare(`INSERT INTO task_annotations (task_id,note,anchor,created_at)
      SELECT id,?,?,? FROM tasks WHERE id=? AND deleted_at IS NULL AND duplicate_of IS NULL
      RETURNING ${ANNOTATION_FIELDS}`).get(note, anchor && JSON.stringify(anchor), Date.now(), taskId)
    if (!row) return res.status(404).json({ error: 'not_found' })
    res.status(201).json(annotationRecord(row))
  })
  app.patch('/api/tasks/:taskId/annotations/:id', (req, res) => {
    const { note } = parse(annotationNote, req.body)
    const row = db.prepare(`UPDATE task_annotations SET note=? WHERE id=? AND ${ANNOTATION_OWNER} RETURNING ${ANNOTATION_FIELDS}`)
      .get(note, validId(req.params.id), validId(req.params.taskId))
    if (!row) return res.status(404).json({ error: 'not_found' })
    res.json(annotationRecord(row))
  })
  app.delete('/api/tasks/:taskId/annotations/:id', (req, res) => {
    const result = db.prepare('DELETE FROM task_annotations WHERE id=? AND ' + ANNOTATION_OWNER)
      .run(validId(req.params.id), validId(req.params.taskId))
    if (!result.changes) return res.status(404).json({ error: 'not_found' })
    res.status(204).end()
  })

  app.get('/api/tasks/:id', (req, res) => {
    const item = getTask(db, validId(req.params.id))
    if (!item) return res.status(404).json({ error: 'not_found' })
    res.json(taskResponse(item))
  })
  app.patch('/api/tasks/:id', (req, res) => {
    const id = validId(req.params.id)
    const change = parse(updateTask, req.body)
    if ('body' in change) Object.assign(change, { html: '', format: 'markdown' })
    if ('priority' in change && !('autoPriority' in change)) change.autoPriority = false
    const fields = Object.keys(change)
    const assignments = fields.map(field => EDIT_COLUMNS[field] + '=?')
    const values = fields.map(field => typeof change[field] === 'boolean' ? Number(change[field]) : change[field])
    if (change.status === 'completed') {
      assignments.push("completed_at=CASE WHEN status<>'completed' THEN ? ELSE completed_at END")
      values.push(Date.now())
    }
    if (assignments.length) db.prepare('UPDATE tasks SET ' + assignments.join(',') +
      ' WHERE id=? AND deleted_at IS NULL AND duplicate_of IS NULL').run(...values, id)
    const item = getTask(db, id)
    if (!item) return res.status(404).json({ error: 'not_found' })
    res.json(taskResponse(item))
  })
  app.delete('/api/tasks/:id', (req, res) => {
    const id = validId(req.params.id)
    const found = transaction(db, () => {
      if (!db.prepare('SELECT 1 FROM tasks WHERE id=? AND deleted_at IS NULL AND duplicate_of IS NULL').get(id)) return false
      const group = 'SELECT id FROM tasks WHERE id=? OR duplicate_of=?'
      db.prepare("UPDATE tasks SET deleted_at=?,gmail_thread_id=NULL,title='',body='',summary='',html='',sender='',source='',category='',planning='',completion_note='',archive_note='',completed_at=NULL,original_subject=NULL WHERE id IN (" + group + ') AND deleted_at IS NULL')
        .run(Date.now(), id, id)
      db.prepare('DELETE FROM reading_job WHERE task_id IN (' + group + ')').run(id, id)
      db.prepare('DELETE FROM archive_upload WHERE task_id IN (' + group + ')').run(id, id)
      db.prepare('DELETE FROM task_annotations WHERE task_id IN (' + group + ')').run(id, id)
      db.prepare('DELETE FROM task_analysis WHERE task_id IN (' + group + ')').run(id, id)
      db.prepare('DELETE FROM attachments WHERE task_id IN (' + group + ')').run(id, id)
      return true
    })
    res.status(found ? 204 : 404).end()
  })
  app.get('/api/tasks/:taskId/attachments/:attachmentId', (req, res) => {
    const file = db.prepare(`SELECT a.name,a.content FROM attachments a JOIN tasks t ON t.id=a.task_id
      JOIN tasks primary_task ON primary_task.id=COALESCE(t.duplicate_of,t.id)
      WHERE primary_task.id=? AND a.id=? AND primary_task.deleted_at IS NULL AND t.deleted_at IS NULL`)
      .get(validId(req.params.taskId), validId(req.params.attachmentId))
    if (!file) return res.status(404).json({ error: 'not_found' })
    const filename = encodeURIComponent(file.name.toWellFormed()).replace(/['()*]/g, (char) => '%' + char.charCodeAt(0).toString(16).toUpperCase())
    res.set({ 'Content-Disposition': "attachment; filename=\"attachment\"; filename*=UTF-8''" + filename, 'Content-Type': 'application/octet-stream' })
    res.send(Buffer.from(file.content))
  })

  app.get('/api/tasks/:id/analysis', (req, res) => {
    const item = getTask(db, validId(req.params.id))
    if (!item) return res.status(404).json({ error: 'not_found' })
    res.json(taskAnalysisStatus(db, item, analysisEnabled))
  })
  app.post('/api/tasks/:id/analysis', (req, res) => {
    const item = getTask(db, validId(req.params.id))
    if (!item) return res.status(404).json({ error: 'not_found' })
    if (!analysisEnabled) return res.status(503).json({ error: 'analysis_unavailable' })
    queueTaskAnalysis(db, item.id)
    res.status(202).json(taskAnalysisStatus(db, item, analysisEnabled))
  })

  app.get('/api/daily-summaries', (_req, res) => {
    res.json(listDailySummaries(db, analysisEnabled))
  })
  app.get('/api/daily-summaries/:day', (req, res) => {
    const day = validDay(req.params.day)
    if (!day) return res.status(400).json({ error: 'invalid_day' })
    res.json(dailySummaryStatus(db, day, analysisEnabled))
  })
  app.post('/api/daily-summaries/:day', (req, res) => {
    const day = validDay(req.params.day)
    if (!day) return res.status(400).json({ error: 'invalid_day' })
    if (!analysisEnabled) return res.status(503).json({ error: 'analysis_unavailable' })
    const current = dailySummaryStatus(db, day, analysisEnabled)
    if (!current.taskCount) return res.status(400).json({ error: 'no_completed_tasks' })
    queueDailySummary(db, day)
    res.status(202).json(dailySummaryStatus(db, day, analysisEnabled))
  })

  app.get('/api/journal', (req, res) => {
    const { q, starred, offset } = parseJournalList(req.query)
    res.json(listJournalEntries(db, { q, starred, offset }, analysisEnabled))
  })
  app.post('/api/journal', (req, res) => {
    const { content } = parseJournalCreate(req.body)
    res.status(201).json(createJournalEntry(db, content))
  })
  app.patch('/api/journal/:id', (req, res) => {
    const updated = updateJournalEntry(db, validId(req.params.id), parseJournalUpdate(req.body))
    if (!updated) return res.status(404).json({ error: 'not_found' })
    res.json(updated)
  })
  app.delete('/api/journal/:id', (req, res) => {
    res.status(deleteJournalEntry(db, validId(req.params.id)) ? 204 : 404).end()
  })
  app.post('/api/journal/:id/echo', (req, res) => {
    const id = validId(req.params.id)
    if (!getJournalEntry(db, id)) return res.status(404).json({ error: 'not_found' })
    if (!analysisEnabled) return res.status(503).json({ error: 'analysis_unavailable' })
    queueJournalEcho(db, id)
    res.status(202).json(getJournalEntry(db, id))
  })
  app.delete('/api/journal/:id/echo', (req, res) => {
    const cleared = clearJournalEcho(db, validId(req.params.id))
    if (!cleared) return res.status(404).json({ error: 'not_found' })
    res.json(cleared)
  })

  app.get('/api/tasks/:taskId/reading', (req,res) => {
    const id=validId(req.params.taskId)
    if(!db.prepare('SELECT 1 FROM tasks WHERE id=? AND deleted_at IS NULL AND duplicate_of IS NULL').get(id))return res.status(404).json({error:'not_found'})
    res.json(readingInfo(db,id))
  })
  app.get('/api/tasks/:taskId/reading/:entryId', (req,res) => {
    const entry=readingEntry(db,validId(req.params.taskId),validId(req.params.entryId))
    if(!entry)return res.status(404).json({error:'not_found'})
    if(entry.kind==='image')return res.type(entry.mime).send(Buffer.from(entry.content))
    res.json({kind:entry.kind,text:entry.text})
  })

  app.use('/api', (_req, res) => res.status(404).json({ error: 'not_found' }))
  if (dist) {
    const directory = realpathSync(dist)
    app.use(express.static(directory, { index: false, setHeaders: (res, filePath) => {
      if (!/[\\/]assets[\\/]/.test(filePath)) res.setHeader('Cache-Control', 'no-cache')
    } }))
    app.get('/', (_req, res) => res.sendFile('index.html', { root: directory, headers: { 'Cache-Control': 'no-cache' } }))
  }
  app.use((error, _req, res, _next) => {
    if (res.headersSent) return res.destroy()
    const status = [400, 413, 415].includes(error.status) ? error.status : 500
    if (status === 500) console.error('AI Inbox request failed', error.code ?? 'internal_error')
    res.status(status).json({ error: status === 413 ? 'payload_too_large' : status === 500 ? 'internal_error' : 'invalid_input' })
  })
  return app
}
