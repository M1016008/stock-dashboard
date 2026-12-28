// 週次（run-weekly-optimization.ts の us-features-models）の batch:us-ml-health が、銘柄一覧を最後に取り直したとき
// （米国株の日次の batch-us-universe）の切りの日で active の銘柄を確かめること。12/28 の週次は、12/26 の取り直しの切り 12/13 の
// 一覧を、終わり（12/28 23:45）の時計の切り 12/15 で確かめ、12/14 まで取引のあった 6 銘柄で落ちた。
// 1. 日次（指定なし）は、取り直しの記録があってもなくても時計の切りの日のまま（今までと同じ）。
// 2. 週次は、7 日以内の取り直しの切りの日を使う。日をまたいでも、何日続いても 7 日までは通る。
// 3. 取り直しの記録が無い・7 日より前・形が違うときは、時計の切りの日（今までどおり）。本当に古い一覧では落ちる。
// 4. 記録を探す SQL と数える SQL を、一時の小さな DB で本当に動かす。取り直しでない回（銘柄を絞った回・失敗の回・前の形の記録）は使わない。
// 5. 週次の US の段だけが last-refresh を渡し、日次の道には無い。下の段は env をそのまま渡す。取り直しが記録を書く。
// 表の形は lib/db/migrate.ts の写し（market_universe :200 は使う列と NOT NULL の列、market_data_runs :372・索引 :386）。
// 記録の payload の形は scripts/batch-us-universe.ts の終わりの更新の写し。銘柄・日付・値は作ったもの（日付は 12/26〜12/28 に合わせた）。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createClient } from '@libsql/client'
import {
  US_UNIVERSE_LAST_REFRESH_SQL,
  US_UNIVERSE_REFRESH_MAX_AGE_DAYS,
  usSourceUniverseActivitySql,
  usUniverseActivityCutoff,
  usUniverseHealthCutoff,
} from '@/lib/us-universe-activity'

if (process.env.STOCKBOARD_RUNTIME_SCOPE !== 'test' || !process.env.STOCKBOARD_DB_PATH) {
  throw new Error('Run with npm run test:us-universe-health-cutoff (the isolated test runtime)')
}
const root = process.cwd()
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8')
const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1000)
const DAY_MS = 24 * 60 * 60 * 1000

// 12/26（土）10:31 JST の日次の取り直し、12/28（月）23:45 JST の週次の終わり。
const SYNC_1226 = { startedAtSeconds: seconds('2026-12-26T01:31:00Z'), activityCutoff: '2026-12-13' }
const WEEKLY_END = new Date('2026-12-28T14:45:00Z')
assert.equal(usUniverseActivityCutoff(new Date('2026-12-26T01:31:00Z')), '2026-12-13', 'the 12/26 sync cutoff')
assert.equal(usUniverseActivityCutoff(WEEKLY_END), '2026-12-15', 'the wall-clock cutoff at the end of the 12/28 weekly')
assert.equal(US_UNIVERSE_REFRESH_MAX_AGE_DAYS, 7)

// 1. 日次は時計の切りの日のまま。
for (const reference of [WEEKLY_END, new Date('2026-12-26T03:00:00Z'), new Date('2027-01-05T00:00:00Z')]) {
  for (const refresh of [null, SYNC_1226]) {
    assert.deepEqual(
      usUniverseHealthCutoff({ fromLastRefresh: false, refresh, reference }),
      {
        cutoff: usUniverseActivityCutoff(reference),
        wallClockCutoff: usUniverseActivityCutoff(reference),
        source: 'wall-clock',
        refreshStartedAt: null,
      },
      `daily at ${reference.toISOString()} keeps the wall-clock cutoff`,
    )
  }
}

// 2. 週次は 7 日以内の取り直しの切りの日。
const syncStartedMs = SYNC_1226.startedAtSeconds * 1000
for (const reference of [WEEKLY_END, new Date(syncStartedMs + 3 * DAY_MS), new Date(syncStartedMs + 7 * DAY_MS)]) {
  assert.deepEqual(
    usUniverseHealthCutoff({ fromLastRefresh: true, refresh: SYNC_1226, reference }),
    {
      cutoff: '2026-12-13',
      wallClockCutoff: usUniverseActivityCutoff(reference),
      source: 'last-refresh',
      refreshStartedAt: '2026-12-26T01:31:00.000Z',
    },
    `weekly at ${reference.toISOString()} uses the 12/26 sync cutoff`,
  )
}

// 3. 7 日より前・記録が無い・形が違う → 時計の切りの日。
const tooLate = new Date(syncStartedMs + 7 * DAY_MS + 1000)
assert.deepEqual(
  usUniverseHealthCutoff({ fromLastRefresh: true, refresh: SYNC_1226, reference: tooLate }),
  {
    cutoff: usUniverseActivityCutoff(tooLate),
    wallClockCutoff: usUniverseActivityCutoff(tooLate),
    source: 'wall-clock-refresh-too-old',
    refreshStartedAt: '2026-12-26T01:31:00.000Z',
  },
)
for (const refresh of [
  null,
  undefined,
  { startedAtSeconds: null, activityCutoff: '2026-12-13' },
  { startedAtSeconds: SYNC_1226.startedAtSeconds, activityCutoff: null },
  { startedAtSeconds: SYNC_1226.startedAtSeconds, activityCutoff: '2026/12/13' },
  { startedAtSeconds: seconds('2026-12-29T00:00:00Z'), activityCutoff: '2026-12-15' },
]) {
  const result = usUniverseHealthCutoff({ fromLastRefresh: true, refresh, reference: WEEKLY_END })
  assert.equal(result.source, 'wall-clock-no-usable-refresh', JSON.stringify(refresh))
  assert.equal(result.cutoff, '2026-12-15', JSON.stringify(refresh))
}

// 4. 一時の DB で SQL を動かす。
const databasePath = path.join(path.dirname(path.resolve(process.env.STOCKBOARD_DB_PATH)), 'us-universe-health-cutoff.db')
fs.rmSync(databasePath, { force: true })
const client = createClient({ url: `file:${databasePath}` })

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

  // 12/26 の取り直しの後の一覧: CCC は 12/14 まで取引があり、切り 12/13 で active のまま。DDD は前に active=0。JP は数えない。
  for (const [market, ticker, active, endDate] of [
    ['US', 'AAA', 1, '2026-12-24'],
    ['US', 'BBB', 1, '2026-12-24'],
    ['US', 'CCC', 1, '2026-12-14'],
    ['US', 'DDD', 0, '2026-11-20'],
    ['JP', '1301', 1, '2026-11-02'],
  ] as const) {
    await client.execute({
      sql: "INSERT INTO market_universe (market, ticker, active, end_date, source) VALUES (?, ?, ?, ?, 'tiingo')",
      args: [market, ticker, active, endDate],
    })
  }

  const payload = (extra: Record<string, unknown>) => JSON.stringify({
    fetched: 21000,
    filtered: 12000,
    exchanges: ['NASDAQ', 'NYSE', 'NYSE ARCA', 'NYSE MKT', 'AMEX'],
    includeEtf: true,
    requireDateRange: true,
    strictSymbols: true,
    ...extra,
  })
  const addRun = (market: string, jobType: string, status: string, startedIso: string, payloadJson: string) =>
    client.execute({
      sql: 'INSERT INTO market_data_runs (market, job_type, status, started_at, payload_json) VALUES (?, ?, ?, ?, ?)',
      args: [market, jobType, status, seconds(startedIso), payloadJson],
    })
  const lastRefresh = async () => {
    const row = (await client.execute(US_UNIVERSE_LAST_REFRESH_SQL)).rows[0]
    return row ? { startedAtSeconds: row.startedAtSeconds, activityCutoff: row.activityCutoff } : null
  }
  const violating = async (cutoff: string) => Number(
    (await client.execute({ sql: usSourceUniverseActivitySql(), args: [cutoff, cutoff] })).rows[0].violatingActiveCount,
  )

  assert.equal(await lastRefresh(), null, 'no run yet')
  assert.equal(
    usUniverseHealthCutoff({ fromLastRefresh: true, refresh: await lastRefresh(), reference: WEEKLY_END }).cutoff,
    '2026-12-15',
    'no sync record (as before this change): the wall-clock cutoff',
  )
  assert.equal(await violating('2026-12-15'), 1, 'what failed on 12/28 (CCC)')

  await addRun('US', 'tiingo_universe', 'success', '2026-12-19T01:31:00Z', payload({ reconciled: true, activityCutoff: '2026-12-06' }))
  await addRun('US', 'tiingo_universe', 'success', '2026-12-26T01:31:00Z', payload({ reconciled: true, activityCutoff: '2026-12-13' }))
  // 後の、取り直しでない回は使わない: 銘柄を絞った回、失敗の回（始めの payload のまま）、前の形の記録、ほかの市場・処理、壊れた payload。
  await addRun('US', 'tiingo_universe', 'success', '2026-12-26T05:00:00Z', payload({ reconciled: false, activityCutoff: '2026-12-13' }))
  await addRun('US', 'tiingo_universe', 'failed', '2026-12-27T01:31:00Z', JSON.stringify({ limit: null, tickers: null }))
  await addRun('US', 'tiingo_universe', 'success', '2026-12-27T02:00:00Z', payload({}))
  await addRun('JP', 'tiingo_universe', 'success', '2026-12-28T01:00:00Z', payload({ reconciled: true, activityCutoff: '2026-12-15' }))
  await addRun('US', 'tiingo_ohlcv', 'success', '2026-12-28T01:00:00Z', payload({ reconciled: true, activityCutoff: '2026-12-15' }))
  await addRun('US', 'tiingo_universe', 'success', '2026-12-28T02:00:00Z', 'not json')

  const proof = await lastRefresh()
  assert.deepEqual(proof, { startedAtSeconds: SYNC_1226.startedAtSeconds, activityCutoff: '2026-12-13' }, 'the 12/26 sync')

  // 週次の終わり（12/28 23:45 JST）と、さらに日をまたいだ 1/2 10:31 JST（7 日ちょうど）: 通る。
  for (const reference of [WEEKLY_END, new Date(syncStartedMs + 7 * DAY_MS)]) {
    const weekly = usUniverseHealthCutoff({ fromLastRefresh: true, refresh: proof, reference })
    assert.equal(weekly.cutoff, '2026-12-13')
    assert.equal(await violating(weekly.cutoff), 0, `weekly at ${reference.toISOString()} passes`)
  }
  // 日次は同じとき同じ一覧で、今までどおり落ちる（日次は自分の取り直しの後に確かめるので、ふだんは時計と同じ切り）。
  const daily = usUniverseHealthCutoff({ fromLastRefresh: false, refresh: proof, reference: WEEKLY_END })
  assert.equal(await violating(daily.cutoff), 1, 'daily keeps the wall-clock result')
  // 本当に古い一覧: 取り直しから 7 日より後は時計の切り（1/5 なら 12/22）で、CCC で落ちる。
  const stale = usUniverseHealthCutoff({ fromLastRefresh: true, refresh: proof, reference: new Date('2027-01-05T00:00:00Z') })
  assert.equal(stale.source, 'wall-clock-refresh-too-old')
  assert.equal(stale.cutoff, '2026-12-22')
  assert.equal(await violating(stale.cutoff), 1, 'a stale list fails')

  // 5. コードの道。
  const weeklyRunner = read('scripts/run-weekly-optimization.ts')
  const usStepStart = weeklyRunner.indexOf("id: 'us-features-models'")
  const usStep = weeklyRunner.slice(usStepStart, weeklyRunner.indexOf("id: '", usStepStart + 1))
  assert.match(usStep, /US_ML_HEALTH_UNIVERSE_CUTOFF: 'last-refresh'/, 'the weekly US step sets the mode')
  assert.match(usStep, /'batch:us-ml-health'/, 'the rollback runs the check with the same step env')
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
  assert.match(health, /refresh: fromLastRefresh \? await sourceGet\(US_UNIVERSE_LAST_REFRESH_SQL\) : null/)
  assert.match(health, /usSourceUniverseActivitySql\(\),\n\s+\[universeCutoff\.cutoff, universeCutoff\.cutoff\]/)
  assert.match(health, /qualityOk: violatingActiveCount === 0/)
  const universe = read('scripts/batch-us-universe.ts')
  assert.match(universe, /const reconciled = shouldReconcileUsUniverse\(/)
  assert.match(universe, /if \(reconciled\) \{/)
  assert.match(universe, /\n\s+reconciled,\n\s+activityCutoff,\n\s+\}\),\n\s+\}\)\.where\(eq\(marketDataRuns\.id, run\.id\)\)/, 'the success record carries it')

  client.close()
  fs.rmSync(databasePath, { force: true })
  console.log('us universe health cutoff: ok')
}

main().catch((error) => {
  client.close()
  console.error(error)
  process.exit(1)
})
