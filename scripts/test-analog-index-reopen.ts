// report-15 10-1-1: the weekly swaps a new analog index in under the same name (fs.renameSync), and the reader must answer
// from the new file without a restart of the Web, as lib/db/us-analytics.ts does for the analytics database.
// Runs in the isolated test runtime: the index is a small file at the pinned ANALOG_US_DB_PATH (values made up).
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createClient, type Client } from '@libsql/client'
import { readAnalogSequenceIndexMeta } from '@/lib/db/analog-sequence-index'
import { assertIsolatedRuntimeEnvironment } from '@/lib/runtime/isolation'

// It deletes and replaces the file at ANALOG_US_DB_PATH: only inside the temporary root of the isolated test runtime.
const isolationRoot = process.env.STOCKBOARD_ISOLATION_ROOT?.trim() ?? ''
const live = process.env.ANALOG_US_DB_PATH ?? ''
if (assertIsolatedRuntimeEnvironment() !== 'test' || !path.basename(isolationRoot).startsWith('stockboard-test-') || !live
  || !path.resolve(live).startsWith(path.resolve(isolationRoot) + path.sep)) {
  throw new Error('Run with npm run test:analog-index-reopen (the isolated test runtime)')
}
fs.mkdirSync(path.dirname(live), { recursive: true })
if (!fs.realpathSync(path.dirname(live)).startsWith(fs.realpathSync(isolationRoot) + path.sep)) {
  throw new Error(`test:analog-index-reopen refuses ${live}: outside the isolated test root`)
}

async function writeIndex(file: string, sourceDate: string): Promise<void> {
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(file + suffix, { force: true })
  const client = createClient({ url: `file:${file}` })
  await client.batch([
    'CREATE TABLE analog_sequence_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
    { sql: `INSERT INTO analog_sequence_meta (key, value) VALUES ('version', '1'), ('source_date', ?), ('completed', '1')`, args: [sourceDate] },
  ], 'write')
  client.close()
}

async function main(): Promise<void> {
  await writeIndex(live, '2026-12-23')
  assert.equal((await readAnalogSequenceIndexMeta('US'))?.sourceDate, '2026-12-23')
  // The weekly builds the next index beside it and renames it over the live name.
  const next = path.join(path.dirname(live), 'analog-us.next.db')
  await writeIndex(next, '2026-12-24')
  fs.renameSync(next, live)
  assert.equal((await readAnalogSequenceIndexMeta('US'))?.sourceDate, '2026-12-24', 'the reader opens the new file under the same name')
  // Codex 12/30 (#219): that first query after the swap ran on the new client with its settings made (query_only and the rest),
  // not before them.
  const swapped = (global as unknown as { analogSequenceClients?: Record<string, Client> }).analogSequenceClients?.US
  assert.ok(swapped, 'the reader keeps its client')
  const queryOnly = (await swapped.execute('PRAGMA query_only')).rows[0]
  assert.equal(Number(Object.values(queryOnly)[0]), 1, 'the new client got its settings before the first query')
  // Nothing changed: the same file answers again.
  assert.equal((await readAnalogSequenceIndexMeta('US'))?.sourceDate, '2026-12-24')
  console.log('analog index reopen: ok (a new file under the same name is read without a restart)')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
