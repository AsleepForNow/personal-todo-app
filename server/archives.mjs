import { z } from 'zod'
import yauzl from 'yauzl'
import { extname } from 'node:path'
import { crc32 } from 'node:zlib'
import { cleanHtml, safeFilename } from './contracts.mjs'

export const CHUNK_BYTES = 1536 * 1024
const ZIP_LIMIT = 25 * 1024 * 1024
const MAIL_ARCHIVE_LIMIT = 48 * 1024 * 1024
const MAX_ENTRIES = 550
const ARCHIVE_READ_LIMIT = 80 * 1024 * 1024
const FILE_LIMIT = 16 * 1024 * 1024
export const ARCHIVE_TEXT_LIMIT = 220000
const gmailId = z.string().regex(/^[a-fA-F0-9]{1,40}$/)
const key = z.string().regex(/^[0-9.]{1,50}$/)
const filename = z.string().trim().min(1).max(180)
export const archiveParts = z.array(z.object({
  key, name: filename.refine(name => /\.zip$/i.test(name)), size: z.number().int().positive().max(ZIP_LIMIT)
}).strict()).max(8).superRefine((items, ctx) => {
  if (new Set(items.map(p => p.key)).size !== items.length || items.reduce((sum, p) => sum + p.size, 0) > MAIL_ARCHIVE_LIMIT) {
    ctx.addIssue({ code: 'custom', message: 'Invalid ZIP manifest' })
  }
})
export const archiveChunk = z.object({
  gmailId, key, index: z.number().int().min(0).max(Math.ceil(ZIP_LIMIT / CHUNK_BYTES) - 1),
  data: z.string().min(2).max(CHUNK_BYTES / 3 * 4).regex(/^[A-Za-z0-9+/_-]+={0,2}$/)
}).strict()

export function installReadingTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS archive_upload (
      task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      part TEXT NOT NULL, name TEXT NOT NULL, size INTEGER NOT NULL,
      attachment_id INTEGER REFERENCES attachments(id) ON DELETE CASCADE,
      PRIMARY KEY(task_id, part)
    );
    CREATE TABLE IF NOT EXISTS archive_chunk (
      task_id INTEGER NOT NULL, part TEXT NOT NULL, chunk_no INTEGER NOT NULL,
      content BLOB NOT NULL, PRIMARY KEY(task_id,part,chunk_no),
      FOREIGN KEY(task_id,part) REFERENCES archive_upload(task_id,part) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS reading_job (
      task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL DEFAULT 1, local_revision INTEGER NOT NULL DEFAULT 0,
      ai_revision INTEGER NOT NULL DEFAULT 0, attempted_at INTEGER NOT NULL DEFAULT 0,
      failures INTEGER NOT NULL DEFAULT 0, ai_error TEXT,
      layout TEXT, local_error TEXT, base_title TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS archive_index (
      attachment_id INTEGER PRIMARY KEY REFERENCES attachments(id) ON DELETE CASCADE,
      ignored INTEGER NOT NULL DEFAULT 0, error TEXT
    );
    CREATE TABLE IF NOT EXISTS archive_entry (
      id INTEGER PRIMARY KEY, attachment_id INTEGER NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
      path TEXT NOT NULL, kind TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL,
      text TEXT, content BLOB, UNIQUE(attachment_id,path)
    );
  `)
}

export function queueReading(db, taskId, title, invalidate = false) {
  db.prepare(`INSERT INTO reading_job(task_id,base_title) VALUES (?,?)
    ON CONFLICT(task_id) DO UPDATE SET revision=revision+1,failures=0,attempted_at=0,ai_error=NULL
    WHERE ?`).run(taskId, title, Number(invalidate))
}

export function registerArchives(db, task, parts, skipped) {
  const deliver = db.prepare('INSERT OR IGNORE INTO archive_upload(task_id,part,name,size,attachment_id) VALUES(?,?,?,?,?)')
  const findLocal = db.prepare('SELECT id FROM attachments WHERE task_id=? AND name=? AND length(content)=?')
  const find = db.prepare('SELECT part,name,size,attachment_id FROM archive_upload WHERE task_id=? AND part=?')
  const received = db.prepare('SELECT chunk_no FROM archive_chunk WHERE task_id=? AND part=? ORDER BY chunk_no')
  db.prepare('UPDATE tasks SET skipped_attachments=? WHERE id=?').run(skipped, task.id)
  return parts.flatMap(item => {
    const name = safeFilename(item.name)
    const existing = findLocal.get(task.id, name, item.size)
    deliver.run(task.id, item.key, name, item.size, existing?.id ?? null)
    const upload = find.get(task.id, item.key)
    if (upload.name !== name || upload.size !== item.size) throw Object.assign(new Error('manifest_mismatch'), { status: 400 })
    return upload.attachment_id ? [] : [{ key: item.key, received: received.all(task.id, item.key).map(row => row.chunk_no) }]
  })
}

export function saveArchiveChunk(db, input) {
  const upload = db.prepare(`SELECT a.*,t.title FROM archive_upload a JOIN tasks t ON t.id=a.task_id
    WHERE t.gmail_id=? AND t.deleted_at IS NULL AND a.part=?`).get(input.gmailId, input.key)
  if (!upload) throw Object.assign(new Error('manifest_missing'), { status: 400 })
  if (upload.attachment_id) return { complete: true }
  const last = Math.ceil(upload.size / CHUNK_BYTES) - 1
  const expected = input.index === last ? upload.size - last * CHUNK_BYTES : CHUNK_BYTES
  const content = Buffer.from(input.data, 'base64url')
  const canonical = input.data.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  if (input.index > last || content.length !== expected || content.toString('base64url') !== canonical) {
    throw Object.assign(new Error('chunk_mismatch'), { status: 400 })
  }
  db.prepare('INSERT OR IGNORE INTO archive_chunk VALUES(?,?,?,?)').run(upload.task_id, upload.part, input.index, content)
  const count = db.prepare('SELECT count(*) AS n FROM archive_chunk WHERE task_id=? AND part=?').get(upload.task_id, upload.part).n
  if (count !== last + 1) return { complete: false }
  const chunks = db.prepare('SELECT content FROM archive_chunk WHERE task_id=? AND part=? ORDER BY chunk_no').all(upload.task_id, upload.part)
  const complete = Buffer.concat(chunks.map(row => row.content), upload.size)
  const result = db.prepare('INSERT INTO attachments(task_id,name,content) VALUES(?,?,?)').run(upload.task_id, upload.name, complete)
  db.prepare('UPDATE archive_upload SET attachment_id=? WHERE task_id=? AND part=?').run(result.lastInsertRowid, upload.task_id, upload.part)
  db.prepare('DELETE FROM archive_chunk WHERE task_id=? AND part=?').run(upload.task_id, upload.part)
  queueReading(db, upload.task_id, upload.title, true)
  return { complete: true }
}

export function nextReading(db, time = Date.now(), model = false) {
  return db.prepare(`SELECT j.*, t.title, t.body, t.summary, t.original_subject FROM reading_job j JOIN tasks t ON t.id=j.task_id
    WHERE t.deleted_at IS NULL AND t.duplicate_of IS NULL AND (j.local_revision<j.revision OR (? AND j.ai_revision<j.revision AND j.attempted_at<=?
      AND NOT EXISTS (SELECT 1 FROM archive_upload a WHERE a.task_id=j.task_id AND a.attachment_id IS NULL)))
    ORDER BY (j.local_revision<j.revision) DESC, j.task_id ASC LIMIT 1`).get(Number(model), time)
}

function archivePath(name) {
  if (name.length > 500 || /[\u0000-\u001f\u007f\\:]/.test(name) || name.startsWith('/')) return null
  const parts = name.split('/')
  if (parts.some(part => !part || part === '.' || part === '..' || part === '__MACOSX' || part === '.DS_Store')) return null
  return parts.join('/')
}

function imageType(path, b) {
  switch (extname(path).toLowerCase()) {
    case '.png': return b.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')) ? 'image/png' : ''
    case '.jpeg':
    case '.jpg': return b.subarray(0,3).equals(Buffer.from('ffd8ff','hex')) ? 'image/jpeg' : ''
    case '.gif': return ['GIF87a','GIF89a'].includes(b.toString('ascii',0,6)) ? 'image/gif' : ''
    case '.webp': return b.toString('ascii',0,4)==='RIFF' && b.toString('ascii',8,12)==='WEBP' ? 'image/webp' : ''
    default: return ''
  }
}

function utfText(content) {
  const bom = content.subarray(0,2).toString('hex')
  const encoding = bom === 'fffe' ? 'utf-16le' : bom === 'feff' ? 'utf-16be' : 'utf-8'
  return new TextDecoder(encoding).decode(content).slice(0, ARCHIVE_TEXT_LIMIT)
}

function safeDocument(html) {
  return cleanHtml(html, { localImages: true })
}

export async function extractZip(buffer, write) {
  const open = await new Promise((resolve, reject) => yauzl.fromBuffer(Buffer.from(buffer),
    { lazyEntries: true, strictFileNames: true, validateEntrySizes: true, decodeStrings: false },
    (error, zip) => error ? reject(error) : resolve(zip)))
  const seen = new Set()
  let used = 0, ignored = 0
  if (open.entryCount > MAX_ENTRIES) { open.close(); throw new Error('too_many_entries') }
  try {
    await new Promise((resolve,reject) => {
      open.once('error',reject)
      open.once('end',resolve)
      open.on('entry',async entry => {
        try {
          const filename = yauzl.getFileNameLowLevel(entry.generalPurposeBitFlag, entry.fileNameRaw, entry.extraFields, true)
          if (filename.endsWith('/')) { open.readEntry(); return }
          const path = archivePath(filename)
          const ext = path ? extname(path).toLowerCase() : ''
          const text = ['.html','.htm','.md','.markdown','.txt','.csv','.json'].includes(ext)
          const image = ['.png','.jpeg','.jpg','.gif','.webp'].includes(ext)
          const mode = (entry.externalFileAttributes >>> 16) & 0xf000
          if (!path || seen.has(path) || mode === 0xa000 || entry.isEncrypted() || ![0,8].includes(entry.compressionMethod)
            || (!text && !image) || entry.uncompressedSize > FILE_LIMIT || used + entry.uncompressedSize > ARCHIVE_READ_LIMIT
            || (text && entry.uncompressedSize > 3 * ARCHIVE_TEXT_LIMIT)) {
            ignored++; open.readEntry(); return
          }
          const stream = await new Promise((resolveStream,rejectStream) => open.openReadStream(entry,(error,value) =>
            error ? rejectStream(error) : resolveStream(value)))
          const chunks = []
          let size = 0, checksum = 0
          for await (const chunk of stream) {
            size += chunk.length
            if (size > entry.uncompressedSize || size > FILE_LIMIT || used + size > ARCHIVE_READ_LIMIT) {
              stream.destroy()
              throw new Error('invalid_entry_size')
            }
            checksum = crc32(chunk,checksum)
            chunks.push(chunk)
          }
          if(checksum!==entry.crc32)throw new Error('invalid_entry_checksum')
          const content = Buffer.concat(chunks,size)
          used += size
          const mime = image ? imageType(path,content) : ''
          if (image && !mime) { ignored++; open.readEntry(); return }
          seen.add(path)
          const html = ext==='.html' || ext==='.htm'
          const body = text ? utfText(content) : null
          write({ path, kind:image ? 'image' : html ? 'html' : ext==='.md'||ext==='.markdown' ? 'markdown' : 'text',
            mime:mime || 'text/plain', size, text:html ? safeDocument(body) : body, content:image ? content : null })
          open.readEntry()
        } catch (error) { reject(error) }
      })
      open.readEntry()
    })
  } finally { open.close() }
  return ignored
}

