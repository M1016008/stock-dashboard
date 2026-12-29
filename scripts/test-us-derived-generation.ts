// scripts/test-us-derived-generation.ts
//
// 直し 1a（lib/us-derived-generation.ts と週次の分かれ道）の試験。npm run test:us-derived-generation（隔離した試験の実行）で動かす。
// - 小さな米国株の分析 DB と似た形の索引の DB を作る。表の形は本物の定義から: lib/db/migrate.ts の ensureSchema、
//   scripts/build-us-analytics-db.ts:412-429（us_analytics_copy_state・us_analytics_metadata）、
//   scripts/build-analog-sequence-index.ts:207-237（analog_sequence_meta・analog_sequence_prices）。キーの名前と値の形も本物のコードから。
// - 毎日の確かめ（そろったときだけ進める）と、欠けたときに進めないことを、1 か所ずつ壊して確かめる。
// - 週次の本物のスクリプトを、npm を偽物に替えて動かす。切り替えが切のときの npm の順と中身は、元（aad6b3a の
//   scripts/run-us-ml-weekly-efficient.ts:229-257）を写した OLD と同じでなければならない。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createClient } from '@libsql/client'

import { ML_PHYSICS_FEATURE_SET } from '@/lib/backtest/ml-physics'
import { ensureSchema } from '@/lib/db/migrate'
import { MA_SEQUENCE_VERSION } from '@/lib/ml/ma-sequence'
import { ML_PIPELINE_GENERATION_VERSION, ML_PIPELINE_NAME } from '@/lib/ml/pipeline-generation'
import { US_ADJUSTED_PRICE_BASIS } from '@/lib/us-adjusted-ohlcv'
import {
  derivedRangeProblems, fullGenerationMetadata, reader, US_DERIVED_NOT_RULES, usDerivedRules, usWeeklyPath, verifyUsDerivedRange,
  type UsDerivedRules,
} from '@/lib/us-derived-generation'
import { assertIsolatedRuntimeEnvironment } from '@/lib/runtime/isolation'

// It deletes the databases at STOCKBOARD_DB_PATH, US_ANALYTICS_DB_PATH and ANALOG_US_DB_PATH and files next to them: only
// inside the temporary root of the isolated test runtime, compared by real paths (a link inside the root cannot lead out).
const isolationRoot = process.env.STOCKBOARD_ISOLATION_ROOT?.trim() ?? ''
const deletedPaths = [process.env.STOCKBOARD_DB_PATH, process.env.US_ANALYTICS_DB_PATH, process.env.ANALOG_US_DB_PATH]
if (assertIsolatedRuntimeEnvironment() !== 'test' || !path.basename(isolationRoot).startsWith('stockboard-test-')
  || deletedPaths.some((file) => !file || !path.resolve(file).startsWith(path.resolve(isolationRoot) + path.sep))) {
  throw new Error('Run with npm run test:us-derived-generation (the isolated test runtime)')
}
for (const file of deletedPaths as string[]) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  if (!fs.realpathSync(path.dirname(file)).startsWith(fs.realpathSync(isolationRoot) + path.sep)) {
    throw new Error(`test:us-derived-generation refuses ${file}: outside the isolated test root`)
  }
}
const root = process.cwd()
const folder = path.join(path.dirname(process.env.STOCKBOARD_DB_PATH!), 'us-derived-generation')
fs.rmSync(folder, { recursive: true, force: true })
fs.mkdirSync(folder)

const DATES: string[] = []
for (let day = new Date('2026-12-24T00:00:00Z'); DATES.length < 240; day = new Date(day.getTime() - 86_400_000)) {
  if (day.getUTCDay() % 6 !== 0) DATES.unshift(day.toISOString().slice(0, 10))
}
const D = DATES[239]
const VERIFIED = DATES[236]
// ZZNEW has 50 days (too short for features); ZZGONE is inactive; KO has no copy-state row count (history by OFFSET).
const TICKERS: Array<[ticker: string, active: number, days: number, copyRows: number]> = [
  ['AAPL', 1, 240, 240], ['MSFT', 1, 240, 240], ['NVDA', 1, 240, 240], ['KO', 1, 240, 0], ['ZZNEW', 1, 50, 50], ['ZZGONE', 0, 240, 240],
]
const ELIGIBLE = ['AAPL', 'MSFT', 'NVDA', 'KO']

async function sql(file: string, statements: string) {
  const client = createClient({ url: `file:${file}` })
  try { await client.executeMultiple(statements) } finally { client.close() }
}

async function buildFixture(dir: string): Promise<void> {
  fs.mkdirSync(dir)
  const analytics = createClient({ url: `file:${path.join(dir, 'us.db')}` })
  await ensureSchema(analytics)
  await analytics.executeMultiple(`
    CREATE TABLE IF NOT EXISTS us_analytics_copy_state (ticker TEXT PRIMARY KEY, status TEXT NOT NULL, ohlcv_rows INTEGER NOT NULL DEFAULT 0,
      snapshot_rows INTEGER NOT NULL DEFAULT 0, price_basis TEXT, updated_at INTEGER NOT NULL DEFAULT (unixepoch()));
    CREATE TABLE IF NOT EXISTS us_analytics_metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL DEFAULT (unixepoch()));`)
  const statements: Array<{ sql: string; args: Array<string | number | null> }> = []
  const add = (text: string, ...args: Array<string | number | null>) => statements.push({ sql: text, args })
  for (const [ticker, active, days, copyRows] of TICKERS) {
    add(`INSERT INTO ticker_universe (ticker, active) VALUES (?, ?)`, ticker, active)
    add(`INSERT INTO us_analytics_copy_state (ticker, status, ohlcv_rows) VALUES (?, 'done', ?)`, ticker, copyRows)
    DATES.slice(240 - days).forEach((date, i) => {
      const close = 50 + ticker.length * 7 + i * 0.25
      add(`INSERT INTO ohlcv_daily (ticker, date, open, high, low, close, volume) VALUES (?, ?, ?, ?, ?, ?, 1000)`, ticker, date, close, close + 1, close - 1, close)
      if (date <= DATES[233]) return
      add(`INSERT INTO daily_snapshots (ticker, date) VALUES (?, ?)`, ticker, date)
      const raw = ticker === 'ZZNEW' ? null : 0.5
      add(`INSERT INTO physical_momentum_metrics (market, symbol, date, velocity, acceleration, momentum, force, ma_angle_avg, energy,
        physical_momentum_score, physical_force_score, physical_energy_score) VALUES ('US', ?, ?, ?, 0.1, 0.2, 0.3, 0.4, 0.6, 1.2, -0.7, 2.5)`, ticker, date, raw)
      if (!ELIGIBLE.includes(ticker)) return
      add(`INSERT INTO ml_feature_vectors (ticker, date, feature_json, vector_json) VALUES (?, ?, '{}', '[]')`, ticker, date)
      add(`INSERT INTO ml_feature_vectors_v2 (ticker, date, feature_set, feature_json, vector_json) VALUES (?, ?, ?, '{}', '[]')`, ticker, date, ML_PHYSICS_FEATURE_SET)
    })
  }
  add(`INSERT INTO ml_predictions (as_of_date, horizon_days, direction, ticker, run_id, rank, score, feature_json, reason_json, explanation_json)
    VALUES (?, 20, 'up', 'AAPL', 'r', 1, 0.7, '{}', '{}', '{}')`, D)
  add(`INSERT INTO serving_ml_physics_candidates (as_of_date, direction, horizon_days, rank, ticker, candidate_score, feature_json, reason_json, explanation_json)
    VALUES (?, 'up', 20, 1, 'MSFT', 0.8, '{}', '{}', '{}')`, D)
  add(`INSERT INTO ml_pipeline_generations (market, pipeline, generation_version, status, baseline_source_date, last_delta_source_date, feature_set,
    baseline_completed_at, last_delta_completed_at, payload_json) VALUES ('US', ?, ?, 'complete', ?, ?, ?, 1, 1, '{"baseline":{"fullHistoryModelReady":true}}')`,
  ML_PIPELINE_NAME, ML_PIPELINE_GENERATION_VERSION, VERIFIED, VERIFIED, ML_PHYSICS_FEATURE_SET)
  for (const [key, value] of [
    ['ohlcv_price_basis', US_ADJUSTED_PRICE_BASIS], ['derived_price_basis', US_ADJUSTED_PRICE_BASIS], ['analog_index_price_basis', US_ADJUSTED_PRICE_BASIS],
    ['derived_price_date', VERIFIED], ['analog_index_price_date', D], ...fullGenerationMetadata(VERIFIED, usDerivedRules(root)),
  ]) add(`INSERT INTO us_analytics_metadata (key, value) VALUES (?, ?)`, key, value)
  await analytics.batch(statements, 'write')
  analytics.close()

  const analog = createClient({ url: `file:${path.join(dir, 'analog.db')}` })
  await analog.executeMultiple(`
    CREATE TABLE analog_sequence_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
    CREATE TABLE analog_sequence_prices (ticker TEXT NOT NULL, date TEXT NOT NULL, close REAL NOT NULL, PRIMARY KEY (ticker, date)) WITHOUT ROWID;
    ATTACH DATABASE '${path.join(dir, 'us.db')}' AS source;
    INSERT INTO analog_sequence_prices SELECT ticker, date, close FROM source.ohlcv_daily WHERE close > 0;
    DETACH DATABASE source;`)
  await analog.batch([['version', String(MA_SEQUENCE_VERSION)], ['completed', '1'], ['source_date', D], ['price_completed', '1'],
    ['price_source_date', D], ['price_chunks_completed', '1'], ['price_chunks_source_date', D]]
    .map(([key, value]) => ({ sql: `INSERT INTO analog_sequence_meta (key, value) VALUES (?, ?)`, args: [key, value] })), 'write')
  analog.close()
}

const base = path.join(folder, 'base')
let copies = 0
/** A copy of the fixture with one change (SQL on the analytics DB, then on the analog DB). */
async function fixture(change = '', analogChange = ''): Promise<{ us: string; analog: string }> {
  const dir = path.join(folder, `copy-${copies += 1}`)
  fs.cpSync(base, dir, { recursive: true })
  const files = { us: path.join(dir, 'us.db'), analog: path.join(dir, 'analog.db') }
  if (change) await sql(files.us, change)
  if (analogChange) await sql(files.analog, analogChange)
  return files
}

async function meta(file: string, key: string): Promise<string | null> {
  const client = createClient({ url: `file:${file}` })
  try {
    const value = (await client.execute({ sql: `SELECT value FROM us_analytics_metadata WHERE key = ?`, args: [key] })).rows[0]?.value
    return value == null ? null : String(value)
  } finally { client.close() }
}

async function verify(files: { us: string; analog: string }, write: boolean) {
  const [us, analog] = [createClient({ url: `file:${files.us}` }), createClient({ url: `file:${files.analog}` })]
  try { return await verifyUsDerivedRange(us, analog, write) } finally { us.close(); analog.close() }
}

function testWeeklyPathRules(): void {
  const rules: UsDerivedRules = { fingerprint: 'fp', files: { 'lib/backtest/ml.ts': 'a', 'scripts/batch-ml-features.ts': 'b' } }
  const good: Parameters<typeof usWeeklyPath>[0] = {
    meta: { ohlcv_price_basis: US_ADJUSTED_PRICE_BASIS, derived_price_basis: US_ADJUSTED_PRICE_BASIS, analog_index_price_basis: US_ADJUSTED_PRICE_BASIS,
      analog_index_price_date: D, incremental_verified_date: D, full_generation_date: '2026-11-30', full_generation_rules_fp: 'fp',
      full_generation_rules_json: JSON.stringify(rules.files) },
    priceDate: D, analogCurrent: true, auditedBaseline: true, rules, now: new Date('2027-01-03T00:30:00Z'), env: {},
  }
  assert.deepEqual(usWeeklyPath(good), { short: true, reasons: [], changedFiles: [] })
  const cases: Array<[string, Partial<typeof good> & { metaChange?: Record<string, string | null> }, RegExp]> = [
    ['basis', { metaChange: { derived_price_basis: 'raw' } }, /derived_price_basis=raw/],
    ['not verified', { metaChange: { incremental_verified_date: VERIFIED } }, new RegExp(`verified to ${VERIFIED}, prices to ${D}`)],
    ['analog date', { metaChange: { analog_index_price_date: VERIFIED } }, /analog index not done/],
    ['analog generation', { analogCurrent: false }, /analog index not done/],
    ['baseline', { auditedBaseline: false }, /no audited full-history baseline/],
    ['forced', { env: { US_WEEKLY_FORCE_FULL: '1' } }, /US_WEEKLY_FORCE_FULL=1/],
    ['no record', { metaChange: { full_generation_date: null } }, /no record of the last full generation/],
    ['broken record', { metaChange: { full_generation_rules_json: '{' } }, /no record of the last full generation/],
    ['file changed', { metaChange: { full_generation_rules_json: JSON.stringify({ ...rules.files, 'lib/backtest/ml.ts': 'z' }) } }, /rules changed since the full generation of 2026-11-30: lib\/backtest\/ml\.ts$/],
    ['file added', { rules: { fingerprint: 'fp', files: { ...rules.files, 'lib/backtest/new.ts': 'c' } } }, /lib\/backtest\/new\.ts/],
    ['fingerprint', { metaChange: { full_generation_rules_fp: 'old' } }, /rules changed .*: fingerprint/],
    ['35 days', { now: new Date('2027-01-05T00:00:00Z') }, /is 36 days old \(limit 35\)/],
    ['limit from env', { env: { US_WEEKLY_FULL_MAX_AGE_DAYS: '20' } }, /limit 20/],
    ['empty limit setting is the default', { env: { US_WEEKLY_FULL_MAX_AGE_DAYS: '' }, now: new Date('2027-01-05T00:00:00Z') }, /limit 35\)/],
    ['no price date', { priceDate: null }, /no price date/],
    ['unreadable rule file', { rules: { fingerprint: 'fp', files: { ...rules.files, 'lib/backtest/ml.ts': 'missing' } },
      metaChange: { full_generation_rules_json: JSON.stringify({ ...rules.files, 'lib/backtest/ml.ts': 'missing' }) } }, /rules unreadable: lib\/backtest\/ml\.ts/],
  ]
  for (const [name, change, reason] of cases) {
    const result = usWeeklyPath({ ...good, ...change, meta: { ...good.meta, ...change.metaChange } })
    assert.equal(result.short, false, name)
    assert.match(result.reasons.join(' | '), reason, name)
  }
  assert.deepEqual(usWeeklyPath({ ...good, meta: { ...good.meta, full_generation_rules_json: JSON.stringify({ ...rules.files, 'lib/backtest/ml.ts': 'z' }) } }).changedFiles, ['lib/backtest/ml.ts'])
}

/** Steps of the full and weekly runs whose scripts are no rules, and why: what they write is made again in each run. */
const STEPS_MADE_AGAIN: Record<string, string> = {
  'batch:ml-train': 'models, trained again', 'batch:ml-physics-train': 'models, trained again',
  'batch:ml-candidates': 'the latest date only', 'batch:ml-predict': 'the latest date only', 'batch:ml-physics-candidates': 'the latest date only',
  'batch:ml-insights': 'serving tables', 'batch:serving-backtest': 'serving tables', 'batch:dashboard-cache': 'serving tables',
  'batch:ml-similarity-evaluate': 'every stored date evaluated again', 'batch:ml-physics-evaluate': 'the current models evaluated again',
  'batch:pattern-stats': 'totals, deleted and made again', 'batch:stage-transitions': 'totals, deleted and made again',
  'batch:signal-stats': 'totals, deleted and made again', 'batch:signal-return-stats': 'totals, deleted and made again',
  'batch:us-ml-health': 'checks', 'batch:ml-accuracy-health': 'checks',
}

function testRulesFingerprint(): void {
  const repo = usDerivedRules(root)
  for (const file of ['lib/ml/physics-sector-context.ts', 'lib/timeframes.ts', 'lib/stage-classification.ts', 'lib/db/ohlcv-history-sql.ts',
    'scripts/run-us-ml-job.ts#runFullHistory', 'package.json#batch:forward-returns:ml', 'package.json#batch:us-ml-weekly-replay']) {
    assert.ok(repo.files[file] && repo.files[file] !== 'missing', `${file} counts`)
  }
  assert.deepEqual(Object.keys(repo.files).filter((file) => repo.files[file] === 'missing'), [], 'every import resolves')
  assert.deepEqual(repo.skipped, Object.keys(US_DERIVED_NOT_RULES).sort(), 'every file left out is reached (no stale entry)')
  assert.equal(repo.files['scripts/run-us-ml-job.ts'], undefined, 'only runFullHistory of the job counts')
  assert.match(repo.files['(versions)'], /^[0-9a-f]{64}$/, 'the version constants count')
  // Every step the full and weekly runs take is a rule (its script reached from the roots) or made again in each run.
  const job = fs.readFileSync(path.join(root, 'scripts/run-us-ml-job.ts'), 'utf8')
  const body = job.slice(job.indexOf('async function runFullHistory('), job.indexOf('async function runDailyServing('))
  const commands = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts as Record<string, string>
  const steps = [...new Set(body.match(/'batch:[a-z0-9:-]+'/g)!.map((step) => step.slice(1, -1)))]
  assert.ok(steps.length >= 25, `steps ${steps.length}`)
  for (const step of steps) {
    const file = /scripts\/[\w.-]+\.ts/.exec(commands[step] ?? '')?.[0] ?? `(no script for ${step})`
    assert.notEqual(step in STEPS_MADE_AGAIN, file in repo.files, `${step} (${file}): a rule, or made again in each run`)
  }
  assert.deepEqual(usDerivedRules(root), repo, 'the same files give the same fingerprint')

  const copy = path.join(folder, 'rules')
  const write = (file: string, text: string) => { fs.mkdirSync(path.dirname(path.join(copy, file)), { recursive: true }); fs.writeFileSync(path.join(copy, file), text) }
  for (const file of Object.keys(repo.files).map((name) => name.split('#')[0]).filter((name) => name.includes('/'))) {
    write(file, fs.readFileSync(path.join(root, file), 'utf8'))
  }
  write('package.json', fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  const { skipped: _, ...copied } = usDerivedRules(copy)
  const { skipped: __, ...expected } = repo
  assert.deepEqual(copied, expected, 'the copy (without the files left out) gives the same fingerprint')
  const changed = (edit: () => void) => {
    const before = usDerivedRules(copy)
    edit()
    const after = usDerivedRules(copy)
    assert.notEqual(after.fingerprint, before.fingerprint)
    return [...new Set([...Object.keys(before.files), ...Object.keys(after.files)])].filter((file) => before.files[file] !== after.files[file]).sort()
  }
  assert.deepEqual(changed(() => fs.appendFileSync(path.join(copy, 'scripts/batch-ml-labels.ts'), '\n// a note\n')), ['scripts/batch-ml-labels.ts'])
  assert.deepEqual(changed(() => {
    write('lib/new-rule-part.ts', 'export const PART = 1\n')
    write('lib/new-rule.ts', "import { PART } from './new-rule-part'\nexport const NEW_RULE = PART\n")
    fs.appendFileSync(path.join(copy, 'lib/timeframes.ts'), "\nexport { NEW_RULE } from '@/lib/new-rule'\n")
  }), ['lib/new-rule-part.ts', 'lib/new-rule.ts', 'lib/timeframes.ts'], 'a new import is followed, relative ones too')
  const job2 = path.join(copy, 'scripts/run-us-ml-job.ts')
  assert.deepEqual(changed(() => fs.writeFileSync(job2, fs.readFileSync(job2, 'utf8').replace("?? '420'", "?? '400'"))), ['scripts/run-us-ml-job.ts#runFullHistory'])
  const before = usDerivedRules(copy).fingerprint
  fs.appendFileSync(job2, '\nfunction helperOutsideTheRun() { return 1 }\n')
  assert.equal(usDerivedRules(copy).fingerprint, before, 'a change outside runFullHistory does not count')
  assert.deepEqual(changed(() => {
    const pkg = JSON.parse(fs.readFileSync(path.join(copy, 'package.json'), 'utf8'))
    pkg.scripts['batch:forward-returns:ml'] = pkg.scripts['batch:forward-returns:ml'].replace('5,10,20', '5,10,30')
    write('package.json', JSON.stringify(pkg))
  }), ['package.json#batch:forward-returns:ml'])
  fs.rmSync(path.join(copy, 'lib/physical-momentum.ts'))
  assert.equal(usDerivedRules(copy).files['lib/physical-momentum.ts'], 'missing')
}

async function testDailyVerification(): Promise<void> {
  const files = await fixture()
  const dry = await verify(files, false)
  assert.equal(dry.note, `would verify to ${D}`)
  assert.equal(await meta(files.us, 'incremental_verified_date'), VERIFIED, 'nothing written without write')
  assert.equal((await verify(files, true)).note, `verified to ${D}`)
  assert.equal(await meta(files.us, 'incremental_verified_date'), D)
  assert.equal((await verify(files, true)).note, `already verified to ${D}`)

  const breaks: Array<[string, string, string, RegExp]> = [
    ['PMS score missing', `UPDATE physical_momentum_metrics SET physical_force_score = NULL WHERE symbol = 'AAPL' AND date = '${DATES[238]}'`, '', new RegExp(`${DATES[238]}: PMS 4/5`)],
    ['PMS extreme', `UPDATE physical_momentum_metrics SET physical_energy_score = 9 WHERE symbol = 'MSFT' AND date = '${D}'`, '', /PMS 5\/5, extreme 1/],
    ['feature missing (history by OFFSET)', `DELETE FROM ml_feature_vectors WHERE ticker = 'KO' AND date = '${DATES[237]}'`, '', new RegExp(`${DATES[237]}: features 3/4`)],
    ['physics feature missing', `DELETE FROM ml_feature_vectors_v2 WHERE ticker = 'MSFT' AND date = '${D}'`, '', /physics features 3\/4/],
    ['snapshots missing', `DELETE FROM daily_snapshots WHERE date = '${DATES[237]}'`, '', /snapshots 0/],
    ['predictions missing', `DELETE FROM ml_predictions`, '', /predictions 0, physics candidates 1/],
    ['candidates missing', `DELETE FROM serving_ml_physics_candidates`, '', /physics candidates 0/],
    ['analog price changed', '', `UPDATE analog_sequence_prices SET close = close + 0.01 WHERE ticker = 'NVDA' AND date = '${DATES[238]}'`, /analog prices 5\/6/],
    ['analog price missing', '', `DELETE FROM analog_sequence_prices WHERE ticker = 'ZZGONE' AND date = '${D}'`, /analog prices 5\/6/],
    ['analog generation old', '', `UPDATE analog_sequence_meta SET value = '${VERIFIED}' WHERE key = 'price_source_date'`, /analog index not done/],
    ['analog chunks old', '', `UPDATE analog_sequence_meta SET value = '${VERIFIED}' WHERE key = 'price_chunks_source_date'`, /analog index not done/],
    ['derived basis', `UPDATE us_analytics_metadata SET value = 'raw' WHERE key = 'derived_price_basis'`, '', /derived_price_basis=raw/],
    ['no verified date', `DELETE FROM us_analytics_metadata WHERE key = 'incremental_verified_date'`, '', /no verified date yet/],
  ]
  for (const [name, change, analogChange, problem] of breaks) {
    const broken = await fixture(change, analogChange)
    const result = await verify(broken, true)
    assert.match(result.note, problem, name)
    assert.equal(await meta(broken.us, 'incremental_verified_date'), name === 'no verified date' ? null : VERIFIED, `${name}: not moved`)
  }
  const us = createClient({ url: `file:${files.us}` })
  assert.deepEqual(await derivedRangeProblems(reader(us), null, DATES[200], D, 30), [`more than 30 price dates since ${DATES[200]}`])
  assert.deepEqual(await derivedRangeProblems(reader(us), null, VERIFIED, '2026-12-25'), ['no prices on 2026-12-25'])
  us.close()
}

const fakeNpm = path.join(folder, 'bin', 'npm')
fs.mkdirSync(path.dirname(fakeNpm))
fs.writeFileSync(fakeNpm, `#!${process.execPath}
const fs = require('node:fs')
const script = process.argv[3]
const env = process.env
const extra = ['ML_MODEL_DETERIORATION_STRICT', 'US_ML_HEALTH_WRITE', 'ML_ACCURACY_STRICT', 'DB_MAINT_TARGETS', 'US_FOUNDATION_ACCEPT_INCREMENTAL_DATE']
  .filter((key) => env[key]).map((key) => ' ' + key + '=' + env[key]).join('')
fs.appendFileSync(env.FAKE_NPM_LOG, script + ' role=' + env.STOCKBOARD_DB_ROLE + extra + '\\n')
const change = JSON.parse(env.FAKE_NPM_SQL || '{}')[script]
if (change) { const db = new (require('node:sqlite').DatabaseSync)(env.US_ANALYTICS_DB_PATH); db.exec(change); db.close() }
`, { mode: 0o755 })

/** As main() in aad6b3a (scripts/run-us-ml-weekly-efficient.ts:229-257). */
const OLD = (current: boolean, baseline: boolean) => [
  'batch:us-adjusted-foundation role=source', 'batch:us-analytics-validate role=us-analytics',
  ...current ? [baseline ? 'batch:us-ml-weekly-replay role=us-analytics' : 'batch:us-ml-full-history role=us-analytics'] : [],
  'batch:ml-model-deterioration role=us-analytics ML_MODEL_DETERIORATION_STRICT=1', 'batch:us-ml-health role=us-analytics US_ML_HEALTH_WRITE=1',
  'batch:ml-accuracy-health role=us-analytics ML_ACCURACY_STRICT=1', 'db:maintenance role=us-analytics DB_MAINT_TARGETS=us',
]

/** The weekly script on a copy of the fixture, at the paths the isolated runtime pins (its own checks require them). */
const PINNED = { us: process.env.US_ANALYTICS_DB_PATH!, analog: process.env.ANALOG_US_DB_PATH! }
function weekly(files: { us: string; analog: string }, env: Record<string, string>, fakeSql: Record<string, string> = {}) {
  const log = path.join(path.dirname(files.us), 'npm.log')
  for (const name of ['us', 'analog'] as const) {
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${PINNED[name]}${suffix}`, { force: true })
    fs.copyFileSync(files[name], PINNED[name])
  }
  const result = spawnSync(path.join(root, 'node_modules', '.bin', 'tsx'), ['scripts/run-us-ml-weekly-efficient.ts'], {
    cwd: root,
    env: { ...process.env, PATH: `${path.dirname(fakeNpm)}:${process.env.PATH}`, STOCKBOARD_MEMORY_GUARD: '0', US_WEEKLY_FULL_MAX_AGE_DAYS: '100000',
      FAKE_NPM_LOG: log, FAKE_NPM_SQL: JSON.stringify(fakeSql), US_WEEKLY_SHORT_PATH: '', ...env },
    encoding: 'utf8',
    timeout: 120_000,
  })
  return { status: result.status, out: `${result.stdout}\n${result.stderr}`, npm: fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [] }
}

async function testWeeklyRunner(): Promise<void> {
  const current = `UPDATE us_analytics_metadata SET value = '${D}' WHERE key IN ('derived_price_date', 'incremental_verified_date')`
  // Off (the default): the old steps whatever the check says, and nothing written.
  for (const [name, change, steps] of [
    ['off, short path possible', '', OLD(false, true)],
    ['off, foundation current', current, OLD(true, true)],
    ['off, foundation current, no audited baseline', `${current}; DELETE FROM ml_pipeline_generations`, OLD(true, false)],
    ['off, rules changed', `UPDATE us_analytics_metadata SET value = json_set(value, '$."lib/backtest/ml.ts"', 'x') WHERE key = 'full_generation_rules_json'`, OLD(false, true)],
  ] as const) {
    const files = await fixture(change)
    const before = await Promise.all(['incremental_verified_date', 'derived_price_date'].map((key) => meta(files.us, key)))
    // A value left in the parent's environment changes nothing while it is off.
    const run = weekly(files, { US_FOUNDATION_ACCEPT_INCREMENTAL_DATE: D })
    assert.equal(run.status, 0, `${name}\n${run.out}`)
    assert.deepEqual(run.npm, steps, name)
    assert.deepEqual(await Promise.all(['incremental_verified_date', 'derived_price_date'].map((key) => meta(PINNED.us, key))), before, `${name}: nothing written`)
    if (name === 'off, short path possible') assert.match(run.out, new RegExp(`short path is possible for ${D} \\(US_WEEKLY_SHORT_PATH is off: not taking it\\)`))
    if (name === 'off, rules changed') assert.match(run.out, /the short path is not possible: rules changed since the full generation of [-\d]+: lib\/backtest\/ml\.ts/)
  }

  const short = [
    `batch:us-adjusted-foundation role=source US_FOUNDATION_ACCEPT_INCREMENTAL_DATE=${D}`, 'batch:us-analytics-validate role=us-analytics',
    'batch:us-ml-weekly-replay role=us-analytics', ...OLD(false, true).slice(2),
  ]
  let files = await fixture()
  let run = weekly(files, { US_WEEKLY_SHORT_PATH: '1' })
  assert.equal(run.status, 0, run.out)
  assert.deepEqual(run.npm, short, 'on: the short path')
  assert.equal(await meta(PINNED.us, 'incremental_verified_date'), D)
  assert.equal(await meta(PINNED.us, 'derived_price_date'), D, 'on: derived_price_date moves after the check at D')

  files = await fixture()
  run = weekly(files, { US_WEEKLY_SHORT_PATH: '1' }, { 'batch:us-adjusted-foundation': `UPDATE us_analytics_metadata SET value = '${D}' WHERE key = 'derived_price_date'` })
  assert.equal(run.status, 0, run.out)
  assert.deepEqual(run.npm, [short[0], ...OLD(false, true).slice(1)], 'on, but the foundation rebuilt: no replay')

  files = await fixture()
  run = weekly(files, { US_WEEKLY_SHORT_PATH: '1' }, { 'batch:us-ml-weekly-replay': `DELETE FROM ml_predictions` })
  assert.equal(run.status, 1, 'on, the replay left D incomplete: the run fails at the end')
  assert.deepEqual(run.npm, short.slice(0, -1), 'the checks still ran; no maintenance')
  assert.doesNotMatch(run.out, /US promoted backup prune/, 'no backup pruned after a failed short path')
  assert.equal(await meta(PINNED.us, 'derived_price_date'), VERIFIED, 'derived_price_date kept')
  assert.match(run.out, /short path left .* incomplete; derived_price_date kept: predictions 0/)

  files = await fixture(`UPDATE physical_momentum_metrics SET physical_momentum_score = NULL WHERE symbol = 'NVDA' AND date = '${DATES[237]}'`)
  run = weekly(files, { US_WEEKLY_SHORT_PATH: '1' })
  assert.equal(run.status, 0, run.out)
  assert.deepEqual(run.npm, OLD(false, true), 'on, a date missing its PMS: the full path')
  assert.equal(await meta(PINNED.us, 'incremental_verified_date'), VERIFIED)
}

async function main(): Promise<void> {
  await buildFixture(base)
  testWeeklyPathRules()
  testRulesFingerprint()
  await testDailyVerification()
  await testWeeklyRunner()
  fs.rmSync(folder, { recursive: true, force: true })
  console.log('ok: us-derived-generation (path rules, rules from the imports and the job steps, daily verification and 13 breaks, weekly runner 8 runs)')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
