// 週次（run-weekly-optimization.ts の us-features-models）の batch:us-ml-health が、銘柄一覧を最後に取り直したとき
// （米国株の日次の batch-us-universe）の切りの日で active の銘柄を確かめること。12/28 の週次は、12/26 の取り直しの切り 12/13 の
// 一覧を、終わり（12/28 23:45）の時計の切り 12/15 で確かめ、12/14 まで取引のあった 6 銘柄で落ちた。
// 1. 日次（指定なし）は、取り直しの記録があってもなくても時計の切りの日のまま（今までと同じ）。
// 2. 週次は、最後の取り直しが全部の印を付け直して 7 日以内なら、その切りの日を使う。日をまたいでも、7 日までは通る。
// 3. 最後の取り直しが次のどれかなら、時計の切りの日（今までどおり）: 記録が無い、前の形（切りの日が無い）、途中で失敗した
//    （failed・partial・止まったまま running）、一部の銘柄だけの更新、7 日より前。本当に古い一覧では落ちる。
// 4. 週次の途中に日次が一覧を取り直したら、その新しい切りの日を使う。取り直しの最中（始めて 60 分以内の running）は、その前の回を使う。
// 5. 記録を探す SQL と数える SQL を、一時の小さな DB で本当に動かす。どの切りの日を使ったかと、そのわけを 1 行で言う。
// 6. 週次の US の段だけが last-refresh を渡し、日次の道には無い。下の段は env をそのまま渡す。取り直しが記録とログを書く。
// 7. 取り直しの道具（scripts/batch-us-universe.ts）を一時の DB で本当に動かす（Tiingo の一覧は作った zip、通信はしない）。
//    「US universe complete: … reconciled=true, activityCutoff=…」の行は、market_data_runs の成功の記録を書けた後にだけ出る。
//    記録を書けなかったときは、行が出ず、記録は failed になり、週次の確かめは時計の切りの日を使う。
//    同じ記号の行が 2 つ以上あるとき（昔の別の会社の行）は、今の会社の 1 行だけを残す。一覧の順が逆でも同じ。
// 8. 60 分（取り直しの最中とみなす長さ）は、日次の取り直しの打ち切り（US_UNIVERSE_TIMEOUT_MINUTES、既定 30 分）より長い。
// 表の形は lib/db/migrate.ts の写し（market_universe :200 は使う列と NOT NULL の列、market_data_runs :372・索引 :386）。
// 記録の payload の形は scripts/batch-us-universe.ts の始めの insert と終わりの更新の写し。銘柄・日付・値は作ったもの。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createClient } from '@libsql/client'
import {
  US_UNIVERSE_LAST_REFRESH_SQL,
  US_UNIVERSE_REFRESH_MAX_AGE_DAYS,
  US_UNIVERSE_REFRESH_RUNNING_GRACE_MINUTES,
  type UsUniverseRefreshRecord,
  usSourceUniverseActivitySql,
  usUniverseActivityCutoff,
  usUniverseHealthCutoff,
  usUniverseLastRefreshArgs,
} from '@/lib/us-universe-activity'
import { assertIsolatedRuntimeEnvironment } from '@/lib/runtime/isolation'

// It deletes the database at STOCKBOARD_DB_PATH and files next to it: only inside the temporary root of the isolated test
// runtime, compared by real paths (a symbolic link inside the root cannot lead outside it).
const isolationRoot = process.env.STOCKBOARD_ISOLATION_ROOT?.trim() ?? ''
if (assertIsolatedRuntimeEnvironment() !== 'test' || !process.env.STOCKBOARD_DB_PATH || !path.basename(isolationRoot).startsWith('stockboard-test-')
  || !path.resolve(process.env.STOCKBOARD_DB_PATH).startsWith(path.resolve(isolationRoot) + path.sep)) {
  throw new Error('Run with npm run test:us-universe-health-cutoff (the isolated test runtime)')
}
fs.mkdirSync(path.dirname(process.env.STOCKBOARD_DB_PATH), { recursive: true })
if (!fs.realpathSync(path.dirname(process.env.STOCKBOARD_DB_PATH)).startsWith(fs.realpathSync(isolationRoot) + path.sep)) {
  throw new Error('test:us-universe-health-cutoff refuses STOCKBOARD_DB_PATH outside the isolated test root')
}
// The database files themselves must not be links out of the root either (Codex 12/30): SQLite would open the target.
for (const suffix of ['', '-wal', '-shm']) {
  // A symbolic link, or a hard link (more than one name for the file, Codex 12/30), could share a file outside the root.
  const stat = fs.lstatSync(`${process.env.STOCKBOARD_DB_PATH}${suffix}`, { throwIfNoEntry: false })
  if (stat && (stat.isSymbolicLink() || stat.nlink > 1)) {
    throw new Error(`test:us-universe-health-cutoff refuses STOCKBOARD_DB_PATH${suffix}: a symbolic or hard link`)
  }
}
const root = process.cwd()
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8')
const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1000)
const DAY_MS = 24 * 60 * 60 * 1000

// 12/26（土）10:31 JST の日次の取り直し、12/28（月）23:45 JST の週次の終わり。
const SYNC_1226_ISO = '2026-12-26T01:31:00Z'
const SYNC_1226: UsUniverseRefreshRecord = {
  status: 'success',
  startedAtSeconds: seconds(SYNC_1226_ISO),
  reconciled: 1,
  activityCutoff: '2026-12-13',
}
const WEEKLY_END = new Date('2026-12-28T14:45:00Z')
assert.equal(usUniverseActivityCutoff(new Date(SYNC_1226_ISO)), '2026-12-13', 'the 12/26 sync cutoff')
assert.equal(usUniverseActivityCutoff(WEEKLY_END), '2026-12-15', 'the wall-clock cutoff at the end of the 12/28 weekly')
assert.equal(US_UNIVERSE_REFRESH_MAX_AGE_DAYS, 7)
assert.equal(US_UNIVERSE_REFRESH_RUNNING_GRACE_MINUTES, 60)

// 1. 日次は時計の切りの日のまま。
for (const reference of [WEEKLY_END, new Date('2026-12-26T03:00:00Z'), new Date('2027-01-05T00:00:00Z')]) {
  for (const refresh of [null, SYNC_1226]) {
    const daily = usUniverseHealthCutoff({ fromLastRefresh: false, refresh, reference })
    assert.equal(daily.cutoff, usUniverseActivityCutoff(reference), `daily at ${reference.toISOString()}`)
    assert.equal(daily.wallClockCutoff, daily.cutoff)
    assert.equal(daily.source, 'wall-clock')
    assert.equal(daily.refreshStartedAt, null)
    assert.match(daily.reason, /^the wall clock: last-refresh is not requested/)
  }
}

// 2. 週次は 7 日以内の、全部の印を付け直した取り直しの切りの日。
const syncStartedMs = Date.parse(SYNC_1226_ISO)
for (const refresh of [SYNC_1226, { ...SYNC_1226, reconciled: true }]) {
  for (const reference of [WEEKLY_END, new Date(syncStartedMs + 3 * DAY_MS), new Date(syncStartedMs + 7 * DAY_MS)]) {
    const weekly = usUniverseHealthCutoff({ fromLastRefresh: true, refresh, reference })
    assert.equal(weekly.cutoff, '2026-12-13', `weekly at ${reference.toISOString()}`)
    assert.equal(weekly.wallClockCutoff, usUniverseActivityCutoff(reference))
    assert.equal(weekly.source, 'last-refresh')
    assert.equal(weekly.refreshStartedAt, '2026-12-26T01:31:00.000Z')
    assert.match(weekly.reason, /^the latest US universe sync \(started 2026-12-26T01:31:00\.000Z, status success\) set every flag with it, \d+\.\d days before this check \(at most 7\)$/)
  }
}
assert.match(usUniverseHealthCutoff({ fromLastRefresh: true, refresh: SYNC_1226, reference: WEEKLY_END }).reason, / 2\.6 days /)

// 3. 時計の切りの日に戻るとき。どれも 12/28 23:45 JST では 12/15。
const fallbacks: Array<[string, UsUniverseRefreshRecord | null | undefined, string, RegExp]> = [
  ['記録が無い', null, 'wall-clock-no-refresh-record', /no US universe sync is recorded/],
  ['記録が無い（undefined）', undefined, 'wall-clock-no-refresh-record', /no US universe sync is recorded/],
  ['途中で失敗した（failed）', { ...SYNC_1226, status: 'failed', reconciled: null, activityCutoff: null }, 'wall-clock-refresh-not-finished', /status failed\) did not finish cleanly/],
  ['途中で失敗した（一部の塊が失敗、partial）', { ...SYNC_1226, status: 'partial', reconciled: 0 }, 'wall-clock-refresh-not-finished', /status partial\) did not finish cleanly/],
  ['途中で止まったまま（running）', { ...SYNC_1226, status: 'running', reconciled: null, activityCutoff: null }, 'wall-clock-refresh-not-finished', /status running\) did not finish cleanly/],
  ['一部の銘柄だけの更新（0）', { ...SYNC_1226, reconciled: 0 }, 'wall-clock-refresh-partial', /updated only part of the list/],
  ['一部の銘柄だけの更新（false）', { ...SYNC_1226, reconciled: false }, 'wall-clock-refresh-partial', /updated only part of the list/],
  ['前の形（reconciled が無い）', { ...SYNC_1226, reconciled: null, activityCutoff: null }, 'wall-clock-refresh-old-format', /does not record the cutoff/],
  ['前の形（切りの日が無い）', { ...SYNC_1226, activityCutoff: null }, 'wall-clock-refresh-old-format', /does not record the cutoff/],
  ['形が違う（切りの日）', { ...SYNC_1226, activityCutoff: '2026/12/13' }, 'wall-clock-refresh-old-format', /does not record the cutoff/],
  ['形が違う（始めた時刻）', { ...SYNC_1226, startedAtSeconds: null }, 'wall-clock-refresh-old-format', /started at an unknown time/],
]
for (const [label, refresh, source, reason] of fallbacks) {
  const result = usUniverseHealthCutoff({ fromLastRefresh: true, refresh, reference: WEEKLY_END })
  assert.equal(result.source, source, label)
  assert.equal(result.cutoff, '2026-12-15', label)
  assert.match(result.reason, /^the wall clock: /, label)
  assert.match(result.reason, reason, label)
}
const tooLate = new Date(syncStartedMs + 7 * DAY_MS + 1000)
const tooOld = usUniverseHealthCutoff({ fromLastRefresh: true, refresh: SYNC_1226, reference: tooLate })
assert.equal(tooOld.source, 'wall-clock-refresh-too-old')
assert.equal(tooOld.cutoff, usUniverseActivityCutoff(tooLate))
assert.equal(tooOld.refreshStartedAt, '2026-12-26T01:31:00.000Z')
assert.match(tooOld.reason, /is 7\.0 days old, more than 7$/)

// 4・5. 一時の DB で SQL を動かす。
const databasePath = path.join(path.dirname(path.resolve(process.env.STOCKBOARD_DB_PATH)), 'us-universe-health-cutoff.db')
fs.rmSync(databasePath, { force: true })
const client = createClient({ url: `file:${databasePath}` })

type UniverseRow = readonly [market: string, ticker: string, active: number, endDate: string]
type RunRow = readonly [market: string, jobType: string, status: string, startedIso: string, payloadJson: string]

const startPayload = JSON.stringify({
  exchanges: ['NASDAQ', 'NYSE', 'NYSE ARCA', 'NYSE MKT', 'AMEX'],
  includeEtf: true,
  requireDateRange: true,
  strictSymbols: true,
  limit: null,
  tickers: null,
})
const endPayload = (extra: Record<string, unknown>) => JSON.stringify({
  fetched: 21000,
  filtered: 12000,
  exchanges: ['NASDAQ', 'NYSE', 'NYSE ARCA', 'NYSE MKT', 'AMEX'],
  includeEtf: true,
  requireDateRange: true,
  strictSymbols: true,
  ...extra,
})
const synced = (iso: string, cutoff: string): RunRow =>
  ['US', 'tiingo_universe', 'success', iso, endPayload({ reconciled: true, activityCutoff: cutoff })]

// 12/26 の取り直しの後の一覧: CCC は 12/14 まで取引があり、切り 12/13 で active のまま。DDD は前に active=0。JP は数えない。
const LIST_1226: UniverseRow[] = [
  ['US', 'AAA', 1, '2026-12-24'],
  ['US', 'BBB', 1, '2026-12-24'],
  ['US', 'CCC', 1, '2026-12-14'],
  ['US', 'DDD', 0, '2026-11-20'],
  ['JP', '1301', 1, '2026-11-02'],
]
// 1/9（土）の取り直し（切り 12/27）の後と、1/12（火）の取り直し（切り 12/30）の後。FFF は 12/28 まで、EEE は 12/30 まで取引。
const LIST_0109: UniverseRow[] = [
  ['US', 'EEE', 1, '2026-12-30'],
  ['US', 'FFF', 1, '2026-12-28'],
  ['US', 'GGG', 1, '2027-01-08'],
]
const LIST_0112: UniverseRow[] = [
  ['US', 'EEE', 1, '2026-12-30'],
  ['US', 'FFF', 0, '2026-12-28'],
  ['US', 'GGG', 1, '2027-01-11'],
]
const SYNC_0109_ISO = '2027-01-09T01:31:00Z'
const SYNC_0112_ISO = '2027-01-12T01:31:00Z'
assert.equal(usUniverseActivityCutoff(new Date(SYNC_0109_ISO)), '2026-12-27')
assert.equal(usUniverseActivityCutoff(new Date(SYNC_0112_ISO)), '2026-12-30')

async function load(universe: UniverseRow[], runs: RunRow[]): Promise<void> {
  await client.execute('DELETE FROM market_universe')
  await client.execute('DELETE FROM market_data_runs')
  for (const [market, ticker, active, endDate] of universe) {
    await client.execute({
      sql: "INSERT INTO market_universe (market, ticker, active, end_date, source) VALUES (?, ?, ?, ?, 'tiingo')",
      args: [market, ticker, active, endDate],
    })
  }
  for (const [market, jobType, status, startedIso, payloadJson] of runs) {
    await client.execute({
      sql: 'INSERT INTO market_data_runs (market, job_type, status, started_at, payload_json) VALUES (?, ?, ?, ?, ?)',
      args: [market, jobType, status, seconds(startedIso), payloadJson],
    })
  }
}

/** What check-us-ml-health does for us_source_universe_activity (scripts/check-us-ml-health.ts). */
async function check(reference: Date, fromLastRefresh = true) {
  const row = fromLastRefresh
    ? (await client.execute({ sql: US_UNIVERSE_LAST_REFRESH_SQL, args: usUniverseLastRefreshArgs(reference) })).rows[0]
    : undefined
  const chosen = usUniverseHealthCutoff({
    fromLastRefresh,
    refresh: row ? { status: row.status, startedAtSeconds: row.startedAtSeconds, reconciled: row.reconciled, activityCutoff: row.activityCutoff } : null,
    reference,
  })
  const counted = (await client.execute({ sql: usSourceUniverseActivitySql(), args: [chosen.cutoff, chosen.cutoff] })).rows[0]
  return { ...chosen, violating: Number(counted.violatingActiveCount ?? 0) }
}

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

  // 12/28 の週次の終わり: 最後の取り直しが使えないときは、どれも今までどおり 12/15 で CCC に引っかかって落ちる。
  // 前の 12/19 の取り直しは使えても、その後の回が使えなければ時計の切りの日（新しい回を飛ばさない）。
  const before = synced('2026-12-19T01:31:00Z', '2026-12-06')
  const unusableLatest: Array<[string, RunRow[], string]> = [
    ['記録が無い', [], 'wall-clock-no-refresh-record'],
    ['前の形の記録（今までの成功の回）', [['US', 'tiingo_universe', 'success', SYNC_1226_ISO, endPayload({})]], 'wall-clock-refresh-old-format'],
    ['壊れた payload', [before, ['US', 'tiingo_universe', 'success', SYNC_1226_ISO, 'not json']], 'wall-clock-refresh-old-format'],
    ['途中で失敗した（failed、始めの payload のまま）', [before, ['US', 'tiingo_universe', 'failed', SYNC_1226_ISO, startPayload]], 'wall-clock-refresh-not-finished'],
    ['一部の塊が失敗した（partial）', [before, ['US', 'tiingo_universe', 'partial', SYNC_1226_ISO, endPayload({ reconciled: false, activityCutoff: '2026-12-13' })]], 'wall-clock-refresh-not-finished'],
    ['途中で止まったまま（running、60 分より前）', [before, ['US', 'tiingo_universe', 'running', SYNC_1226_ISO, startPayload]], 'wall-clock-refresh-not-finished'],
    ['一部の銘柄だけの更新（TICKERS・LIMIT）', [before, ['US', 'tiingo_universe', 'success', SYNC_1226_ISO, endPayload({ reconciled: false, activityCutoff: '2026-12-13' })]], 'wall-clock-refresh-partial'],
  ]
  for (const [label, runs, source] of unusableLatest) {
    await load(LIST_1226, runs)
    const result = await check(WEEKLY_END)
    assert.equal(result.source, source, label)
    assert.equal(result.cutoff, '2026-12-15', label)
    assert.equal(result.violating, 1, `${label}: fails as before (CCC)`)
  }

  // 使える取り直し。後のほかの市場・ほかの処理の記録は見ない。
  await load(LIST_1226, [
    before,
    synced(SYNC_1226_ISO, '2026-12-13'),
    ['JP', 'tiingo_universe', 'failed', '2026-12-28T01:00:00Z', startPayload],
    ['US', 'tiingo_ohlcv', 'failed', '2026-12-28T01:00:00Z', startPayload],
  ])
  for (const reference of [WEEKLY_END, new Date(syncStartedMs + 7 * DAY_MS)]) {
    const weekly = await check(reference)
    assert.equal(weekly.source, 'last-refresh', reference.toISOString())
    assert.equal(weekly.cutoff, '2026-12-13')
    assert.equal(weekly.violating, 0, `weekly at ${reference.toISOString()} passes across the days`)
  }
  const daily = await check(WEEKLY_END, false)
  assert.equal(daily.source, 'wall-clock')
  assert.equal(daily.violating, 1, 'the daily keeps the wall-clock result')
  // 本当に古い一覧: 取り直しから 7 日より後（1/5）は時計の切り（12/22）で、12/14 までの CCC で落ちる。
  const stale = await check(new Date('2027-01-05T00:00:00Z'))
  assert.equal(stale.source, 'wall-clock-refresh-too-old')
  assert.equal(stale.cutoff, '2026-12-22')
  assert.equal(stale.violating, 1, 'a stale list fails')

  // 4. 週次（1/10 00:30 JST から）の途中、1/12（火）10:31 JST に日次が一覧を取り直した。
  const wednesday = new Date('2027-01-13T05:00:00Z') // 1/13 14:00 JST、時計の切りは 12/31
  assert.equal(usUniverseActivityCutoff(wednesday), '2026-12-31')
  await load(LIST_0112, [synced(SYNC_0109_ISO, '2026-12-27'), synced(SYNC_0112_ISO, '2026-12-30')])
  const afterResync = await check(wednesday)
  assert.equal(afterResync.source, 'last-refresh')
  assert.equal(afterResync.cutoff, '2026-12-30', 'the newer sync of 1/12 is used')
  assert.equal(afterResync.violating, 0, 'passes with the list the 1/12 sync left')
  // 取り直しの最中（1/12 10:41 JST、始めて 10 分）: 前の 1/9 の回で確かめて通る。時計の切り 12/30 なら FFF で落ちていた。
  const duringResync = new Date('2027-01-12T01:41:00Z')
  await load(LIST_0109, [
    synced(SYNC_0109_ISO, '2026-12-27'),
    ['US', 'tiingo_universe', 'running', SYNC_0112_ISO, startPayload],
  ])
  const during = await check(duringResync)
  assert.equal(during.source, 'last-refresh')
  assert.equal(during.cutoff, '2026-12-27', 'a sync in progress is skipped')
  assert.equal(during.violating, 0)
  assert.equal((await check(duringResync, false)).violating, 1, 'the wall clock (12/30) would catch FFF')
  // 1/12 の取り直しが失敗した、または止まったままのとき: 時計の切り（12/31）で、FFF と EEE で落ちる（今までどおり）。
  for (const status of ['failed', 'running']) {
    await load(LIST_0109, [synced(SYNC_0109_ISO, '2026-12-27'), ['US', 'tiingo_universe', status, SYNC_0112_ISO, startPayload]])
    const failedResync = await check(wednesday)
    assert.equal(failedResync.source, 'wall-clock-refresh-not-finished', status)
    assert.equal(failedResync.cutoff, '2026-12-31', status)
    assert.equal(failedResync.violating, 2, `${status}: fails as before`)
  }

  // 7. 取り直しの道具を一時の DB で動かす。
  await syncToolWritesTheLineOnlyAfterTheRecord()

  // 8. 60 分と、日次の打ち切りの既定。
  const timeoutDefault = read('scripts/update-us-latest.ts').match(/US_UNIVERSE_TIMEOUT_MINUTES \?\? '(\d+)'/)
  assert.ok(timeoutDefault, 'the US daily limits the universe sync')
  assert.ok(Number(timeoutDefault[1]) < US_UNIVERSE_REFRESH_RUNNING_GRACE_MINUTES, 'a sync killed by the daily is old enough to count as stopped')

  // 6. コードの道。
  const weeklyRunner = read('scripts/run-weekly-optimization.ts')
  const usStepStart = weeklyRunner.indexOf("id: 'us-features-models'")
  const usStep = weeklyRunner.slice(usStepStart, weeklyRunner.indexOf("id: '", usStepStart + 1))
  assert.match(usStep, /US_ML_HEALTH_UNIVERSE_CUTOFF: 'last-refresh'/, 'the weekly US step sets the mode')
  assert.match(usStep, /'batch:us-ml-health'/, 'the rollback runs the check')
  assert.equal(weeklyRunner.split('US_ML_HEALTH_UNIVERSE_CUTOFF').length - 1, 1, 'only the US step sets it')
  assert.match(weeklyRunner, /env: step\.env,/, 'the rollback publication uses the step env')
  assert.doesNotMatch(read('scripts/update-us-latest.ts'), /US_ML_HEALTH_UNIVERSE_CUTOFF/, 'the US daily never sets it')
  // The weekly's chain down to the check (wrapper → foundation / full history → check) neither sets nor clears it.
  for (const file of [
    'scripts/run-us-ml-weekly-efficient.ts',
    'scripts/ensure-us-adjusted-foundation.ts',
    'scripts/run-us-ml-job.ts',
  ]) {
    const source = read(file)
    assert.doesNotMatch(source, /US_ML_HEALTH_UNIVERSE_CUTOFF/, `${file} neither sets nor clears the mode`)
    assert.match(source, /\.\.\.process\.env,/, `${file} passes its env on`)
  }
  const health = read('scripts/check-us-ml-health.ts')
  assert.match(health, /process\.env\.US_ML_HEALTH_UNIVERSE_CUTOFF/)
  assert.match(health, /must be wall-clock or last-refresh/, 'an unknown mode stops the check')
  assert.match(health, /\? await sourceGet\(US_UNIVERSE_LAST_REFRESH_SQL, usUniverseLastRefreshArgs\(checkedAt\)\)/)
  assert.match(health, /universe activity cutoff \$\{universeCutoff\.cutoff\} from \$\{universeCutoff\.reason\}/, 'one log line: which cutoff and why')
  assert.match(health, /usSourceUniverseActivitySql\(\),\n\s+\[universeCutoff\.cutoff, universeCutoff\.cutoff\]/)
  assert.match(health, /qualityOk: violatingActiveCount === 0/)
  const universe = read('scripts/batch-us-universe.ts')
  assert.match(universe, /const reconciled = shouldReconcileUsUniverse\(/)
  assert.match(universe, /if \(reconciled\) \{/)
  assert.match(universe, /\n\s+reconciled,\n\s+activityCutoff,\n\s+\}\),\n\s+\}\)\.where\(eq\(marketDataRuns\.id, run\.id\)\)/, 'the success record carries it')
  assert.match(universe, /reconciled=\$\{reconciled\}, activityCutoff=\$\{activityCutoff\}, run=\$\{run\.id\}/, 'and the log says so')

  client.close()
  fs.rmSync(databasePath, { force: true })
  console.log('us universe health cutoff: ok')
}

/** Runs scripts/batch-us-universe.ts against a temp DB with a made-up Tiingo list (a stored zip, no network). */
async function syncToolWritesTheLineOnlyAfterTheRecord(): Promise<void> {
  // The tool opens the DB through lib/db/client, which accepts only the DB the isolated runtime pins (lib/runtime/isolation.ts).
  const syncDbPath = path.resolve(process.env.STOCKBOARD_DB_PATH!)
  const workDir = path.join(path.dirname(syncDbPath), 'us-universe-sync')
  fs.rmSync(workDir, { recursive: true, force: true })
  fs.mkdirSync(workDir, { recursive: true })
  const zipPath = path.join(workDir, 'supported_tickers.zip')
  const fetchLog = path.join(workDir, 'fetch.log')
  const stubPath = path.join(workDir, 'tiingo-list-stub.mjs')
  // The columns of Tiingo's supported_tickers.csv that lib/tiingo.ts reads. AAA trades today, OLD stopped in 2000.
  // A reused ticker has a row per company (PATH as in the real list, 2027-01-02): the current company's row stays, whichever
  // comes last. TIE: same endDate, the newer startDate. SAME: same dates, the earlier row. OTC: its newer row is on an
  // exchange that is not taken, so only the older one is left and it is not active.
  const today = new Date().toISOString().slice(0, 10)
  const csv = [
    'ticker,exchange,assetType,priceCurrency,startDate,endDate',
    `AAA,NYSE,Stock,USD,2000-01-03,${today}`,
    'OLD,NASDAQ,Stock,USD,1999-01-04,2000-01-03',
    `PATH,NYSE,Stock,USD,2021-04-21,${today}`, 'PATH,NASDAQ,Stock,USD,2010-08-06,2014-03-03',
    'BACK,NASDAQ,ETF,USD,2010-08-06,2014-03-03', `BACK,NYSE,Stock,USD,2021-04-21,${today}`,
    'TIE,NYSE,Stock,USD,1995-01-03,2025-10-30', 'TIE,NASDAQ,Stock,USD,2025-10-30,2025-10-30', 'TIE,AMEX,Stock,USD,,2025-10-30',
    'SAME,NYSE,Stock,USD,2001-01-03,2002-01-03', 'SAME,NASDAQ,Stock,USD,2001-01-03,2002-01-03',
    'OTC,NYSE,Stock,USD,2001-01-03,2009-01-05', `OTC,PINK,Stock,USD,2009-01-06,${today}`,
  ].join('\n') + '\n'
  fs.writeFileSync(zipPath, storedZip('supported_tickers.csv', Buffer.from(csv)))
  fs.writeFileSync(stubPath, `import fs from 'node:fs'
globalThis.fetch = async (input) => {
  const url = String(typeof input === 'object' && input && 'url' in input ? input.url : input)
  if (url !== 'https://apimedia.tiingo.com/docs/tiingo/daily/supported_tickers.zip') throw new Error('test: no network: ' + url)
  fs.appendFileSync(${JSON.stringify(fetchLog)}, url + '\\n')
  return new Response(fs.readFileSync(${JSON.stringify(zipPath)}), { status: 200 })
}
`)
  const runSync = () => spawnSync(path.join(root, 'node_modules', '.bin', 'tsx'), ['scripts/batch-us-universe.ts'], {
    cwd: root,
    env: {
      ...process.env,
      NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${pathToFileURL(stubPath).href}`].filter(Boolean).join(' '),
    },
    encoding: 'utf8',
    timeout: 180_000,
  })
  const syncDb = createClient({ url: `file:${syncDbPath}` })
  const latestSync = async () => (await syncDb.execute({
    sql: US_UNIVERSE_LAST_REFRESH_SQL,
    args: usUniverseLastRefreshArgs(new Date()),
  })).rows[0]
  try {
    // 記録を書けたとき: 行が出て、行の値と記録の値が同じで、週次の確かめはその切りの日を使う。
    const cutoffsNow = [usUniverseActivityCutoff(new Date())]
    const ok = runSync()
    cutoffsNow.push(usUniverseActivityCutoff(new Date()))
    assert.equal(ok.status, 0, `${ok.stdout}\n${ok.stderr}`)
    assert.equal(fs.readFileSync(fetchLog, 'utf8').trim().split('\n').length, 1, 'the made-up list was used')
    const line = ok.stdout.match(/US universe complete: fetched=13, saved=7, failed=0, reconciled=true, activityCutoff=(\d{4}-\d{2}-\d{2}), run=(\d+)/)
    assert.ok(line, ok.stdout)
    assert.ok(cutoffsNow.includes(line[1]), `the cutoff of the run: ${line[1]}`)
    assert.ok(ok.stdout.indexOf('US universe activity reconciled:') < ok.stdout.indexOf('US universe complete:'))
    const recorded = (await syncDb.execute({
      sql: "SELECT status, json_extract(payload_json, '$.reconciled') AS reconciled, json_extract(payload_json, '$.activityCutoff') AS activityCutoff FROM market_data_runs WHERE id = ?",
      args: [Number(line[2])],
    })).rows[0]
    assert.deepEqual([recorded.status, Number(recorded.reconciled), recorded.activityCutoff], ['success', 1, line[1]])
    assert.match(ok.stdout, /US universe: 5 older rows of reused tickers left out/)
    const listed = (await syncDb.execute("SELECT ticker, active, exchange, asset_type, start_date FROM market_universe WHERE market = 'US' ORDER BY ticker")).rows
    assert.deepEqual(listed.map((row) => [row.ticker, Number(row.active), row.exchange, row.asset_type, row.start_date]), [
      ['AAA', 1, 'NYSE', 'Stock', '2000-01-03'], ['BACK', 1, 'NYSE', 'Stock', '2021-04-21'], ['OLD', 0, 'NASDAQ', 'Stock', '1999-01-04'],
      ['OTC', 0, 'NYSE', 'Stock', '2001-01-03'], ['PATH', 1, 'NYSE', 'Stock', '2021-04-21'], ['SAME', 0, 'NYSE', 'Stock', '2001-01-03'], ['TIE', 0, 'NASDAQ', 'Stock', '2025-10-30'],
    ])
    const used = await latestSync()
    const weekly = usUniverseHealthCutoff({
      fromLastRefresh: true,
      refresh: { status: used.status, startedAtSeconds: used.startedAtSeconds, reconciled: used.reconciled, activityCutoff: used.activityCutoff },
      reference: new Date(),
    })
    assert.deepEqual([weekly.source, weekly.cutoff], ['last-refresh', line[1]])

    // 記録を書けなかったとき（成功の記録への更新を DB が拒む）: 一覧は書き直しても、行は出ず、記録は failed。
    await syncDb.execute(`CREATE TRIGGER test_refuse_success_record BEFORE UPDATE OF status ON market_data_runs
      WHEN NEW.status = 'success' BEGIN SELECT RAISE(ABORT, 'test: the record write failed'); END`)
    const refused = runSync()
    assert.equal(refused.status, 1, `${refused.stdout}\n${refused.stderr}`)
    assert.match(refused.stdout, /US universe activity reconciled:/, 'the list was rewritten')
    assert.doesNotMatch(refused.stdout, /US universe complete:/, 'no line without the record')
    assert.match(refused.stderr, /test: the record write failed/)
    const failedRun = await latestSync()
    assert.equal(failedRun.status, 'failed')
    const afterRefusal = usUniverseHealthCutoff({
      fromLastRefresh: true,
      refresh: { status: failedRun.status, startedAtSeconds: failedRun.startedAtSeconds, reconciled: failedRun.reconciled, activityCutoff: failedRun.activityCutoff },
      reference: new Date(),
    })
    assert.equal(afterRefusal.source, 'wall-clock-refresh-not-finished')
  } finally {
    syncDb.close()
  }
  fs.rmSync(workDir, { recursive: true, force: true })
}

/** A zip with one stored (uncompressed) entry, as lib/tiingo.ts extractCsvFromZip reads it. It does not check the CRC. */
function storedZip(name: string, data: Buffer): Buffer {
  const fileName = Buffer.from(name)
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(20, 4)
  local.writeUInt32LE(data.length, 18)
  local.writeUInt32LE(data.length, 22)
  local.writeUInt16LE(fileName.length, 26)
  const central = Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50, 0)
  central.writeUInt16LE(20, 4)
  central.writeUInt16LE(20, 6)
  central.writeUInt32LE(data.length, 20)
  central.writeUInt32LE(data.length, 24)
  central.writeUInt16LE(fileName.length, 28)
  const centralOffset = local.length + fileName.length + data.length
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(1, 8)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(central.length + fileName.length, 12)
  end.writeUInt32LE(centralOffset, 16)
  return Buffer.concat([local, fileName, data, central, fileName, end])
}

main().catch((error) => {
  client.close()
  console.error(error)
  process.exit(1)
})
