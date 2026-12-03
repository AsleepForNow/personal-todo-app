import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { runInvestigationCommand } from './investigation-cli.mjs'
import { createApp } from './app.mjs'
import { openDatabase } from './database.mjs'
import { validPasswordHash } from './security.mjs'
import { startReading } from './reading.mjs'
import { createInboxChatGPT } from './siwc.mjs'
import { startTaskAnalysis } from './task-analysis.mjs'
import { startDailySummary } from './daily-summary.mjs'
import { startJournalEcho } from './journal.mjs'

process.umask(0o077)
if (process.argv[2] === 'investigation') void runInvestigationCommand(process.argv.slice(3))
else startServer()

function startServer() {
  const origin = process.env.INBOX_ORIGIN ?? 'http://127.0.0.1:5173'
  const secret = process.env.INBOX_GAS_SECRET
  const passwordHash = process.env.INBOX_PASSWORD_HASH
  const port = Number(process.env.INBOX_PORT ?? 4173)
  const host = process.env.INBOX_HOST ?? '127.0.0.1'
  const pathPrefix = process.env.INBOX_PATH_PREFIX ?? ''
  const trusted = process.env.INBOX_TRUST_PROXY === '1'
  const production = process.env.NODE_ENV === 'production'
  const parsedOrigin = new URL(origin)
  if (parsedOrigin.origin !== origin || !(parsedOrigin.protocol === 'https:' ||
      (!production && ['127.0.0.1', 'localhost', '[::1]'].includes(parsedOrigin.hostname) && parsedOrigin.protocol === 'http:'))) {
    throw new Error('INBOX_ORIGIN must be a canonical HTTPS origin, or localhost HTTP for development')
  }
  if (!/^[a-f0-9]{64}$/.test(secret ?? '') || !validPasswordHash(passwordHash)) {
    throw new Error('Configure INBOX_GAS_SECRET and INBOX_PASSWORD_HASH')
  }
  if (pathPrefix && !/^\/[a-z0-9][a-z0-9-]{0,47}$/.test(pathPrefix)) throw new Error('Invalid INBOX_PATH_PREFIX')
  const dataPath = resolve(process.env.INBOX_DB_PATH ?? 'data/inbox.sqlite')
  mkdirSync(dirname(dataPath), { recursive: true })
  const db = openDatabase(dataPath)
  const investigationCredential = resolve(dirname(dataPath), 'chat-investigations.sha256')
  const investigationTokenHash = existsSync(investigationCredential) ? readFileSync(investigationCredential, 'utf8').trim() : undefined
  const built = resolve('dist')
  const credentialDirectory = process.env.CREDENTIALS_DIRECTORY
  const workspaceConfig = credentialDirectory && resolve(credentialDirectory, 'workspace-oidc.json')
  const workspaceLogin = workspaceConfig && existsSync(workspaceConfig)
    ? JSON.parse(readFileSync(workspaceConfig, 'utf8'))
    : undefined
  const chatGPT = createInboxChatGPT()
  const app = createApp({
    db, secret, origin, passwordHash, dist: existsSync(built) ? built : null,
    trustProxy: trusted, pathPrefix, workspaceLogin, analysisEnabled: Boolean(chatGPT), investigationTokenHash
  })
  const stopReading = startReading(db, { client: chatGPT })
  const stopAnalysis = startTaskAnalysis(db, { client: chatGPT })
  const stopDailySummary = startDailySummary(db, { client: chatGPT })
  const stopJournalEcho = startJournalEcho(db, { client: chatGPT })
  const server = app.listen(port, host, () => console.log('AI Inbox is ready'))
  server.requestTimeout = 45000
  server.headersTimeout = 15000
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.once(signal, () => server.close(() => void Promise.allSettled([stopReading(), stopAnalysis(), stopDailySummary(), stopJournalEcho()]).then(() => db.close())))
  }
}
