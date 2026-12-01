import { createHash } from 'node:crypto'
import { extname } from 'node:path'
import { ARCHIVE_TEXT_LIMIT } from './archives.mjs'
import { cleanHtml } from './contracts.mjs'
import { getTask, getTaskTimeline } from './database.mjs'

const textExtensions = new Set(['.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.html', '.htm', '.log'])
const attachmentTextLimit = 160_000
const attachmentByteLimit = 512_000

function snapshotTask(db, task, sourceId, label) {
  const annotations = db.prepare('SELECT note, anchor FROM task_annotations WHERE task_id=? ORDER BY id').all(task.id)
    .map(({ note, anchor }) => ({ note, quote: anchor ? JSON.parse(anchor).quote : undefined }))
  const indexed = db.prepare(
    'SELECT a.id, i.error, i.ignored FROM attachments a JOIN archive_index i ON i.attachment_id=a.id JOIN tasks t ON t.id=a.task_id ' +
    'WHERE (t.id=? OR t.duplicate_of=?) AND t.deleted_at IS NULL'
  ).all(task.id, task.id)
  const archives = new Map(indexed.map(row => [row.id, { ...row, entries: [] }]))
  const entries = db.prepare(
    'SELECT e.id,e.attachment_id AS attachmentId,e.path,e.kind,e.size FROM archive_entry e JOIN attachments a ON a.id=e.attachment_id ' +
    'JOIN tasks t ON t.id=a.task_id JOIN archive_index i ON i.attachment_id=a.id ' +
    'WHERE (t.id=? OR t.duplicate_of=?) AND t.deleted_at IS NULL ORDER BY e.id'
  ).all(task.id, task.id)
  for (const entry of entries) archives.get(entry.attachmentId).entries.push(entry)
  const uploads = db.prepare(
    'SELECT u.name FROM archive_upload u JOIN tasks t ON t.id=u.task_id ' +
    'WHERE (t.id=? OR t.duplicate_of=?) AND t.deleted_at IS NULL AND u.attachment_id IS NULL ORDER BY u.task_id,u.part'
  ).all(task.id, task.id)
  const attachments = task.attachments.map(attachment => ({ ...attachment, archive: archives.get(attachment.id) }))
  const fields = {
    sourceId, label, title: task.title, originalSubject: task.originalSubject, summary: task.summary,
    body: task.format === 'html' && task.html ? { format: 'html', content: task.html } : { format: 'text', content: task.body },
    source: task.source, sender: task.sender, category: task.category, kind: task.kind, status: task.status,
    priority: task.effectivePriority, planning: task.schedule, receivedAt: task.receivedAt, completedAt: task.completedAt,
    completionNote: task.completionNote, archiveNote: task.archiveNote,
    annotations, truncated: Boolean(task.truncated)
  }
  return { ...fields, id: task.id, attachments, uploads, skipped: Math.max(0, task.skippedAttachments - uploads.length) }
}

export function analysisSnapshot(db, task) {
  const steps = getTaskTimeline(db, task)
  const position = steps.findIndex(step => step.id === task.id) + 1
  const focus = { sourceId: 'T' + position, position, title: task.title }
  const digest = createHash('sha256').update(JSON.stringify(focus))
  const tasks = steps.map((step, index) => {
    const current = step.id === task.id
    const label = '第 ' + (index + 1) + ' 步' + (current ? ' · 当前待办' : '')
    const snapshot = snapshotTask(db, current ? task : getTask(db, step.id), 'T' + (index + 1), label)
    digest.update(JSON.stringify(snapshot))
    return snapshot
  })
  return { tasks, focus, hash: digest.digest('hex') }
}

function readAttachment(db, attachment, extension) {
  const row = db.prepare('SELECT substr(content, 1, ?) AS bytes FROM attachments WHERE id=?')
    .get(attachmentByteLimit, attachment.id)
  if (!row) return null
  const bytes = Buffer.from(row.bytes)
  const bom = bytes.subarray(0, 2).toString('hex')
  const encoding = bom === 'fffe' ? 'utf-16le' : bom === 'feff' ? 'utf-16be' : 'utf-8'
  const partial = attachment.size > bytes.length
  try {
    const text = new TextDecoder(encoding, { fatal: true }).decode(bytes, { stream: partial })
    return { text: extension === '.html' || extension === '.htm' ? cleanHtml(text) : text, partial }
  } catch {
    return null
  }
}

export function analysisMaterials(db, snapshot) {
  const sources = new Map()
  const read = []
  const unread = []
  const attachments = []
  let remaining

  function addDocument(sourceId, label, taskSourceId, readText) {
    if (!remaining) {
      unread.push({ label, reason: '这一步的附件文本达到分析上限' })
      return
    }
    const content = readText()
    if (!content?.text?.trim()) {
      unread.push({ label, reason: '无可读取文本' })
      return
    }
    const text = content.text.slice(0, remaining).toWellFormed()
    const partial = content.partial || text.length < content.text.length
    remaining -= text.length
    sources.set(sourceId, { label })
    read.push({ label, partial })
    attachments.push({ sourceId, task: taskSourceId, label, text, partial })
  }

  const tasks = snapshot.tasks.map(({ attachments: files, uploads, skipped, id: _id, ...task }) => {
    remaining = attachmentTextLimit
    sources.set(task.sourceId, { label: task.label + ' · ' + task.title })
    if (task.truncated) unread.push({ label: task.label + '正文', reason: '源邮件导入时已截断' })
    if (skipped) unread.push({ label: task.label, reason: skipped + ' 个附件尚未导入' })
    for (const upload of uploads) {
      unread.push({ label: task.label + ' · ' + upload.name, reason: '附件仍在同步' })
    }
    for (const file of files) {
      const label = task.label + ' · ' + file.name
      const extension = extname(file.name).toLowerCase()
      if (file.archive && !file.archive.error) {
        for (const entry of file.archive.entries) {
          const entryLabel = label + ' / ' + entry.path
          if (entry.kind === 'image') {
            unread.push({ label: entryLabel, reason: '图片未纳入文本分析' })
            continue
          }
          addDocument('F' + file.id + '-' + entry.id, entryLabel, task.sourceId, () => {
            const row = db.prepare('SELECT text FROM archive_entry WHERE id=?').get(entry.id)
            return row && { text: row.text, partial: Boolean(row.text?.length >= ARCHIVE_TEXT_LIMIT) }
          })
        }
        if (file.archive.ignored) unread.push({ label, reason: file.archive.ignored + ' 个 ZIP 条目未提取' })
        if (!file.archive.entries.length && !file.archive.ignored) unread.push({ label, reason: 'ZIP 内无可读取材料' })
      } else if (extension === '.zip') {
        unread.push({ label, reason: file.archive?.error || 'ZIP 尚未解包' })
      } else if (textExtensions.has(extension)) {
        addDocument('F' + file.id, label, task.sourceId, () => readAttachment(db, file, extension))
      } else {
        unread.push({ label, reason: '此格式未纳入文本分析' })
      }
    }
    return task
  })

  return { context: { focus: snapshot.focus, tasks, attachments }, sources, read, unread }
}
