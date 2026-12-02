import { statSync } from 'node:fs'
import { openDatabase } from './database.mjs'
import { readInvestigation, syncInvestigation } from './investigations.mjs'

async function readUpdate() {
  const chunks = []
  let bytes = 0
  for await (const chunk of process.stdin) {
    bytes += chunk.length
    if (bytes > 160_000) throw new Error('invalid_investigation_update')
    chunks.push(chunk)
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
  } catch {
    throw new Error('invalid_investigation_update')
  }
}

export async function runInvestigationCommand(args, path = process.env.INBOX_DB_PATH) {
  const [command, id] = args
  try {
    if (args.length !== 2 || !['read', 'sync'].includes(command) || !path) {
      throw new Error('usage: set INBOX_DB_PATH and run investigation read|sync INV-…')
    }
    if (!statSync(path, { throwIfNoEntry: false })?.isFile()) throw new Error('investigation_database_not_found')
    const data = command === 'sync' ? await readUpdate() : null
    const db = openDatabase(path, { existing: true, readOnly: command === 'read' })
    try {
      const result = command === 'read' ? readInvestigation(db, id) : syncInvestigation(db, id, data)
      process.stdout.write(JSON.stringify(result) + '\n')
    } finally {
      db.close()
    }
  } catch (error) {
    process.stderr.write(JSON.stringify({ error: error.code ?? error.message }) + '\n')
    process.exitCode = 1
  }
}
