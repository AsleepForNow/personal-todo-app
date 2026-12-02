import React, { useEffect, useRef, useState } from 'react'
import { ArrowLeft, CalendarDays, ChevronRight, Sparkles } from 'lucide-react'
import { api } from './api.js'
import { Button } from './components/ui/button.jsx'
import { localDay, planningTimeZone } from '../server/planning.mjs'

const errors = {
  analysis_authorization: 'ChatGPT 订阅授权需要更新。',
  analysis_limit: 'ChatGPT 订阅额度暂不可用，请稍后重试。',
  analysis_model: '当前订阅暂不支持所选模型。',
  analysis_length: '当日材料超过模型可处理的长度。',
  analysis_interrupted: '总结生成中断或超时，可以重新总结。',
  analysis_invalid: '模型返回的结果格式有误，可以重新总结。',
  analysis_failed: '总结暂时失败，可以重新总结。',
  no_completed_tasks: '这一天没有已完成的待办。'
}

const barColors = ['#0071e3', '#5856d6', '#34c759', '#ff9500', '#af52de', '#ff2d55']
const pending = state => state === 'queued' || state === 'running'
const dateTimeFormat = new Intl.DateTimeFormat('zh-Hans', { dateStyle: 'medium', timeStyle: 'short', timeZone: planningTimeZone })
const monthDayFormat = new Intl.DateTimeFormat('zh-Hans', { month: 'long', day: 'numeric', timeZone: planningTimeZone })
const weekdayFormat = new Intl.DateTimeFormat('zh-Hans', { weekday: 'short', timeZone: planningTimeZone })

export function formatDayHeading(day) {
  const today = localDay()
  const yesterday = localDay(Date.now() - 86400_000)
  const date = new Date(day + 'T12:00:00Z')
  const md = monthDayFormat.format(date)
  if (day === today) return `今天 · ${md}`
  if (day === yesterday) return `昨天 · ${md}`
  return `${md} ${weekdayFormat.format(date)}`
}

export function groupCompletedByDay(items) {
  const groups = []
  const map = new Map()
  for (const item of items) {
    const day = localDay(item.completedAt ?? item.receivedAt)
    let group = map.get(day)
    if (!group) {
      group = { day, items: [] }
      map.set(day, group)
      groups.push(group)
    }
    group.items.push(item)
  }
  return groups
}

export function useDailySummaryIndex(enabled, revision, onError) {
  const [index, setIndex] = useState({ enabled: false, items: {} })
  const [tick, setTick] = useState(0)

  useEffect(() => {
    if (!enabled) return
    const control = new AbortController()
    let timer
    async function load() {
      try {
        const next = await api('/daily-summaries', { signal: control.signal })
        if (control.signal.aborted) return
        setIndex(next)
        const anyPending = Object.values(next.items ?? {}).some(item => pending(item.state))
        if (anyPending) timer = setTimeout(load, 2500)
      } catch (error) {
        if (!control.signal.aborted) onError(error, () => {})
      }
    }
    void load()
    return () => { control.abort(); clearTimeout(timer) }
  }, [enabled, revision, tick, onError])

  return { index, refreshIndex: () => setTick(value => value + 1) }
}

function StatsBar({ stats }) {
  if (!stats?.total) return null
  const categories = stats.categories ?? []
  const kinds = stats.kinds ?? []
  return <section className="daily-stats" aria-label="当日精力分布">
    <div className="daily-stats-head">
      <strong>完成 {stats.total} 项</strong>
      <span>{kinds.map(item => `${item.name} ${item.count}`).join(' · ')}</span>
    </div>
    {categories.length > 0 && <>
      <div className="daily-stats-bar" aria-hidden="true">
        {categories.map((item, idx) => <span key={item.name}
          style={{ flex: item.count, background: barColors[idx % barColors.length] }} />)}
      </div>
      <div className="daily-stats-legend">
        {categories.map((item, idx) => <span key={item.name}>
          <i style={{ background: barColors[idx % barColors.length] }} />
          {item.name} {item.count}
        </span>)}
      </div>
    </>}
  </section>
}

export function DailySummaryView({ day, revision, onBack, onOpenTask, onError, onIndexChange }) {
  const [data, setData] = useState(null)
  const [failure, setFailure] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const activeDay = useRef(day)
  activeDay.current = day

  useEffect(() => {
    setData(null)
    setFailure('')
    setSubmitting(false)
  }, [day])

  useEffect(() => {
    if (!day || submitting) return
    const control = new AbortController()
    let timer
    async function load() {
      try {
        const next = await api('/daily-summaries/' + day, { signal: control.signal })
        if (control.signal.aborted || activeDay.current !== day) return
        setData(next)
        setFailure('')
        if (pending(next.state)) {
          timer = setTimeout(load, 2000)
        } else {
          onIndexChange?.()
        }
      } catch (error) {
        if (control.signal.aborted || activeDay.current !== day) return
        onError(error, setFailure)
      }
    }
    void load()
    return () => { control.abort(); clearTimeout(timer) }
  }, [day, revision, submitting, onError, onIndexChange])

  async function generate() {
    if (!data?.enabled || submitting || pending(data?.state)) return
    setSubmitting(true)
    setFailure('')
    try {
      const next = await api('/daily-summaries/' + day, { method: 'POST' })
      if (activeDay.current === day) {
        setData(next)
        onIndexChange?.()
      }
    } catch (error) {
      if (activeDay.current === day) onError(error, setFailure)
    } finally {
      if (activeDay.current === day) setSubmitting(false)
    }
  }

  const active = submitting || pending(data?.state)
  const result = data?.result
  const errorText = failure || errors[data?.error]
  const buttonLabel = active ? (data?.state === 'queued' ? '排队中…' : '总结中…') : result ? '重新总结' : '生成总结'

  return <section className="detail-panel detail-open" aria-label="每日总结" tabIndex={0}>
    <div className="detail-tools has-annotations">
      <Button className="mobile-back" variant="ghost" size="sm" onClick={onBack}><ArrowLeft size={17} />返回列表</Button>
      <span className="task-status detail-tools-status"><CalendarDays size={14} />每日总结</span>
      <div className="detail-tools-actions">
        <Button type="button" size="sm" variant={result ? 'outline' : 'primary'} className="analysis-button"
          data-active={active ? 'true' : undefined}
          disabled={!data?.enabled || !data?.taskCount || active} onClick={generate}>
          <Sparkles size={15} aria-hidden="true" />{buttonLabel}
        </Button>
      </div>
    </div>

    <article key={day} className="reading daily-summary-article">
      <div className="daily-summary-heading">
        <span className="daily-summary-eyebrow">每日复盘</span>
        <h2>{formatDayHeading(day)}</h2>
        {result && <p className="daily-summary-meta">GPT‑6.2 Sol · {dateTimeFormat.format(result.completedAt)}</p>}
      </div>

      {!data && !failure && <div className="detail-skeleton" aria-label="正在加载每日总结">
        <span style={{ width: '84%' }} />
        <span style={{ width: '68%' }} />
        <span style={{ width: '52%' }} />
      </div>}

      {data && <StatsBar stats={data.stats} />}

      {active && <div className="daily-summary-status-box">
        <p className="analysis-status" role="status">
          {data?.state === 'queued' ? '已排队，正在等待 ChatGPT 梳理这一天，可以离开页面。' : '正在用 ChatGPT 梳理这一天的推进与感悟，可以离开页面。'}
        </p>
      </div>}

      {errorText && <p className="error" role="alert">{errorText}</p>}
      {data?.enabled === false && <p className="muted">ChatGPT 订阅连接暂不可用，无法生成每日总结。</p>}

      {data && !result && !active && !errorText && data.enabled && <div className="daily-summary-empty">
        <p>将汇总这一天已完成的 {data.taskCount} 项待办、完成备注、阅读批注和后续衔接，提炼成一份结构化复盘。</p>
        <Button type="button" onClick={generate} disabled={!data.taskCount}>
          <Sparkles size={16} aria-hidden="true" />用 ChatGPT 总结这一天
        </Button>
      </div>}

      {result && <div className="daily-summary-body">
        {result.stale && <p className="notice">当日完成记录或备注有更新，可以点击右上角重新总结。</p>}

        <section className="daily-headline-card">
          <h3>{result.headline}</h3>
          <p>{result.overview}</p>
        </section>

        {result.highlights?.length > 0 && <section className="daily-section">
          <h4>核心推进与收获</h4>
          <div className="daily-highlights">
            {result.highlights.map((item, idx) => <div className="daily-highlight-card" key={idx}>
              <div className="daily-highlight-theme">{item.theme}</div>
              <p className="daily-highlight-summary">{item.summary}</p>
              {item.takeaway && <blockquote className="daily-highlight-takeaway">{item.takeaway}</blockquote>}
              {item.tasks?.length > 0 && <div className="daily-highlight-tasks">
                {item.tasks.map(task => <button key={task.id} type="button" className="daily-task-link" onClick={() => onOpenTask(task.id)}>
                  <span>{task.title}</span><ChevronRight size={13} aria-hidden="true" />
                </button>)}
              </div>}
            </div>)}
          </div>
        </section>}

        {result.tomorrowFocus?.length > 0 && <section className="daily-section">
          <h4>明日衔接建议</h4>
          <ol className="daily-tomorrow-list">
            {result.tomorrowFocus.map((step, idx) => <li key={idx}>{step}</li>)}
          </ol>
        </section>}
      </div>}
    </article>
  </section>
}
