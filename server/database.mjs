import { DatabaseSync } from 'node:sqlite'
import { installReadingTables } from './archives.mjs'
import { effectivePriority, localDay, suggestSchedule } from './planning.mjs'

const gmailSource = "gmail_id IS NOT NULL AND source IN ('', '未知来源', 'Gmail')"
const displaySource = "CASE WHEN " + gmailSource + " THEN 'Gmail' ELSE source END"
const schedule = "COALESCE(NULLIF(planning, ''), inbox_schedule(title, summary, received_at))"
const importance = 'inbox_priority(priority, auto_priority, title, summary)'
const taskColumns = 'id, title, summary, ' + displaySource + ' AS source, (' + gmailSource + ') AS sourceFromGmail,' +
  ' category, kind, priority, status, starred, received_at AS receivedAt, completed_at AS completedAt, planning, auto_priority AS autoPriority, ' +
  schedule + ' AS schedule, ' + importance + ' AS effectivePriority'
const taskDetail = taskColumns + ', body, sender, gmail_id AS gmailId, gmail_thread_id AS gmailThreadId, original_subject AS originalSubject, html, format, skipped_attachments AS skippedAttachments, truncated, completion_note AS completionNote, archive_note AS archiveNote, follow_up_of AS followUpOf'
const visibleTask = 'deleted_at IS NULL AND duplicate_of IS NULL'

export function openDatabase(path, { existing = false, readOnly = false } = {}) {
  const db = new DatabaseSync(path, { readOnly })
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=4000;')
  db.function('inbox_schedule', { deterministic: true }, suggestSchedule)
  db.function('inbox_priority', { deterministic: true }, effectivePriority)
  if (existing) return db
  db.exec('PRAGMA journal_mode=WAL;')
  db.exec(
    'CREATE TABLE IF NOT EXISTS tasks (' +
    ' id INTEGER PRIMARY KEY, gmail_id TEXT UNIQUE, gmail_thread_id TEXT, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT \'\',' +
    ' summary TEXT NOT NULL DEFAULT \'\', html TEXT NOT NULL DEFAULT \'\', sender TEXT NOT NULL DEFAULT \'\',' +
    ' format TEXT NOT NULL DEFAULT \'markdown\', source TEXT NOT NULL, category TEXT NOT NULL, kind TEXT NOT NULL,' +
    ' priority TEXT NOT NULL, status TEXT NOT NULL DEFAULT \'pending\', starred INTEGER NOT NULL DEFAULT 0,' +
    ' received_at INTEGER NOT NULL, skipped_attachments INTEGER NOT NULL DEFAULT 0, truncated INTEGER NOT NULL DEFAULT 0,' +
    ' deleted_at INTEGER);' +
    ' CREATE INDEX IF NOT EXISTS tasks_list ON tasks(status, received_at DESC, id DESC) WHERE deleted_at IS NULL;' +
    ' CREATE TABLE IF NOT EXISTS attachments (id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,' +
    ' name TEXT NOT NULL, content BLOB NOT NULL);' +
    ' CREATE INDEX IF NOT EXISTS attachments_task ON attachments(task_id);' +
    ' CREATE TABLE IF NOT EXISTS task_annotations (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,' +
    ' note TEXT NOT NULL, anchor TEXT, created_at INTEGER NOT NULL);' +
    ' CREATE INDEX IF NOT EXISTS task_annotations_task ON task_annotations(task_id, id DESC);' +
    ' CREATE TABLE IF NOT EXISTS task_analysis (' +
    ' task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE, state TEXT NOT NULL,' +
    ' queued_at INTEGER NOT NULL, started_at INTEGER, completed_at INTEGER, input_hash TEXT, report TEXT, error TEXT);' +
    " CREATE INDEX IF NOT EXISTS task_analysis_queue ON task_analysis(queued_at) WHERE state IN ('queued','running');" +
    ' CREATE TABLE IF NOT EXISTS daily_summaries (' +
    ' day TEXT PRIMARY KEY, state TEXT NOT NULL,' +
    ' queued_at INTEGER NOT NULL, started_at INTEGER, completed_at INTEGER, input_hash TEXT, report TEXT, error TEXT);' +
    " CREATE INDEX IF NOT EXISTS daily_summaries_queue ON daily_summaries(queued_at) WHERE state IN ('queued','running');" +
    ' CREATE TABLE IF NOT EXISTS journal_entries (' +
    ' id INTEGER PRIMARY KEY AUTOINCREMENT, content TEXT NOT NULL, starred INTEGER NOT NULL DEFAULT 0,' +
    ' created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER,' +
    " echo_state TEXT NOT NULL DEFAULT 'idle', echo_queued_at INTEGER, echo_started_at INTEGER," +
    " echo_completed_at INTEGER, echo_text TEXT NOT NULL DEFAULT '', echo_input_hash TEXT, echo_error TEXT);" +
    ' CREATE INDEX IF NOT EXISTS journal_entries_list ON journal_entries(created_at DESC, id DESC) WHERE deleted_at IS NULL;' +
    " CREATE INDEX IF NOT EXISTS journal_entries_echo_queue ON journal_entries(echo_queued_at) WHERE deleted_at IS NULL AND echo_state IN ('queued','running');" +
    ' CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, expires INTEGER NOT NULL);' +
    ' CREATE TABLE IF NOT EXISTS nonces (value TEXT PRIMARY KEY, expires INTEGER NOT NULL);' +
    ' CREATE TABLE IF NOT EXISTS sync_state (id INTEGER PRIMARY KEY CHECK(id=1), requested INTEGER NOT NULL DEFAULT 0,' +
    ' handled INTEGER NOT NULL DEFAULT 0, phase TEXT NOT NULL DEFAULT \'unconnected\', error TEXT,' +
    ' attempted_at INTEGER, last_success INTEGER, requested_at INTEGER);' +
    ' INSERT OR IGNORE INTO sync_state (id) VALUES (1);'
  )
  if (!db.prepare('PRAGMA table_info(tasks)').all().some((column) => column.name === 'gmail_thread_id')) {
    db.exec('ALTER TABLE tasks ADD COLUMN gmail_thread_id TEXT')
  }
  const columns = db.prepare('PRAGMA table_info(tasks)').all().map(column=>column.name)
  if(!columns.includes('original_subject'))db.exec('ALTER TABLE tasks ADD COLUMN original_subject TEXT')
  if(!columns.includes('archive_scanned'))db.exec('ALTER TABLE tasks ADD COLUMN archive_scanned INTEGER NOT NULL DEFAULT 0')
  if (!columns.includes('planning')) db.exec("ALTER TABLE tasks ADD COLUMN planning TEXT NOT NULL DEFAULT ''")
  if (!columns.includes('auto_priority')) db.exec('ALTER TABLE tasks ADD COLUMN auto_priority INTEGER NOT NULL DEFAULT 1')
  if (!columns.includes('completion_note')) db.exec("ALTER TABLE tasks ADD COLUMN completion_note TEXT NOT NULL DEFAULT ''")
  if (!columns.includes('archive_note')) db.exec("ALTER TABLE tasks ADD COLUMN archive_note TEXT NOT NULL DEFAULT ''")
  if (!columns.includes('completed_at')) db.exec('ALTER TABLE tasks ADD COLUMN completed_at INTEGER')
  if (!columns.includes('follow_up_of')) db.exec('ALTER TABLE tasks ADD COLUMN follow_up_of INTEGER REFERENCES tasks(id)')
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS tasks_active_follow_up ON tasks(follow_up_of) WHERE follow_up_of IS NOT NULL AND deleted_at IS NULL')
  if (!columns.includes('duplicate_of')) db.exec('ALTER TABLE tasks ADD COLUMN duplicate_of INTEGER REFERENCES tasks(id)')
  if (!columns.includes('mail_version')) db.exec('ALTER TABLE tasks ADD COLUMN mail_version TEXT')
  db.exec(`CREATE INDEX IF NOT EXISTS tasks_related_mail ON tasks(duplicate_of) WHERE duplicate_of IS NOT NULL;
    CREATE INDEX IF NOT EXISTS tasks_mail_received ON tasks(received_at) WHERE gmail_id IS NOT NULL;`)
  transaction(db, () => {
    if (!db.prepare('PRAGMA table_info(task_analysis)').all().some(column => column.name === 'investigation_id')) {
      db.exec('ALTER TABLE task_analysis ADD COLUMN investigation_id TEXT')
    }
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS task_analysis_investigation ON task_analysis(investigation_id);
      CREATE TABLE IF NOT EXISTS investigation_updates (
        id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES task_analysis(task_id) ON DELETE CASCADE,
        report_completed_at INTEGER NOT NULL, content TEXT NOT NULL, synced_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS investigation_updates_task ON investigation_updates(task_id, id DESC);
      UPDATE task_analysis SET investigation_id='INV-' || lower(hex(randomblob(12)))
        WHERE investigation_id IS NULL AND report IS NOT NULL;`)
  })
  installReadingTables(db)
  return db
}

export function transaction(db, callback) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = callback()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function getTask(db, id) {
  const record = db.prepare('SELECT ' + taskDetail + ' FROM tasks WHERE id=? AND ' + visibleTask).get(id)
  if (!record) return null
  const relatedMail = db.prepare(`SELECT id, title, gmail_id AS gmailId, COALESCE(gmail_thread_id,gmail_id) AS gmailThreadId,
    received_at AS receivedAt, skipped_attachments AS skippedAttachments FROM tasks
    WHERE duplicate_of=? AND deleted_at IS NULL ORDER BY received_at DESC, id DESC`).all(id)
  const attachments = db.prepare(`SELECT a.id,a.name,length(a.content) AS size FROM attachments a JOIN tasks t ON t.id=a.task_id
    WHERE (t.id=? OR t.duplicate_of=?) AND t.deleted_at IS NULL ORDER BY a.id`).all(id, id)
  const skippedAttachments = relatedMail.reduce((total, mail) => total + mail.skippedAttachments, record.skippedAttachments)
  const previousTask = record.followUpOf === null ? null
    : db.prepare('SELECT id, title FROM tasks WHERE id=? AND ' + visibleTask).get(record.followUpOf) ?? null
  const nextTask = db.prepare('SELECT id, title FROM tasks WHERE follow_up_of=? AND ' + visibleTask).get(id) ?? null
  return { ...record, attachments, skippedAttachments, relatedMail, previousTask, nextTask }
}

export function getTaskTimeline(db, task) {
  const fields = 'id,title,status,received_at AS receivedAt,completed_at AS completedAt,' +
    'completion_note AS completionNote,archive_note AS archiveNote'
  const previous = db.prepare('SELECT ' + fields + ' FROM tasks WHERE ' + visibleTask +
    ' AND id=(SELECT follow_up_of FROM tasks WHERE id=?)')
  const next = db.prepare('SELECT ' + fields + ' FROM tasks WHERE ' + visibleTask + ' AND follow_up_of=?')
  const seen = new Set([task.id])

  function collect(statement) {
    const steps = []
    for (let step = statement.get(task.id); step && !seen.has(step.id); step = statement.get(step.id)) {
      seen.add(step.id)
      steps.push(step)
    }
    return steps
  }

  const { id, title, status, receivedAt, completedAt, completionNote, archiveNote } = task
  return [...collect(previous).reverse(), { id, title, status, receivedAt, completedAt, completionNote, archiveNote }, ...collect(next)]
}

export function getSync(db) {
  return db.prepare('SELECT requested, handled, phase, error, attempted_at AS attemptedAt, last_success AS lastSuccess, requested_at AS requestedAt FROM sync_state WHERE id=1').get()
}

export function listTasks(db, { view, query, category, kind, source, plan, offset }) {
  const filters = [visibleTask]
  const values = []
  if (view === 'starred') filters.push('starred=1')
  else if (view !== 'all') {
    filters.push('status=?')
    values.push(view)
  }
  if (query) {
    filters.push("instr(lower(title || ' ' || summary || ' ' || body || ' ' || (" + displaySource + ") || ' ' || sender), lower(?))>0")
    values.push(query)
  }
  if (category) {
    filters.push('category=?')
    values.push(category)
  }
  if (kind) {
    filters.push('kind=?')
    values.push(kind)
  }
  if (source) {
    filters.push('(' + displaySource + ')=?')
    values.push(source)
  }
  const today = localDay()
  if (plan === 'today' || plan === 'overdue') filters.push("status='pending'")
  if (plan === 'important') {
    filters.push(importance + "='高'")
  } else if (plan === 'overdue' || plan === 'scheduled') {
    const comparison = plan === 'overdue' ? '<' : '>'
    filters.push("(" + schedule + ") GLOB '[0-9][0-9][0-9][0-9]-??-??' AND (" + schedule + ")" + comparison + '?')
    values.push(today)
  } else if (plan) {
    filters.push('(' + schedule + ')=?')
    values.push(plan === 'today' ? today : plan)
  }
  const orderBy = view === 'completed' ? 'COALESCE(completed_at, received_at) DESC, id DESC' : 'received_at DESC, id DESC'
  const rows = db.prepare('SELECT ' + taskColumns + ' FROM tasks WHERE ' + filters.join(' AND ') +
    ' ORDER BY ' + orderBy + ' LIMIT 31 OFFSET ?').all(...values, offset)
  const counts = db.prepare("SELECT count(*) AS total, count(*) FILTER (WHERE status='pending') AS pending," +
    "count(*) FILTER (WHERE status='completed') AS completed, count(*) FILTER (WHERE status='archived') AS archived," +
    "count(*) FILTER (WHERE starred=1) AS starred FROM tasks WHERE " + visibleTask).get()
  const categories = db.prepare('SELECT DISTINCT category FROM tasks WHERE ' + visibleTask + ' ORDER BY category').all().map((row) => row.category)
  const sources = db.prepare('SELECT DISTINCT ' + displaySource + ' AS source FROM tasks WHERE ' + visibleTask + ' ORDER BY source').all().map((row) => row.source)
  return { items: rows.slice(0, 30), more: rows.length > 30, counts, categories, sources }
}
