import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createChatGPT } from '@siwc/local'

export function createInboxChatGPT(options = {}) {
  const storageDir = options.storageDir || process.env.SIWC_DATA_DIR
  const keyPath = options.keyPath || process.env.SIWC_KEY_PATH
  const memoryKey = process.env.SIWC_KEY_MEMORY
  if (!storageDir || (!keyPath && !memoryKey)) return null
  async function readKey() {
    const key = memoryKey ? Buffer.from(memoryKey,'base64') : await readFile(keyPath)
    if (key.length !== 32) throw new Error('invalid_siwc_key')
    return key
  }
  const credentialEncryption = {
    id: 'os-aes256-gcm-v1',
    async isAvailable() {
      try { await readKey(); return true } catch { return false }
    },
    async encrypt(value) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', await readKey(), iv)
      const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted])
    },
    async decrypt(value) {
      const bytes = Buffer.from(value)
      const decipher = createDecipheriv('aes-256-gcm', await readKey(), bytes.subarray(0,12))
      decipher.setAuthTag(bytes.subarray(12,28))
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8')
    }
  }
  return createChatGPT({
    appName:'AI Inbox 阅读助手', appId:'personal-ai-inbox-reader', sendHostId:true,
    storageDir, redirectPort:14557, credentialEncryption, openBrowser:options.openBrowser
  })
}

