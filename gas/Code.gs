const KEYWORD = '待办事项'
const SUBJECT_LIMIT = 900
const STATE_KEY = 'AI_INBOX_CURSOR_V1'
const DAY = 86400000
const MAX_FILE_BYTES = 2 * 1024 * 1024
const MAX_TOTAL_BYTES = 4 * 1024 * 1024
const MAX_FILES = 8
const MAX_ARCHIVE_BYTES = 25 * 1024 * 1024
const MAX_ARCHIVES_TOTAL = 48 * 1024 * 1024
const CHUNK_CHARS = 2 * 1024 * 1024
const MAX_TEXT = 240000
const MAX_SHIP_BYTES = 8 * 1024 * 1024

function installTrigger() {
  config_()
  const replacement = ScriptApp.newTrigger('scheduledSync').timeBased().everyMinutes(5).create()
  for (const trigger of ScriptApp.getProjectTriggers()) {
    if (trigger.getHandlerFunction() === 'scheduledSync' && trigger.getUniqueId() !== replacement.getUniqueId()) {
      ScriptApp.deleteTrigger(trigger)
    }
  }
  console.log('AI Inbox: installed 5-minute trigger')
}

function removeTrigger() {
  for (const trigger of ScriptApp.getProjectTriggers()) {
    if (trigger.getHandlerFunction() === 'scheduledSync') ScriptApp.deleteTrigger(trigger)
  }
}

function scheduledSync() {
  runSync_(false)
}

function syncNow() {
  runSync_(false)
}

// Re-scan historical mail, retaining the Gmail IDs and user state already saved by the server.
function recoverHistory() {
  runSync_(true)
}

// Does not access Gmail or send mail data.
function checkConnection() {
  post_(config_(), '/check', {})
  console.log('AI Inbox: signed HTTPS request accepted')
}

function config_() {
  const props = PropertiesService.getScriptProperties()
  const destination = props.getProperty('INBOX_ORIGIN') || ''
  const secret = props.getProperty('INBOX_GAS_SECRET') || ''
  const days = Number(props.getProperty('INITIAL_LOOKBACK_DAYS') || '30')
  const url = /^(https:\/\/[a-z0-9.-]+(?::[0-9]{1,5})?)(\/[a-z0-9][a-z0-9-]{0,47})?$/.exec(destination)
  if (!url || !/^[a-f0-9]{64}$/.test(secret) ||
      !Number.isInteger(days) || days < 1 || days > 3650) throw new Error('AI Inbox: invalid_config')
  const allow = (props.getProperty('INBOX_SENDER_ALLOWLIST') || '').toLowerCase().split(/[\s,;]+/).filter(Boolean)
  return { props, origin: url[1], prefix: url[2] || '', secret, days, allow }
}

function post_(config, endpoint, value) {
  const path = config.prefix + '/api/gas' + endpoint
  const body = JSON.stringify(value)
  if (body.length > MAX_SHIP_BYTES) throw new Error('invalid_message')
  for (let attempt = 0; attempt < 3; attempt++) {
    const timestamp = String(Math.floor(Date.now() / 1000))
    const nonce = Utilities.getUuid().replace(/-/g, '').toLowerCase()
    const canonical = ['v1', timestamp, nonce, 'POST', path, body].join('\n')
    const digest = Utilities.computeHmacSha256Signature(canonical, config.secret, Utilities.Charset.UTF_8)
      .map((byte) => ('0' + (byte & 255).toString(16)).slice(-2)).join('')
    let response
    try {
      response = UrlFetchApp.fetch(config.origin + path, {
        method: 'post', contentType: 'application/json; charset=utf-8', payload: body,
        muteHttpExceptions: true, followRedirects: false, validateHttpsCertificates: true,
        headers: { 'X-Inbox-Timestamp': timestamp, 'X-Inbox-Nonce': nonce, 'X-Inbox-Signature': 'v1=' + digest }
      })
    } catch (_error) {
      if (attempt === 2) throw new Error('server_request')
    }
    if (response) {
      const status = response.getResponseCode()
      if (status >= 200 && status < 300) {
        try { return JSON.parse(response.getContentText()) } catch (_) { throw new Error('server_request') }
      }
      if (status !== 429 && status < 500) {
        console.warn('AI Inbox: endpoint rejected request (HTTP ' + status + ')')
        throw new Error(status === 413 || status === 400 ? 'invalid_message' : 'server_request')
      }
    }
    if (attempt < 2) Utilities.sleep(750 * Math.pow(2, attempt))
  }
  throw new Error('server_request')
}

function isMissing_(error) {
  return /\b404\b|requested entity was not found/i.test(String(error && error.message))
}

function isBadPage_(error) {
  return /\b400\b|invalid (?:argument|page token)/i.test(String(error && error.message))
}

function gmail_(call, recoverable) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return call()
    } catch (error) {
      if (recoverable && recoverable(error)) return null
      const retryable = /\b(?:429|500|502|503|504)\b|rate limit|backend error|internal error/i.test(String(error && error.message))
      if (!retryable || attempt === 2) throw new Error('gmail_request')
      Utilities.sleep(600 * Math.pow(2, attempt))
    }
  }
}

function beginBackfill_(config, since) {
  const profile = gmail_(() => Gmail.Users.getProfile('me'))
  return { mode: 'search', from: Math.max(0, since), until: Date.now(), historyId: String(profile.historyId) }
}

function save_(config, state) {
  config.props.setProperty(STATE_KEY, JSON.stringify(state))
  return state
}

function runSync_(forceRecovery) {
  const lock = LockService.getScriptLock()
  if (!lock.tryLock(1000)) return console.log('AI Inbox: another sync is running')
  let config
  let requested = 0
  try {
    config = config_()
    const queue = post_(config, '/check', {})
    requested = queue.requested
    post_(config, '/status', { phase: 'running', requested })
    const initial = Date.now()
    let state = JSON.parse(config.props.getProperty(STATE_KEY) || 'null')
    if (!state || forceRecovery) state = save_(config, beginBackfill_(config, initial - config.days * DAY))
    let count = (queue.repairs || []).length ? shipIds_(config, queue.repairs, true) : 0
    let finished = false
    for (let page = 0; page < 6 && Date.now() - initial < 140000 && !finished; page++) {
      const result = state.mode === 'search' ? searchPage_(config, state) : historyPage_(config, state)
      state = save_(config, result.state)
      count += result.count || 0
      finished = result.finished || false
    }
    post_(config, '/status', { phase: finished ? 'success' : 'working', requested })
    console.log(JSON.stringify({ service: 'AI Inbox', state: finished ? 'success' : 'working', imported: count }))
  } catch (error) {
    const description = String(error && error.message)
    const code = ['gmail_request', 'server_request', 'invalid_message', 'invalid_config'].includes(description)
      ? description : 'sync_failed'
    const locations = String(error && error.stack || '').split(/\r?\n/).slice(1, 7)
      .map((frame) => /\bat\s+([A-Za-z_][A-Za-z_0-9]*)\s*\([^)]*?:(\d+):(\d+)\)/.exec(frame))
      .filter(Boolean).map((match) => match[1] + ':' + match[2] + ':' + match[3])
    const kind = error instanceof TypeError ? 'TypeError' : error instanceof RangeError ? 'RangeError' : error instanceof SyntaxError ? 'SyntaxError' : 'Error'
    console.warn(JSON.stringify({ service: 'AI Inbox', error: code, kind, locations }))
    if (config) {
      try { post_(config, '/status', { phase: 'error', requested, error: code }) } catch (_) { /* Preserve the original code. */ }
    }
    throw new Error('AI Inbox: ' + code)
  } finally {
    lock.releaseLock()
  }
}

function searchPage_(config, state) {
  const args = {
    q: 'after:' + Math.max(0, Math.floor(state.from / 1000) - 1) + ' before:' + (Math.floor(state.until / 1000) + 1),
    maxResults: 30, includeSpamTrash: false
  }
  if (state.pageToken) args.pageToken = state.pageToken
  const response = gmail_(() => Gmail.Users.Messages.list('me', args), (error) => Boolean(state.pageToken) && isBadPage_(error))
  if (!response) {
    delete state.pageToken
    return { state }
  }
  const count = shipIds_(config, (response.messages || []).map((message) => message.id))
  if (response.nextPageToken) return { state: { ...state, pageToken: response.nextPageToken }, count }
  return { state: { mode: 'history', historyId: state.historyId, coveredAt: state.until }, count }
}

function historyPage_(config, state) {
  const since = state.since || Date.now()
  const args = { startHistoryId: state.historyId, historyTypes: ['messageAdded'], maxResults: 30 }
  if (state.pageToken) args.pageToken = state.pageToken
  let problem
  const response = gmail_(() => Gmail.Users.History.list('me', args), (error) => {
    if (isMissing_(error)) problem = 'expired'
    else if (state.pageToken && isBadPage_(error)) problem = 'page'
    return Boolean(problem)
  })
  if (problem === 'expired') return { state: beginBackfill_(config, state.coveredAt - 2 * DAY) }
  if (problem === 'page') {
    delete state.pageToken
    return { state }
  }
  const ids = (response.history || []).flatMap((entry) => (entry.messagesAdded || []).map((added) => added.message.id))
  const count = shipIds_(config, ids)
  if (response.nextPageToken) return { state: { ...state, since, pageToken: response.nextPageToken }, count }
  return {
    state: { mode: 'history', historyId: String(response.historyId || state.historyId), coveredAt: since },
    count, finished: true
  }
}

function shipIds_(config, ids, repair = false) {
  const unique = [...new Set(ids)]
  let count = 0
  for (let start = 0; start < unique.length; start += 100) {
    const matches = []
    for (const id of unique.slice(start, start + 100)) {
      const meta = gmail_(() => Gmail.Users.Messages.get('me', id, { format: 'metadata', metadataHeaders: ['Subject', 'From'] }), isMissing_)
      if (!meta || (meta.labelIds || []).some((label) => ['DRAFT', 'SPAM', 'TRASH'].includes(label))) continue
      const subject = header_(meta.payload, 'subject')
      const from = header_(meta.payload, 'from')
      const address = (/<([^<>]+)>\s*$/.exec(from)?.[1] || from).trim().toLowerCase()
      if (subject.includes(KEYWORD) && (!(config.allow || []).length || config.allow.includes(address))) matches.push({ id, subject })
    }
    if (!matches.length) continue
    const known = repair ? new Set() : new Set(post_(config, '/known', { ids: matches.map((match) => match.id) }).ids)
    for (const { id, subject } of matches) {
      if (known.has(id)) continue
      const message = gmail_(() => Gmail.Users.Messages.get('me', id, { format: 'full' }), isMissing_)
      if (!message) continue
      const receipt = post_(config, '/message', convert_(message, subject))
      if (receipt.inserted) count++
      if (receipt.pendingArchives?.length) {
        try { sendArchives_(config, message, receipt.pendingArchives) }
        catch (_) { console.warn('AI Inbox: archive upload will resume on the next sync') }
      }
    }
  }
  return count
}

function header_(part, name) {
  const match = (part?.headers || []).find((item) => item?.name?.toLowerCase() === name)
  return typeof match?.value === 'string' ? match.value : ''
}

function mailPartBytes_(id, part) {
  const body = part.body || {}
  const data = body.data || (body.attachmentId && gmail_(() => Gmail.Users.Messages.Attachments.get('me', id, body.attachmentId)).data)
  if (!data) return []
  if (Array.isArray(data)) {
    if (!data.every((byte) => Number.isInteger(byte) && byte >= -128 && byte <= 255)) throw new Error('invalid_message')
    return data.map((byte) => byte > 127 ? byte - 256 : byte)
  }
  if (typeof data !== 'string') {
    console.warn('AI Inbox: unexpected MIME data type ' + typeof data)
    throw new Error('invalid_message')
  }
  const encoded = data.replace(/[\t\r\n ]/g, '').replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '')
  if (!encoded) return []
  if (encoded.length % 4 === 1 || /[^A-Za-z0-9+/]/.test(encoded)) {
    console.warn('AI Inbox: invalid MIME base64 shape')
    throw new Error('invalid_message')
  }
  try {
    return Utilities.base64Decode(encoded + '='.repeat((4 - encoded.length % 4) % 4))
  } catch (_) {
    console.warn('AI Inbox: MIME base64 decoder rejected normalized data')
    throw new Error('invalid_message')
  }
}

function readPart_(id, part) {
  const charsetMatch = /charset\s*=\s*["']?([^;"'\s]+)/i.exec(header_(part, 'content-type'))
  const bytes = mailPartBytes_(id, part)
  const blob = Utilities.newBlob(bytes.slice(0, MAX_TEXT * 4))
  const charset = charsetMatch ? charsetMatch[1] : 'UTF-8'
  try { return blob.getDataAsString(charset) } catch (_) { return blob.getDataAsString('UTF-8') }
}

function collectParts_(part, result) {
  const mime = String(part.mimeType || '').toLowerCase()
  const disposition = header_(part, 'content-disposition')
  if (part.filename || /^attachment\b/i.test(disposition)) {
    if (!/^inline\b/i.test(disposition)) result.files.push(part)
    return
  }
  if (mime === 'text/plain') result.plain.push(part)
  if (mime === 'text/html') result.html.push(part)
  for (const child of part.parts || []) collectParts_(child, result)
}

function clip_(value, limit) {
  return value.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '')
}

function parseProtocol_(value) {
  const lines = value.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n')
  const fields = {}
  let index = 0
  while (index < lines.length && !lines[index].trim()) index++
  const start = index
  for (; index < Math.min(start + 12, lines.length); index++) {
    const line = lines[index].trim().replace(/\*\*/g, '')
    const field = /^(来源|分类|类型|优先级|摘要|预计阅读时间)\s*[：:]\s*(.+)$/.exec(line)
    if (field) {
      fields[field[1]] = field[2].trim()
    } else if (/^正文\s*[：:]?$/.test(line) && index > start) {
      index++
      break
    } else if (line || index === start) {
      break
    }
  }
  return { fields, body: lines.slice(index === start ? 0 : index).join('\n').trim() }
}

function convert_(message, subject) {
  const parts = { plain: [], html: [], files: [] }
  collectParts_(message.payload, parts)
  const text = parts.plain.map((part) => readPart_(message.id, part)).join('\n\n')
  const originalHtml = parts.html.map((part) => readPart_(message.id, part)).join('\n')
  const html = text.trim() ? '' : originalHtml
  const protocolText = html ? html
    .replace(/<!--[\s\S]*?-->|<(script|style|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<\s*br\b[^>]*>|<\/(?:p|div|li|h[1-6])\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '').replace(/&nbsp;|&#160;/gi, ' ').replace(/&amp;/gi, '&') : text
  const { fields, body } = parseProtocol_(protocolText)
  const sender = clip_(header_(message.payload, 'from'), 300)
  const attachments = []
  const omittedAttachments = []
  const archiveParts = []
  let archiveBytes = 0
  let used = 0
  let skipped = 0
  for (let index = 0; index < parts.files.length; index++) {
    const part = parts.files[index]
    const size = Number((part.body || {}).size || 0)
    const name = clip_(String(part.filename || "附件").trim() || "附件", 180)
    if (/\.zip$/i.test(name) && size > 0 && size <= MAX_ARCHIVE_BYTES && archiveBytes + size <= MAX_ARCHIVES_TOTAL && attachments.length + archiveParts.length < MAX_FILES) {
      archiveParts.push({ key: String(index), name, size })
      archiveBytes += size
      continue
    }
    if (attachments.length + archiveParts.length >= MAX_FILES || /\.zip$/i.test(name) || size > MAX_FILE_BYTES || used + size > MAX_TOTAL_BYTES) {
      skipped++
      if (omittedAttachments.length < 100) omittedAttachments.push({ name, size })
      continue
    }
    const bytes = mailPartBytes_(message.id, part)
    if (bytes.length > MAX_FILE_BYTES || used + bytes.length > MAX_TOTAL_BYTES) {
      skipped++
      if (omittedAttachments.length < 100) omittedAttachments.push({ name, size })
      continue
    }
    used += bytes.length
    attachments.push({ name, contentBase64: Utilities.base64Encode(bytes) })
  }
  const kind = ['阅读', '执行', '思考', '学习', '收藏', '技术'].includes(fields.类型) ? fields.类型 : '阅读'
  const priority = ['高', '普通', '低'].includes(fields.优先级) ? fields.优先级 : '普通'
  const title = subject.replace(/^(?:【待办事项】|\[待办事项\]|待办事项(?=[\s:：–—-]))[\s:：–—-]*/, '')
  const subjectStart = Math.max(0, subject.indexOf(KEYWORD) + KEYWORD.length - SUBJECT_LIMIT)
  return {
    gmailId: message.id, gmailThreadId: message.threadId, subject: clip_(subject.slice(subjectStart), SUBJECT_LIMIT),
    title: clip_(title.trim(), 300) || '未命名待办',
    body: html ? '' : clip_(body, MAX_TEXT), summary: clip_(fields.摘要 || '', 2000),
    sender, source: clip_(fields.来源 || '未知来源', 80), category: clip_(fields.分类 || '未分类', 32),
    kind, priority, receivedAt: Number(message.internalDate) || Date.now(), html: clip_(html, MAX_TEXT),
    originalSubject: clip_(subject,12000), originalText: clip_(text, MAX_TEXT), originalHtml: clip_(originalHtml, MAX_TEXT),
    archiveParts, omittedAttachments, originFormat: html ? 'html' : 'markdown', attachments, skippedAttachments: skipped,
    truncated: text.length > MAX_TEXT || originalHtml.length > MAX_TEXT || subject.length > 12000 ||
      [...parts.plain, ...parts.html].some((part) => Number((part.body || {}).size) > MAX_TEXT * 4)
  }
}



function sendArchives_(config, message, requests) {
  const parts = { plain: [], html: [], files: [] }
  collectParts_(message.payload, parts)
  for (const file of requests) {
    const part = parts.files[Number(file.key)]
    if (!part) throw new Error('invalid_message')
    const body = part.body || {}
    const current = body.data || (body.attachmentId && gmail_(() => Gmail.Users.Messages.Attachments.get('me',message.id,body.attachmentId)).data)
    const encoded = typeof current === 'string' ? current.replace(/[\r\n\t ]/g,'') : Array.isArray(current) ? Utilities.base64Encode(current) : ''
    if (!encoded || Math.floor(encoded.replace(/=+$/, '').length * 3 / 4) !== Number(body.size)) throw new Error('invalid_message')
    const already = new Set(file.received || [])
    for (let offset = 0, index = 0; offset < encoded.length; offset += CHUNK_CHARS, index++) {
      if (!already.has(index)) {
        post_(config, '/archive-part', { gmailId: message.id, key: file.key, index, data: encoded.slice(offset,offset+CHUNK_CHARS) })
      }
    }
  }
}
