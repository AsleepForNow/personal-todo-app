import { createHash } from 'node:crypto'
import { z } from 'zod'
import { effectivePriority, localDay, suggestSchedule } from './planning.mjs'

export const summaryModel = 'gpt-6.2-sol'
export const summaryEffort = 'medium'
const leaseMs = 180_000
const visibleTask = 'deleted_at IS NULL AND duplicate_of IS NULL'

const instructions = [
  '你是我的个人执行复盘秘书。根据我某一天已完成的所有待办（包括标题、摘要、完成备注、阅读批注、是否派生了下一步待办）以及当前收件箱里临近的重要待办，帮我写一份克制、有洞察的中文每日复盘总结。',
  '不要把待办标题简单罗列复读成流水账。请把相关事项聚合成 1 到 4 条清晰主线，重点提炼我在 completionNote（完成备注）和批注里沉淀下来的决定、结论、坑点或启发。',
  '如果某条已完成待办派生了 nextTask（下一步待办），或 upcoming 里有临近/高优先级的关联事项，请在 tomorrowFocus 中给出 1 到 4 条明天最值得先接上的具体起手动作。',
  '只输出一个中文 JSON 对象，字段如下：',
  '- headline（字符串，20-60 字，一句话定调今天的主轴与产出）',
  '- overview（字符串，80-260 字，简洁回顾今天整体推进节奏与核心收获）',
  '- highlights（数组，每项包含 theme 主题名、summary 这一主线做了什么与结果、takeaway 提炼出的关键决定或可复用启发、taskIds 引用的当日已完成待办 id 数字数组）',
  '- tomorrowFocus（字符串数组，明天最该先接上的 1-4 条具体动作）',
  '严禁编造未提供的事实或不存在的 taskIds。只引用 completed 数组中真实存在的 id。'
].join('\n')

const shortText = z.string().trim().min(1).max(260)
const reportSchema = z.object({
  headline: shortText,
  overview: z.string().trim().min(1).max(1200),
  highlights: z.array(z.object({
    theme: z.string().trim().min(1).max(80),
    summary: z.string().trim().min(1).max(600),
    takeaway: z.string().trim().max(320).optional().default(''),
    taskIds: z.array(z.number().int().positive()).max(15)
  }).strict()).max(8),
  tomorrowFocus: z.array(shortText).max(6)
}).strict()

export function validDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) return null
  return value
}

function readJSON(text) {
  return JSON.parse(text.trim().replace(/^\x60{3}(?:json)?\s*/i, '').replace(/\s*\x60{3}$/, ''))
}

function countBy(items, key) {
  const map = new Map()
  for (const item of items) {
    const name = item[key] || '未分类'
    map.set(name, (map.get(name) ?? 0) + 1)
  }
  return [...map.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
}

export function dailySummarySnapshot(db, day) {
  const allCompleted = db.prepare(`SELECT id, title, summary, body, source, category, kind, priority, auto_priority AS autoPriority,
    received_at AS receivedAt, completed_at AS completedAt, completion_note AS completionNote
    FROM tasks WHERE status='completed' AND ${visibleTask}
    ORDER BY COALESCE(completed_at, received_at) ASC, id ASC`).all()

  const dayTasks = allCompleted.filter(task => localDay(task.completedAt ?? task.receivedAt) === day)
  const annotationsByTask = db.prepare('SELECT note FROM task_annotations WHERE task_id=? ORDER BY id DESC LIMIT 5')
  const nextTaskStmt = db.prepare(`SELECT id, title, status, planning FROM tasks WHERE follow_up_of=? AND ${visibleTask}`)

  const completed = dayTasks.map(task => {
    const notes = annotationsByTask.all(task.id).map(row => row.note)
    const nextTask = nextTaskStmt.get(task.id) ?? null
    return {
      id: task.id,
      title: task.title,
      summary: task.summary,
      category: task.category,
      kind: task.kind,
      source: task.source,
      completedAt: task.completedAt ?? task.receivedAt,
      completionNote: task.completionNote,
      bodyExcerpt: task.body ? task.body.slice(0, 800) : '',
      annotations: notes,
      nextTask
    }
  })

  const stats = {
    total: completed.length,
    categories: countBy(completed, 'category'),
    kinds: countBy(completed, 'kind')
  }

  const today = localDay()
  const pendingRows = db.prepare(`SELECT id, title, summary, category, kind, priority, auto_priority AS autoPriority,
    received_at AS receivedAt, planning FROM tasks WHERE status='pending' AND ${visibleTask}
    ORDER BY received_at DESC, id DESC LIMIT 40`).all()
  const upcoming = pendingRows
    .map(row => ({
      id: row.id,
      title: row.title,
      category: row.category,
      priority: effectivePriority(row.priority, row.autoPriority, row.title, row.summary),
      schedule: row.planning || suggestSchedule(row.title, row.summary, row.receivedAt)
    }))
    .filter(item => item.priority === '高' || (/^\d{4}-\d{2}-\d{2}$/.test(item.schedule) && item.schedule <= today))
    .slice(0, 8)

  const hash = createHash('sha256')
    .update(JSON.stringify({ day, completed: completed.map(({ bodyExcerpt, ...rest }) => ({ ...rest, bodyLen: bodyExcerpt.length })) }))
    .digest('hex')

  return { day, completed, upcoming, stats, hash }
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
  if (error instanceof z.ZodError || error instanceof SyntaxError) return 'analysis_invalid'
  return 'analysis_failed'
}

function parseDailyReport(text, taskMap) {
  const parsed = reportSchema.parse(readJSON(text))
  return {
    headline: parsed.headline,
    overview: parsed.overview,
    highlights: parsed.highlights.map(({ theme, summary, takeaway, taskIds }) => ({
      theme,
      summary,
      takeaway,
      tasks: [...new Set(taskIds)].map(id => taskMap.get(id)).filter(Boolean)
    })),
    tomorrowFocus: parsed.tomorrowFocus
  }
}

export function listDailySummaries(db, enabled) {
  const rows = db.prepare('SELECT day, state, error, completed_at AS completedAt, input_hash AS inputHash, report FROM daily_summaries ORDER BY day DESC LIMIT 90').all()
  const items = {}
  for (const row of rows) {
    const snapshot = dailySummarySnapshot(db, row.day)
    items[row.day] = {
      state: row.state,
      error: row.error ?? null,
      completedAt: row.completedAt ?? null,
      hasReport: Boolean(row.report),
      stale: Boolean(row.report) && snapshot.hash !== row.inputHash
    }
  }
  return { enabled, items }
}

export function dailySummaryStatus(db, day, enabled) {
  const snapshot = dailySummarySnapshot(db, day)
  const row = db.prepare('SELECT state, error, report, completed_at AS completedAt, input_hash AS inputHash FROM daily_summaries WHERE day=?').get(day)
  return {
    day,
    enabled,
    taskCount: snapshot.completed.length,
    stats: snapshot.stats,
    state: row?.state ?? 'idle',
    error: row?.error ?? null,
    result: row?.report ? {
      ...JSON.parse(row.report),
      completedAt: row.completedAt,
      stale: snapshot.hash !== row.inputHash
    } : null
  }
}

export function queueDailySummary(db, day) {
  db.prepare(
    "INSERT INTO daily_summaries(day,state,queued_at) VALUES (?,'queued',?) " +
    "ON CONFLICT(day) DO UPDATE SET state='queued',queued_at=excluded.queued_at,error=NULL " +
    "WHERE daily_summaries.state NOT IN ('queued','running')"
  ).run(day, Date.now())
}

export function startDailySummary(db, { client, interval = 2000 } = {}) {
  if (!client) return async () => {}
  const claim = db.prepare(
    "UPDATE daily_summaries SET state='running',started_at=? WHERE day=(" +
    "SELECT day FROM daily_summaries WHERE state='queued' OR (state='running' AND started_at<?) " +
    'ORDER BY queued_at,day LIMIT 1) RETURNING day,started_at AS attempt'
  )
  const renew = db.prepare("UPDATE daily_summaries SET started_at=? WHERE day=? AND state='running' AND started_at=?")
  const complete = db.prepare(
    "UPDATE daily_summaries SET state='succeeded',report=?,input_hash=?,completed_at=max(?,coalesce(completed_at,0)+1),error=NULL " +
    "WHERE day=? AND state='running' AND started_at=?"
  )
  const fail = db.prepare("UPDATE daily_summaries SET state='failed',error=? WHERE day=? AND state='running' AND started_at=?")
  const release = db.prepare("UPDATE daily_summaries SET state='queued',started_at=NULL WHERE day=? AND state='running' AND started_at=?")
  let active, controller, stopped = false

  async function tick() {
    const started = Date.now()
    const job = claim.get(started, started - leaseMs)
    if (!job) return
    const { day } = job
    let { attempt } = job
    const snapshot = dailySummarySnapshot(db, day)
    if (!snapshot.completed.length) {
      fail.run('no_completed_tasks', day, attempt)
      return
    }
    controller = new AbortController()
    try {
      const nextAttempt = Math.max(Date.now(), attempt + 1)
      if (!renew.run(nextAttempt, day, attempt).changes) throw Object.assign(new Error(), { code: 'cancelled' })
      attempt = nextAttempt
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(150_000)])
      const input = JSON.stringify({
        day: snapshot.day,
        stats: snapshot.stats,
        completed: snapshot.completed,
        upcoming: snapshot.upcoming
      })
      const result = await client.streamResponse({
        model: summaryModel,
        reasoningEffort: summaryEffort,
        instructions,
        input,
        signal
      })
      signal.throwIfAborted()
      const taskMap = new Map(snapshot.completed.map(item => [item.id, { id: item.id, title: item.title }]))
      const report = {
        ...parseDailyReport(result.text, taskMap),
        model: result.model ?? summaryModel,
        effort: result.effort ?? summaryEffort,
        stats: snapshot.stats
      }
      complete.run(JSON.stringify(report), snapshot.hash, Date.now(), day, attempt)
    } catch (error) {
      if (stopped) release.run(day, attempt)
      else fail.run(errorCode(error), day, attempt)
    } finally {
      controller = undefined
    }
  }

  function poll() {
    if (!active && !stopped) {
      active = tick().catch(() => console.error('AI Inbox daily summary queue could not advance')).finally(() => { active = undefined })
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
