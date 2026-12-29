// 米国株の段の直前の軽い確かめ（us-inputs-precheck）が、米国株の段の最後の確かめ（batch:us-ml-health の us_source_universe_activity）を、
// 週次の終わりの見込み（確かめの時刻＋72 時間）の切りの日で先に行い、落ちる見込みなら米国株の段の前に止めること。
// 1. ふつうの週（土曜の日次の取り直しの後、日曜 00:30 に始める）は通る。12/27 の週も、#210 の直しの後なら通る。
// 2. 土曜の取り直しが失敗した週と、取り直しが 6 日前で終わりには 7 日を過ぎる週は、時計の切りの日になって落ちる。
// 3. 道具そのものを一時の DB に向けて動かし、通れば 0、落ちれば 1 で終わる。日本株の段の後・米国株の段の前で、モデルは変えない。
// 表の形は lib/db/migrate.ts の写し（market_universe :200 は使う列と NOT NULL の列、market_data_runs :372・索引 :386）。
// 記録の payload の形は scripts/batch-us-universe.ts の写し。銘柄・日付・値は作ったもの。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createClient } from '@libsql/client'
import { assertIsolatedRuntimeEnvironment } from '@/lib/runtime/isolation'
import { usUniverseActivityCutoff } from '@/lib/us-universe-activity'
import {
  US_WEEKLY_PRECHECK_HORIZON_HOURS, precheckHorizonHours, reuseCompletedWeeklyStep, runUsWeeklyInputPrecheck,
} from '@/lib/us-weekly-precheck'

// It deletes and rewrites the DB at STOCKBOARD_SOURCE_DB_PATH: only inside the temporary root of the isolated test runtime,
// compared by real paths, and never through a link or another name of a file (Codex 12/30).
const isolationRoot = process.env.STOCKBOARD_ISOLATION_ROOT?.trim() ?? ''
const pinned = process.env.STOCKBOARD_SOURCE_DB_PATH ?? ''
if (assertIsolatedRuntimeEnvironment() !== 'test' || !path.basename(isolationRoot).startsWith('stockboard-test-') || !pinned
  || !path.resolve(pinned).startsWith(path.resolve(isolationRoot) + path.sep)) {
  throw new Error('Run with npm run test:us-weekly-precheck (the isolated test runtime)')
}
fs.mkdirSync(path.dirname(pinned), { recursive: true })
if (!fs.realpathSync(path.dirname(pinned)).startsWith(fs.realpathSync(isolationRoot) + path.sep)) {
  throw new Error(`test:us-weekly-precheck refuses ${pinned}: outside the isolated test root`)
}
for (const suffix of ['', '-wal', '-shm']) {
  const stat = fs.lstatSync(pinned + suffix, { throwIfNoEntry: false })
  if (stat && (stat.isSymbolicLink() || stat.nlink > 1)) throw new Error(`test:us-weekly-precheck refuses ${pinned + suffix}: a link`)
}
const root = process.cwd()
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8')
const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1000)
assert.equal(US_WEEKLY_PRECHECK_HORIZON_HOURS, 72)

// The tool opens the source DB the isolated runtime pins (lib/runtime/isolation.ts), so the test writes its tables there.
const databasePath = path.resolve(pinned)
fs.rmSync(databasePath, { force: true })
const client = createClient({ url: `file:${databasePath}` })

type UniverseRow = readonly [ticker: string, active: number, endDate: string]
type RunRow = readonly [status: string, startedIso: string, payloadJson: string]
const synced = (iso: string, cutoff: string): RunRow => ['success', iso, JSON.stringify({
  fetched: 21000,
  filtered: 12000,
  exchanges: ['NASDAQ', 'NYSE', 'NYSE ARCA', 'NYSE MKT', 'AMEX'],
  includeEtf: true,
  requireDateRange: true,
  strictSymbols: true,
  reconciled: true,
  activityCutoff: cutoff,
})]
const failedRun = (iso: string): RunRow => ['failed', iso, JSON.stringify({ limit: null, tickers: null })]

async function load(universe: UniverseRow[], runs: RunRow[]): Promise<void> {
  await client.execute('DELETE FROM market_universe')
  await client.execute('DELETE FROM market_data_runs')
  for (const [ticker, active, endDate] of universe) {
    await client.execute({
      sql: "INSERT INTO market_universe (market, ticker, active, end_date, source) VALUES ('US', ?, ?, ?, 'tiingo')",
      args: [ticker, active, endDate],
    })
  }
  for (const [status, startedIso, payloadJson] of runs) {
    await client.execute({
      sql: "INSERT INTO market_data_runs (market, job_type, status, started_at, payload_json) VALUES ('US', 'tiingo_universe', ?, ?, ?)",
      args: [status, seconds(startedIso), payloadJson],
    })
  }
}

const precheck = (now: Date, horizonHours?: number) => runUsWeeklyInputPrecheck({
  source: async (sql, args) => {
    const rows = (await client.execute({ sql, args })).rows
    return rows[0] ? { ...rows[0] } : undefined
  },
  now,
  horizonHours,
})

async function main(): Promise<void> {
  await client.execute(`CREATE TABLE market_universe (
    market TEXT NOT NULL,
    ticker TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    end_date TEXT,
    source TEXT NOT NULL,
    PRIMARY KEY (market, ticker)
  )`)
  await client.execute(`CREATE TABLE market_data_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    market TEXT NOT NULL,
    job_type TEXT NOT NULL,
    status TEXT NOT NULL,
    started_at INTEGER NOT NULL DEFAULT (unixepoch()),
    finished_at INTEGER,
    total_tickers INTEGER NOT NULL DEFAULT 0,
    succeeded INTEGER NOT NULL DEFAULT 0,
    failed INTEGER NOT NULL DEFAULT 0,
    rows_inserted INTEGER NOT NULL DEFAULT 0,
    error_summary TEXT,
    payload_json TEXT NOT NULL DEFAULT '{}'
  )`)
  await client.execute('CREATE INDEX market_data_runs_latest_idx ON market_data_runs(market, job_type, started_at)')

  // 1. 1/9（土）10:31 JST の取り直し（切り 12/27）の後、1/10（日）00:30 JST に始める週（確かめは日本株の段の後だが、ここでは 00:30 とする）。
  const start0110 = new Date('2027-01-09T15:30:00Z')
  await load([['EEE', 1, '2026-12-30'], ['FFF', 1, '2026-12-28'], ['GGG', 1, '2027-01-08']], [synced('2027-01-09T01:31:00Z', '2026-12-27')])
  const ordinary = await precheck(start0110)
  assert.equal(ordinary.ok, true, ordinary.lines.join('\n'))
  assert.match(ordinary.lines[0], /expected end 2027-01-12T15:30:00\.000Z \(this check \+ 72 h\): cutoff 2026-12-27 from the latest US universe sync/)
  assert.match(ordinary.lines[1], /us_source_universe_activity=ok\(2026-12-27 0\); active 3, stale 0, non-investable 0$/)

  // 12/27（日）00:30 JST の週: 12/26 の取り直し（切り 12/13）、CCC は 12/14 まで取引。直しの後なら、終わり（12/28 23:45）の確かめと同じく通る。
  const start1227 = new Date('2026-12-26T15:30:00Z')
  const list1226: UniverseRow[] = [['AAA', 1, '2026-12-24'], ['CCC', 1, '2026-12-14'], ['DDD', 0, '2026-11-20']]
  await load(list1226, [synced('2026-12-26T01:31:00Z', '2026-12-13')])
  assert.equal((await precheck(start1227)).ok, true)

  // 2. 土曜の取り直しが失敗した週: 終わりの見込み（12/29 15:30Z）の時計の切り 12/16 で、CCC に引っかかって落ちる。
  await load(list1226, [synced('2026-12-19T01:31:00Z', '2026-12-06'), failedRun('2026-12-26T01:31:00Z')])
  const failedSync = await precheck(start1227)
  assert.equal(failedSync.ok, false)
  assert.match(failedSync.lines[0], /cutoff 2026-12-16 from the wall clock: the latest US universe sync \(started 2026-12-26T01:31:00\.000Z, status failed\) did not finish cleanly/)
  assert.match(failedSync.lines[1], /us_source_universe_activity=invalid\(2026-12-16 1\)/)
  // 取り直しが 6 日前の週: 確かめの時刻では 7 日以内でも、終わりの見込みでは 9.6 日で時計の切り（12/16）になり、12/10 までの HHH で落ちる。
  await load([['AAA', 1, '2026-12-24'], ['HHH', 1, '2026-12-10']], [synced('2026-12-20T01:31:00Z', '2026-12-07')])
  assert.equal(usUniverseActivityCutoff(new Date('2026-12-20T01:31:00Z')), '2026-12-07')
  const oldSync = await precheck(start1227)
  assert.equal(oldSync.ok, false)
  assert.match(oldSync.lines[0], /cutoff 2026-12-16 from the wall clock: .* is 9\.6 days old, more than 7/)
  // 同じ一覧でも、見込みを 0 時間にすれば今の確かめ（6.6 日、切り 12/07）で通る: 落ちるのは終わりの見込みのため。
  assert.equal((await precheck(start1227, 0)).ok, true)

  // 3. 道具そのものを動かす（今の時刻で）。2 時間前に取り直した一覧は通り、最後の取り直しが失敗なら 1 で終わる。
  const now = Date.now()
  const twoHoursAgo = new Date(now - 2 * 60 * 60 * 1000)
  const today = new Date(now).toISOString().slice(0, 10)
  const run = () => spawnSync(path.join(root, 'node_modules', '.bin', 'tsx'), ['scripts/check-us-weekly-inputs.ts'], {
    cwd: root,
    env: process.env,
    encoding: 'utf8',
    timeout: 60_000,
  })
  await load([['AAA', 1, today]], [synced(twoHoursAgo.toISOString(), usUniverseActivityCutoff(twoHoursAgo))])
  const passed = run()
  assert.equal(passed.status, 0, `${passed.stdout}\n${passed.stderr}`)
  assert.match(passed.stdout, /us_source_universe_activity=ok\(/)
  await load([['AAA', 1, today], ['OLD', 1, '2000-01-03']], [failedRun(twoHoursAgo.toISOString())])
  const stopped = run()
  assert.equal(stopped.status, 1, `${stopped.stdout}\n${stopped.stderr}`)
  assert.match(stopped.stdout, /us_source_universe_activity=invalid\(/)
  assert.match(stopped.stderr, /US weekly input precheck failed/)
  // Codex 12/30 (#215): an empty or blank horizon is the default 72 hours, not 0; a bad one stops.
  for (const value of [undefined, '', '  ']) assert.equal(precheckHorizonHours(value), 72, `'${value}'`)
  assert.equal(precheckHorizonHours('0'), 0)
  assert.equal(precheckHorizonHours(' 48 '), 48)
  for (const value of ['-1', 'abc', 'NaN']) assert.throws(() => precheckHorizonHours(value), /must be a number of hours/, value)
  const blank = spawnSync(path.join(root, 'node_modules', '.bin', 'tsx'), ['scripts/check-us-weekly-inputs.ts'], {
    cwd: root, env: { ...process.env, US_WEEKLY_PRECHECK_HORIZON_HOURS: '' }, encoding: 'utf8', timeout: 60_000,
  })
  assert.match(blank.stdout, /\(this check \+ 72 h\)/, 'the tool reads an empty horizon as 72 hours')
  // Codex 12/30 (#215 round 2): a missing source database stops the tool, and no empty database is made in its place.
  const missingSource = path.join(path.dirname(pinned), 'missing-source.db')
  const missing = spawnSync(path.join(root, 'node_modules', '.bin', 'tsx'), ['scripts/check-us-weekly-inputs.ts'], {
    cwd: root, env: { ...process.env, STOCKBOARD_SOURCE_DB_PATH: missingSource }, encoding: 'utf8', timeout: 60_000,
  })
  assert.notEqual(missing.status, 0, missing.stdout)
  assert.match(missing.stderr, /is not a database file; nothing opened or made/, missing.stderr)
  assert.equal(fs.existsSync(missingSource), false, 'no database is made for a missing source')
  // Codex 12/30 (#215): on a restart of the same run, the precheck runs again unless the US step is completed too.
  assert.equal(reuseCompletedWeeklyStep('us-inputs-precheck', new Set(['jp-features-models', 'us-inputs-precheck'])), false)
  assert.equal(reuseCompletedWeeklyStep('us-inputs-precheck', new Set(['us-inputs-precheck', 'us-features-models'])), true)
  assert.equal(reuseCompletedWeeklyStep('jp-features-models', new Set(['jp-features-models'])), true)

  // 日本株の段の後・米国株の段の直前で、モデルは変えない（戻しなし）。落ちれば週次はそこで止まる（STOP）。
  const weeklyRunner = read('scripts/run-weekly-optimization.ts')
  const stepsStart = weeklyRunner.indexOf('function steps(): Step[] {')
  const stepIds = [...weeklyRunner.slice(stepsStart).matchAll(/\n {6}id: '([a-z-]+)'/g)].map((match) => match[1])
  assert.deepEqual(stepIds, [
    'jp-features-models',
    'us-inputs-precheck',
    'us-features-models',
    'jp-analog-index',
    'us-analog-index',
    'dashboard-cache',
    'database-maintenance',
  ])
  const precheckStart = weeklyRunner.indexOf("id: 'us-inputs-precheck'")
  const precheckStep = weeklyRunner.slice(precheckStart, weeklyRunner.indexOf("id: '", precheckStart + 1))
  assert.match(precheckStep, /npmScript: 'batch:us-weekly-precheck'/)
  assert.match(precheckStep, /STOCKBOARD_SOURCE_DB_PATH: jpDbPath/, 'it reads the same source DB as the US step')
  assert.doesNotMatch(precheckStep, /modelDbPath|rollbackScripts/, 'no model snapshot and no rollback')
  assert.match(weeklyRunner, /STOP \$\{step\.id\}: downstream publication was not started`\)\n\s+break/, 'a failed step stops the run')
  assert.match(read('package.json'), /"batch:us-weekly-precheck": "tsx --env-file=\.env\.local scripts\/check-us-weekly-inputs\.ts"/)
  assert.match(weeklyRunner, /step\.status === 'completed' && reuseCompletedWeeklyStep\(step\.id, completedIds\)/, 'the runner uses the restart rule')
  assert.match(read('scripts/check-us-weekly-inputs.ts'), /PRAGMA query_only=ON/)

  client.close()
  fs.rmSync(databasePath, { force: true })
  console.log('us weekly precheck: ok')
}

main().catch((error) => {
  client.close()
  console.error(error)
  process.exit(1)
})
