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
import { US_ADJUSTED_PRICE_BASIS } from '@/lib/us-adjusted-ohlcv'
import { clearLedgerEnd, foundationBaselines, LEDGER_TABLE, ledgerIncomplete, ledgerPricesCopying, markLedgerPricesRewritten, StepLedger } from '@/lib/us-weekly-ledger'
import { assertIsolatedTestDatabase, assertIsolatedTestFile } from './lib/isolated-test-guard'

// The job works on the analytics file the isolated runtime pins (lib/runtime/isolation.ts; another path is refused there).
const { db, folder: dbFolder } = assertIsolatedTestDatabase(process.env.US_ANALYTICS_DB_PATH, 'test:us-weekly-ledger')
// The job writes its lock under HOME, and the test holds it there: only inside the isolated root (#221 9).
const lock = assertIsolatedTestFile(path.join(process.env.HOME ?? '', 'Library', 'Application Support', 'StockBoard', 'us-ml-job.lock'), 'test:us-weekly-ledger')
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
  ?? (process.env.PMS_RAW_ONLY ? 'raw' + process.env.PMS_TICKER_OFFSET : process.env.PMS_NORMALIZE_ONLY ? 'normalize' : undefined)
const step = process.argv[2] + (range ? '@' + range : '')
fs.appendFileSync(process.env.FAKE_STEP_LOG, JSON.stringify({ step, key: process.env.US_ML_LEDGER_STEP ?? null, signature: process.env.US_ML_LEDGER_SIGNATURE ?? null }) + '\\n')
if (process.env.FAKE_FAIL_AT === step) process.exit(3)
`)
  // run-us-ml-job.ts reads the two feature scripts for its chunk checkpoint; ml-train's command names its file (followed).
  // PMS reads its child's file for its checkpoint (scripts/run-us-physical-momentum-full.ts).
  for (const file of ['batch-ml-features.ts', 'batch-ml-physics-features.ts', 'batch-ml-train.ts', 'batch-physical-momentum.ts']) {
    if (!fs.existsSync(path.join(work, 'scripts', file))) {
      fs.writeFileSync(path.join(work, 'scripts', file), `// fake ${file}, reads FAKE_TRAIN_SETTING, FAKE_API_KEY, process.env.TICKERS and process.env.HOME\n`)
    }
  }
  const scripts = Object.fromEntries(STEPS.map((step) => [step, `node step.mjs ${step}`]))
  scripts['batch:physical-momentum'] = 'node step.mjs batch:physical-momentum'
  scripts['batch:ml-train'] = 'node step.mjs batch:ml-train scripts/batch-ml-train.ts'
  fs.writeFileSync(path.join(work, 'package.json'), JSON.stringify({ name: 'fake-us-ml', private: true, scripts: { ...scripts, ...commands } }, null, 2))
}

async function buildDb(file = db): Promise<void> {
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(file + suffix, { force: true })
  const client = createClient({ url: `file:${file}` })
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
  assert.deepEqual(run.ran.slice(-2), ['batch:ml-features@AAPL', 'batch:ml-features@MSFT'], run.out)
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
  // #221 3: a setting read as env.NAME counts though its name has no _ (TICKERS); HOME and PATH do not.
  for (const [given, why] of [[{ TICKERS: 'AAPL' }, 'added'], [{ TICKERS: 'MSFT' }, 'changed'], [{}, 'removed']] as const) {
    assert.deepEqual(job({ ...LEDGER, FAKE_TRAIN_SETTING: '2', ...given }).ran, from('batch:ml-train'), `TICKERS ${why}`)
  }
  assert.deepEqual(job({ ...LEDGER, FAKE_TRAIN_SETTING: '2', HOME: path.join(process.env.HOME!, '.') }).ran, ['batch:ml-pipeline-state'])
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
  run = job(settled)
  assert.deepEqual(run.ran, RUN_ORDER.filter((step) => step !== 'batch:ml-features@MSFT'))
  assert.equal(await ledgerIncomplete(db, D), null)

  // Codex 4 and #221 2: the end of the run before is still in the file, and another US ML job holds the lock.
  fs.mkdirSync(path.dirname(lock), { recursive: true })
  assertIsolatedTestFile(lock, 'test:us-weekly-ledger')
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, mode: 'full' }))
  run = job({ FAKE_TRAIN_SETTING: '2' })
  assert.equal(run.status, 0, `without the ledger the job skips and exits 0, as before\n${run.out}`)
  assert.match(run.out, /US ML full skipped: another US ML job is active/)
  run = job(settled)
  assert.equal(run.status, 1, `#221 2(b): with the ledger a job that could not start is a failure\n${run.out}`)
  assert.match(run.out, /another US ML job is active; with the step ledger this run did nothing and fails/)
  assert.deepEqual(run.ran, [])
  // #221 2(a): the foundation removes the end before it starts the job, so an end left by the run before never passes.
  await clearLedgerEnd(db)
  assert.match(String(await ledgerIncomplete(db, D)), /the ledger's end is missing/)
  fs.rmSync(lock)
  const foundation = fs.readFileSync(path.join(root, 'scripts', 'ensure-us-adjusted-foundation.ts'), 'utf8')
  const [clear, start, check] = ['await clearLedgerEnd(adjustedShadowDbPath)', "await runNpm('batch:us-ml-full-history'", 'await ledgerIncomplete(adjustedShadowDbPath, priceDate)']
    .map((text) => foundation.indexOf(text))
  assert.ok(clear > 0 && clear < start && start < check, `#221 2(a): the foundation removes the end before the job and checks it after (${clear}, ${start}, ${check})`)
  assert.equal(foundation.slice(clear, start).match(/await /g)?.length, 1, 'nothing else between the two')
}

/** #221 1: the checkpoints the steps keep outside the database (PMS, forward-extrema) follow the ledger's decision. */
async function testInnerCheckpoints(): Promise<void> {
  await buildDb()
  const pms = (env: Record<string, string>) => {
    fs.writeFileSync(log, '')
    const result = spawnSync(path.join(root, 'node_modules', '.bin', 'tsx'),
      ['--tsconfig', path.join(root, 'tsconfig.json'), path.join(root, 'scripts', 'run-us-physical-momentum-full.ts'), 'full'], {
        cwd: work, encoding: 'utf8', timeout: 120_000,
        env: { ...process.env, STOCKBOARD_MEMORY_GUARD: '0', US_PMS_TICKER_CHUNK: '1', US_PMS_STEP_MAX_ATTEMPTS: '1',
          US_PMS_CHECKPOINT_PATH: path.join(work, 'pms-checkpoint.json'), FAKE_STEP_LOG: log, ...env } })
    const ran = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line).step as string)
    return { status: result.status, out: `${result.stdout}\n${result.stderr}`, ran }
  }
  const all = ['batch:physical-momentum@raw0', 'batch:physical-momentum@raw1', 'batch:physical-momentum@normalize']
  let run = pms({ US_ML_LEDGER_SIGNATURE: 's1', FAKE_FAIL_AT: 'batch:physical-momentum@raw1' })
  assert.equal(run.status, 1, run.out)
  assert.deepEqual(run.ran, all.slice(0, 2))
  assert.deepEqual(pms({ US_ML_LEDGER_SIGNATURE: 's1' }).ran, all.slice(1), 'PMS: the same signature goes on where it stopped')
  run = pms({ US_ML_LEDGER_SIGNATURE: 's2' })
  assert.deepEqual(run.ran, all, `#221 1: PMS with another signature (the ledger runs it again) uses none of the checkpoint\n${run.out}`)
  assert.deepEqual(pms({}).ran, all, 'without the ledger: its own key, as before')
  assert.deepEqual(pms({}).ran, [], 'without the ledger: done is done, as before')

  // forward-extrema reads the file the isolated runtime pins as STOCKBOARD_DB_PATH (another one is refused there).
  const { db: pinned } = assertIsolatedTestDatabase(process.env.STOCKBOARD_DB_PATH, 'test:us-weekly-ledger')
  await buildDb(pinned)
  const client = createClient({ url: `file:${pinned}` })
  const stopAtMsft = `CREATE TRIGGER stop_at_msft BEFORE INSERT ON forward_extrema WHEN NEW.ticker = 'MSFT' BEGIN SELECT RAISE(ABORT, 'test stop'); END`
  await client.execute(stopAtMsft)
  client.close()
  const extrema = async (env: Record<string, string>, stop: boolean) => {
    const db2 = createClient({ url: `file:${pinned}` })
    await db2.execute('DROP TRIGGER IF EXISTS stop_at_msft')
    if (stop) await db2.execute(stopAtMsft)
    db2.close()
    const result = spawnSync(path.join(root, 'node_modules', '.bin', 'tsx'), ['scripts/batch-forward-extrema.ts'], {
      cwd: root, encoding: 'utf8', timeout: 120_000,
      env: { ...process.env, USE_LOCAL_DB: '1', SKIP_SCHEMA_ENSURE: '1', STOCKBOARD_MEMORY_GUARD: '0', FORWARD_EXTREMA_RESUME: '1',
        FORWARD_EXTREMA_HORIZONS: '1', FORWARD_EXTREMA_WRITE_BATCH_TICKERS: '1', FORWARD_EXTREMA_PROGRESS_EVERY: '1',
        FORWARD_EXTREMA_WRITE_MODEL_LABELS: '0', STOCKBOARD_CHECKPOINT_DIR: path.join(work, 'extrema-checkpoints'), ...env } })
    return { status: result.status, out: `${result.stdout}\n${result.stderr}` }
  }
  let out = await extrema({ US_ML_LEDGER_SIGNATURE: 's1' }, true)
  assert.equal(out.status, 1, out.out)
  out = await extrema({ US_ML_LEDGER_SIGNATURE: 's1' }, false)
  assert.equal(out.status, 0, out.out)
  assert.match(out.out, /forward_extrema resumed at 1\/2/, 'forward-extrema: the same signature goes on where it stopped')
  assert.equal((await extrema({ US_ML_LEDGER_SIGNATURE: 's1' }, true)).status, 1)
  out = await extrema({ US_ML_LEDGER_SIGNATURE: 's2' }, false)
  assert.equal(out.status, 0, out.out)
  assert.doesNotMatch(out.out, /forward_extrema resumed/, `#221 1: forward-extrema with another signature starts from the first ticker\n${out.out}`)
}

/**
 * #221 5: the ledger is kept only in a file named as the foundation's .building (lib/us-weekly-paths.ts), or, in an isolated
 * runtime, in the analytics file it pins inside its root (the job above). Never in another file: a production one.
 * The job cannot be given another file here (the isolated runtime refuses it), so StepLedger.open is called as the job calls it.
 */
async function testOnlyBuilding(): Promise<void> {
  const plain = path.join(dbFolder, 'stockboard-us-plain.db')
  await buildDb(plain)
  await assert.rejects(StepLedger.open(plain, work), new RegExp(`is not named as the foundation's \\.building \\(\\.\\.\\.\\.${US_ADJUSTED_PRICE_BASIS}\\.building\\)`),
    '#221 5: the ledger refuses a file not named as the .building')
  const client = createClient({ url: `file:${plain}` })
  assert.deepEqual((await client.execute(`SELECT name FROM sqlite_master WHERE name = '${LEDGER_TABLE}'`)).rows, [], 'no table was made')
  client.close()
  const building = path.join(dbFolder, `stockboard-us.db.${US_ADJUSTED_PRICE_BASIS}.building`)
  await buildDb(building)
  await StepLedger.open(building, work)
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(building + suffix, { force: true })
  // A link named as the .building that points at another file is refused too.
  const link = path.join(dbFolder, `stockboard-us-link.db.${US_ADJUSTED_PRICE_BASIS}.building`)
  fs.symlinkSync(plain, link)
  await assert.rejects(StepLedger.open(link, work), /is not named as the foundation's \.building/)
  fs.rmSync(link)
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(plain + suffix, { force: true })
}

/**
 * #221 r2 3: the foundation rewrites the prices of the file in place (same inode, the same last date): every step's record and
 * the checkpoints keyed by its signature must not pass after it. r2 1: the baselines found at the first start stay.
 */
async function testPricesRewritten(): Promise<void> {
  const settled = { ...LEDGER, FAKE_TRAIN_SETTING: '2', US_ML_FEATURE_TICKER_CHUNK_SIZE: '2' }
  // The signatures of a run that ran the steps (r2 check 4: not of a run that skipped them all).
  const before = job(settled).given
  assert.deepEqual(job(settled).ran, ['batch:ml-pipeline-state'], 'all done')
  // A past price changes in place and the last date stays: the ledger alone cannot see it (why the foundation marks it).
  const client = createClient({ url: `file:${db}` })
  await client.execute(`UPDATE ohlcv_daily SET close = 2 WHERE ticker = 'AAPL' AND date = '2026-12-22'`)
  client.close()
  assert.deepEqual(job(settled).ran, ['batch:ml-pipeline-state'], 'the same file and last date: still skipped without the mark')
  // The baselines found at the first start, then the foundation's mark: every step runs with new signatures, the baselines stay.
  let found = 0
  const first = await foundationBaselines(db, async () => { found += 1; return { extrema: false, derived: false, physicsLabel: true } })
  assert.deepEqual(first, { extrema: false, derived: false, physicsLabel: true, kept: false })
  // r2 check 2: a stop between the two marks leaves 'copying', and the foundation copies again.
  await markLedgerPricesRewritten(db, 'copying')
  assert.equal(await ledgerPricesCopying(db), true)
  await markLedgerPricesRewritten(db, 'copied')
  assert.equal(await ledgerPricesCopying(db), false)
  assert.match(String(await ledgerIncomplete(db, D)), /prices:copied:/, 'the end must name the new prices generation')
  const run = job(settled)
  assert.deepEqual(run.ran, RUN_ORDER.filter((step) => step !== 'batch:ml-features@MSFT'), 'r2 3: every step runs after the mark')
  const train = (given: typeof before) => given.find((row) => row.step === 'batch:ml-train')?.signature
  assert.ok(train(before) && train(run.given), 'r2 check 4: both runs ran the training step')
  assert.notEqual(train(run.given), train(before), 'r2 3: a new signature (the checkpoints keyed by it are not used)')
  assert.equal(await ledgerIncomplete(db, D), null)
  // r2 1: a start again of the same file keeps what the first start found, though rows now look like a full baseline.
  const again = await foundationBaselines(db, async () => { found += 1; return { extrema: true, derived: true, physicsLabel: true } })
  assert.deepEqual(again, { extrema: false, derived: false, physicsLabel: true, kept: true }, 'r2 1: kept through the job and the mark')
  assert.equal(found, 1, 'r2 1: not found again')
  // A new file at the same path finds them again.
  recreateDb()
  const fresh = await foundationBaselines(db, async () => { found += 1; return { extrema: true, derived: true, physicsLabel: false } })
  assert.deepEqual(fresh, { extrema: true, derived: true, physicsLabel: false, kept: false })
  // The foundation: the mark before and after the copy, and the baselines through foundationBaselines.
  const foundation = fs.readFileSync(path.join(root, 'scripts', 'ensure-us-adjusted-foundation.ts'), 'utf8')
  const copy = foundation.indexOf("await runNpm('batch:us-analytics-db'")
  assert.ok(foundation.lastIndexOf("await markLedgerPricesRewritten(adjustedShadowDbPath, 'copying')", copy) > foundation.indexOf("await onStage('analytics_copy')"), 'r2 3: marked before the copy')
  assert.ok(foundation.indexOf("await markLedgerPricesRewritten(adjustedShadowDbPath, 'copied')", copy) > copy
    && foundation.indexOf("await markLedgerPricesRewritten(adjustedShadowDbPath, 'copied')", copy) < foundation.indexOf("await onStage('validation')"), 'r2 3: marked after the copy')
  const resumable = foundation.slice(foundation.indexOf('async function resumableAdjustedShadowExists'), foundation.indexOf('async function seedAdjustedAnalyticsShadow'))
  assert.match(resumable, /&& !\(await ledgerPricesCopying\(adjustedShadowDbPath\)\)/, 'r2 check 2: a copy that did not finish is not resumed past')
  assert.match(foundation, /await foundationBaselines\(adjustedShadowDbPath, async \(\) => \{\n\s+const \[extrema, derived, physicsLabel\] = await Promise\.all\(\[\n\s+adjustedForwardExtremaBaselineExists/,
    'r2 1: the baselines come through foundationBaselines')
}

/** #221 r2 2: in the isolated runtime, the pinned analytics path that is a link or a second name of another file is refused. */
async function testPinnedLink(): Promise<void> {
  const other = path.join(dbFolder, 'stockboard-us-other.db')
  await buildDb(other)
  const saved = `${db}.saved`
  const otherBuilding = path.join(dbFolder, `stockboard-us-other.db.${US_ADJUSTED_PRICE_BASIS}.building`)
  for (const suffix of ['-wal', '-shm']) fs.rmSync(db + suffix, { force: true })
  fs.renameSync(db, saved)
  try {
    fs.symlinkSync(other, db)
    await assert.rejects(StepLedger.open(db, work), /is not named as the foundation's \.building/, 'r2 2: the pinned path as a link')
    fs.rmSync(db)
    fs.linkSync(other, db)
    await assert.rejects(StepLedger.open(db, work), /is not named as the foundation's \.building/, 'r2 2: the pinned path as a second name')
    fs.rmSync(db)
    // r2 check 3: a link to a file named as a .building, and a .building whose -wal is a link, are refused too.
    fs.copyFileSync(other, otherBuilding)
    fs.symlinkSync(otherBuilding, db)
    await assert.rejects(StepLedger.open(db, work), /is not named as the foundation's \.building/, 'r2 check 3: the pinned path as a link to a .building')
    fs.rmSync(db)
    fs.symlinkSync(other, `${otherBuilding}-wal`)
    await assert.rejects(StepLedger.open(otherBuilding, work), /is not named as the foundation's \.building/, 'r2 check 3: a .building whose -wal is a link')
    fs.rmSync(`${otherBuilding}-wal`)
    await StepLedger.open(otherBuilding, work)
    const check = createClient({ url: `file:${other}` })
    assert.deepEqual((await check.execute(`SELECT name FROM sqlite_master WHERE name = '${LEDGER_TABLE}'`)).rows, [], 'no table was made')
    check.close()
  } finally {
    fs.rmSync(db, { force: true })
    fs.renameSync(saved, db)
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(other + suffix, { force: true })
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(otherBuilding + suffix, { force: true })
  }
  await StepLedger.open(db, work)
}

async function main(): Promise<void> {
  fakeProject()
  await buildDb()
  testChunkCheckpointGeneration()
  fakeProject()
  await testLedger()
  await testInnerCheckpoints()
  await testOnlyBuilding()
  await testPricesRewritten()
  await testPinnedLink()
  fs.rmSync(work, { recursive: true, force: true })
  console.log('ok: us-weekly-ledger (found-issues 14; ledger: resume, Codex 1 later steps and years, code and settings, a new file, '
    + 'Codex 4; #221: 1 inner checkpoints, 2 an old end, 3 TICKERS, 5 the .building only; r2: 1 first-start baselines, 2 the pinned link, 3 prices rewritten; r2 check: 2 a stopped copy, 3 links to a .building, 4 real signatures)')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
