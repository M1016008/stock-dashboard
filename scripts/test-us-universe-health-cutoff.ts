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
// 表の形は lib/db/migrate.ts の写し（market_universe :200 は使う列と NOT NULL の列、market_data_runs :372・索引 :386）。
// 記録の payload の形は scripts/batch-us-universe.ts の始めの insert と終わりの更新の写し。銘柄・日付・値は作ったもの。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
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

if (process.env.STOCKBOARD_RUNTIME_SCOPE !== 'test' || !process.env.STOCKBOARD_DB_PATH) {
  throw new Error('Run with npm run test:us-universe-health-cutoff (the isolated test runtime)')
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

main().catch((error) => {
  client.close()
  console.error(error)
  process.exit(1)
})
