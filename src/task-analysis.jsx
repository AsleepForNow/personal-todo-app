import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Check, Copy, MessageCircle, Sparkles } from 'lucide-react'
import { api } from './api.js'
import { Button } from './components/ui/button.jsx'

const errors = {
  analysis_authorization: 'ChatGPT 订阅授权需要更新。',
  analysis_limit: 'ChatGPT 订阅额度暂不可用。请稍后重试。',
  analysis_model: '当前订阅无法使用 GPT‑6.2 Sol · xhigh。',
  analysis_length: '待办材料超过当前模型可处理的长度。',
  analysis_interrupted: '分析中断或超时，可以重新分析。',
  analysis_invalid: 'ChatGPT 返回的结果格式有误，可以重新分析。',
  analysis_failed: '分析暂时失败，可以重新分析。'
}

const pending = data => data?.state === 'queued' || data?.state === 'running'
const dateFormat = new Intl.DateTimeFormat('zh-Hans', { dateStyle: 'medium', timeStyle: 'short' })
const analysisCache = new Map()
const analysisInflight = new Map()

function readCachedAnalysis(task, revision) {
  if (!task) return null
  const entry = analysisCache.get(task)
  if (!entry || entry.revision !== revision || Date.now() >= entry.expires) return null
  return entry.data
}

function writeCachedAnalysis(task, revision, data) {
  if (!task || !data) return
  analysisCache.delete(task)
  analysisCache.set(task, { revision, data, expires: Date.now() + 30_000 })
  if (analysisCache.size > 30) analysisCache.delete(analysisCache.keys().next().value)
}

export function prefetchTaskAnalysis(task, revision) {
  if (!task || readCachedAnalysis(task, revision)) return
  const key = `${task}:${revision}`
  if (analysisInflight.has(key)) return
  const promise = api('/tasks/' + task + '/analysis')
    .then(data => { writeCachedAnalysis(task, revision, data) })
    .catch(() => {})
    .finally(() => { if (analysisInflight.get(key) === promise) analysisInflight.delete(key) })
  analysisInflight.set(key, promise)
}

export function useTaskAnalysis(task, revision, onError) {
  const [data, setData] = useState(() => readCachedAnalysis(task, revision))
  const [loadFailure, setLoadFailure] = useState('')
  const [runFailure, setRunFailure] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [stateKey, setStateKey] = useState(`${task ?? ''}:${revision}`)
  const activeTask = useRef(task)
  useLayoutEffect(() => {
    activeTask.current = task
    return () => { activeTask.current = null }
  }, [task])
  const nextKey = `${task ?? ''}:${revision}`
  if (stateKey !== nextKey) {
    setStateKey(nextKey)
    setData(readCachedAnalysis(task, revision))
    setLoadFailure('')
    setRunFailure('')
    setSubmitting(false)
  }
  const path = task ? '/tasks/' + task + '/analysis' : ''
  useEffect(() => {
    if (!path || submitting) return
    const control = new AbortController()
    let timer, loading = false
    async function load() {
      if (loading) return
      loading = true
      try {
        const next = await api(path, { signal: control.signal })
        if (control.signal.aborted || activeTask.current !== task) return
        writeCachedAnalysis(task, revision, next)
        setData(next)
        setLoadFailure('')
        if (pending(next)) setRunFailure('')
        const watchingReport = next.result?.investigationId && !document.hidden
        timer = setTimeout(load, pending(next) || watchingReport ? 2000 : 15000)
      } catch (error) {
        if (control.signal.aborted || activeTask.current !== task) return
        onError(error, setLoadFailure)
        if (error.status !== 401 && error.status !== 404) timer = setTimeout(load, 10000)
      } finally {
        loading = false
      }
    }
    function refreshOnReturn() {
      if (document.hidden) return
      clearTimeout(timer)
      void load()
    }
    void load()
    document.addEventListener('visibilitychange', refreshOnReturn)
    return () => {
      control.abort()
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', refreshOnReturn)
    }
  }, [path, revision, submitting, onError, task])

  async function run() {
    if (!data?.enabled || submitting || pending(data)) return
    setRunFailure('')
    setSubmitting(true)
    try {
      const next = await api(path, { method: 'POST' })
      if (activeTask.current === task) {
        writeCachedAnalysis(task, revision, next)
        setData(next)
      }
    } catch (error) {
      if (activeTask.current === task) onError(error, setRunFailure)
    } finally {
      if (activeTask.current === task) setSubmitting(false)
    }
  }

  return { data, active: submitting || pending(data), failure: runFailure || loadFailure, run }
}

export function AnalysisButton({ analysis, className = '' }) {
  const { data, active, run } = analysis
  if (!data) return <span className={'analysis-button analysis-button-placeholder ' + className} aria-hidden="true" />
  const label = active ? (data?.state === 'queued' ? '分析排队中' : '分析中') : data?.result ? '重新分析' : 'ChatGPT 分析'
  return <Button type="button" size="sm" variant="outline" className={'analysis-button analysis-button-ready ' + className}
    data-active={active ? 'true' : undefined}
    disabled={!data?.enabled || active} onClick={run}>
    <Sparkles size={14} aria-hidden="true" />{label}
  </Button>
}

function AnalysisList({ title, items, ordered = false }) {
  if (!items.length) return null
  const List = ordered ? 'ol' : 'ul'
  return <section className="analysis-list">
    <h4>{title}</h4>
    <List>{items.map((item, index) => <li key={index}>{item}</li>)}</List>
  </section>
}

function InvestigationReference({ id }) {
  const [status, setStatus] = useState('')
  const prompt = `基于调查 ID ${id}，与我进行进一步的讨论。请先调用「AI Inbox 调查助手」插件的 read_investigation 工具，读取原报告、接续时间线和已同步的讨论，再与我讨论。`
  const phone = navigator.userAgentData?.mobile === true || /iPhone|iPod|Android.*Mobile/i.test(navigator.userAgent)

  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt)
      setStatus('已复制')
    } catch {
      setStatus('请手动复制提示词')
    }
  }

  return <div className="investigation-reference">
    <span>调查 ID</span>
    <code>{id}</code>
    {phone ? <Button asChild size="sm" variant="outline">
      <a href={'https://chatgpt.com/?' + new URLSearchParams({ prompt })}>
        <MessageCircle size={14} aria-hidden="true" />与GPT讨论
      </a>
    </Button> : <Button type="button" size="sm" variant="outline" onClick={copy}>
      {status === '已复制' ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
      {status === '已复制' ? '已复制' : '复制提示词'}
    </Button>}
    <span className="sr-only" role="status">{status}</span>
    {status === '请手动复制提示词' && <textarea className="investigation-prompt" rows={3}
      aria-label="手动复制提示词" readOnly value={prompt} onFocus={event => event.currentTarget.select()} />}
  </div>
}

function DiscussionUpdate({ discussion, reportCompletedAt }) {
  return <section className="investigation-update" aria-label="讨论同步">
    <div className="analysis-title">
      <h4>讨论同步</h4>
      <small role="status">{dateFormat.format(discussion.syncedAt)}</small>
    </div>
    {discussion.reportCompletedAt !== reportCompletedAt && <p className="analysis-coverage">这次讨论基于上一版模型分析。</p>}
    <p className="analysis-conclusion">{discussion.conclusion}</p>
    <AnalysisList title="下一步" items={discussion.nextSteps} ordered />
    <details className="analysis-materials">
      <summary>讨论要点</summary>
      <p className="analysis-conclusion">{discussion.summary}</p>
    </details>
  </section>
}

export function AnalysisResult({ analysis }) {
  const { data, active, failure } = analysis
  const result = data?.result
  const error = failure || errors[data?.error]
  if (!result && !active && !error && data?.enabled !== false) return null

  const evidence = result?.evidence.map(({ detail, sources }) => <div>
    <div>{detail}</div>
    <small className="analysis-sources">{sources.join('、')}</small>
  </div>)
  return <section className="analysis-result" id="task-analysis-result" aria-labelledby="task-analysis-title">
    <div className="analysis-title">
      <h3 id="task-analysis-title">调查结果</h3>
      {result && <small>GPT‑6.2 Sol · {result.effort} · {dateFormat.format(result.completedAt)}</small>}
    </div>
    {active && <p className="analysis-status" role="status">
      {data?.state === 'queued' ? '已排队，可以离开页面。' : '正在分析，可以离开页面。'}
    </p>}
    {error && <p className="error" role="alert">{error}</p>}
    {data?.enabled === false && <p className="muted">ChatGPT 订阅连接暂不可用。</p>}
    {result && <>
      {result.timeline && <p className="analysis-coverage">覆盖 {result.timeline.count} 步 · 聚焦第 {result.timeline.position} 步</p>}
      {result.investigationId && <InvestigationReference key={result.investigationId} id={result.investigationId} />}
      {result.stale && <p className="notice">时间线或材料已更新，可以重新分析。</p>}
      {result.discussion && <DiscussionUpdate discussion={result.discussion} reportCompletedAt={result.completedAt} />}
      <h4 className="analysis-conclusion-heading">{result.discussion ? '模型分析结论' : '结论'}</h4>
      <p className="analysis-conclusion">{result.conclusion}</p>
      <AnalysisList title="依据" items={evidence} />
      <AnalysisList title="待核实" items={result.questions} />
      <AnalysisList title="建议的下一步" items={result.nextSteps} ordered />
      {Boolean(result.read.length || result.unread.length) && <details className="analysis-materials">
        <summary>材料覆盖范围</summary>
        <AnalysisList title="已纳入的附件" items={result.read.map(item => item.label + (item.partial ? '（部分文本）' : ''))} />
        <AnalysisList title="未纳入的材料" items={result.unread.map(item => item.label + ' · ' + item.reason)} />
      </details>}
    </>}
  </section>
}
