import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Feather, Pencil, Search, Sparkles, Star, Trash2, X } from 'lucide-react'
import { api } from './api.js'
import { Button } from './components/ui/button.jsx'
import { Modal } from './components/ui/dialog.jsx'
import { planningTimeZone } from '../server/planning.mjs'

const echoErrors = {
  analysis_authorization: 'ChatGPT 订阅授权需要更新。',
  analysis_limit: 'ChatGPT 订阅额度暂不可用，请稍后再试。',
  analysis_model: '当前订阅暂不支持所选模型。',
  analysis_length: '这段文字太长，暂时无法生成回音。',
  analysis_interrupted: '回音生成中断，可以再试一次。',
  analysis_invalid: '未能收到有效回音，可以再试一次。',
  analysis_failed: '回音暂时没有送达，可以再试一次。'
}

const yearMonthFormat = new Intl.DateTimeFormat('zh-Hans', { year: 'numeric', month: 'long', timeZone: planningTimeZone })
const monthDayFormat = new Intl.DateTimeFormat('zh-Hans', { month: 'long', day: 'numeric', weekday: 'short', timeZone: planningTimeZone })
const hourMinuteFormat = new Intl.DateTimeFormat('zh-Hans', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: planningTimeZone })
const hourOnlyFormat = new Intl.DateTimeFormat('en-US', { hour: 'numeric', hour12: false, timeZone: planningTimeZone })

function timeOfDayLabel(time) {
  const hour = Number(hourOnlyFormat.format(time))
  if (hour >= 22 || hour < 5) return '深夜'
  if (hour < 9) return '清晨'
  if (hour < 12) return '上午'
  if (hour < 14) return '午后'
  if (hour < 18) return '下午'
  return '傍晚'
}

function formatEntryStamp(time) {
  const date = new Date(time)
  return `${monthDayFormat.format(date)} · ${timeOfDayLabel(date)} ${hourMinuteFormat.format(date)}`
}

function countChars(text) {
  return (text ?? '').replace(/\s+/g, '').length
}

function groupByMonth(items) {
  const groups = []
  const map = new Map()
  for (const item of items) {
    const label = yearMonthFormat.format(new Date(item.createdAt))
    let group = map.get(label)
    if (!group) {
      group = { label, items: [] }
      map.set(label, group)
      groups.push(group)
    }
    group.items.push(item)
  }
  return groups
}

function autosize(element) {
  if (!element) return
  element.style.height = 'auto'
  element.style.height = Math.min(Math.max(element.scrollHeight, 108), 420) + 'px'
}

export function JournalView({ onError, onNotice }) {
  const [query, setQuery] = useState('')
  const [starredOnly, setStarredOnly] = useState(false)
  const [offset, setOffset] = useState(0)
  const [data, setData] = useState({ items: [], more: false, total: 0, starredCount: 0, echoEnabled: false })
  const [loading, setLoading] = useState(true)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [editingId, setEditingId] = useState(null)
  const [editingText, setEditingText] = useState('')
  const [editSaving, setEditSaving] = useState(false)
  const [deleting, setDeleting] = useState(null)
  const [busyId, setBusyId] = useState(null)
  const [nowLabel, setNowLabel] = useState(() => formatEntryStamp(Date.now()))
  const composerRef = useRef(null)
  const editRef = useRef(null)

  useEffect(() => {
    const timer = setInterval(() => setNowLabel(formatEntryStamp(Date.now())), 30_000)
    return () => clearInterval(timer)
  }, [])

  const fetchEntries = useCallback(async (signal) => {
    const params = new URLSearchParams({
      q: query,
      starred: starredOnly ? '1' : '',
      offset: String(offset)
    })
    return api('/journal?' + params, { signal })
  }, [query, starredOnly, offset])

  useEffect(() => {
    const control = new AbortController()
    let pollTimer
    setLoading(true)
    const debounce = setTimeout(async () => {
      async function load() {
        try {
          const next = await fetchEntries(control.signal)
          if (control.signal.aborted) return
          setData(next)
          setLoading(false)
          const anyPending = next.items.some(item => item.echo?.state === 'queued' || item.echo?.state === 'running')
          if (anyPending) pollTimer = setTimeout(load, 2000)
        } catch (error) {
          if (!control.signal.aborted) {
            setLoading(false)
            onError(error, onNotice)
          }
        }
      }
      void load()
    }, query ? 180 : 0)
    return () => { clearTimeout(debounce); clearTimeout(pollTimer); control.abort() }
  }, [fetchEntries, query, onError, onNotice])

  useEffect(() => {
    if (editingId && editRef.current) autosize(editRef.current)
  }, [editingId])

  const groups = useMemo(() => groupByMonth(data.items), [data.items])

  function replaceItem(updated) {
    setData(current => ({
      ...current,
      items: current.items.map(item => item.id === updated.id ? updated : item)
    }))
  }

  async function submitDraft(event) {
    event?.preventDefault()
    const content = draft.trim()
    if (!content || saving) return
    setSaving(true)
    try {
      const created = await api('/journal', { method: 'POST', value: { content } })
      setDraft('')
      if (composerRef.current) composerRef.current.style.height = '108px'
      setQuery('')
      setStarredOnly(false)
      setOffset(0)
      setData(current => ({
        ...current,
        total: current.total + 1,
        items: [created, ...current.items]
      }))
      onNotice('已收下这条随记')
    } catch (error) {
      onError(error, onNotice)
    } finally {
      setSaving(false)
    }
  }

  function startEdit(entry) {
    setEditingId(entry.id)
    setEditingText(entry.content)
  }

  async function saveEdit(event) {
    event?.preventDefault()
    const content = editingText.trim()
    if (!content || !editingId || editSaving) return
    setEditSaving(true)
    try {
      const updated = await api('/journal/' + editingId, { method: 'PATCH', value: { content } })
      replaceItem(updated)
      setEditingId(null)
      setEditingText('')
      onNotice('随记已更新')
    } catch (error) {
      onError(error, onNotice)
    } finally {
      setEditSaving(false)
    }
  }

  async function toggleStar(entry) {
    if (busyId === entry.id) return
    setBusyId(entry.id)
    try {
      const updated = await api('/journal/' + entry.id, { method: 'PATCH', value: { starred: !entry.starred } })
      setData(current => {
        const nextItems = starredOnly && !updated.starred
          ? current.items.filter(item => item.id !== updated.id)
          : current.items.map(item => item.id === updated.id ? updated : item)
        return {
          ...current,
          starredCount: Math.max(0, current.starredCount + (updated.starred ? 1 : -1)),
          items: nextItems
        }
      })
    } catch (error) {
      onError(error, onNotice)
    } finally {
      setBusyId(null)
    }
  }

  async function confirmDelete() {
    if (!deleting || busyId === deleting.id) return
    setBusyId(deleting.id)
    try {
      await api('/journal/' + deleting.id, { method: 'DELETE' })
      setData(current => ({
        ...current,
        total: Math.max(0, current.total - 1),
        starredCount: Math.max(0, current.starredCount - (deleting.starred ? 1 : 0)),
        items: current.items.filter(item => item.id !== deleting.id)
      }))
      if (editingId === deleting.id) setEditingId(null)
      setDeleting(null)
      onNotice('随记已删除')
    } catch (error) {
      onError(error, onNotice)
    } finally {
      setBusyId(null)
    }
  }

  async function requestEcho(entry) {
    if (busyId === entry.id) return
    setBusyId(entry.id)
    try {
      const updated = await api('/journal/' + entry.id + '/echo', { method: 'POST' })
      replaceItem(updated)
    } catch (error) {
      onError(error, onNotice)
    } finally {
      setBusyId(null)
    }
  }

  async function removeEcho(entry) {
    if (busyId === entry.id) return
    setBusyId(entry.id)
    try {
      const updated = await api('/journal/' + entry.id + '/echo', { method: 'DELETE' })
      replaceItem(updated)
    } catch (error) {
      onError(error, onNotice)
    } finally {
      setBusyId(null)
    }
  }

  return <div className="journal-shell">
    <div className="journal-container">
      <header className="journal-head">
        <div>
          <h1>随记</h1>
          <p>只写给自己看，不必每天都写。</p>
        </div>
        {data.total > 0 && <div className="journal-filter-pills" role="group" aria-label="随记筛选">
          <button type="button" className={!starredOnly ? 'active' : ''} onClick={() => { setStarredOnly(false); setOffset(0) }}>全部 {data.total}</button>
          <button type="button" className={starredOnly ? 'active' : ''} onClick={() => { setStarredOnly(true); setOffset(0) }}>星标 {data.starredCount}</button>
        </div>}
      </header>

      <form className="journal-composer" onSubmit={submitDraft}>
        <textarea
          ref={composerRef}
          aria-label="写一段随记"
          placeholder="此刻在想什么？只写给自己看。"
          rows={4}
          maxLength={60000}
          value={draft}
          onChange={(event) => { setDraft(event.target.value); autosize(event.target) }}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') void submitDraft(event)
          }}
        />
        <div className="journal-composer-foot">
          <span className="journal-now">{nowLabel}</span>
          <div className="journal-composer-right">
            {countChars(draft) > 0 && <span className="journal-word-count">{countChars(draft)} 字</span>}
            <Button type="submit" size="sm" disabled={saving || !draft.trim()}>
              {saving ? '正在收下…' : '收下'}
            </Button>
          </div>
        </div>
      </form>

      {data.total > 3 && <label className="search journal-search">
        <Search size={16} />
        <input type="search" aria-label="搜索随记" placeholder="按关键词翻看过去的随记" maxLength={150}
          value={query} onChange={(event) => { setQuery(event.target.value); setOffset(0) }} />
        {query && <button type="button" className="clear-search" aria-label="清除搜索" onClick={() => { setQuery(''); setOffset(0) }}><X size={14} /></button>}
      </label>}

      {!loading && data.items.length === 0 && <div className="journal-empty">
        <div className="journal-empty-icon"><Feather size={22} strokeWidth={1.7} /></div>
        <strong>{query ? '没有翻到匹配的随记' : starredOnly ? '还没有星标随记' : '这里很安静'}</strong>
        <p>{query ? '换个词试试看。' : starredOnly ? '遇到想常回看的片段，可以顺手点一颗星。' : '不需要标题，也不必长篇大论。想说什么，写下来收好就行。'}</p>
      </div>}

      <div className="journal-timeline">
        {groups.map(group => <section className="journal-month" key={group.label}>
          <h2 className="journal-month-label">{group.label}</h2>
          <div className="journal-entries">
            {group.items.map(entry => {
              const editing = editingId === entry.id
              const echo = entry.echo ?? { state: 'idle', text: '', error: null, stale: false }
              const echoPending = echo.state === 'queued' || echo.state === 'running'
              const echoErrorText = echo.error ? (echoErrors[echo.error] ?? echoErrors.analysis_failed) : ''
              return <article className="journal-card" key={entry.id}>
                <div className="journal-card-head">
                  <span className="journal-card-meta">
                    <time dateTime={new Date(entry.createdAt).toISOString()}>{formatEntryStamp(entry.createdAt)}</time>
                    <span className="journal-word-count">· {countChars(entry.content)} 字</span>
                  </span>
                  <div className="journal-card-actions">
                    <button type="button" className={'journal-icon-btn star-button' + (entry.starred ? ' active' : '')}
                      aria-label={entry.starred ? '取消星标' : '标星'} aria-pressed={entry.starred}
                      disabled={busyId === entry.id} onClick={() => void toggleStar(entry)}>
                      <Star size={15} fill={entry.starred ? 'currentColor' : 'none'} />
                    </button>
                    {!editing && <button type="button" className="journal-icon-btn" aria-label="编辑随记" onClick={() => startEdit(entry)}>
                      <Pencil size={14} />
                    </button>}
                    <button type="button" className="journal-icon-btn" aria-label="删除随记" onClick={() => setDeleting(entry)}>
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>

                {editing ? <form className="journal-edit-form" onSubmit={saveEdit}>
                  <textarea ref={editRef} aria-label="编辑随记正文" rows={4} maxLength={60000} value={editingText}
                    onChange={(event) => { setEditingText(event.target.value); autosize(event.target) }}
                    onKeyDown={(event) => {
                      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') void saveEdit(event)
                    }} />
                  <div className="journal-edit-actions">
                    <span className="journal-word-count">{countChars(editingText)} 字</span>
                    <Button type="button" variant="ghost" size="sm" disabled={editSaving} onClick={() => setEditingId(null)}>取消</Button>
                    <Button type="submit" size="sm" disabled={editSaving || !editingText.trim()}>{editSaving ? '正在保存…' : '保存'}</Button>
                  </div>
                </form> : <div className="journal-card-body">{entry.content}</div>}

                {echoPending && <div className="journal-echo journal-echo-loading">
                  <p className="analysis-status" role="status">正在安静地读完你的话，稍候留一句回音…</p>
                </div>}

                {!echoPending && echo.text && <aside className="journal-echo" aria-label="回音">
                  <div className="journal-echo-head">
                    <span>回音</span>
                    <div className="journal-echo-tools">
                      {echo.stale && data.echoEnabled && <button type="button" disabled={busyId === entry.id} onClick={() => void requestEcho(entry)}>重新留回音</button>}
                      <button type="button" disabled={busyId === entry.id} onClick={() => void removeEcho(entry)}>移除</button>
                    </div>
                  </div>
                  <p>{echo.text}</p>
                </aside>}

                {!echoPending && echoErrorText && <p className="journal-echo-error" role="alert">
                  {echoErrorText}
                  {data.echoEnabled && <button type="button" onClick={() => void requestEcho(entry)}>再试一次</button>}
                </p>}

                {!editing && !echoPending && !echo.text && data.echoEnabled && <div className="journal-card-foot">
                  <button type="button" className="journal-echo-trigger" disabled={busyId === entry.id} onClick={() => void requestEcho(entry)}>
                    <Sparkles size={13} aria-hidden="true" />留一句回音
                  </button>
                </div>}
              </article>
            })}
          </div>
        </section>)}
      </div>

      {(data.more || offset > 0) && <div className="paging">
        {offset > 0 && <Button variant="outline" size="sm" disabled={loading} onClick={() => setOffset(v => Math.max(0, v - 30))}>上一页</Button>}
        {data.more && <Button variant="outline" size="sm" disabled={loading} onClick={() => setOffset(v => v + 30)}>更早的随记</Button>}
      </div>}
    </div>

    <Modal open={Boolean(deleting)} onClose={() => { if (!busyId) setDeleting(null) }}
      title="删除这条随记" description="删除后无法恢复，确定要移走这段记录吗？">
      <div className="flex justify-end gap-2">
        <Button variant="outline" disabled={Boolean(busyId)} onClick={() => setDeleting(null)}>留下它</Button>
        <Button variant="danger" disabled={Boolean(busyId)} onClick={() => void confirmDelete()}>确认删除</Button>
      </div>
    </Modal>
  </div>
}
