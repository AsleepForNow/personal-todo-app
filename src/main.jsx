import ArchiveReading from './archive-reading.jsx'
import ReadingAnnotations from './reading-annotations.jsx'
import { AnalysisButton, AnalysisResult, prefetchTaskAnalysis, useTaskAnalysis } from './task-analysis.jsx'
import { DailySummaryView, formatDayHeading, groupCompletedByDay, useDailySummaryIndex } from './daily-summary.jsx'
import { JournalView } from './journal.jsx'
import React, { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  Archive, ArrowLeft, CalendarClock, Check, CheckCircle2, ChevronDown, CircleAlert, CircleCheck,
  ExternalLink, Eye, EyeOff, Feather, FileText, Flag, Inbox, Layers3, ListTodo, LockKeyhole, LogOut, Mail, Moon, MoreHorizontal, Paperclip, Pencil, Plus,
  RotateCcw, Search, SlidersHorizontal, Sparkles, Star, Sun, Trash2, X
} from 'lucide-react'
import { api, download } from './api.js'
import { Button } from './components/ui/button.jsx'
import { Modal } from './components/ui/dialog.jsx'
import { FilterSelect, SelectMenu } from './components/ui/filter-select.jsx'
import { localDay } from '../server/planning.mjs'
import './styles.css'

const DeadlinePicker = lazy(() => import('./components/ui/date-picker.jsx'))
const mobileLayout = '(max-width: 768px)'
const themeStorageKey = 'ai-inbox-theme'

function readSavedTheme() {
  try { return localStorage.getItem(themeStorageKey) === 'dark' ? 'dark' : 'light' } catch { return 'light' }
}
function applyTheme(next) {
  document.documentElement.dataset.theme = next
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', next === 'dark' ? '#1c1c1e' : '#ffffff')
  try { localStorage.setItem(themeStorageKey, next) } catch {}
}
applyTheme(readSavedTheme())

const tabs = [
  { id: 'pending', title: '收件箱', icon: Inbox },
  { id: 'completed', title: '已完成', icon: CheckCircle2 },
  { id: 'starred', title: '收藏', icon: Star },
  { id: 'archived', title: '归档', icon: Archive },
  { id: 'all', title: '全部待办', icon: Layers3 }
]
const statusNames = { pending: '待处理', completed: '已完成', archived: '已归档' }
const kinds = ['阅读', '执行', '思考', '学习', '收藏', '技术']
const planFilters = { 今天到期: 'today', 已逾期: 'overdue', 已排期: 'scheduled', 时点待确认: 'timed', 长期: 'long', 待安排: 'unplanned', 高优先级: 'important' }
const priorityChoices = [['auto', '自动判断'], ['高', '高'], ['普通', '普通'], ['低', '低']]
const timingChoices = [['auto', '自动判断'], ['date', '指定日期'], ['long', '长期'], ['unplanned', '待安排']]
const formatDate = (time) => new Intl.DateTimeFormat('zh-Hans', { month: 'long', day: 'numeric' }).format(time)
const formatRelativeDate = (time) => {
  const day = localDay(time)
  const today = localDay()
  if (day === today) return '今天'
  const yesterday = localDay(Date.now() - 86400_000)
  if (day === yesterday) return '昨天'
  return formatDate(time)
}
const formatTime = (time) => time ? new Intl.DateTimeFormat('zh-Hans', { dateStyle: 'medium', timeStyle: 'short' }).format(time) : '暂无'
const initialList = { items: [], counts: {}, sources: [], more: false }
const markdownComponents = {
  h1: ({ node, ...props }) => <h3 {...props} />,
  h2: ({ node, ...props }) => <h4 {...props} />,
  h3: ({ node, ...props }) => <h5 {...props} />,
  h4: ({ node, ...props }) => <h6 {...props} />,
  a: ({ node, ...props }) => <a {...props} target="_blank" rel="noopener noreferrer" />,
  img: ({ alt }) => alt ? <span>{alt}</span> : null
}

function extractSourceUrl(body) {
  if (!body) return ''
  const match = body.match(/https?:\/\/[^\s<>)"'\u3000-\u303F\uFF00-\uFFEF]+/)
  return match ? match[0].replace(/[.,;:!?。，；：！？]+$/, '') : ''
}

function formatSyncAge(sync) {
  const ts = sync?.lastSuccess || sync?.attemptedAt
  if (!ts) return ''
  const diffMin = Math.floor((Date.now() - ts) / 60000)
  if (diffMin < 2) return '刚刚'
  if (diffMin < 60) return `${diffMin}分钟前`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}小时前`
  return formatDate(ts)
}

function ShibeiLogo({ size = 22 }) {
  const maskId = useId()
  return <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
    <defs>
      <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="32" height="32">
        <rect width="32" height="32" fill="#fff" />
        <g stroke="#000" strokeWidth="1.35" strokeLinecap="round">
          <path d="M15.05 20.55 L12.2 5.7" />
          <path d="M16.95 20.55 L19.8 5.7" />
          <path d="M14.05 21.1 L8.2 7.8" />
          <path d="M17.95 21.1 L23.8 7.8" />
        </g>
      </mask>
    </defs>
    <path d="M16 25.5 L5.2 14.2 A11.5 11.5 0 0 1 26.8 14.2 Z" fill="currentColor" mask={`url(#${maskId})`} />
    <rect x="12" y="24" width="8" height="2.8" rx="1.4" fill="currentColor" />
  </svg>
}

const shibeiIconUrl = `${import.meta.env.BASE_URL}shibei-glass.png`

function Brand() {
  return <div className="brand"><div className="brand-icon" aria-hidden="true"><img src={shibeiIconUrl} alt="" /></div><strong>拾贝</strong></div>
}

function Login({ onLogin, firstError }) {
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState(firstError ?? '')
  const [busy, setBusy] = useState(false)
  const inputRef = useRef(null)
  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await api('/login', { method: 'POST', value: { password } })
      onLogin()
    } catch (failure) {
      setError(failure.message)
    } finally {
      setBusy(false)
    }
  }
  return <main className="login-screen">
    <section className="login-card">
      <Brand />
      <h1>登录拾贝</h1>
      <p>登录后查看、阅读和处理你的个人待办。</p>
      <form onSubmit={submit} className="grid gap-4">
        <div className="field">
          <label htmlFor="shibei-password">访问密码</label>
          <div className="login-password-row" data-has-value={password ? '1' : undefined}>
            <div className="login-password-shell">
              <input ref={inputRef} id="shibei-password" type={showPassword ? 'text' : 'password'} autoComplete="current-password" placeholder="请输入访问密码" required maxLength={256} value={password} onChange={(e) => setPassword(e.target.value)} />
              <button type="button" className="login-peek" aria-label={showPassword ? '隐藏密码' : '显示密码'} aria-pressed={showPassword}
                onClick={() => { setShowPassword((v) => !v); inputRef.current?.focus() }}>
                {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </div>
            <button type="button" className="pinch-clear" aria-label="清空密码"
              onClick={() => { setPassword(''); setShowPassword(false); inputRef.current?.focus() }}>
              <X size={16} />
            </button>
          </div>
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        <Button className="login-submit" disabled={busy}><LockKeyhole size={16} />{busy ? '正在登录' : '登录'}</Button>
      </form>
    </section>
  </main>
}

function SyncLabel({ sync, prefix = '' }) {
  const waiting = sync?.requested > sync?.handled
  const stale = sync?.attemptedAt && Date.now() - sync.attemptedAt > 20 * 60000
  const phase = sync?.phase
  const error = phase === 'error'
  let label = '等待连接'
  if (error) label = '同步失败'
  else if (stale) label = '长时间无同步'
  else if (phase === 'running') label = '正在同步'
  else if (phase === 'working') label = '补同步中'
  else if (waiting) label = '同步已排队'
  else if (phase === 'success') label = '同步正常'
  const active = !error && !stale && (phase === 'running' || phase === 'working' || waiting)
  return <span className={'sync-label ' + ((error || stale) ? 'sync-issue' : active ? 'sync-busy' : phase === 'success' ? 'sync-ok' : '')}><i />{prefix}{label}</span>
}

function SyncModal({ open, close, sync, request, busy }) {
  const errorText = {
    gmail_request: 'Google 未能返回 Gmail 数据。请检查 Apps Script 授权和执行记录。',
    server_request: '推送未成功。请检查服务器连通性、HTTPS 和同步密钥。',
    invalid_message: '有一封邮件未通过接收校验。请查看 Apps Script 执行记录中的状态码。',
    sync_failed: '本轮同步异常。Apps Script 会在下次运行时从上一个已保存的进度重试。'
  }
  return <Modal open={open} onClose={close} title="Gmail 同步" description="Google Apps Script 每 5 分钟检查一次邮箱。">
    <dl className="sync-details">
      <div><dt>当前状态</dt><dd><SyncLabel sync={sync} /></dd></div>
      <div><dt>最近尝试</dt><dd>{formatTime(sync?.attemptedAt)}</dd></div>
      <div><dt>最近成功</dt><dd>{formatTime(sync?.lastSuccess)}</dd></div>
      {sync?.requested > sync?.handled && <div><dt>手动同步请求</dt><dd>{formatTime(sync?.requestedAt)}</dd></div>}
    </dl>
    {sync?.error && <p className="error my-3" role="alert">{errorText[sync.error] ?? '同步失败，请查看 Apps Script 执行记录。'}</p>}
    <p className="my-4 text-sm leading-relaxed text-slate-600">网页提交的请求由下一次脚本触发处理。需要立即检查时，在 Apps Script 编辑器运行 <code>syncNow</code>。</p>
    <Button onClick={request} disabled={busy || sync?.requested > sync?.handled}><RotateCcw size={16} />{sync?.requested > sync?.handled ? '已排队' : '请求同步'}</Button>
  </Modal>
}

function EditorSelect({ label, items, value, onChange }) {
  return <div className="field">
    <span>{label}</span>
    <SelectMenu field label={label} items={items} value={value} onChange={onChange} />
  </div>
}

function Toast({ message, onClose }) {
  const [shown, setShown] = useState(message)
  const leaving = !message && Boolean(shown)
  useEffect(() => {
    if (message) { setShown(message); return }
    if (!shown) return
    const timer = setTimeout(() => setShown(''), 170)
    return () => clearTimeout(timer)
  }, [message, shown])
  if (!shown) return null
  return <div className="toast" data-leaving={leaving ? '' : undefined} role="status">
    <span>{shown}</span>
    <button aria-label="关闭通知" onClick={onClose}><X size={15} /></button>
  </div>
}

function TaskEditor({ open, editor, onClose, save }) {
  const item = editor ?? {}
  const edit = Boolean(item.id)
  const [values, setValues] = useState(() => ({
    title: item.title ?? '', body: item.body ?? '',
    source: item.source ?? '手动添加',
    kind: item.kind ?? '执行', priority: item.priority ?? '普通',
    planning: item.planning ?? '', autoPriority: item.autoPriority === undefined || Boolean(item.autoPriority)
  }))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const assign = (key, value) => setValues((old) => ({ ...old, [key]: value }))
  const bind = (key) => ({ value: values[key], onChange: (e) => assign(key, e.target.value) })
  const [timing, setTiming] = useState(() => /^\d{4}-/.test(values.planning) ? 'date' : values.planning)
  const automaticPriority = values.autoPriority && values.priority === '普通'
  function chooseTiming(value) {
    setTiming(value === 'auto' ? '' : value)
    assign('planning', value === 'date' ? localDay() : value === 'auto' ? '' : value)
  }
  async function submit(event) {
    event.preventDefault()
    const clean = { ...values, source: values.source.trim() }
    if (!clean.source) {
      setError('请填写来源。')
      return
    }
    const baseline = { ...item, autoPriority: Boolean(item.autoPriority) }
    const payload = edit ? Object.fromEntries(Object.entries(clean).filter(([field, value]) => value !== baseline[field])) : clean
    setBusy(true)
    setError('')
    try { await save(item.id, payload) } catch (failure) { setError(failure.message) } finally { setBusy(false) }
  }
  return <Modal open={open} onClose={onClose} title={edit ? '编辑待办' : '新建待办'} taskDialog
    description="重要程度和完成时限默认自动判断。">
    <form onSubmit={submit} className="task-editor">
      <div className="task-editor-fields">
        <label className="field">标题<input className="task-editor-title" required maxLength={300} placeholder="例如：整理周会纪要" {...bind('title')} /></label>
        <label className="field">正文<textarea rows="3" maxLength={240000} placeholder="添加相关背景、链接或下一步（可选）" {...bind('body')} /></label>
        <div className="task-editor-options">
          <EditorSelect label="类型" items={kinds.map((value) => [value, value])} value={values.kind} onChange={(value) => assign('kind', value)} />
          <EditorSelect label="重要程度" items={priorityChoices} value={automaticPriority ? 'auto' : values.priority}
            onChange={(value) => setValues((old) => ({ ...old, priority: value === 'auto' ? '普通' : value, autoPriority: value === 'auto' }))} />
          <EditorSelect label="完成时限" items={timingChoices} value={timing || 'auto'} onChange={chooseTiming} />
          {timing === 'date' && <Suspense fallback={<div className="field task-editor-extra">截止日期<span className="field-trigger" role="status">正在加载日历</span></div>}>
            <DeadlinePicker value={values.planning} onChange={(value) => assign('planning', value)} />
          </Suspense>}
        </div>
        <details className="task-editor-source">
          <summary><span>来源</span><span>{values.source || '填写来源'}</span><ChevronDown size={15} aria-hidden /></summary>
          <input aria-label="修改来源" maxLength={80} {...bind('source')} />
        </details>
        {error && <p className="error" role="alert">{error}</p>}
      </div>
      <footer className="task-editor-footer"><Button type="button" variant="outline" onClick={onClose}>取消</Button><Button disabled={busy}>{busy ? '正在保存' : edit ? '保存修改' : '创建待办'}</Button></footer>
    </form>
  </Modal>
}

const statusNoteActions = {
  completed: {
    title: '标记完成', description: '可以写下完成后的感悟，也可以直接完成。',
    field: 'completionNote', label: '完成备注', placeholder: '记录收获、感悟或下次要做的调整',
    skip: '直接完成', save: '保存备注并完成', icon: Check
  },
  archived: {
    title: '归档待办', description: '可以写下归档原因或以后要查看的内容。',
    field: 'archiveNote', label: '归档备注', placeholder: '例如：暂时搁置，下个月再看',
    skip: '直接归档', save: '保存备注并归档', icon: Archive
  }
}

function StatusNoteDialog({ open, item, action, mobileCompletion, onClose, onConfirm, busy, error }) {
  const [note, setNote] = useState(item[action.field] ?? '')
  const [followUp, setFollowUp] = useState(false)
  const [nextTitle, setNextTitle] = useState('')
  const [planning, setPlanning] = useState('')
  const [copyNoteToBody, setCopyNoteToBody] = useState(true)
  const Icon = action.icon
  const canFollowUp = action.field === 'completionNote' && !item.nextTask
  const completionNote = note.trim()
  const title = nextTitle.trim()
  const canSubmit = followUp && !mobileCompletion ? Boolean(title) : Boolean(completionNote)
  const description = mobileCompletion && canFollowUp
    ? '可以写下完成备注，有下一步时直接用备注创建待办。'
    : action.description
  function submit(event) {
    event.preventDefault()
    if (!canSubmit || busy) return
    const next = followUp ? (mobileCompletion ? { planning } : { title, planning, copyNoteToBody }) : undefined
    onConfirm(completionNote || undefined, next)
  }
  return <Modal open={open} onClose={onClose} title={action.title} description={description}>
    <form onSubmit={submit} className="grid gap-4">
      <label className="field">{action.label} <textarea rows={4} maxLength={action.field === 'completionNote' ? 240000 : 4000} placeholder={action.placeholder} value={note} onChange={(event) => setNote(event.target.value)} /></label>
      {canFollowUp && <label className="follow-up-toggle">
        <input type="checkbox" checked={followUp} onChange={(event) => setFollowUp(event.target.checked)} />
        {mobileCompletion ? '把备注作为下一步待办' : '创建下一步待办'}
      </label>}
      {canFollowUp && <div className="follow-up-collapse" data-open={followUp ? '' : undefined} aria-hidden={!followUp}>
        <div>
          <div className="follow-up-fields">
            {!mobileCompletion && <label className="field">下一步标题 <input required={followUp} disabled={!followUp} maxLength={300} placeholder="接下来要做什么？" value={nextTitle} onChange={(event) => setNextTitle(event.target.value)} /></label>}
            {!mobileCompletion && <label className="follow-up-subtoggle">
              <input type="checkbox" disabled={!followUp} checked={copyNoteToBody} onChange={(event) => setCopyNoteToBody(event.target.checked)} />
              将完成备注带入下一步正文
            </label>}
            <label className="field">安排日期（可选） <input type="date" disabled={!followUp} value={planning} onChange={(event) => setPlanning(event.target.value)} /></label>
          </div>
        </div>
      </div>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        {!followUp && <Button type="button" variant="outline" disabled={busy} onClick={() => onConfirm()}>{action.skip}</Button>}
        <Button type="submit" disabled={busy || !canSubmit}><Icon size={16} />{followUp ? '完成并创建下一步' : action.save}</Button>
      </div>
    </form>
  </Modal>
}

function SourcePill({ name, fromGmail }) {
  const tone = { ChatGPT: 'green', Claude: 'peach', Gemini: 'blue' }[name] ?? 'gray'
  return <span className={'source-pill ' + tone} title={fromGmail ? '通过 Gmail 导入' : undefined}>
    {fromGmail ? <Mail size={12} /> : <Sparkles size={12} />}{name}
  </span>
}

function PlanBadges({ item, compact = false }) {
  const today = localDay()
  const dated = /^\d{4}-\d{2}-\d{2}$/.test(item.schedule)
  const timing = !dated ? item.schedule : item.status !== 'pending' ? 'scheduled' : item.schedule < today ? 'overdue' : item.schedule === today ? 'today' : 'scheduled'
  const label = { today: '今天到期', overdue: '已逾期', scheduled: '截止 ' + item.schedule.slice(5), timed: '时点待确认', long: '长期', unplanned: '待安排' }[timing]
  const priority = item.effectivePriority
  const showPriority = !compact || priority !== '普通'
  const showSchedule = !compact || timing !== 'unplanned'
  if (!showPriority && !showSchedule) return null
  return <span className="plan-badges">
    {showPriority && <span className="plan-badge importance-badge" data-level={priority}><Flag size={12} aria-hidden />{priority === '普通' ? '普通' : priority + '优先级'}</span>}
    {showSchedule && <span className="plan-badge schedule-badge" data-timing={timing} title={dated ? item.schedule : undefined}><CalendarClock size={12} aria-hidden />{label}</span>}
  </span>
}

function TaskRow({ item, selected, onSelect, onPrefetch, index = 0 }) {
  const showSource = item.source && item.source !== '手动添加'
  return <button type="button" className={'task-row' + (selected ? ' selected' : '')} style={{ '--i': Math.min(index, 8) }}
    onClick={onSelect} onPointerDown={onPrefetch} onPointerEnter={onPrefetch} aria-pressed={selected}>
    <span className="row-head">
      <strong>{item.title}</strong>
      <time dateTime={new Date(item.receivedAt).toISOString()}>{formatRelativeDate(item.receivedAt)}</time>
    </span>
    <span className="row-meta row-bottom">
      <span className="row-taxonomy">
        <span className={'row-dot ' + (item.sourceFromGmail ? 'gmail' : 'manual')} aria-hidden="true" />
        {showSource && <><span className="row-source">{item.source}</span><span className="row-sep" aria-hidden="true">·</span></>}
        <span>{item.kind}</span>
      </span>
      <span className="row-planning"><PlanBadges item={item} compact />{Boolean(item.starred) && <Star size={13} className="text-amber-500" fill="currentColor" aria-label="已收藏" />}</span>
    </span>
  </button>
}

function useScrollEnd(panel) {
  const end = useRef(null)
  useEffect(() => {
    const root = panel.current
    const observer = new IntersectionObserver(([entry]) => {
      root.toggleAttribute('data-more-below', !entry.isIntersecting)
    }, { root })
    observer.observe(end.current)
    return () => observer.disconnect()
  }, [panel])
  return end
}

function TaskTimeline({ taskId, steps, onSelect, onPreview }) {
  const [expanded, setExpanded] = useState(false)
  if (!steps || steps.length < 2) return null
  const current = steps.findIndex(step => step.id === taskId)
  const long = steps.length > 7
  const start = long && !expanded ? Math.max(0, Math.min(current - 2, steps.length - 5)) : 0
  const visible = long && !expanded ? steps.slice(start, start + 5) : steps

  return <section className="task-timeline" aria-labelledby="task-timeline-title">
    <div className="task-timeline-heading">
      <h3 id="task-timeline-title">接续时间线</h3>
      <span>第 {current + 1} 步 · 共 {steps.length} 步</span>
    </div>
    <ol className="task-timeline-steps" start={start + 1}>
      {visible.map(step => {
        const active = step.id === taskId
        const completed = step.status === 'completed'
        const completedAt = completed || step.status === 'archived' ? step.completedAt : null
        const note = step.status === 'archived' ? step.archiveNote || step.completionNote : step.completionNote
        return <li key={step.id} data-status={step.status} className={active ? 'timeline-current' : undefined}>
          <button type="button" aria-current={active ? 'step' : undefined} onClick={event => onSelect(step.id, event.currentTarget)}
            onPointerEnter={() => { if (!active) onPreview(step.id) }} onFocus={() => { if (!active) onPreview(step.id) }}>
            <span className="timeline-step-heading">
              <strong>{step.title}</strong>
              <span className="timeline-step-status">{statusNames[step.status]}{active && ' · 正在查看'}</span>
            </span>
            <time dateTime={new Date(completedAt ?? step.receivedAt).toISOString()}>
              {formatDate(completedAt ?? step.receivedAt)}{completedAt ? ' 完成' : ' 记录'}
            </time>
            {note && <span className="timeline-step-note">{note}</span>}
          </button>
        </li>
      })}
    </ol>
    {long && <Button type="button" variant="ghost" size="sm" className="timeline-expand" aria-expanded={expanded}
      onClick={() => setExpanded(value => !value)}>{expanded ? '收起时间线' : '查看全部 ' + steps.length + ' 步'}</Button>}
  </section>
}

function MoreActionsMenu({ item, busy, change, askArchive, askDelete }) {
  const [open, setOpen] = useState(false)
  const wrap = useRef(null)
  useEffect(() => {
    if (!open) return
    const onDown = (event) => { if (wrap.current && !wrap.current.contains(event.target)) setOpen(false) }
    const onKey = (event) => { if (event.key === 'Escape') { event.stopPropagation(); setOpen(false) } }
    document.addEventListener('pointerdown', onDown)
    window.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('pointerdown', onDown); window.removeEventListener('keydown', onKey) }
  }, [open])
  return <div className="more-menu-wrap" ref={wrap}>
    <Button variant="ghost" size="icon" className="detail-icon-btn" title="更多操作" aria-label="更多操作"
      aria-haspopup="menu" aria-expanded={open} disabled={busy} onClick={() => setOpen((v) => !v)}>
      <MoreHorizontal size={17} />
    </Button>
    {open && <div className="more-menu" role="menu">
      {item.status !== 'pending' && <button type="button" role="menuitem" className="more-menu-item" onClick={() => { setOpen(false); change({ status: 'pending' }) }}>
        <RotateCcw size={15} />移回收件箱
      </button>}
      {item.status !== 'archived' && <button type="button" role="menuitem" className="more-menu-item mobile-only-menu-item" onClick={() => { setOpen(false); askArchive() }}>
        <Archive size={15} />归档待办
      </button>}
      <button type="button" role="menuitem" className="more-menu-item more-menu-danger" onClick={() => { setOpen(false); askDelete() }}>
        <Trash2 size={15} />删除待办
      </button>
    </div>}
  </div>
}

function Detail({ item, preview, loading, failure, selected, onBack, change, openEditor, askDelete, askArchive, askComplete, openRelated, previewRelated, timelineAnchor, fetchAttachment, onReadingUpdate, onAnnotationError, analysisRevision, busy }) {
  const panel = useRef(null)
  const readingBody = useRef(null)
  const analysis = useTaskAnalysis(item?.id, analysisRevision, onAnnotationError)
  const readingHtml = useMemo(() => ({ __html: item?.html }), [item?.html])
  const end = useScrollEnd(panel)
  const [showLoading, setShowLoading] = useState(false)

  useEffect(() => {
    if (!loading) { setShowLoading(false); return }
    const timer = setTimeout(() => setShowLoading(true), 140)
    return () => clearTimeout(timer)
  }, [loading])

  useLayoutEffect(() => {
    const readingPanel = panel.current
    if (!timelineAnchor || timelineAnchor.id !== selected) {
      readingPanel.scrollTop = 0
      return
    }
    const step = readingPanel.querySelector('.task-timeline [aria-current="step"]')
    if (!step) return
    const offset = step.getBoundingClientRect().top - readingPanel.getBoundingClientRect().top
    readingPanel.scrollTop += offset - timelineAnchor.offset
    if (timelineAnchor.focused && document.activeElement !== step) step.focus({ preventScroll: true })
  }, [selected, timelineAnchor])

  const analysisLabel = analysis.active
    ? (analysis.data?.state === 'queued' ? '分析排队中' : '分析中')
    : analysis.data?.result ? '重新分析' : 'ChatGPT 分析'

  return <section className={'detail-panel' + (selected ? ' detail-open' : '')} aria-label="阅读详情" tabIndex={0} ref={panel}>
    {selected && <div className={'detail-tools' + (item && !loading && !failure ? ' has-annotations' : '')}>
      <Button className="mobile-back detail-icon-btn" variant="ghost" size="sm" onClick={onBack}><ArrowLeft size={17} /><span>返回</span></Button>
      {item && !loading && !failure && <>
        <span className="task-status detail-tools-status" data-status={item.status}><i />{statusNames[item.status]}</span>
        <div className="detail-tools-actions">
          <ReadingAnnotations key={item.id} task={item.id} body={readingBody}
            bodyVersion={item.format === 'html' && item.html ? item.html : item.body} panel={panel} onError={onAnnotationError} onUpdate={onReadingUpdate} />
          <AnalysisButton analysis={analysis} className="desktop-toolbar-analysis" />
          <span className="detail-tools-divider" aria-hidden="true" />
          <Button variant="ghost" size="icon" className="star-button detail-icon-btn" title={item.starred ? '取消收藏' : '收藏'} aria-label={item.starred ? '取消收藏' : '收藏'} aria-pressed={Boolean(item.starred)} disabled={busy} onClick={() => change({ starred: !item.starred })}><Star size={17} fill={item.starred ? 'currentColor' : 'none'} /></Button>
          <Button variant="ghost" size="icon" className="detail-icon-btn" title="编辑" aria-label="编辑" disabled={busy} onClick={openEditor}><Pencil size={16} /></Button>
          {item.status !== 'archived' && <Button variant="ghost" size="icon" className="desktop-quick-action detail-icon-btn" title="归档" aria-label="归档" disabled={busy} onClick={askArchive}><Archive size={16} /></Button>}
          <MoreActionsMenu item={item} busy={busy} change={change} askArchive={askArchive} askDelete={askDelete} />
          {item.status === 'pending' && <Button size="sm" className="desktop-quick-complete" disabled={busy} onClick={askComplete}><Check size={15} />完成</Button>}
          {item.status !== 'pending' && <Button variant="outline" size="sm" className="desktop-quick-reopen" disabled={busy} onClick={() => change({ status: 'pending' })}><RotateCcw size={14} />移回收件箱</Button>}
        </div>
      </>}
    </div>}
    {loading && preview && <article className="reading reading-preview">
      <div className="task-title-row"><h2>{preview.title}</h2></div>
      <div className="reading-meta-bar">
        <SourcePill name={preview.source} fromGmail={preview.sourceFromGmail} />
        <span className="meta-tag">{preview.kind}</span>
        <PlanBadges item={preview} />
        <span className="meta-dot" aria-hidden="true">·</span>
        <time className="meta-time">{formatTime(preview.receivedAt)}</time>
      </div>
      {preview.summary && <section className="summary"><strong>摘要</strong><p>{preview.summary}</p></section>}
      <div className="detail-skeleton" aria-label="正在加载正文">
        <span style={{ width: '92%' }} />
        <span style={{ width: '78%' }} />
        <span style={{ width: '60%' }} />
      </div>
    </article>}
    {showLoading && !preview && <div className="placeholder"><FileText size={26} /><p>正在读取待办</p></div>}
    {failure && !loading && <div className="placeholder"><CircleAlert size={26} /><p>{failure}</p></div>}
    {!selected && <div className="placeholder detail-placeholder"><div className="empty-icon"><FileText size={28} strokeWidth={1.6} /></div><strong>选择一条待办</strong><p>详情、正文和附件会在这里显示。</p></div>}
    {item && !loading && !failure && <article key={timelineAnchor ? 'timeline-swap' : item.id} className={timelineAnchor ? 'reading reading-swap' : 'reading'}>
      <div className="task-title-row">
        <h2>{item.title}</h2>
      </div>
      <div className="reading-meta-bar">
        <SourcePill name={item.source} fromGmail={item.sourceFromGmail} />
        <span className="meta-tag">{item.kind}</span>
        <PlanBadges item={item} />
        <span className="meta-dot" aria-hidden="true">·</span>
        <time className="meta-time">{formatTime(item.receivedAt)}</time>
        {item.originalSubject && item.originalSubject !== item.title && <>
          <span className="meta-dot" aria-hidden="true">·</span>
          <details className="meta-original-subject">
            <summary>邮件原题</summary>
            <div className="meta-original-subject-pop">{item.originalSubject}</div>
          </details>
        </>}
      </div>
      <TaskTimeline key={item.timeline?.[0]?.id ?? item.id} taskId={item.id} steps={item.timeline}
        onSelect={openRelated} onPreview={previewRelated} />
      <TaskReading key={item.id} item={item} readingBody={readingBody} readingHtml={readingHtml}
        onReadingUpdate={onReadingUpdate} fetchAttachment={fetchAttachment} busy={busy} />
      <AnalysisResult analysis={analysis} />
    </article>}
    {item && !loading && !failure && <div className="mobile-detail-bar">
      <Button type="button" variant="outline" className="mobile-bar-analysis"
        disabled={!analysis.data?.enabled || analysis.active} onClick={analysis.run}>
        <Sparkles size={16} aria-hidden="true" />{analysisLabel}
      </Button>
      {item.status === 'pending'
        ? <Button type="button" className="mobile-bar-complete" disabled={busy} onClick={askComplete}><Check size={17} />标记完成</Button>
        : <Button type="button" variant="outline" className="mobile-bar-complete" disabled={busy} onClick={() => change({ status: 'pending' })}><RotateCcw size={16} />移回收件箱</Button>}
    </div>}
    <span ref={end} className="scroll-end" aria-hidden="true" />
  </section>
}

function TaskReading({ item, readingBody, readingHtml, onReadingUpdate, fetchAttachment, busy }) {
  const sourceUrl = useMemo(() => extractSourceUrl(item.body), [item.body])
  return <>
    {sourceUrl && <div className="source-link-card">
      <div className="source-link-info">
        <span className="source-link-label">来源链接</span>
        <a className="source-link-url" href={sourceUrl} target="_blank" rel="noopener noreferrer">{sourceUrl}</a>
      </div>
      <a className="source-link-open" href={sourceUrl} target="_blank" rel="noopener noreferrer">打开原页<ExternalLink size={13} aria-hidden="true" /></a>
    </div>}
    {item.summary && <section className="summary"><strong>摘要</strong><p>{item.summary}</p></section>}
    {Boolean(item.truncated) && <p className="notice">正文超出同步长度，已保留开头部分。</p>}
    {item.format === 'html' && item.html ? <div className="prose" ref={readingBody} dangerouslySetInnerHTML={readingHtml} /> : item.body ? <div className="prose" ref={readingBody}><Markdown remarkPlugins={[remarkGfm]} components={markdownComponents}>{item.body}</Markdown></div> : <p className="muted">没有正文</p>}
    <ArchiveReading key={item.id} task={item.id} onUpdate={onReadingUpdate} />
    {(item.attachments.length > 0 || item.skippedAttachments > 0) && <section className="attachments">
        <h3>附件</h3>
        {item.attachments.map((file) => <button key={file.id} type="button" disabled={busy} onClick={() => fetchAttachment(item.id, file)}><Paperclip size={17} /><span>{file.name}</span><small>{file.size < 1024 ? file.size + ' B' : Math.ceil(file.size / 1024) + ' KB'}</small></button>)}
        {item.skippedAttachments > 0 && <p className="notice">{item.skippedAttachments} 个附件超出同步限制，请在 Gmail 中查看。</p>}
    </section>}
    {item.sender && <p className="received sender"><Mail size={15} />{item.sender}</p>}
    {item.gmailThreadId && <a className="original-mail" href={'https://mail.google.com/mail/#all/' + item.gmailThreadId} target="_blank" rel="noopener noreferrer"><Mail size={15} />在 Gmail 打开会话</a>}
    {item.relatedMail?.length > 0 && <details className="related-mail">
        <summary>相关邮件（{item.relatedMail.length}）</summary>
        <ul>{item.relatedMail.map((mail) => <li key={mail.gmailId}>
          <a className="original-mail" href={'https://mail.google.com/mail/#all/' + mail.gmailThreadId} target="_blank" rel="noopener noreferrer"><Mail size={15} />{mail.title || '在 Gmail 打开邮件'} · {formatTime(mail.receivedAt)}</a>
        </li>)}</ul>
    </details>}
    {item.completionNote && <section className="summary task-note"><strong>完成备注</strong><div className="prose task-note-body"><Markdown remarkPlugins={[remarkGfm]} components={markdownComponents}>{item.completionNote}</Markdown></div></section>}
    {item.archiveNote && <section className="summary task-note"><strong>归档备注</strong><p>{item.archiveNote}</p></section>}
  </>
}

function Workspace({ expire, logout }) {
  const [view, setView] = useState('pending')
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState('')
  const [source, setSource] = useState('')
  const [plan, setPlan] = useState('')
  const [offset, setOffset] = useState(0)
  const [list, setList] = useState(initialList)
  const [listLoading, setListLoading] = useState(true)
  const [listError, setListError] = useState('')
  const [selected, setSelected] = useState(null)
  const [summaryDay, setSummaryDay] = useState(null)
  const [detail, setDetail] = useState(null)
  const [detailError, setDetailError] = useState('')
  const [sync, setSync] = useState(null)
  const [syncOpen, setSyncOpen] = useState(false)
  const [editor, setEditor] = useState(null)
  const [editorOpen, setEditorOpen] = useState(false)
  const [editorKey, setEditorKey] = useState(0)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [statusNote, setStatusNote] = useState(null)
  const [statusNoteOpen, setStatusNoteOpen] = useState(false)
  const [statusNoteError, setStatusNoteError] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [revision, setRevision] = useState(0)
  const [timelineAnchor, setTimelineAnchor] = useState(null)
  const detailCache = useRef(new Map())
  const timelineRequest = useRef(null)
  const refreshReading = useCallback(() => {
    detailCache.current.clear()
    setRevision(value => value + 1)
  }, [])
  const requestDetail = useCallback(id => {
    const cache = detailCache.current
    const cached = cache.get(id)
    if (cached && (!cached.item || Date.now() < cached.expires)) {
      cache.delete(id)
      cache.set(id, cached)
      return cached
    }
    const entry = { item: null, expires: 0 }
    entry.promise = api('/tasks/' + id).then(item => {
      entry.item = item
      entry.expires = Date.now() + 30_000
      if (cache.get(id) === entry) {
        for (const [key, candidate] of cache) {
          if (cache.size <= 20) break
          if (key !== id && candidate.item) cache.delete(key)
        }
      }
      return item
    }).catch(error => {
      if (cache.get(id) === entry) cache.delete(id)
      throw error
    })
    cache.set(id, entry)
    return entry
  }, [])
  const previewRelated = useCallback(id => {
    requestDetail(id).promise.catch(() => {})
  }, [requestDetail])
  const [mobileDetail, setMobileDetail] = useState(false)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [theme, setTheme] = useState(readSavedTheme)
  const toggleTheme = useCallback(() => {
    setTheme((current) => {
      const next = current === 'dark' ? 'light' : 'dark'
      applyTheme(next)
      return next
    })
  }, [])
  const search = useRef(null)
  const navRef = useRef(null)
  const [navPill, setNavPill] = useState(null)
  const navPillReady = useRef(false)
  const listPanel = useRef(null)
  const listEnd = useScrollEnd(listPanel)
  const detailChange = useRef(null)
  const previousSync = useRef(null)

  useLayoutEffect(() => {
    const nav = navRef.current
    if (!nav) return
    const measure = () => {
      const active = nav.querySelector('button.active')
      if (!active) return
      const next = { x: active.offsetLeft, y: active.offsetTop, w: active.offsetWidth, h: active.offsetHeight, animate: navPillReady.current }
      navPillReady.current = true
      setNavPill(next)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(nav)
    return () => observer.disconnect()
  }, [view])
  const loadError = useCallback((error, show) => {
    if (error.status === 401) expire()
    else if (error.name !== 'AbortError') show(error.message)
  }, [expire])

  useLayoutEffect(() => {
    if (listPanel.current) listPanel.current.scrollTop = 0
  }, [view, query, kind, source, plan, offset])

  useEffect(() => {
    if (view === 'journal') return
    const control = new AbortController()
    setListLoading(true)
    setListError('')
    const timer = setTimeout(() => {
      const parameters = new URLSearchParams({ view, q: query, kind, source, plan: planFilters[plan] ?? '', offset })
      api('/tasks?' + parameters, { signal: control.signal }).then(setList)
        .catch((error) => loadError(error, setListError))
        .finally(() => { if (!control.signal.aborted) setListLoading(false) })
    }, 180)
    return () => { clearTimeout(timer); control.abort() }
  }, [view, query, kind, source, plan, offset, revision, loadError])

  useEffect(() => {
    if (!selected) return
    let active = true
    const entry = requestDetail(selected)
    entry.promise.then(item => {
      if (active && detailChange.current === selected && detailCache.current.get(selected) === entry) setDetail(item)
    }).catch(error => {
      if (active && detailChange.current === selected) loadError(error, setDetailError)
    })
    return () => { active = false }
  }, [selected, revision, loadError, requestDetail])

  useEffect(() => {
    if (!list.items.length) return
    const timer = setTimeout(() => {
      list.items.slice(0, 4).forEach(item => {
        previewRelated(item.id)
        prefetchTaskAnalysis(item.id, revision)
      })
    }, 120)
    return () => clearTimeout(timer)
  }, [list.items, revision, previewRelated])

  useEffect(() => {
    const steps = detail?.timeline
    if (!steps || detail.id !== selected) return
    const index = steps.findIndex(step => step.id === selected)
    steps.map((step, position) => ({ id: step.id, distance: Math.abs(index - position) }))
      .filter(step => step.id !== selected)
      .sort((first, second) => first.distance - second.distance)
      .slice(0, 4)
      .forEach(step => previewRelated(step.id))
  }, [detail, selected, previewRelated])

  useEffect(() => {
    const control = new AbortController()
    const refresh = () => api('/sync', { signal: control.signal }).then((state) => {
      setSync(state)
      if (previousSync.current !== state.lastSuccess && previousSync.current !== null) refreshReading()
      previousSync.current = state.lastSuccess ?? 0
    }).catch((error) => loadError(error, () => {}))
    refresh()
    const timer = setInterval(refresh, 12000)
    return () => { clearInterval(timer); control.abort() }
  }, [loadError, refreshReading])

  useEffect(() => () => { timelineRequest.current = null }, [])

  const closeDetail = useCallback(() => {
    timelineRequest.current = null
    setMobileDetail(false)
  }, [])

  useEffect(() => {
    function listen(event) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        search.current?.focus()
      }
      if (event.key === 'Escape' && mobileDetail && !editorOpen && !deleteOpen && !statusNoteOpen && !syncOpen &&
          !event.defaultPrevented && !document.querySelector('.dialog-content')) closeDetail()
    }
    window.addEventListener('keydown', listen)
    return () => window.removeEventListener('keydown', listen)
  }, [mobileDetail, editorOpen, deleteOpen, statusNoteOpen, syncOpen, closeDetail])

  useEffect(() => {
    if (mobileDetail && window.matchMedia(mobileLayout).matches) {
      document.querySelector('.mobile-back')?.focus({ preventScroll: true })
    }
  }, [mobileDetail])

  useEffect(() => {
    if (!message) return
    const timer = setTimeout(() => setMessage(''), 4500)
    return () => clearTimeout(timer)
  }, [message])

  function pick(id) {
    timelineRequest.current = null
    setSummaryDay(null)
    if (id !== selected) {
      setTimelineAnchor(null)
      setMessage('')
      const cached = detailCache.current.get(id)
      setDetail(cached?.item && Date.now() < cached.expires ? cached.item : null)
      setDetailError('')
      detailChange.current = id
      setSelected(id)
    }
    setMobileDetail(true)
  }
  function openDailySummary(day) {
    timelineRequest.current = null
    setTimelineAnchor(null)
    setSelected(null)
    setDetail(null)
    setDetailError('')
    detailChange.current = null
    setSummaryDay(day)
    setMobileDetail(true)
  }
  function openRelated(id, button) {
    if (busy) return
    if (id === selected) {
      timelineRequest.current = null
      return
    }
    const panel = button.closest('.detail-panel')
    const getOffset = () => button.getBoundingClientRect().top - panel.getBoundingClientRect().top
    const initialOffset = getOffset()
    const request = {}
    timelineRequest.current = request

    function commit(item) {
      timelineRequest.current = null
      if (!panel.isConnected) return
      const offset = button.isConnected ? getOffset() : initialOffset
      setMessage('')
      setTimelineAnchor({ id, offset, focused: document.activeElement === button })
      detailChange.current = id
      setDetailError('')
      setDetail(item)
      setSelected(id)
    }

    function load() {
      const entry = requestDetail(id)
      if (entry.item) {
        commit(entry.item)
        return
      }
      entry.promise.then(item => {
        if (timelineRequest.current !== request) return
        if (detailCache.current.get(id) === entry) commit(item)
        else load()
      }).catch(error => {
        if (timelineRequest.current !== request) return
        timelineRequest.current = null
        loadError(error, setMessage)
      })
    }
    load()
  }

  function switchView(next) {
    timelineRequest.current = null
    setTimelineAnchor(null)
    setView(next)
    setOffset(0)
    setMobileDetail(false)
    setSelected(null)
    setSummaryDay(null)
    setDetail(null)
    setDetailError('')
    setMessage('')
    detailChange.current = null
  }
  function movePage(delta) {
    listPanel.current?.focus({ preventScroll: true })
    setOffset((current) => current + delta)
  }
  async function mutate(action, success, showError = setMessage) {
    timelineRequest.current = null
    setBusy(true)
    setMessage('')
    try {
      await action()
      setMessage(success)
    } catch (error) {
      loadError(error, showError)
    } finally {
      setBusy(false)
    }
  }
  function change(value, onSuccess, showError) {
    const id = detail.id
    mutate(async () => {
      const updated = await api('/tasks/' + id, { method: 'PATCH', value })
      if (detailChange.current === id) setDetail(updated)
      refreshReading()
      onSuccess?.()
    }, value.status ? '待办状态已更新' : value.starred ? '已收藏' : '已取消收藏', showError)
  }
  function showInInbox(item) {
    switchView('pending')
    setQuery('')
    setKind('')
    setSource('')
    setPlan('')
    if (item) {
      pick(item.id)
      setDetail(item)
    }
  }
  function openEditorDialog(item) {
    setEditor(item)
    setEditorKey((count) => count + 1)
    setEditorOpen(true)
  }
  function openStatusNote(status) {
    timelineRequest.current = null
    setStatusNoteError('')
    const mobileCompletion = status === 'completed' && window.matchMedia(mobileLayout).matches
    setStatusNote({ status, mobileCompletion, item: detail, key: `${detail.id}-${status}-${Date.now()}` })
    setStatusNoteOpen(true)
  }
  function confirmStatusNote(note, next) {
    setStatusNoteError('')
    const { status, mobileCompletion } = statusNote
    if (!next) {
      const field = statusNoteActions[status].field
      change({ status, ...(note === undefined ? {} : { [field]: note }) }, () => {
        setStatusNoteOpen(false)
        if (mobileCompletion) {
          if (view === 'pending') switchView('pending')
          else showInInbox()
        }
      }, setStatusNoteError)
      return
    }
    const id = detail.id
    mutate(async () => {
      const item = await api('/tasks/' + id + '/follow-up', {
        method: 'POST', value: { ...next, ...(note === undefined ? {} : { completionNote: note }) }
      })
      setStatusNoteOpen(false)
      showInInbox(mobileCompletion ? undefined : item)
      refreshReading()
    }, '已完成并创建下一步待办', setStatusNoteError)
  }
  async function save(id, value) {
    try {
      const saved = await api(id ? '/tasks/' + id : '/tasks', { method: id ? 'PATCH' : 'POST', value })
      setEditorOpen(false)
      if (!id) showInInbox(saved)
      else {
        pick(saved.id)
        setDetail(saved)
      }
      refreshReading()
      setMessage(id ? '待办已保存' : '待办已新建')
    } catch (error) {
      if (error.status === 401) expire()
      throw error
    }
  }
  function destroy() {
    const id = detail.id
    mutate(async () => {
      await api('/tasks/' + id, { method: 'DELETE' })
      setDeleteOpen(false)
      switchView(view)
      refreshReading()
    }, '待办已删除')
  }

  const isJournal = view === 'journal'
  const tab = tabs.find((entry) => entry.id === view) ?? { id: 'journal', title: '随记' }
  const tabCount = isJournal ? 0 : (list.counts[view === 'all' ? 'total' : view] ?? 0)
  const { index: summaryIndex, refreshIndex: refreshSummaryIndex } = useDailySummaryIndex(view === 'completed', revision, loadError)
  const completedGroups = useMemo(() => view === 'completed' ? groupCompletedByDay(list.items) : [], [view, list.items])
  const hasActiveFilters = Boolean(kind || source || plan)
  const filtered = Boolean(query || hasActiveFilters)
  const syncTone = sync?.phase === 'error' || (sync?.attemptedAt && Date.now() - sync.attemptedAt > 20 * 60000)
    ? 'issue' : sync?.phase === 'running' || sync?.phase === 'working' || sync?.requested > sync?.handled
      ? 'busy' : sync?.phase === 'success' ? 'ok' : ''
  const listBatch = `${view}|${query}|${kind}|${source}|${plan}|${offset}`
  const updateFilter = (setter, value) => { setter(value); setOffset(0) }
  return <div className={'shell' + (mobileDetail ? ' mobile-reading' : '') + (isJournal ? ' in-journal' : '')}>
    <aside className="side">
      <div className="side-head">
        <Brand />
        <button type="button" className="side-theme-btn" onClick={toggleTheme} title={theme === 'dark' ? '切换到浅色模式' : '切换到夜间模式'} aria-label={theme === 'dark' ? '切换到浅色模式' : '切换到夜间模式'} aria-pressed={theme === 'dark'}>
          {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
        </button>
      </div>
      <button type="button" className="side-new-task" onClick={() => openEditorDialog({})}>
        <Plus size={15} strokeWidth={2.2} /><span>新建待办</span>
      </button>
      <nav aria-label="待办视图" ref={navRef}>
        {navPill && !isJournal && <span className={'nav-pill' + (navPill.animate ? ' nav-pill-ready' : '')} aria-hidden="true"
          style={{ width: navPill.w, height: navPill.h, transform: `translate3d(${navPill.x}px, ${navPill.y}px, 0)` }} />}
        {tabs.map(({ id, title, icon: Icon }) => <button key={id} className={id === view ? 'active' : ''} aria-current={id === view ? 'page' : undefined} onClick={() => switchView(id)}><Icon size={17} /><span>{title}</span>{Boolean(id === 'all' ? list.counts.total : list.counts[id]) && <small>{id === 'all' ? list.counts.total : list.counts[id]}</small>}</button>)}
      </nav>
      <div className="side-journal-wrap">
        <button type="button" className={'side-journal' + (isJournal ? ' active' : '')} aria-current={isJournal ? 'page' : undefined} onClick={() => switchView('journal')}>
          <Feather size={17} /><span>随记</span>
        </button>
      </div>
      <div className="side-bottom">
        <button type="button" className="sync-sidebar" onClick={() => setSyncOpen(true)}>
          <SyncLabel sync={sync} prefix="Gmail " />
          {formatSyncAge(sync) && <span className="sync-age">{formatSyncAge(sync)}</span>}
        </button>
        <button type="button" className="side-logout" onClick={() => mutate(logout, '')}><LogOut size={15} /><span>退出登录</span></button>
      </div>
    </aside>
    <main className="workspace">
      <header className="topbar">
        <div className="mobile-title">
          <span className="mobile-title-text">{tab.title}</span>
          {tabCount > 0 && <span className="mobile-title-count">{tabCount}</span>}
        </div>
        <div className="top-actions">
          <Button variant="ghost" size="icon" className={'mobile-journal' + (isJournal ? ' active' : '')} onClick={() => switchView(isJournal ? 'pending' : 'journal')} title="随记" aria-label={isJournal ? '返回收件箱' : '打开随记'} aria-pressed={isJournal}>
            <Feather size={18} />
          </Button>
          <Button variant="ghost" size="icon" className="mobile-sync" data-sync={syncTone} onClick={() => setSyncOpen(true)} title="同步状态" aria-label="同步状态">
            <RotateCcw size={18} /><i aria-hidden="true" />
          </Button>
          <Button variant="ghost" size="icon" onClick={toggleTheme} title={theme === 'dark' ? '切换到浅色模式' : '切换到夜间模式'} aria-label={theme === 'dark' ? '切换到浅色模式' : '切换到夜间模式'} aria-pressed={theme === 'dark'}>
            {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
          </Button>
          <Button variant="ghost" size="icon" className="mobile-logout" onClick={() => mutate(logout, '')} aria-label="退出登录"><LogOut size={18} /></Button>
        </div>
      </header>
      {isJournal ? <JournalView onError={loadError} onNotice={setMessage} /> : <div className="workspace-inner">
        <div className="split-view">
          <div className="list-column">
            <div className="list-head">
              <div className="list-head-title" key={tab.id}>
                <h1>{tab.title}</h1>
                <span>{view === 'pending' ? `${list.counts.pending ?? 0} 条待处理` : `${tabCount} 条待办`}</span>
              </div>
              <div className="toolbar">
                <div className="search-row">
                  <div className="search-pinch" data-has-value={query ? '1' : undefined}>
                    <label className="search"><Search size={15} /><input ref={search} type="search" aria-label="搜索待办" placeholder="搜索标题、正文或来源" maxLength={150} value={query} onChange={(event) => updateFilter(setQuery, event.target.value)} />{!query && <kbd>⌘K</kbd>}</label>
                    <button className="pinch-clear" type="button" aria-label="清除搜索" onClick={() => { updateFilter(setQuery, ''); search.current?.focus() }}><X size={14} /></button>
                  </div>
                  <button type="button" className="mobile-filter-toggle" aria-expanded={filtersOpen || hasActiveFilters} aria-label="筛选待办"
                    data-active={hasActiveFilters ? '' : undefined} onClick={() => setFiltersOpen((open) => !open)}>
                    <SlidersHorizontal size={16} />
                  </button>
                </div>
                <div className="filters-collapse" data-open={filtersOpen || hasActiveFilters ? '' : undefined}>
                  <div>
                    <div className="filters" role="group" aria-label="筛选待办">
                      <FilterSelect label="按类型筛选" shortLabel="类型" allLabel="全部类型" items={kinds} value={kind} onChange={(value) => updateFilter(setKind, value)} />
                      <FilterSelect label="按来源筛选" shortLabel="来源" allLabel="全部来源" items={list.sources} value={source} onChange={(value) => updateFilter(setSource, value)} />
                      <FilterSelect label="按安排筛选" shortLabel="安排" allLabel="全部安排" items={Object.keys(planFilters)} value={plan} onChange={(value) => updateFilter(setPlan, value)} />
                    </div>
                  </div>
                </div>
              </div>
            </div>
            <div className="scroll-frame list-scroll-frame">
              <section className="list-panel" aria-label="待办列表" aria-busy={listLoading} tabIndex={0} ref={listPanel}>
                <div className="list-items">
                  {listError && <div className="placeholder"><CircleAlert size={25} /><p>{listError}</p><Button variant="outline" onClick={() => refreshReading()}>重试</Button></div>}
                  {!listError && !list.items.length && <div className="placeholder list-placeholder"><div className="empty-icon"><Inbox size={27} strokeWidth={1.65} /></div><strong>{listLoading ? '正在加载' : filtered ? '没有匹配的待办' : '这里还没有待办'}</strong>{!listLoading && view === 'pending' && !filtered && <Button variant="outline" onClick={() => openEditorDialog({})}><Plus size={15} />新建一条</Button>}</div>}
                  {!listError && view === 'completed' && completedGroups.map((group) => {
                    const meta = summaryIndex.items?.[group.day]
                    const activeSummary = summaryDay === group.day
                    const busySummary = meta?.state === 'queued' || meta?.state === 'running'
                    const label = busySummary ? '总结中…' : meta?.hasReport ? '查看总结' : '总结当日'
                    return <div className="day-group" key={group.day}>
                      <div className="day-group-header">
                        <span className="day-group-title">
                          <strong>{formatDayHeading(group.day)}</strong>
                          <small>{group.items.length} 项</small>
                        </span>
                        <button type="button" className={'day-summary-trigger' + (activeSummary ? ' active' : '')}
                          data-has-report={meta?.hasReport ? '' : undefined}
                          data-stale={meta?.stale ? '' : undefined}
                          data-busy={busySummary ? '' : undefined}
                          onClick={() => openDailySummary(group.day)}>
                          <Sparkles size={13} aria-hidden="true" />{label}
                        </button>
                      </div>
                      <div className="day-group-rows">
                        {group.items.map((item, index) => <TaskRow key={`${listBatch}:${item.id}`} index={index} item={item} selected={selected === item.id} onSelect={() => pick(item.id)} onPrefetch={() => { previewRelated(item.id); prefetchTaskAnalysis(item.id, revision) }} />)}
                      </div>
                    </div>
                  })}
                  {!listError && view !== 'completed' && list.items.map((item, index) => <TaskRow key={`${listBatch}:${item.id}`} index={index} item={item} selected={selected === item.id} onSelect={() => pick(item.id)} onPrefetch={() => { previewRelated(item.id); prefetchTaskAnalysis(item.id, revision) }} />)}
                  {(list.more || offset > 0) && <div className="paging">{offset > 0 && <Button variant="outline" size="sm" disabled={listLoading} onClick={() => movePage(-30)}>上一页</Button>}{list.more && <Button variant="outline" size="sm" disabled={listLoading} onClick={() => movePage(30)}>下一页</Button>}</div>}
                </div>
                <span ref={listEnd} className="scroll-end" aria-hidden="true" />
              </section>
            </div>
          </div>
          <div className={'scroll-frame detail-wrap' + (mobileDetail ? ' show-mobile' : '')}>
            {summaryDay ? <DailySummaryView day={summaryDay} revision={revision} onBack={closeDetail} onOpenTask={pick} onError={loadError} onIndexChange={refreshSummaryIndex} />
              : <Detail item={detail} preview={selected ? list.items.find(entry => entry.id === selected) : null} selected={selected} failure={detailError} loading={Boolean(selected && !detail && !detailError)} onBack={closeDetail} change={change} busy={busy} openEditor={() => { timelineRequest.current = null; openEditorDialog(detail) }} askDelete={() => { timelineRequest.current = null; setDeleteOpen(true) }} askArchive={() => openStatusNote('archived')} askComplete={() => openStatusNote('completed')}
                openRelated={openRelated} previewRelated={previewRelated} timelineAnchor={timelineAnchor} onReadingUpdate={refreshReading} onAnnotationError={loadError} analysisRevision={revision}
                fetchAttachment={(id, file) => mutate(() => download('/tasks/' + id + '/attachments/' + file.id, file.name), '')} />}
          </div>
        </div>
      </div>}
    </main>
    {!isJournal && <button type="button" className="mobile-fab" onClick={() => openEditorDialog({})} aria-label="新建待办">
      <Plus size={24} strokeWidth={2.4} />
    </button>}
    <Toast message={message} onClose={() => setMessage('')} />
    <SyncModal open={syncOpen} close={() => setSyncOpen(false)} sync={sync} busy={busy} request={() => mutate(async () => setSync(await api('/sync/request', { method: 'POST' })), '已提交同步请求')} />
    {editor && <TaskEditor key={editorKey} open={editorOpen} editor={editor} onClose={() => setEditorOpen(false)} save={save} />}
    {statusNote && <StatusNoteDialog key={statusNote.key} open={statusNoteOpen} item={statusNote.item} action={statusNoteActions[statusNote.status]}
      mobileCompletion={statusNote.mobileCompletion} busy={busy} error={statusNoteError} onClose={() => { if (!busy) setStatusNoteOpen(false) }} onConfirm={confirmStatusNote} />}
    <Modal open={deleteOpen} onClose={() => setDeleteOpen(false)} title="删除待办" description="正文和附件会从拾贝删除，Gmail 中的原邮件仍可查看。">
      <div className="flex justify-end gap-2"><Button variant="outline" onClick={() => setDeleteOpen(false)}>取消</Button><Button variant="danger" disabled={busy} onClick={destroy}>删除待办</Button></div>
    </Modal>
  </div>
}

function useLiquidGlint() {
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return
    const selector = '.ui-button-primary, .ui-button-outline, .pinch-clear, .mobile-fab'
    let active = null
    let raf = 0
    let lastX = 0
    let lastY = 0
    const clear = () => {
      if (raf) { cancelAnimationFrame(raf); raf = 0 }
      if (active) { delete active.dataset.glint; active = null }
    }
    const onMove = (event) => {
      const target = event.target instanceof Element ? event.target.closest(selector) : null
      if (target !== active) { clear(); active = target }
      if (!active) return
      const rect = active.getBoundingClientRect()
      lastX = event.clientX - rect.left
      lastY = event.clientY - rect.top
      if (!raf) {
        raf = requestAnimationFrame(() => {
          raf = 0
          if (!active) return
          active.style.setProperty('--mx', `${lastX.toFixed(1)}px`)
          active.style.setProperty('--my', `${lastY.toFixed(1)}px`)
          active.dataset.glint = '1'
        })
      }
    }
    document.addEventListener('pointermove', onMove, { passive: true })
    window.addEventListener('blur', clear)
    return () => {
      clear()
      document.removeEventListener('pointermove', onMove)
      window.removeEventListener('blur', clear)
    }
  }, [])
}

function App() {
  useLiquidGlint()
  const [user, setUser] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => {
    api('/session').then(() => setUser(true)).catch((failure) => {
      if (failure.status !== 401) setError(failure.message)
      setUser(false)
    })
  }, [])
  const expire = useCallback(() => {
    setError('登录已过期，请重新登录。')
    setUser(false)
  }, [])
  if (user === null) return <div className="login-screen"><Brand /></div>
  if (!user) return <Login onLogin={() => { setError(''); setUser(true) }} firstError={error} />
  return <Workspace expire={expire} logout={async () => { await api('/logout', { method: 'POST' }); setUser(false) }} />
}

createRoot(document.getElementById('root')).render(<App />)
