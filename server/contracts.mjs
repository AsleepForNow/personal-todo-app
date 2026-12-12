import { z } from 'zod'
import sanitizeHtml from 'sanitize-html'

const SUBJECT_KEYWORD = '待办事项'
export const MAX_FILE = 2 * 1024 * 1024
export const MAX_FILES_TOTAL = 4 * 1024 * 1024
export const MAX_FILES = 8
export const ERROR_CODES = ['gmail_request', 'server_request', 'invalid_message', 'sync_failed']
const bounded = (length) => z.string().trim().max(length)
const category = bounded(32).min(1)
export const taskKind = z.enum(['阅读', '执行', '思考', '学习', '收藏', '技术'])
const id = z.string().regex(/^[a-fA-F0-9]{1,40}$/)
const bytes = z.string().max(Math.ceil(MAX_FILE / 3) * 4)
  .refine((value) => {
    if (value.length % 4 || /[^A-Za-z0-9+/=]/.test(value)) return false
    const decoded = Buffer.from(value, 'base64')
    return decoded.length <= MAX_FILE && decoded.toString('base64') === value
  })

const taskFields = {
  title: bounded(300).min(1),
  body: z.string().max(240000),
  summary: bounded(2000),
  source: bounded(80).min(1),
  category,
  kind: taskKind,
  priority: z.enum(['高', '普通', '低'])
}
const initialTaskFields = {
  ...taskFields,
  body: taskFields.body.default(''),
  summary: taskFields.summary.default(''),
  source: taskFields.source.default('手动添加'),
  category: taskFields.category.default('未分类'),
  kind: taskFields.kind.default('阅读'),
  priority: taskFields.priority.default('普通')
}
const planning = z.union([z.enum(['', 'long', 'unplanned']), z.iso.date()])

export const task = z.object({
  ...initialTaskFields,
  planning: planning.default(''),
  autoPriority: z.boolean().optional()
}).strict()

export const updateTask = z.object({
  ...taskFields,
  planning,
  autoPriority: z.boolean(),
  completionNote: bounded(240000),
  archiveNote: bounded(4000),
  status: z.enum(['pending', 'completed', 'archived']),
  starred: z.boolean()
}).partial().strict()

export const followUp = z.object({
  title: taskFields.title.optional(),
  planning: planning.default(''),
  completionNote: bounded(240000).optional(),
  copyNoteToBody: z.boolean().default(true)
}).strict().refine(({ title, completionNote }) => Boolean(title || completionNote))

export const annotationNote = z.object({ note: bounded(4000).min(1) }).strict()
export const annotation = annotationNote.extend({
  anchor: z.object({
    quote: z.string().min(1).max(2000).refine((value) => Boolean(value.trim())),
    start: z.number().int().nonnegative().max(240000),
    prefix: z.string().max(40),
    suffix: z.string().max(40)
  }).strict().nullable()
}).strict()

export const message = z.object({
  ...initialTaskFields,
  gmailId: id,
  gmailThreadId: id.optional(),
  subject: z.string().max(900).refine((value) => value.includes(SUBJECT_KEYWORD)),
  originalSubject: z.string().max(12000).optional(),
  originalText: z.string().max(240000).optional(),
  originalHtml: z.string().max(240000).optional(),
  omittedAttachments: z.array(z.object({ name: bounded(180).min(1), size: z.number().int().nonnegative() }).strict()).max(100).optional(),
  sender: bounded(300).default(''),
  receivedAt: z.number().int().positive().max(8640000000000000),
  html: z.string().max(240000).default(''),
  originFormat: z.enum(['markdown', 'html']).default('markdown'),
  attachments: z.array(z.object({
    name: bounded(180).min(1),
    contentBase64: bytes
  }).strict()).max(MAX_FILES).default([]),
  skippedAttachments: z.number().int().min(0).max(10000).default(0),
  truncated: z.boolean().default(false)
}).strict().refine((value) => value.attachments.reduce((sum, item) =>
  sum + Buffer.from(item.contentBase64, 'base64').length, 0) <= MAX_FILES_TOTAL)

export const known = z.object({ ids: z.array(id).max(100) }).strict()
export const syncEvent = z.object({
  phase: z.enum(['running', 'working', 'success', 'error']),
  requested: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  error: z.enum(ERROR_CODES).optional()
}).strict().refine((value) => value.phase !== 'error' || value.error)

const richOptions = {
  allowedTags: ['p', 'br', 'div', 'span', 'h1', 'h2', 'h3', 'h4', 'ul', 'ol', 'li', 'strong', 'b', 'em', 'i',
    'blockquote', 'pre', 'code', 'a', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 's', 'del', 'sup', 'sub'],
  allowedAttributes: { a: ['href', 'target', 'rel'] },
  allowedSchemes: ['http', 'https', 'mailto'],
  allowProtocolRelative: false,
  transformTags: {
    a: (tagName, attrs) => ({
      tagName,
      attribs: {
        ...(typeof attrs.href === 'string' && /^(https?:\/\/|mailto:)/i.test(attrs.href) ? { href: attrs.href } : {}),
        target: '_blank',
        rel: 'noopener noreferrer'
      }
    })
  }
}

export function cleanHtml(html, {localImages=false}={}) {
  if(!localImages)return sanitizeHtml(html,richOptions)
  return sanitizeHtml(html,{
    ...richOptions,
    allowedTags:[...richOptions.allowedTags,'img','figure','figcaption'],
    allowedAttributes:{...richOptions.allowedAttributes,img:['data-archive-path','alt','title']},
    transformTags:{...richOptions.transformTags,img(tagName, attrs){
      const src=attrs.src||''
      if(!src||/^(?:[a-z][a-z0-9+.-]*:|\/|\\|#)/i.test(src))return {tagName,attribs:{alt:attrs.alt||''}}
      return {tagName,attribs:{'data-archive-path':src,alt:attrs.alt||'',title:attrs.title||''}}
    }}
  })
}
export const plainHtml = (html) => sanitizeHtml(html.replace(/<\s*(?:br\b|\/(?:p|div|li|h[1-6])\b)[^>]*>/gi, '\n'), {
  allowedTags: [], allowedAttributes: {}, parser: { decodeEntities: true }
}).replace(/&(?:amp|lt|gt);/g, (value) => ({ '&amp;': '&', '&lt;': '<', '&gt;': '>' })[value])

export function safeFilename(name) {
  return name.replace(/[\u0000-\u001f\u007f/\\\u202a-\u202e\u2066-\u2069]/g, '_').trim() || 'attachment'
}
