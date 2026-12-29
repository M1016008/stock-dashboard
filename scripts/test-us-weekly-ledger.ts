// scripts/test-us-weekly-ledger.ts
//
// report-15 部品 3（米国株の全期間の段の帳面）と found-issues 14。npm run -s test:us-weekly-ledger（隔離した試験の実行）で動かす。
// - scripts/run-us-ml-job.ts full を本物のまま動かす。段（npm run …）だけを、試験の中の偽の package.json の偽の段
//   （呼ばれた段と渡された帳面の印を書くだけ）にする。本物の段は .env.local を読むので、試験では動かさない。
// - 小さな米国株の分析 DB: 表の形は lib/db/migrate.ts の ensureSchema から、値は作ったもの（2 銘柄 × 3 日）。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createClient } from '@libsql/client'

import { ensureSchema } from '@/lib/db/migrate'
import { LEDGER_TABLE, ledgerIncomplete } from '@/lib/us-weekly-ledger'
import { assertIsolatedTestDatabase } from './lib/isolated-test-guard'

const { db, folder: dbFolder } = assertIsolatedTestDatabase(process.env.US_ANALYTICS_DB_PATH, 'test:us-weekly-ledger')
const root = process.cwd()
const work = path.join(dbFolder, 'us-weekly-ledger')
fs.rmSync(work, { recursive: true, force: true })
fs.mkdirSync(path.join(work, 'scripts'), { recursive: true })
const log = path.join(work, 'steps.log')

/** The npm scripts runFullHistory (mode full, no settings) and main() start, in their order. */
const STEPS = [
  'batch:physical-momentum:us-full', 'batch:forward-returns:ml', 'batch:forward-extrema:ml', 'batch:ml-features', 'batch:ml-labels',
  'batch:ml-train', 'batch:ml-candidates', 'batch:ml-predict', 'batch:ml-context-features', 'batch:ml-physics-features',
  'batch:ml-short-labels', 'batch:ml-physics-train', 'batch:ml-physics-candidates', 'batch:ml-insights', 'batch:ml-similarity-evaluate',
  'batch:ml-physics-status-evaluate', 'batch:ml-physics-evaluate', 'batch:weekly-ohlcv', 'batch:technical-signals', 'batch:pattern-stats',
  'batch:stage-transitions', 'batch:signal-stats', 'batch:signal-return-stats', 'batch:serving-backtest', 'batch:dashboard-cache',
  'batch:us-ml-health', 'batch:ml-accuracy-health', 'batch:ml-pipeline-state',
]
/** The steps as the fake log names them: the two feature steps in their ticker chunks (one ticker each). */
const RUN_ORDER = STEPS.flatMap((step) => step === 'batch:ml-features' || step === 'batch:ml-physics-features' ? [`${step}@AAPL`, `${step}@MSFT`] : [step])

function fakeProject(commands: Record<string, string> = {}): void {
  fs.writeFileSync(path.join(work, 'step.mjs'), `import fs from 'node:fs'
const range = process.env.ML_TICKER_START ?? process.env.ML_PHYSICS_TICKER_START
const step = process.argv[2] + (range ? '@' + range : '')
fs.appendFileSync(process.env.FAKE_STEP_LOG, JSON.stringify({ step, key: process.env.US_ML_LEDGER_STEP ?? null, signature: process.env.US_ML_LEDGER_SIGNATURE ?? null }) + '\\n')
if (process.env.FAKE_FAIL_AT === step) process.exit(3)
`)
  // run-us-ml-job.ts reads the two feature scripts for its chunk checkpoint; ml-train's command names its file (followed).
  for (const file of ['batch-ml-features.ts', 'batch-ml-physics-features.ts', 'batch-ml-train.ts']) {
    if (!fs.existsSync(path.join(work, 'scripts', file))) fs.writeFileSync(path.join(work, 'scripts', file), `// fake ${file}, reads FAKE_TRAIN_SETTING and FAKE_API_KEY\n`)
  }
  const scripts = Object.fromEntries(STEPS.map((step) => [step, `node step.mjs ${step}`]))
  scripts['batch:ml-train'] = 'node step.mjs batch:ml-train scripts/batch-ml-train.ts'
  fs.writeFileSync(path.join(work, 'package.json'), JSON.stringify({ name: 'fake-us-ml', private: true, scripts: { ...scripts, ...commands } }, null, 2))
}

async function buildDb(): Promise<void> {
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(db + suffix, { force: true })
  const client = createClient({ url: `file:${db}` })
  await ensureSchema(client)
  const statements = []
  for (const ticker of ['AAPL', 'MSFT']) {
    statements.push({ sql: `INSERT INTO ticker_universe (ticker, active) VALUES (?, 1)`, args: [ticker] })
    for (const date of ['2026-12-22', '2026-12-23', '2026-12-24']) {
      statements.push({ sql: `INSERT INTO ohlcv_daily (ticker, date, open, high, low, close, volume) VALUES (?, ?, 1, 1, 1, 1, 1)`, args: [ticker, date] })
    }
  }
  await client.batch(statements, 'write')
  await client.execute('PRAGMA journal_mode = DELETE')
  client.close()
}

/** The same path, the same rows and latest date, a new file (as a .building made again from a new clone). */
function recreateDb(): void {
  const copy = `${db}.copy`
  fs.copyFileSync(db, copy)
  fs.renameSync(copy, db)
}

function job(env: Record<string, string> = {}): { status: number | null; out: string; ran: string[]; given: Array<{ step: string; key: string | null; signature: string | null }> } {
  fs.writeFileSync(log, '')
  const result = spawnSync(path.join(root, 'node_modules', '.bin', 'tsx'),
    ['--tsconfig', path.join(root, 'tsconfig.json'), path.join(root, 'scripts', 'run-us-ml-job.ts'), 'full'], {
      cwd: work,
      env: { ...process.env, STOCKBOARD_MEMORY_GUARD: '0', US_ML_STEP_MAX_ATTEMPTS: '1', STOCKBOARD_CHECKPOINT_DIR: path.join(work, 'checkpoints'),
        US_ML_FEATURE_TICKER_CHUNK_SIZE: '1', US_ML_PHYSICS_TICKER_CHUNK_SIZE: '1', FAKE_STEP_LOG: log, ...env },
      encoding: 'utf8', timeout: 180_000,
    })
  const given = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
  return { status: result.status, out: `${result.stdout}\n${result.stderr}`, ran: given.map((row) => row.step), given }
}

/** found-issues 14: the features' chunk checkpoint is kept outside the database; a new .building file must not reuse it. */
function testChunkCheckpointGeneration(): void {
  let run = job({ FAKE_FAIL_AT: 'batch:ml-features@MSFT' })
  assert.equal(run.status, 1, run.out)
  assert.deepEqual(run.ran.slice(-2), ['batch:ml-features@AAPL', 'batch:ml-features@MSFT'])
  // The same file: the checkpoint still skips the chunk that finished (as before).
  run = job({ FAKE_FAIL_AT: 'batch:ml-labels' })
  assert.equal(run.status, 1, run.out)
  assert.ok(!run.ran.includes('batch:ml-features@AAPL') && run.ran.includes('batch:ml-features@MSFT'), run.ran.join(' '))
  assert.match(run.out, /batch:ml-features chunk 1\/2: AAPL\.\.AAPL \(checkpoint complete, skipped\)/)
  // A new file at the same path with the same latest date: every chunk runs again (before the fix both were skipped).
  recreateDb()
  run = job({ FAKE_FAIL_AT: 'batch:ml-labels' })
  assert.deepEqual(run.ran.filter((step) => step.startsWith('batch:ml-features@')), ['batch:ml-features@AAPL', 'batch:ml-features@MSFT'],
    `found-issues 14: a re-created .building reused the checkpoint of the file before it\n${run.out}`)
}

const D = '2026-12-24'
const LEDGER = { US_ML_STEP_LEDGER: '1' }
const from = (step: string) => RUN_ORDER.slice(RUN_ORDER.indexOf(step))

async function ledgerRows(): Promise<Array<{ step: string; part: string; signature: string }>> {
  const client = createClient({ url: `file:${db}` })
  try {
    return (await client.execute(`SELECT step, part, signature FROM ${LEDGER_TABLE} ORDER BY step, part`)).rows
      .map((row) => ({ step: String(row.step), part: String(row.part), signature: String(row.signature) }))
  } finally { client.close() }
}

/** report-15 3-2 with Codex 1 and 4: what is skipped, what runs again, and when the foundation may trust the run. */
async function testLedger(): Promise<void> {
  await buildDb()
  let run = job({ ...LEDGER, FAKE_FAIL_AT: 'batch:ml-train' })
  assert.equal(run.status, 1, run.out)
  assert.deepEqual(run.ran, RUN_ORDER.slice(0, RUN_ORDER.indexOf('batch:ml-train') + 1), 'a first run runs every step to the failure')
  assert.match(String(await ledgerIncomplete(db, D)), /the ledger's end is missing/, 'Codex 4: no end before the run finished')
  assert.ok(!(await ledgerRows()).some((row) => row.step.startsWith('batch:ml-train ')), 'the failed step is not written')
  // Started again: every step written is skipped, the failed one and every one after it run.
  run = job(LEDGER)
  assert.equal(run.status, 0, run.out)
  assert.deepEqual(run.ran, from('batch:ml-train'))
  assert.match(run.out, /US ML ledger: RESUME batch:ml-features AAPL\.\.AAPL \(done with the same signature\)/)
  assert.match(run.out, /US ML ledger: RUN batch:ml-train \(not done\) and every step after it/)
  assert.equal(await ledgerIncomplete(db, D), null, 'the end is written for this file and date')
  const trainSignature = run.given.find((row) => row.step === 'batch:ml-train')!.signature
  // All done: only main()'s pipeline state (outside the full history) runs.
  assert.deepEqual(job(LEDGER).ran, ['batch:ml-pipeline-state'])
  // Codex 1: an earlier step runs again (its command changed): every later step runs too, though their signatures are the same.
  fakeProject({ 'batch:ml-labels': 'node step.mjs batch:ml-labels v2' })
  run = job(LEDGER)
  assert.deepEqual(run.ran, from('batch:ml-labels'))
  assert.equal(run.given.find((row) => row.step === 'batch:ml-train')!.signature, trainSignature)
  // A file the step's command names, and a setting that file names: each makes the step run again, with every later one.
  fs.appendFileSync(path.join(work, 'scripts', 'batch-ml-train.ts'), '// changed\n')
  assert.deepEqual(job(LEDGER).ran, from('batch:ml-train'))
  assert.deepEqual(job({ ...LEDGER, FAKE_TRAIN_SETTING: '2' }).ran, from('batch:ml-train'))
  assert.deepEqual(job({ ...LEDGER, FAKE_TRAIN_SETTING: '2' }).ran, ['batch:ml-pipeline-state'])
  assert.deepEqual(job({ ...LEDGER, FAKE_TRAIN_SETTING: '2', FAKE_API_KEY: 'k' }).ran, ['batch:ml-pipeline-state'], 'a key is not in the signature')
  assert.deepEqual(job({ ...LEDGER, FAKE_TRAIN_SETTING: '2', US_ML_FEATURE_TICKER_CHUNK_SIZE: '2' }).ran.slice(0, 2),
    ['batch:ml-features@AAPL', 'batch:ml-labels'], 'other chunks are other steps')

  // physics-evaluate's years: kept while it is the first step to run again, gone when an earlier step runs.
  const settled = { ...LEDGER, FAKE_TRAIN_SETTING: '2', US_ML_FEATURE_TICKER_CHUNK_SIZE: '2' }
  fakeProject({ 'batch:ml-labels': 'node step.mjs batch:ml-labels v2', 'batch:ml-physics-evaluate': 'node step.mjs batch:ml-physics-evaluate v2' })
  run = job({ ...settled, FAKE_FAIL_AT: 'batch:ml-physics-evaluate' })
  const evaluate = run.given.find((row) => row.step === 'batch:ml-physics-evaluate')!
  assert.deepEqual(run.ran, ['batch:ml-physics-evaluate'])
  const client = createClient({ url: `file:${db}` })
  await client.execute({ sql: `INSERT INTO ${LEDGER_TABLE} (step, part, signature) VALUES (?, 'h5:1999', ?)`, args: [evaluate.key, evaluate.signature] })
  client.close()
  run = job(settled)
  assert.deepEqual(run.ran, from('batch:ml-physics-evaluate'))
  assert.deepEqual(run.given[0], evaluate, 'started again, the step gets the same record (its years are used)')
  assert.ok((await ledgerRows()).some((row) => row.part === 'h5:1999'), 'its years are kept')
  fakeProject({ 'batch:ml-labels': 'node step.mjs batch:ml-labels v3', 'batch:ml-physics-evaluate': 'node step.mjs batch:ml-physics-evaluate v2' })
  assert.deepEqual(job(settled).ran, from('batch:ml-labels').filter((step) => step !== 'batch:ml-features@MSFT'))
  assert.ok(!(await ledgerRows()).some((row) => row.part !== ''), 'Codex 1: an earlier step ran, the years are gone')

  // A new file at the same path (a .building made again): the end is not this file's, and every step runs.
  recreateDb()
  assert.match(String(await ledgerIncomplete(db, D)), /expected \{"generation":"ino:/)
  // Codex 4: another US ML job is active: the run exits 0 and does nothing; the foundation refuses by the ledger.
  const lock = path.join(process.env.HOME!, 'Library', 'Application Support', 'StockBoard', 'us-ml-job.lock')
  fs.mkdirSync(path.dirname(lock), { recursive: true })
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, mode: 'full' }))
  run = job(settled)
  assert.equal(run.status, 0, run.out)
  assert.deepEqual(run.ran, [])
  assert.match(run.out, /US ML full skipped: another US ML job is active/)
  assert.notEqual(await ledgerIncomplete(db, D), null)
  fs.rmSync(lock)
  run = job(settled)
  assert.deepEqual(run.ran, RUN_ORDER.filter((step) => step !== 'batch:ml-features@MSFT'))
  assert.equal(await ledgerIncomplete(db, D), null)
}

async function main(): Promise<void> {
  fakeProject()
  await buildDb()
  testChunkCheckpointGeneration()
  fakeProject()
  await testLedger()
  fs.rmSync(work, { recursive: true, force: true })
  console.log('ok: us-weekly-ledger (found-issues 14; ledger: resume, Codex 1 later steps and years, code and settings, a new file, Codex 4)')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
