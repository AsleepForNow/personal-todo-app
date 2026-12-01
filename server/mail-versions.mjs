import { hashToken } from './security.mjs'

const resendWindow = 5 * 60 * 1000
const excerptLength = 240
const attachmentNote = /[,，。.!！]\s*(?:详见|请见|请查看)附件[。.!！]?\s*$/u

function compact(text) {
  return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
}

export function describeMailVersion(sender, subject, body, hasFiles) {
  const mailbox = (/<([^<>]+)>\s*$/.exec(sender)?.[1] || sender).trim().toLowerCase()
  if (!/^[^\s<>@]+@[^\s<>@]+$/.test(mailbox) || !subject?.trim()) return null

  const [opening, ...remaining] = body.trim().split(/\r?\n/)
  const lead = compact(opening.replace(attachmentNote, '').split(/[。！？!?]|\.\s/)[0])
  if (lead.length < 20 || lead.length > 180) return null

  const content = remaining.join('\n').trim()
  const heading = /^#{1,6}\s+([^\n(（]+)/m.exec(content)?.[1]
  const topic = heading ? compact(heading) : ''
  const document = compact(content)
  const normalizedBody = body.normalize('NFC').replace(/\r\n/g, '\n').trim()
  return {
    key: hashToken(JSON.stringify([mailbox, subject.normalize('NFKC').trim(), lead])),
    body: !hasFiles ? hashToken(normalizedBody) : null,
    prefix: !hasFiles && document.length >= excerptLength ? hashToken(document.slice(0, excerptLength)) : null,
    length: document.length,
    cover: hasFiles && !content && attachmentNote.test(opening),
    document: !hasFiles && document.length >= 120 && topic.length >= 6 && lead.includes(topic)
  }
}

export function findMailVersionGroup(db, receivedAt, version) {
  if (!version) return null
  const nearby = db.prepare(`SELECT id, duplicate_of, mail_version, sender, original_subject, body, deleted_at,
      (skipped_attachments>0 OR EXISTS(SELECT 1 FROM attachments WHERE task_id=t.id)
        OR EXISTS(SELECT 1 FROM archive_upload WHERE task_id=t.id)) AS has_files
    FROM tasks t WHERE gmail_id IS NOT NULL AND received_at BETWEEN ? AND ? ORDER BY id`)
    .all(receivedAt - resendWindow, receivedAt + resendWindow)
  const groups = new Map()
  for (const row of nearby) {
    const other = row.mail_version ? JSON.parse(row.mail_version) :
      !row.deleted_at && describeMailVersion(row.sender, row.original_subject, row.body, row.has_files)
    if (other?.key !== version.key) continue
    const groupId = row.duplicate_of ?? row.id
    const match = groups.get(groupId) ?? { text: false, cover: false, hasText: false }
    const sameBody = version.body && version.body === other.body
    const sameExcerpt = version.document && other.document && version.prefix && version.prefix === other.prefix
      && Math.min(version.length, other.length) <= 320 && Math.abs(version.length - other.length) >= 60
    match.text ||= Boolean(sameBody || sameExcerpt)
    match.cover ||= version.cover && other.document || version.document && other.cover
    match.hasText ||= Boolean(other.body)
    groups.set(groupId, match)
  }
  const matches = [...groups].filter(([, match]) => match.text || (match.cover && (version.cover || !match.hasText)))
  return matches.length === 1 ? matches[0][0] : null
}
