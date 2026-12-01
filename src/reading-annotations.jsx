import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { MessageSquareText, Plus } from 'lucide-react'
import { api } from './api.js'
import { Button } from './components/ui/button.jsx'
import { Modal } from './components/ui/dialog.jsx'

const quoteLimit = 2000
const contextLength = 40
const date = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })

function selectedRange(root) {
  const selection = document.getSelection()
  if (!root || !selection?.rangeCount || selection.isCollapsed) return null
  const range = selection.getRangeAt(0)
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null
  return range
}

function selectionAnchor(root, range, selected, text) {
  const quote = selected.slice(0, quoteLimit).toWellFormed()
  if (!quote.trim()) return null
  const before = document.createRange()
  before.selectNodeContents(root)
  before.setEnd(range.startContainer, range.startOffset)
  const start = before.toString().length
  return {
    quote, start,
    prefix: text.slice(Math.max(0, start - contextLength), start).toWellFormed(),
    suffix: text.slice(start + quote.length, start + quote.length + contextLength).toWellFormed()
  }
}

function anchorOffset(text, { quote, start, prefix, suffix }) {
  const hasContext = offset => text.slice(Math.max(0, offset - prefix.length), offset) === prefix &&
    text.slice(offset + quote.length, offset + quote.length + suffix.length) === suffix
  if (text.startsWith(quote, start) && hasContext(start)) return start
  const first = text.indexOf(quote)
  if (first === -1 || text.indexOf(quote, first + 1) === -1) return first
  let contextual = -1
  for (let position = first; position !== -1; position = text.indexOf(quote, position + 1)) {
    if (!hasContext(position)) continue
    if (contextual !== -1) return -1
    contextual = position
  }
  return contextual
}

function annotationRange(root, anchor) {
  if (!root || !anchor) return null
  const start = anchorOffset(root.textContent, anchor)
  if (start === -1) return null
  const end = start + anchor.quote.length
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  let offset = 0
  let hasStart = false
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const next = offset + node.length
    if (!hasStart && next > start) {
      range.setStart(node, start - offset)
      hasStart = true
    }
    if (next >= end) {
      range.setEnd(node, end - offset)
      return range
    }
    offset = next
  }
  return null
}

function visibleLine(range, panel, fromStart) {
  const panelBounds = panel?.getBoundingClientRect()
  const toolbar = panel?.querySelector('.detail-tools')?.getBoundingClientRect()
  const top = Math.max(panelBounds?.top ?? 0, toolbar?.bottom ?? 0)
  const bottom = panelBounds?.bottom ?? window.innerHeight
  const lines = Array.from(range.getClientRects()).filter(rect => rect.width > 0 && rect.height > 0)
  const visible = lines.filter(rect => rect.bottom > top && rect.top < bottom)
  const candidates = visible.length ? visible : lines
  return (fromStart ? candidates[0] : candidates.at(-1)) ?? range.getBoundingClientRect()
}

export default function ReadingAnnotations({ task, body, bodyVersion, panel, onError, onUpdate }) {
  const path = '/tasks/' + task + '/annotations'
  const inlineInput = useRef(null)
  const scheduleSelection = useRef(null)
  const focusTimer = useRef(null)
  const noteRanges = useRef([])
  const [notes, setNotes] = useState(null)
  const [attempt, setAttempt] = useState(0)
  const [loadFailure, setLoadFailure] = useState('')
  const [screen, setScreen] = useState(null)
  const [draft, setDraft] = useState(null)
  const [deleting, setDeleting] = useState(null)
  const [failure, setFailure] = useState('')
  const [feedback, setFeedback] = useState('')
  const [busy, setBusy] = useState(false)
  const inline = screen === 'inline'
  const inlineDirty = inline && draft.note.trim() !== draft.originalNote

  useEffect(() => {
    const control = new AbortController()
    api(path, { signal: control.signal })
      .then(setNotes)
      .catch(error => { if (!control.signal.aborted) onError(error, setLoadFailure) })
    return () => control.abort()
  }, [path, attempt, onError])

  const openSelection = useEffectEvent(pointerType => {
    if (!notes || busy || inlineDirty || deleting || (screen && !inline)) return
    const root = body.current
    const range = selectedRange(root)
    if (!range) return
    const selected = range.toString()
    const text = root.textContent
    const anchor = selectionAnchor(root, range, selected, text)
    if (!anchor) return
    const existing = notes.find(note => note.anchor?.quote === selected && anchorOffset(text, note.anchor) === anchor.start)
    if (inline && existing?.id === draft.id && anchor.start === draft.anchor.start && anchor.quote === draft.anchor.quote) return
    const selection = document.getSelection()
    const fromStart = selection.focusNode === range.startContainer && selection.focusOffset === range.startOffset
    openInline(existing ?? { note: '', anchor }, { fromStart, focusOnOpen: pointerType !== 'touch' })
  })

  const openSavedAnnotation = useEffectEvent(event => {
    if (screen || busy || event.defaultPrevented || event.button !== 0 || !event.detail ||
        event.target.closest('a, button, input') || selectedRange(body.current)) return
    const match = noteRanges.current.find(({ range }) => Array.from(range.getClientRects()).some(rect =>
      event.clientX >= rect.left && event.clientX <= rect.right &&
      event.clientY >= rect.top && event.clientY <= rect.bottom + 4))
    if (match) openInline(match.note)
  })

  useEffect(() => {
    const root = body.current
    if (!root) return
    let pointer = null
    let pointerType = 'mouse'
    let timer
    const schedule = () => {
      clearTimeout(timer)
      if (pointer !== null) return
      timer = window.setTimeout(() => openSelection(pointerType), pointerType === 'touch' ? 300 : 100)
    }
    const begin = event => {
      if (event.button !== 0) return
      pointer = event.pointerId
      pointerType = event.pointerType
      clearTimeout(timer)
    }
    const end = event => {
      if (event.pointerId !== pointer) return
      pointer = null
      schedule()
    }
    const click = event => openSavedAnnotation(event)
    root.addEventListener('pointerdown', begin)
    root.addEventListener('click', click)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
    document.addEventListener('selectionchange', schedule)
    scheduleSelection.current = schedule
    return () => {
      scheduleSelection.current = null
      clearTimeout(timer)
      root.removeEventListener('pointerdown', begin)
      root.removeEventListener('click', click)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      document.removeEventListener('selectionchange', schedule)
    }
  }, [body, bodyVersion])

  useEffect(() => {
    if (notes) scheduleSelection.current?.()
  }, [notes])

  useEffect(() => {
    noteRanges.current = (notes ?? []).flatMap(note => {
      const range = annotationRange(body.current, note.anchor)
      return range ? [{ note, range }] : []
    })
    const registry = window.CSS?.highlights
    if (registry && typeof Highlight === 'function' && noteRanges.current.length) {
      registry.set('inbox-annotations', new Highlight(...noteRanges.current.map(({ range }) => range)))
    }
    return () => {
      noteRanges.current = []
      registry?.delete('inbox-annotations')
      clearTimeout(focusTimer.current)
      registry?.delete('inbox-annotations-focus')
    }
  }, [body, bodyVersion, notes])

  const inlineAnchor = draft?.anchor ?? null
  const fromStart = Boolean(draft?.fromStart)
  const virtualRef = useMemo(() => {
    if (!inlineAnchor) return null
    let range
    return {
      current: {
        contextElement: body.current,
        getBoundingClientRect() {
          if (!range || range.collapsed) range = annotationRange(body.current, inlineAnchor)
          return range ? visibleLine(range, panel.current, fromStart) : new DOMRect()
        }
      }
    }
  }, [body, bodyVersion, fromStart, inlineAnchor, panel])

  function clearSelection() {
    if (selectedRange(body.current)) document.getSelection().removeAllRanges()
  }

  function openInline(note, options) {
    setFailure('')
    setDraft({ ...note, originalNote: note.note, ...options })
    setScreen('inline')
  }

  function closeInline() {
    clearSelection()
    setDeleting(null)
    setScreen(null)
  }

  function confirmDeletion(note, fromInline = false) {
    clearSelection()
    setFailure('')
    setDeleting(note)
    if (!fromInline) setScreen('delete')
  }

  function retryNotes() {
    setLoadFailure('')
    setAttempt(value => value + 1)
  }

  function openList() {
    clearSelection()
    setDeleting(null)
    setFailure('')
    setScreen('list')
  }

  function edit(note) {
    setFailure('')
    setDraft(note ?? { note: '', anchor: null })
    setScreen('edit')
  }

  async function save(event) {
    event.preventDefault()
    const note = draft.note.trim()
    if (!note || !notes || busy) return
    setBusy(true)
    setFailure('')
    try {
      const saved = draft.id
        ? await api(path + '/' + draft.id, { method: 'PATCH', value: { note } })
        : await api(path, { method: 'POST', value: { note, anchor: draft.anchor } })
      setNotes(current => draft.id ? current.map(item => item.id === saved.id ? saved : item) : [saved, ...current])
      setFeedback('批注已保存')
      onUpdate()
      if (inline) closeInline()
      else setScreen(draft.id ? 'list' : null)
    } catch (error) {
      onError(error, setFailure)
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    if (!deleting || busy) return
    setBusy(true)
    setFailure('')
    try {
      await api(path + '/' + deleting.id, { method: 'DELETE' })
      setNotes(current => current.filter(note => note.id !== deleting.id))
      setFeedback('批注已删除')
      onUpdate()
      if (inline) closeInline()
      else openList()
    } catch (error) {
      onError(error, setFailure)
    } finally {
      setBusy(false)
    }
  }

  function locate(anchor) {
    const range = annotationRange(body.current, anchor)
    const container = panel.current
    const firstLine = range?.getClientRects()[0]
    if (!firstLine || !container) {
      setFailure('这段原文可能已更新，批注中仍保留原文摘录。')
      return
    }
    setScreen(null)
    requestAnimationFrame(() => {
      const top = range.getClientRects()[0]?.top
      if (top === undefined || !container.isConnected) return
      const header = container.querySelector('.detail-tools')
      const inset = (header?.offsetHeight ?? 0) + 14
      container.scrollBy({
        top: top - container.getBoundingClientRect().top - inset,
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
      })
      container.focus({ preventScroll: true })
      const registry = window.CSS?.highlights
      if (registry && typeof Highlight === 'function') {
        clearTimeout(focusTimer.current)
        registry.set('inbox-annotations-focus', new Highlight(range))
        focusTimer.current = window.setTimeout(() => registry.delete('inbox-annotations-focus'), 1400)
      }
    })
  }

  return <div className="annotation-tools">
    <Button type="button" variant="outline" size="sm" disabled={busy} onClick={openList}>
      <MessageSquareText size={16} aria-hidden />批注{notes?.length > 0 && `（${notes.length}）`}
    </Button>
    <span className="sr-only" role="status">{feedback}</span>
    {draft?.anchor && <Popover.Root open={inline} onOpenChange={open => { if (!open) setScreen(null) }}>
      <Popover.Anchor virtualRef={virtualRef} />
      <Popover.Portal>
        <Popover.Content className="annotation-popover" aria-label={draft.id ? '编辑批注' : '写批注'}
          sideOffset={9} collisionPadding={12} hideWhenDetached
          onOpenAutoFocus={event => {
            event.preventDefault()
            if (draft.focusOnOpen) inlineInput.current?.focus({ preventScroll: true })
          }}
          onCloseAutoFocus={event => event.preventDefault()}
          onFocusOutside={event => event.preventDefault()}
          onPointerDownOutside={event => {
            if (busy || inlineDirty || deleting) event.preventDefault()
          }}
          onEscapeKeyDown={event => {
            event.preventDefault()
            if (!busy) closeInline()
          }}>
          {deleting ? <>
            <p className="annotation-delete-prompt">删除这条批注？</p>
            {failure && <p className="annotation-error" role="alert">{failure}</p>}
            <div className="annotation-dialog-actions">
              <Button type="button" variant="ghost" size="sm" autoFocus disabled={busy}
                onClick={() => { setDeleting(null); setFailure('') }}>取消删除</Button>
              <Button type="button" variant="danger" size="sm" disabled={busy} onClick={remove}>
                {busy ? '正在删除…' : '确认删除'}
              </Button>
            </div>
          </> : <form onSubmit={save}>
            <textarea aria-label="批注内容" ref={inlineInput} rows={3} maxLength={4000}
              placeholder="写下批注…" value={draft.note} readOnly={busy}
              onPointerDown={clearSelection}
              onChange={event => setDraft({ ...draft, note: event.target.value })} />
            {failure && <p className="annotation-error" role="alert">{failure}</p>}
            <div className="annotation-dialog-actions">
              {draft.id && <Button type="button" className="annotation-delete-button" variant="ghost" size="sm" disabled={busy}
                onClick={() => confirmDeletion(draft, true)}>删除批注</Button>}
              <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={closeInline}>取消</Button>
              <Button type="submit" size="sm" disabled={!draft.note.trim() || busy}>
                {busy ? '正在保存…' : draft.id ? '保存修改' : '保存批注'}
              </Button>
            </div>
          </form>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>}
    <Modal open={Boolean(screen && !inline)} onClose={() => {
      if (busy) return
      setDeleting(null)
      setScreen(null)
    }}
      title={screen === 'edit' ? (draft.id ? '编辑批注' : '写批注') : screen === 'delete' ? '删除批注？' : '阅读批注'}
      description={screen === 'edit' ? (draft.anchor ? '为选中的原文记下想法。' : '为整篇待办记下想法。')
        : screen === 'delete' ? '删除后无法恢复这条批注。' : '选中正文即可在原文旁写批注。'}>
      {screen === 'list' && <>
        {loadFailure ? <div className="annotation-actions">
          <p role="alert">{loadFailure}</p>
          <Button type="button" variant="outline" size="sm" onClick={retryNotes}>重试</Button>
        </div> : notes ? <>
          <div className="annotation-list">
            {notes.length === 0 && <p className="muted">还没有批注。</p>}
            {notes.map(note => <article className="annotation-card" key={note.id}>
              <div className="annotation-card-meta">
                <span>{note.anchor ? '原文批注' : '整篇批注'}</span>
                <time dateTime={new Date(note.createdAt).toISOString()}>{date.format(note.createdAt)}</time>
              </div>
              {note.anchor && <blockquote>{note.anchor.quote}</blockquote>}
              <p>{note.note}</p>
              <div className="annotation-actions">
                {note.anchor && <Button type="button" variant="outline" size="sm" onClick={() => locate(note.anchor)}>定位原文</Button>}
                <Button type="button" variant="ghost" size="sm" onClick={() => edit(note)}>编辑</Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => confirmDeletion(note)}>删除</Button>
              </div>
            </article>)}
          </div>
          <div className="annotation-dialog-actions">
            <Button type="button" onClick={() => edit(null)}><Plus size={16} aria-hidden />添加整篇批注</Button>
          </div>
        </> : <p className="annotation-loading" role="status">正在读取批注…</p>}
      </>}
      {screen === 'edit' && <form className="annotation-editor" onSubmit={save}>
        {draft.anchor && <blockquote>{draft.anchor.quote}</blockquote>}
        <label htmlFor="annotation-note">批注内容</label>
        <textarea autoFocus id="annotation-note" rows={5} maxLength={4000} required value={draft.note}
          placeholder="记下此刻的想法…" onChange={event => setDraft({ ...draft, note: event.target.value })} />
        <div className="annotation-dialog-actions">
          <Button type="button" variant="outline" disabled={busy} onClick={openList}>取消</Button>
          <Button type="submit" disabled={!draft.note.trim() || !notes || busy}>{busy ? '正在保存…' : '保存批注'}</Button>
        </div>
        {loadFailure && <p className="annotation-error" role="alert">{loadFailure}</p>}
      </form>}
      {screen === 'delete' && <div className="annotation-dialog-actions">
        <Button type="button" variant="outline" disabled={busy} onClick={openList}>取消</Button>
        <Button type="button" variant="danger" disabled={busy} onClick={remove}>删除批注</Button>
      </div>}
      {failure && <p className="annotation-error" role="alert">{failure}</p>}
    </Modal>
  </div>
}
