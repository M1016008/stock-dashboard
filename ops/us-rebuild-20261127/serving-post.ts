// One-off for the 2026-12-11 plan 2-B (owner approved): the rebuild was stopped inside serving_backtest_results
// (the full build drops the table's three secondary indexes and restores them only when it finishes).
//   indexes: recreate those three indexes on the rebuilt US DB (the same statements as build-serving-backtest.ts).
//   check:   run the US backtest screen's own queries (lib/server/us-backtest.ts, the web's read-only client) and
//            require the three indexes, 400 listed dates for every horizon, rows on the newest and the oldest listed
//            date, a detail for every horizon, evidence on each of the newest 10 serving dates that has signals, and
//            a detail with evidence on the newest date.
// Usage, from the rebuild worktree with the rebuild job's environment:
//   STOCKBOARD_DB_ROLE=us-analytics US_ANALYTICS_DB_PATH=<db> npx tsx --env-file=.env.local ops/us-rebuild-20261127/serving-post.ts indexes|check
import { execAll, execRun } from '@/lib/db/client'
import { execUsAnalyticsAll } from '@/lib/db/us-analytics'
import {
  getUsBacktestDates,
  getUsBacktestDetail,
  queryUsBacktest,
  US_BACKTEST_HORIZONS,
} from '@/lib/server/us-backtest'

export const RESULT_INDEXES = [
  `CREATE INDEX IF NOT EXISTS serving_backtest_results_sort_idx ON serving_backtest_results(date, horizon_days, max_return_pct)`,
  `CREATE INDEX IF NOT EXISTS serving_backtest_results_horizon_date_idx ON serving_backtest_results(horizon_days, date DESC)`,
  `CREATE INDEX IF NOT EXISTS serving_backtest_results_ticker_idx ON serving_backtest_results(ticker, date)`,
] as const
export const RESULT_INDEX_NAMES = [
  'serving_backtest_results_sort_idx',
  'serving_backtest_results_horizon_date_idx',
  'serving_backtest_results_ticker_idx',
] as const
const LISTED_DATES = 400
const EVIDENCE_DATES = 10

function fail(message: string): never {
  console.error(`SERVING_POST_FAILED ${message}`)
  process.exit(1)
}

function targetPath(): string {
  const role = process.env.STOCKBOARD_DB_ROLE
  const target = process.env.US_ANALYTICS_DB_PATH?.trim() ?? ''
  if (role !== 'us-analytics' || !target) fail('set STOCKBOARD_DB_ROLE=us-analytics and US_ANALYTICS_DB_PATH')
  const expected = process.env.SERVING_POST_EXPECT_DB?.trim()
  if (!expected || expected !== target) fail(`US_ANALYTICS_DB_PATH must equal SERVING_POST_EXPECT_DB (${target})`)
  return target
}

async function indexNames(read: (sql: string) => Promise<{ name: string }[]>): Promise<string[]> {
  const rows = await read(
    `SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'serving_backtest_results' ORDER BY name`,
  )
  return rows.map((row) => String(row.name))
}

async function indexes(): Promise<void> {
  const target = targetPath()
  console.log(`serving-post indexes: ${target}`)
  for (const sql of RESULT_INDEXES) {
    const started = Date.now()
    await execRun(sql)
    console.log(`  done in ${((Date.now() - started) / 1000).toFixed(0)}s: ${sql.slice(27, 70)}`)
  }
  const names = await indexNames((sql) => execAll<{ name: string }>(sql))
  const missing = RESULT_INDEX_NAMES.filter((name) => !names.includes(name))
  if (missing.length > 0) fail(`indexes still missing: ${missing.join(',')}`)
  console.log(`SERVING_INDEXES_OK ${RESULT_INDEX_NAMES.length} indexes on serving_backtest_results`)
}

async function check(): Promise<void> {
  const target = targetPath()
  console.log(`serving-post check (read-only, the web's client): ${target}`)
  const names = await indexNames((sql) => execUsAnalyticsAll<{ name: string }>(sql))
  const missing = RESULT_INDEX_NAMES.filter((name) => !names.includes(name))
  if (missing.length > 0) fail(`indexes missing: ${missing.join(',')}`)
  let newestShort: string | null = null
  for (const horizon of US_BACKTEST_HORIZONS) {
    const { dates } = await getUsBacktestDates(horizon)
    if (dates.length !== LISTED_DATES) fail(`horizon ${horizon}: ${dates.length} listed dates (want ${LISTED_DATES})`)
    const newest = dates[0].date
    const oldest = dates[dates.length - 1].date
    const latest = await queryUsBacktest({ horizon })
    if (latest.date !== newest) fail(`horizon ${horizon}: default date ${latest.date} is not the newest listed ${newest}`)
    if (latest.results.length === 0) fail(`horizon ${horizon}: no rows on ${newest}`)
    const old = await queryUsBacktest({ horizon, date: oldest })
    if (old.results.length === 0) fail(`horizon ${horizon}: no rows on the oldest listed date ${oldest}`)
    const pick = latest.results.find((row) => row.signalCodes.length > 0) ?? latest.results[0]
    const horizonDetail = await getUsBacktestDetail({ ticker: pick.ticker, date: newest, horizon, move: 'up' })
    if (!horizonDetail) fail(`horizon ${horizon}: detail for ${pick.ticker} ${newest} is empty`)
    console.log(`  horizon ${horizon}: ${dates.length} dates ${oldest}..${newest}, rows ${latest.pagination.total} / ${old.pagination.total}, detail ${pick.ticker} ok`)
    if (horizon === US_BACKTEST_HORIZONS[0]) newestShort = newest
  }
  if (!newestShort) fail('no newest date')
  // Evidence is built for the newest EVIDENCE_DATES serving dates, and only where a date has signals.
  const servingDates = await execUsAnalyticsAll<{ date: string; signal_tickers: number }>(
    `SELECT date, signal_tickers FROM serving_backtest_dates ORDER BY date DESC LIMIT ${EVIDENCE_DATES}`,
  )
  if (servingDates.length !== EVIDENCE_DATES) fail(`only ${servingDates.length} serving dates`)
  const evidenceDates = await execUsAnalyticsAll<{ date: string }>(
    `SELECT DISTINCT date FROM serving_signal_evidence WHERE date >= ? ORDER BY date DESC`,
    [servingDates[servingDates.length - 1]?.date ?? '9999-12-31'],
  )
  if (servingDates[0]?.date !== newestShort || evidenceDates[0]?.date !== newestShort) {
    fail(`evidence: newest serving date ${servingDates[0]?.date ?? '-'}, newest evidence ${evidenceDates[0]?.date ?? '-'}, newest listed ${newestShort}`)
  }
  const have = new Set(evidenceDates.map((row) => String(row.date)))
  const lacking = servingDates.filter((row) => Number(row.signal_tickers ?? 0) > 0 && !have.has(String(row.date)))
  if (lacking.length > 0) fail(`evidence missing on ${lacking.map((row) => row.date).join(',')}`)
  const older = await execUsAnalyticsAll<{ n: number }>(
    `SELECT COUNT(DISTINCT date) AS n FROM serving_signal_evidence WHERE date < ?`,
    [servingDates[servingDates.length - 1].date],
  )
  console.log(`  evidence: ${evidenceDates.length} of the newest ${EVIDENCE_DATES} serving dates; ${Number(older[0]?.n ?? 0)} older dates left from before`)
  const withSignal = await queryUsBacktest({ horizon: US_BACKTEST_HORIZONS[0], date: newestShort, signal: null })
  const sample = withSignal.results.find((row) => row.signalCodes.length > 0)
  if (!sample) fail(`no row with signal codes on ${newestShort}`)
  const detail = await getUsBacktestDetail({
    ticker: sample.ticker,
    date: newestShort,
    horizon: US_BACKTEST_HORIZONS[0],
    move: 'up',
  })
  if (!detail) fail(`detail for ${sample.ticker} ${newestShort} is empty`)
  if (detail.evidence.length === 0) fail(`detail for ${sample.ticker} ${newestShort} has no evidence`)
  console.log(`  detail ${sample.ticker} ${newestShort}: chart ${detail.chart.length} points, evidence ${detail.evidence.length}`)
  console.log(`SERVING_CHECK_OK horizons=${US_BACKTEST_HORIZONS.length} dates=${LISTED_DATES} newest=${newestShort}`)
}

const mode = process.argv[2]
const run = mode === 'indexes' ? indexes : mode === 'check' ? check : null
if (!run) fail('usage: serving-post.ts indexes|check')
run()
  .then(() => process.exit(0))
  .catch((error) => fail(error instanceof Error ? error.message : String(error)))
