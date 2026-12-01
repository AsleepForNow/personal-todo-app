import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

const derive = promisify(scrypt)
export const hashToken = (value) => createHash('sha256').update(value).digest('hex')
export const token = (bytes = 32) => randomBytes(bytes).toString('hex')

export function readCookie(req, name) {
  const prefix = name + '='
  const cookie = (req.get('Cookie') ?? '').split(';').map(item => item.trim())
    .find(item => item.startsWith(prefix))
  return cookie?.slice(prefix.length) ?? ''
}

export async function hashPassword(password, salt = token(16)) {
  const key = await derive(password, Buffer.from(salt, 'hex'), 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 })
  return 'scrypt$' + salt + '$' + key.toString('hex')
}

export const validPasswordHash = (value) => /^scrypt\$[a-f0-9]{32}\$[a-f0-9]{128}$/.test(value ?? '')

export async function verifyPassword(password, stored) {
  const actual = await hashPassword(password, stored.split('$')[1])
  return timingSafeEqual(Buffer.from(actual), Buffer.from(stored))
}

export function sign(secret, timestamp, nonce, path, body) {
  const header = ['v1', timestamp, nonce, 'POST', path, ''].join('\n')
  return createHmac('sha256', secret).update(header).update(body).digest('hex')
}

export function verifySignature(secret, request, now = Date.now()) {
  const timestamp = request.get('X-Inbox-Timestamp') ?? ''
  const nonce = request.get('X-Inbox-Nonce') ?? ''
  const signature = request.get('X-Inbox-Signature') ?? ''
  if (!/^\d{10}$/.test(timestamp) || !/^[a-f0-9]{32}$/.test(nonce) || !/^v1=[a-f0-9]{64}$/.test(signature)) return null
  if (Math.abs(Math.floor(now / 1000) - Number(timestamp)) > 300) return null
  const expected = sign(secret, timestamp, nonce, request.path, request.body)
  return timingSafeEqual(Buffer.from(signature.slice(3), 'hex'), Buffer.from(expected, 'hex')) ? nonce : null
}
