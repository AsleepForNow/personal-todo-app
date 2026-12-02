import express from 'express'
import { timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { readInvestigation, syncInvestigation } from './investigations.mjs'
import { hashToken } from './security.mjs'

const id = z.string().regex(/^INV-[a-f0-9]{24}$/)
const version = z.string().regex(/^\d{1,16}:\d{1,16}:[a-f0-9]{64}$/)
const sections = ['timeline', 'attachments', 'report', 'discussion']
const input = z.discriminatedUnion('action', [
  z.object({ action: z.literal('read'), id, section: z.enum(['all', ...sections]).default('all'),
    offset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).default(0), version: version.optional() }).strict(),
  z.object({ action: z.literal('sync'), id, update: z.unknown() }).strict()
])
const pageSize = 16_000

function pageInvestigation(investigation, { section, offset, version: expectedVersion }) {
  const { investigationId, version, context, report, discussion, materialCoverage } = investigation
  if (expectedVersion !== undefined && version !== expectedVersion) return null
  const identity = { investigationId, version, focus: context.focus, stepCount: context.tasks.length, stale: report.stale }
  const contents = { all: investigation, timeline: context.tasks, attachments: { files: context.attachments, materialCoverage }, report, discussion }
  const data = contents[section]
  const serialized = JSON.stringify(data)
  if (offset === 0 && serialized.length <= pageSize) return { ...identity, section, data }
  if (section === 'all') return { ...identity, sections, attachmentCount: context.attachments.length, discussionCount: discussion.length }
  let end = Math.min(offset + pageSize, serialized.length)
  if (end < serialized.length && /[\uD800-\uDBFF]/.test(serialized[end - 1])) end--
  return { ...identity, section, offset, fragment: serialized.slice(offset, end), nextOffset: end < serialized.length ? end : null }
}

const knownErrors = {
  invalid_investigation_id: 400,
  invalid_investigation_update: 400,
  investigation_not_found: 404,
  investigation_changed: 409
}

export function registerInvestigationBridge(app, db, tokenHash) {
  if (!tokenHash) return
  if (!/^[a-f0-9]{64}$/.test(tokenHash)) throw new Error('Invalid AI Inbox investigation service token hash')
  const expected = Buffer.from(tokenHash, 'hex')
  app.post('/api/chat-investigations', (req, res, next) => {
    const bearer = /^Bearer ([a-f0-9]{64})$/.exec(req.get('Authorization') ?? '')
    if (!bearer || !timingSafeEqual(Buffer.from(hashToken(bearer[1]), 'hex'), expected)) {
      return res.status(401).json({ error: 'connection_required' })
    }
    next()
  }, express.json({ limit: '128kb', inflate: false }), (req, res) => {
    const parsed = input.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: 'invalid_input' })
    const request = parsed.data
    if (request.action === 'read' && request.offset && (!request.version || request.section === 'all')) {
      return res.status(400).json({ error: 'invalid_input' })
    }
    try {
      const result = request.action === 'read' ? pageInvestigation(readInvestigation(db, request.id), request) :
        syncInvestigation(db, request.id, request.update)
      if (!result) return res.status(409).json({ error: 'investigation_changed' })
      res.json(result)
    } catch (error) {
      if (!Object.hasOwn(knownErrors, error.code)) throw error
      res.status(knownErrors[error.code]).json({ error: error.code })
    }
  })
}
