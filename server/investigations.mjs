import { z } from 'zod'
import { getTask, transaction } from './database.mjs'
import { analysisMaterials, analysisSnapshot } from './task-analysis-context.mjs'

const investigationId = /^INV-[a-f0-9]{24}$/
const entry = z.string().trim().min(1).max(700)
const updateSchema = z.object({
  baseVersion: z.string().regex(/^\d{1,16}:\d{1,16}:[a-f0-9]{64}$/),
  summary: z.string().trim().min(1).max(8000),
  conclusion: z.string().trim().min(1).max(3500),
  nextSteps: z.array(entry).max(12)
}).strict()

const updateFields = 'id, report_completed_at AS reportCompletedAt, content, synced_at AS syncedAt'

function error(code) {
  return Object.assign(new Error(code), { code })
}

function formatUpdate({ content, ...fields }) {
  return { ...fields, ...JSON.parse(content) }
}

export function latestInvestigationUpdate(db, taskId) {
  const row = db.prepare(`SELECT ${updateFields} FROM investigation_updates WHERE task_id=? ORDER BY id DESC LIMIT 1`).get(taskId)
  return row ? formatUpdate(row) : null
}

function findInvestigation(db, id) {
  if (!investigationId.test(id)) throw error('invalid_investigation_id')
  const row = db.prepare(`SELECT task_id AS taskId, report, input_hash AS inputHash, completed_at AS completedAt
    FROM task_analysis WHERE investigation_id=? AND report IS NOT NULL`).get(id)
  const task = row && getTask(db, row.taskId)
  if (!task) throw error('investigation_not_found')
  const snapshot = analysisSnapshot(db, task)
  const latest = latestInvestigationUpdate(db, row.taskId)
  const version = [row.completedAt, latest?.id ?? 0, snapshot.hash].join(':')
  return { ...row, snapshot, version }
}

export function readInvestigation(db, id) {
  // Read the report, task materials and discussion history from the same database snapshot.
  db.exec('BEGIN')
  try {
    const { taskId, report, completedAt, snapshot, inputHash, version } = findInvestigation(db, id)
    const { context, read, unread } = analysisMaterials(db, snapshot)
    const updates = db.prepare(`SELECT ${updateFields} FROM investigation_updates WHERE task_id=? ORDER BY id`).all(taskId)
    return { investigationId: id, taskId, version, context, materialCoverage: { read, unread },
      report: { ...JSON.parse(report), completedAt, stale: snapshot.hash !== inputHash },
      discussion: updates.map(formatUpdate) }
  } finally {
    db.exec('ROLLBACK')
  }
}

export function syncInvestigation(db, id, input) {
  const parsed = updateSchema.safeParse(input)
  if (!parsed.success) throw error('invalid_investigation_update')
  const { baseVersion, ...content } = parsed.data
  return transaction(db, () => {
    const { taskId, version, completedAt, snapshot } = findInvestigation(db, id)
    if (version !== baseVersion) throw error('investigation_changed')
    const syncedAt = Date.now()
    const result = db.prepare(`INSERT INTO investigation_updates (task_id,report_completed_at,content,synced_at)
      VALUES (?,?,?,?) RETURNING id`).get(taskId, completedAt, JSON.stringify(content), syncedAt)
    return { investigationId: id, version: [completedAt, result.id, snapshot.hash].join(':'), syncedAt }
  })
}
