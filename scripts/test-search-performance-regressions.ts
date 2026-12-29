import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createClient } from '@libsql/client'
import { KeyedSingleflight } from '@/lib/server/keyed-singleflight'
import type { ExactCandidate } from '@/app/api/ml/historical-analogs/route'

const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stockboard-search-performance-'))
const databasePath = path.join(runtimeDir, 'stockboard.db')
const analogPath = path.join(runtimeDir, 'analog-jp.db')
const servingCachePath = path.join(runtimeDir, 'serving-cache.db')
Object.assign(process.env, {
  NODE_ENV: 'test',
  EXTERNAL_STORAGE_REQUIRED: 'false',
  USE_LOCAL_DB: '1',
  STOCKBOARD_DB_PATH: databasePath,
  ANALOG_JP_DB_PATH: analogPath,
  SERVING_CACHE_DB_PATH: servingCachePath,
  STOCK_DATA_INCIDENT_DIR: path.join(runtimeDir, 'incidents'),
})
process.once('exit', () => fs.rmSync(runtimeDir, { recursive: true, force: true }))

function tradingDates(count: number): string[] {
  const dates: string[] = []
  const current = new Date('2025-01-01T00:00:00.000Z')
  while (dates.length < count) {
    const day = current.getUTCDay()
    if (day !== 0 && day !== 6) dates.push(current.toISOString().slice(0, 10))
    current.setUTCDate(current.getUTCDate() + 1)
  }
  return dates
}

async function testKeyedSingleflight(): Promise<{ executions: number; maxActive: number }> {
  const coordinator = new KeyedSingleflight(2)
  let executions = 0
  const sameKey = await Promise.all(Array.from({ length: 8 }, () => coordinator.run('same', async () => {
    executions += 1
    await new Promise((resolve) => setTimeout(resolve, 10))
    return 'shared'
  })))
  assert.deepEqual(sameKey, Array(8).fill('shared'))
  assert.equal(executions, 1, 'same-key work must execute exactly once')

  let active = 0
  let maxActive = 0
  await Promise.all(Array.from({ length: 6 }, (_, index) => coordinator.run(`key-${index}`, async () => {
    active += 1
    maxActive = Math.max(maxActive, active)
    await new Promise((resolve) => setTimeout(resolve, 8))
    active -= 1
  })))
  assert.equal(maxActive, 2, 'different keys must use the configured bounded concurrency')
  return { executions, maxActive }
}

async function seedSyntheticDatabase(): Promise<{ dates: string[]; tickers: string[] }> {
  const { ensureReady, execBatch } = await import('@/lib/db/client')
  await ensureReady()
  const dates = tradingDates(320)
  const periodTickers = ['1000', '1001', '1002', '1003']
  const universe = [
    ['1000', 'Alpha Holdings'],
    ['1001', 'Alpha'],
    ['1002', 'Alphabet Systems'],
    ['1003', 'Beta Industries'],
    ['ALPHA', 'Alpha Ticker'],
    ['9001', 'Rate 100%'],
    ['9002', 'Rate 100X'],
    ['9003', 'Under_score'],
    ['9004', 'UnderXscore'],
    ['9005', 'Slash\\Name'],
  ] as const
  const statements: Array<{ sql: string; args: Array<string | number> }> = []
  for (const [index, [ticker, name]] of universe.entries()) {
    statements.push({
      sql: `INSERT INTO ticker_universe (
        ticker, name, active, added_at, shares_outstanding, shares_updated_at,
        sector17_name, sector33_name, market_segment, margin_type
      ) VALUES (?, ?, 1, 100, ?, 100, ?, ?, 'Prime', '貸借')`,
      args: [ticker, name, 1_000_000 + index * 10_000, `Sector17-${index % 2}`, `Sector33-${index % 2}`],
    })
    statements.push({
      sql: 'INSERT INTO stock_classification(ticker, major_category, sub_industry, updated_at) VALUES (?, ?, ?, 100)',
      args: [ticker, ticker === '1003' ? 'Alpha' : `Major-${index % 3}`, `Sub-${index}`],
    })
  }
  for (const date of dates) {
    statements.push({
      sql: 'INSERT INTO serving_daily_snapshot_dates(date, tickers, computed_at) VALUES (?, ?, 100)',
      args: [date, periodTickers.length],
    })
  }
  for (const [tickerIndex, ticker] of periodTickers.entries()) {
    for (const [dateIndex, date] of dates.entries()) {
      const close = 80 + tickerIndex * 17 + dateIndex * (0.04 + tickerIndex * 0.01) + Math.sin(dateIndex / 11)
      statements.push({
        sql: 'INSERT INTO ohlcv_daily(ticker, date, open, high, low, close, volume) VALUES (?, ?, ?, ?, ?, ?, ?)',
        args: [ticker, date, close - 0.5, close + 1.5, close - 1.5, close, 10_000 + tickerIndex * 1_000 + dateIndex],
      })
    }
    statements.push({
      sql: `INSERT INTO historical_universe (
        ticker, name, first_trade_date, last_trade_date, latest_ohlcv_date, status
      ) VALUES (?, ?, ?, ?, ?, 'active')`,
      args: [ticker, `Company ${ticker}`, dates[0], dates.at(-1)!, dates.at(-1)!],
    })
    for (const [offset, date] of [[20, dates.at(-20)!], [1, dates.at(-1)!]] as const) {
      const close = 100 + tickerIndex * 10 + offset
      statements.push({
        sql: `INSERT INTO daily_snapshots (
          ticker, date, ma_5, ma_25, ma_75,
          daily_a_stage, daily_b_stage, weekly_a_stage, weekly_b_stage, monthly_a_stage, monthly_b_stage,
          computed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 100)`,
        args: [ticker, date, close + 1, close, close - 1, 1 + tickerIndex, 2 + tickerIndex, 2, 2, 3, 3],
      })
    }
    statements.push({
      sql: `INSERT INTO valuation_daily_serving (
        ticker, valuation_date, price_date, price, per, forward_per, pbr, basis_id, calculated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 100)`,
      args: [ticker, dates.at(-1)!, dates.at(-1)!, 100 + tickerIndex, 10 + tickerIndex, 11 + tickerIndex, 1 + tickerIndex / 10, `basis-${ticker}`],
    })
  }
  for (let index = 0; index < statements.length; index += 200) {
    await execBatch(statements.slice(index, index + 200))
  }
  return { dates, tickers: periodTickers }
}

async function testJpSearch(): Promise<void> {
  const { NextRequest } = await import('next/server')
  const { GET } = await import('@/app/api/search/route')
  const search = async (query: string) => {
    const response = await GET(new NextRequest(`http://local.test/api/search?q=${encodeURIComponent(query)}`))
    assert.equal(response.status, 200)
    return await response.json() as Array<{ ticker: string }>
  }
  assert.deepEqual(
    (await search('alpha')).map((row) => row.ticker).slice(0, 5),
    ['ALPHA', '1001', '1003', '1000', '1002'],
    'exact matches must precede prefix matches with deterministic ticker ties',
  )
  assert.deepEqual((await search('%')).map((row) => row.ticker), ['9001'])
  assert.deepEqual((await search('_')).map((row) => row.ticker), ['9003'])
  assert.deepEqual((await search('\\')).map((row) => row.ticker), ['9005'])
}

async function testPeriodExplorer(dates: string[]): Promise<{ coldQueries: number; warmQueries: number }> {
  const { queryPeriodExplorer } = await import('@/lib/server/period-explorer-read-model')
  const from = dates.at(-20)!
  const to = dates.at(-1)!
  let queries = 0
  ;(globalThis as { __phase16dQaSqlQuery?: (count?: number) => void }).__phase16dQaSqlQuery =
    (count = 1) => { queries += count }
  const full = await queryPeriodExplorer({ from, to, ranking: 'return_up', limit: 500 })
  const coldQueries = queries
  assert.equal(full.total, 4)
  queries = 0
  const first = await queryPeriodExplorer({ from, to, ranking: 'return_up', limit: 2, offset: 0 })
  const second = await queryPeriodExplorer({ from, to, ranking: 'return_up', limit: 2, offset: 2 })
  const warmQueries = queries
  assert.ok(
    warmQueries <= coldQueries * 2,
    `pagination query work must stay bounded (cold=${coldQueries}, paged=${warmQueries})`,
  )
  assert.deepEqual([...first.rows, ...second.rows], full.rows, 'paged rows must exactly equal the unpaged result')
  const afterPaginationQueries = queries
  const filtered = await queryPeriodExplorer({
    from,
    to,
    ranking: 'return_up',
    filters: { markets: ['Prime'], avgVolumeMin: 1 },
    sort: 'avgVolume',
    limit: 500,
  })
  const filteredQueries = queries - afterPaginationQueries
  assert.ok(
    filteredQueries <= coldQueries * 2,
    `filter and sort query work must stay bounded (cold=${coldQueries}, filtered=${filteredQueries})`,
  )
  assert.deepEqual(
    new Set(filtered.rows.map((row) => row.rowType === 'stock' ? row.ticker : '')),
    new Set(full.rows.map((row) => row.rowType === 'stock' ? row.ticker : '')),
  )
  for (const ranking of [
    'volume_increase',
    'realized_volatility',
    'high_52_proximity',
    'stage_improve',
    'sector_avg_return',
  ] as const) {
    const beforeRankingQueries = queries
    const allRows = await queryPeriodExplorer({ from, to, ranking, limit: 500 })
    const afterRankingQueries = queries
    const pageSize = 2
    const pages = await Promise.all(Array.from(
      { length: Math.ceil(allRows.total / pageSize) },
      (_, page) => queryPeriodExplorer({ from, to, ranking, limit: pageSize, offset: page * pageSize }),
    ))
    assert.deepEqual(
      pages.flatMap((page) => page.rows),
      allRows.rows,
      `${ranking} pagination must preserve exact range-core results`,
    )
    const rankingColdQueries = afterRankingQueries - beforeRankingQueries
    const rankingPageQueries = queries - afterRankingQueries
    assert.ok(
      rankingPageQueries <= Math.max(coldQueries * Math.ceil(allRows.total / pageSize), rankingColdQueries * 2),
      `${ranking} pagination query work must stay bounded (cold=${rankingColdQueries}, paged=${rankingPageQueries})`,
    )
  }
  delete (globalThis as { __phase16dQaSqlQuery?: (count?: number) => void }).__phase16dQaSqlQuery
  return { coldQueries, warmQueries }
}

async function testIntegratedScreener(asOf: string): Promise<{
  baselineQueries: number
  concurrentQueries: number
}> {
  const { buildScreeningServingDate, queryIntegratedScreener } = await import('@/lib/server/integrated-screener-serving')
  const { execGet, execRun } = await import('@/lib/db/client')
  let queries = 0
  ;(globalThis as { __phase16dQaSqlQuery?: (count?: number) => void }).__phase16dQaSqlQuery =
    (count = 1) => { queries += count }
  const initial = await buildScreeningServingDate(asOf, true)
  const baselineQueries = queries
  assert.equal(initial.cacheHit, false)

  await execRun("UPDATE stock_classification SET updated_at=200 WHERE ticker='1003'")
  queries = 0
  const concurrent = await Promise.all(Array.from({ length: 4 }, () => buildScreeningServingDate(asOf)))
  const concurrentQueries = queries
  assert.equal(new Set(concurrent.map((result) => result.sourceVersion)).size, 1)
  assert.equal(
    concurrentQueries,
    baselineQueries + 3 * (concurrent.length - 1),
    'concurrent cold callers may probe latest date, generation metadata, and source freshness, but must share one materialization build',
  )
  const stored = await execGet<{ calculated_at: number; source_version: string }>(`
    SELECT calculated_at, source_version FROM stock_screening_serving_dates WHERE as_of = ?
  `, [asOf])
  assert.equal(concurrent[0].calculatedAt, Number(stored?.calculated_at))
  assert.equal(concurrent[0].sourceVersion, stored?.source_version)

  await execRun('UPDATE stock_screening_serving_dates SET calculated_at=? WHERE as_of=?', [1_234_567_890, asOf])
  const storedTimeResponse = await queryIntegratedScreener({ asOf, sort: 'marketCap', limit: 3 })
  assert.equal(storedTimeResponse.servingBuiltAt, 1_234_567_890, 'response must return the stored build time')

  queries = 0
  const warm = await queryIntegratedScreener({ asOf, sort: 'marketCap', limit: 3 })
  assert.equal(warm.cacheHit, true)
  assert.equal(queries, 1, 'a warm response must retain one data_version probe and avoid metadata rereads')
  await execRun(`
    UPDATE stock_classification
    SET major_category='Changed Alpha', updated_at=300
    WHERE ticker='1003'
  `)
  const refreshed = await queryIntegratedScreener({ asOf, sort: 'marketCap', limit: 3 })
  assert.equal(refreshed.cacheHit, false, 'source-generation changes must bypass the response cache')
  const refreshedRow = refreshed.rows.find((row) => row.ticker === '1003')
  assert.equal(refreshedRow?.majorCategory, 'Changed Alpha')
  const externalWriter = createClient({ url: `file:${databasePath}` })
  try {
    await externalWriter.execute({
      sql: "UPDATE stock_classification SET major_category='External Alpha', updated_at=350 WHERE ticker='1003'",
      args: [],
    })
  } finally {
    externalWriter.close()
  }
  const externallyRefreshed = await queryIntegratedScreener({ asOf, sort: 'marketCap', limit: 3 })
  assert.equal(externallyRefreshed.cacheHit, false, 'external SQLite commits must invalidate the source watermark cache')
  assert.equal(externallyRefreshed.rows.find((row) => row.ticker === '1003')?.majorCategory, 'External Alpha')
  // The watermark reads only the rows the build reads: each write below must change the source version,
  // and a write to history the build does not read must not.
  const olderDate = (await execGet<{ date: string }>(
    'SELECT MAX(date) AS date FROM daily_snapshots WHERE date < ?', [asOf],
  ))!.date
  const metricColumns = `value_id, ticker, as_of, metric, value, unit, consolidation_scope, accounting_standard,
    definition_version, derivation_method, input_fact_ids_json, computed_at`
  const watermarkWrites: Array<[string, string, Array<string | number>, boolean]> = [
    ['momentum on the snapshot date', "INSERT INTO physical_momentum_metrics(market, symbol, date, updated_at) VALUES ('JP', '1003', ?, 500)", [asOf], true],
    ['momentum on an older date', "INSERT INTO physical_momentum_metrics(market, symbol, date, updated_at) VALUES ('JP', '1002', ?, 900)", [olderDate], false],
    ['margin at a ticker latest date', "INSERT INTO weekly_margin_interest(ticker, date, long_margin, imported_at) VALUES ('1003', ?, 1, 500)", [olderDate], true],
    ['margin under a newer row', "INSERT INTO weekly_margin_interest(ticker, date, long_margin, imported_at) VALUES ('1003', '2000-01-07', 1, 900)", [], false],
    ['metric at the latest as_of', `INSERT INTO calculated_financial_metrics(${metricColumns}) VALUES ('m-new', '1003', ?, 'roe', 1, 'pct', 'c', 'JGAAP', 'v1', 'd', '[]', 500)`, [asOf], true],
    ['metric under a newer as_of', `INSERT INTO calculated_financial_metrics(${metricColumns}) VALUES ('m-old', '1003', '2000-01-07', 'roe', 1, 'pct', 'c', 'JGAAP', 'v1', 'd', '[]', 900)`, [], false],
    ['financial disclosure import', `INSERT INTO financial_disclosures(event_id, ticker, published_at, source, disclosure_id, accounting_standard, correction_status, imported_at)
      VALUES ('e-new', '1003', ?, 'jquants', 'd-new', 'JGAAP', 'original', 500)`, [`${olderDate}T15:00:00+09:00`], true],
    ['listed-info sector and name rewrite', "UPDATE ticker_universe SET sector33_name='Sector33-moved', name='Beta Renamed' WHERE ticker='1003'", [], true],
    ['listing column the build does not read', "UPDATE ticker_universe SET margin_type='制度' WHERE ticker='1003'", [], false],
  ]
  for (const [label, sql, args, changes] of watermarkWrites) {
    const before = (await buildScreeningServingDate(asOf)).sourceVersion
    await execRun(sql, args)
    const after = (await buildScreeningServingDate(asOf)).sourceVersion
    assert.equal(after !== before, changes, `${label} must ${changes ? '' : 'not '}change the screener source version`)
  }
  const generation = await execGet<{ source_version: string; row_count: number }>(`
    SELECT source_version, row_count FROM stock_screening_serving_dates WHERE as_of=?
  `, [asOf])
  assert.match(generation?.source_version ?? '', /^pit-v1:/, 'published current generations must remain usable as certified history')
  const generationRows = await execGet<{ rows: number; mixed: number }>(`
    SELECT COUNT(*) AS rows,
      SUM(CASE WHEN source_version <> ? THEN 1 ELSE 0 END) AS mixed
    FROM stock_screening_serving WHERE as_of=?
  `, [generation?.source_version ?? '', asOf])
  assert.equal(Number(generationRows?.rows), Number(generation?.row_count))
  assert.equal(Number(generationRows?.mixed), 0, 'published serving rows must belong to one atomic source generation')
  await execRun(
    "INSERT INTO daily_snapshots(ticker,date,computed_at) VALUES ('1000','2099-01-04',400)",
  )
  const historical = await buildScreeningServingDate(asOf)
  assert.equal(historical.cacheHit, true, 'a generation certified when current must remain readable after date rollover')
  assert.equal(historical.sourceVersion, generation?.source_version)
  await assert.rejects(
    () => buildScreeningServingDate('2025-01-02'),
    /certified point-in-time generation/,
    'historical screens without certified PIT inputs must fail closed',
  )
  delete (globalThis as { __phase16dQaSqlQuery?: (count?: number) => void }).__phase16dQaSqlQuery
  return { baselineQueries, concurrentQueries }
}

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`)
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

// Without a requested date the screener uses the latest trading day. Saved evaluations made before this change were
// keyed by the calendar day (e.g. a weekend day after the last trading day); this checks how both kinds line up.
async function testIntegratedScreenerTradingDay(latest: string): Promise<{ history: string[] }> {
  const { buildScreeningServingDate, queryIntegratedScreener } = await import('@/lib/server/integrated-screener-serving')
  const { latestDataPendingNotice } = await import('@/lib/integrated-screener')
  const monthDay = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`
  const { evaluateSavedScreeningDefinition, getSavedScreeningChangeReason, upsertSavedScreeningDefinition } =
    await import('@/lib/server/saved-screening-evaluations')
  const { execAll, execBatch, execGet } = await import('@/lib/db/client')
  const calendarDay = addDays(latest, 1)
  const nextTradingDay = addDays(latest, 3)
  const id = 'trading-day-test'
  let queries = 0
  ;(globalThis as { __phase16dQaSqlQuery?: (count?: number) => void }).__phase16dQaSqlQuery =
    (count = 1) => { queries += count }
  try {
    const screened = await queryIntegratedScreener({ sort: 'marketCap', limit: 3 })
    assert.equal(screened.asOf, latest, 'no requested date must mean the latest trading day, not the calendar day')
    assert.equal(screened.snapshotDate, latest)
    assert.equal(screened.latestPendingDate, null)
    await buildScreeningServingDate(null)
    queries = 0
    const warm = await buildScreeningServingDate(null)
    assert.equal(warm.cacheHit, true)
    assert.equal(queries, 2, 'a warm default call reads only data_version and the latest date')
    const laterRows = await execGet<{ count: number }>('SELECT COUNT(*) AS count FROM stock_screening_serving_dates WHERE as_of > ?', [latest])
    assert.equal(Number(laterRows?.count), 0, 'the default screen must not build a generation for the calendar day')

    await upsertSavedScreeningDefinition({
      id, name: '__trading_day__', evaluate: false,
      state: { conditions: [{ id: 'cap', metric: 'marketCap', operator: 'has_data' }], sort: 'marketCap', direction: 'desc', columns: ['marketCap'] },
    })
    // Records as the old code made them: the daily run on the trading day, then a weekend run keyed by the calendar day.
    const daily = await evaluateSavedScreeningDefinition(id, latest)
    const weekend = await evaluateSavedScreeningDefinition(id, calendarDay)
    assert.equal(weekend.asOf, calendarDay)
    assert.equal(weekend.snapshotDate, latest)
    assert.equal(weekend.previousAsOf, latest)
    // A default run on the same weekend now updates the trading-day record instead of adding another one.
    const rerun = await evaluateSavedScreeningDefinition(id, null)
    assert.equal(rerun.evaluationId, daily.evaluationId)
    assert.equal(rerun.asOf, latest)
    assert.equal(rerun.previousAsOf, null, 'the trading-day record compares with records before it, not the later calendar-day record')
    // The daily update publishes the next trading day's snapshot, then its valuation, then builds its screen (force).
    // Until that build, readers keep the newest built screen: no rebuild in the web and no stale-valuation error.
    const builtScreens = () => execGet<{ count: number }>(
      'SELECT COUNT(*) AS count FROM stock_screening_serving_dates WHERE as_of=?', [nextTradingDay],
    ).then((row) => Number(row?.count))
    await execBatch(['1000', '1001', '1002', '1003'].map((ticker) => ({
      sql: `INSERT INTO daily_snapshots(ticker, date, ma_5, ma_25, ma_75, daily_a_stage, daily_b_stage, weekly_a_stage,
        weekly_b_stage, monthly_a_stage, monthly_b_stage, computed_at) VALUES (?, ?, 1, 1, 1, 1, 1, 2, 2, 3, 3, 100)`,
      args: [ticker, nextTradingDay],
    })))
    const beforeValuation = await queryIntegratedScreener({ sort: 'marketCap', limit: 3 })
    assert.equal(beforeValuation.asOf, calendarDay, 'before its valuation exists, readers keep the newest built screen')
    assert.equal(beforeValuation.latestPendingDate, nextTradingDay, 'the screen must say the latest trading day is not ready')
    assert.equal(
      latestDataPendingNotice(beforeValuation),
      `最新の取引日（${monthDay(nextTradingDay)}）のデータは準備中です。表示は ${monthDay(calendarDay)} の分です。`,
    )
    const requestedOlder = await queryIntegratedScreener({ asOf: latest, sort: 'marketCap', limit: 3 })
    assert.equal(requestedOlder.latestPendingDate, null, 'a date the user chose is not a pending latest day')
    assert.equal(latestDataPendingNotice(requestedOlder), null)
    // The same shown day requested explicitly and by default must not share the notice through any cache.
    const requestedSame = await queryIntegratedScreener({ asOf: calendarDay, sort: 'marketCap', limit: 3 })
    assert.equal(requestedSame.latestPendingDate, null)
    assert.equal((await queryIntegratedScreener({ sort: 'marketCap', limit: 3 })).latestPendingDate, nextTradingDay)
    await execBatch(['1000', '1001', '1002', '1003'].map((ticker, index) => ({
      sql: `INSERT INTO valuation_daily_serving(ticker, valuation_date, price_date, price, per, forward_per, pbr, basis_id, calculated_at)
        VALUES (?, ?, ?, ?, 10, 11, 1, ?, 100)`,
      args: [ticker, nextTradingDay, nextTradingDay, 100 + index, `basis-${ticker}`],
    })))
    assert.equal((await queryIntegratedScreener({ sort: 'marketCap', limit: 3 })).asOf, calendarDay,
      'before the daily build, readers keep the newest built screen')
    assert.equal(await builtScreens(), 0, 'a reader must not build the new trading day in the web process')
    const dailyBuild = await buildScreeningServingDate(null, true)
    assert.equal(dailyBuild.asOf, nextTradingDay, 'the daily build (force) builds the latest trading day')
    assert.equal(await builtScreens(), 1)
    const afterBuild = await queryIntegratedScreener({ sort: 'marketCap', limit: 3 })
    assert.equal(afterBuild.asOf, nextTradingDay)
    assert.equal(afterBuild.latestPendingDate, null, 'the notice goes away once the latest screen is built')
    assert.equal(latestDataPendingNotice(afterBuild), null)
    const screenSource = fs.readFileSync(path.join(process.cwd(), 'components/screener/IntegratedScreener.tsx'), 'utf8')
    assert.match(screenSource, /latestDataPendingNotice\(response\) && <div role="status"/, 'the screen shows the notice above the results')
    // The next trading day compares with the newest earlier record, which is the old calendar-day record.
    const next = await evaluateSavedScreeningDefinition(id, null)
    assert.equal(next.asOf, nextTradingDay)
    assert.equal(next.previousAsOf, calendarDay)
    assert.equal(next.newCount + next.stayCount, next.matchedCount)
    const history = (await execAll<{ as_of: string }>(
      'SELECT as_of FROM saved_screening_evaluations WHERE definition_id=? ORDER BY as_of DESC', [id],
    )).map((row) => row.as_of)
    assert.deepEqual(history, [nextTradingDay, calendarDay, latest], 'one record per day; the old calendar-day record stays in date order')
    const reasonTicker = await execGet<{ ticker: string }>(
      `SELECT ticker FROM saved_screening_evaluation_members WHERE evaluation_id=? LIMIT 1`, [next.evaluationId],
    )
    const reason = await getSavedScreeningChangeReason({ definitionId: id, evaluationId: next.evaluationId, ticker: reasonTicker!.ticker })
    assert.equal(reason?.previousAsOf, calendarDay, 'the old calendar-day generation stays readable as history')
    return { history }
  } finally {
    delete (globalThis as { __phase16dQaSqlQuery?: (count?: number) => void }).__phase16dQaSqlQuery
    await execBatch([
      { sql: `DELETE FROM saved_screening_evaluation_members WHERE evaluation_id IN (
        SELECT evaluation_id FROM saved_screening_evaluations WHERE definition_id=?)`, args: [id] },
      { sql: 'DELETE FROM saved_screening_evaluations WHERE definition_id=?', args: [id] },
      { sql: 'DELETE FROM saved_screening_definitions WHERE id=?', args: [id] },
      { sql: 'DELETE FROM daily_snapshots WHERE date=?', args: [nextTradingDay] },
      { sql: 'DELETE FROM valuation_daily_serving WHERE valuation_date=?', args: [nextTradingDay] },
      { sql: 'DELETE FROM stock_screening_serving WHERE as_of>?', args: [latest] },
      { sql: 'DELETE FROM stock_screening_serving_dates WHERE as_of>?', args: [latest] },
    ])
  }
}

// In the web server each read first lets waiting callbacks run, so a timer set before a chain of slow reads fires
// after the first read instead of after the whole chain.
async function testWebReadsYield(): Promise<{ readsBeforeTimerOutsideWeb: number; readsBeforeTimerInWeb: number }> {
  const { execAll } = await import('@/lib/db/client')
  const slowRead = 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 200000) SELECT COUNT(*) AS c FROM n'
  const readsBeforeTimer = async (): Promise<number> => {
    let finished = 0
    let seen = -1
    const timer = new Promise<void>((resolve) => setTimeout(() => { seen = finished; resolve() }, 0))
    for (let index = 0; index < 4; index += 1) {
      await execAll(slowRead)
      finished += 1
    }
    await timer
    return seen
  }
  const previous = process.env.NEXT_RUNTIME
  try {
    delete process.env.NEXT_RUNTIME
    const readsBeforeTimerOutsideWeb = await readsBeforeTimer()
    process.env.NEXT_RUNTIME = 'nodejs'
    const readsBeforeTimerInWeb = await readsBeforeTimer()
    assert.equal(readsBeforeTimerOutsideWeb, 4, 'outside the web server reads keep running back to back')
    assert.ok(readsBeforeTimerInWeb <= 1, `in the web server a waiting timer must run between reads (ran after ${readsBeforeTimerInWeb})`)
    return { readsBeforeTimerOutsideWeb, readsBeforeTimerInWeb }
  } finally {
    if (previous === undefined) delete process.env.NEXT_RUNTIME
    else process.env.NEXT_RUNTIME = previous
  }
}

function presentationCandidate(ticker: string, startDate: string, endDate: string): ExactCandidate {
  return {
    ticker,
    startDate,
    middleDate: startDate,
    endDate,
    score: 0.9,
    dailyScore: 0.9,
    weeklyScore: 0.9,
    monthlyScore: 0.9,
    yearlyScore: 0.9,
    mlFeatureScore: null,
    mlFeaturePointCount: 0,
    mlFeatureTotalPoints: 3,
    components: [],
    approximationScore: 0.8,
    bandMatches: 2,
    stageCode: null,
  }
}

async function testAnalogPresentationBatching(): Promise<{ batchedQueries: number; referenceQueries: number }> {
  const { loadPresentations } = await import('@/lib/server/historical-analog-presentations')
  const dates = Array.from({ length: 800 }, (_, index) => {
    const date = new Date(Date.UTC(2023, 0, 1 + index)).toISOString().slice(0, 10)
    return date
  })
  const prices = ['AAA', 'BBB'].flatMap((ticker, tickerIndex) => dates.map((date, index) => {
    const close = 50 + tickerIndex * 20 + index * 0.05 + Math.sin(index / 9)
    return { ticker, date, open: close - 1, high: close + 2, low: close - 2, close, volume: 1_000 + index }
  }))
  const candidates = [
    presentationCandidate('AAA', dates[600], dates[640]),
    presentationCandidate('BBB', dates[610], dates[650]),
  ]
  let queryCount = 0
  const fakeDb = {
    all: async <T>(_sql: string, args: readonly (string | number | null)[] = []): Promise<T[]> => {
      queryCount += 1
      const ranges = Array.from({ length: args.length / 3 }, (_, index) => ({
        ticker: String(args[index * 3]),
        from: String(args[index * 3 + 1]),
        to: String(args[index * 3 + 2]),
      }))
      return prices.filter((row) => ranges.some((range) =>
        row.ticker === range.ticker && row.date >= range.from && row.date <= range.to
      )) as T[]
    },
    get: async <T>(): Promise<T | undefined> => undefined,
  }
  const batched = await loadPresentations(fakeDb as never, candidates)
  const batchedQueries = queryCount
  assert.equal(batchedQueries, 1, 'one page of presentations must use one OHLCV query')

  queryCount = 0
  const reference = new Map<string, unknown>()
  for (const candidate of candidates) {
    const perTicker = await loadPresentations(fakeDb as never, [candidate])
    for (const [key, value] of perTicker) reference.set(key, value)
  }
  const referenceQueries = queryCount
  assert.equal(referenceQueries, 2)
  assert.deepEqual([...batched.entries()], [...reference.entries()], 'batched presentation output must be exact')
  return { batchedQueries, referenceQueries }
}

async function seedAnalogIndex(sourceDate: string, version: number): Promise<void> {
  const client = createClient({ url: `file:${analogPath}` })
  await client.execute('CREATE TABLE analog_sequence_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  const values: Record<string, string> = {
    version: String(version),
    source_date: sourceDate,
    coverage_from: '2020-01-01',
    coverage_to: sourceDate,
    row_count: '1',
    completed: '1',
    updated_at: sourceDate,
    feature_schema: 'fixture',
    embedding_bytes: '1',
    price_source_date: sourceDate,
    price_completed: '1',
    price_chunks_source_date: sourceDate,
    price_chunks_completed: '1',
  }
  await client.batch(Object.entries(values).map(([key, value]) => ({
    sql: 'INSERT INTO analog_sequence_meta(key, value) VALUES (?, ?)',
    args: [key, value],
  })))
  client.close()
}

async function testAnalogEarlyCache(dates: string[]): Promise<number> {
  const { NextRequest } = await import('next/server')
  const { MA_SEQUENCE_VERSION } = await import('@/lib/ml/ma-sequence')
  await seedAnalogIndex(dates.at(-1)!, MA_SEQUENCE_VERSION)
  const route = await import('@/app/api/ml/historical-analogs/route')
  const cache = await import('@/lib/server/historical-analog-cache')
  const { writeServingCache } = await import('@/lib/api/serving-cache')
  const requestedStartDate = dates.at(-15)!
  const requestedEndDate = dates.at(-1)!
  const key = cache.historicalAnalogResponseCacheKey({
    market: 'JP',
    ticker: '1000',
    requestedStartDate,
    requestedEndDate,
    latestMarketDate: requestedEndDate,
    indexSourceDate: requestedEndDate,
    indexUpdatedAt: requestedEndDate,
    sourceGeneration: cache.historicalAnalogSourceGeneration('JP'),
    profile: 'balanced',
    recency: 'all',
    sort: 'similarity',
    minScore: 0.4,
    limit: 20,
    offset: 0,
  })
  await writeServingCache(
    route.HISTORICAL_ANALOG_CACHE_NAMESPACE,
    key,
    { marker: 'early-cache' },
    60_000,
  )
  let queries = 0
  ;(globalThis as { __phase16dQaSqlQuery?: (count?: number) => void }).__phase16dQaSqlQuery =
    (count = 1) => { queries += count }
  const response = await route.GET(new NextRequest(
    `http://local.test/api/ml/historical-analogs?ticker=1000&startDate=${requestedStartDate}&endDate=${requestedEndDate}`,
  ))
  assert.equal(response.status, 200)
  assert.equal((await response.json() as { marker?: string }).marker, 'early-cache')
  assert.equal(queries, 1, 'cached analog requests must only read the latest market date from the main DB')
  delete (globalThis as { __phase16dQaSqlQuery?: (count?: number) => void }).__phase16dQaSqlQuery
  const generationProbe = path.join(runtimeDir, 'generation-probe.db')
  fs.writeFileSync(generationProbe, 'before')
  const beforeGeneration = cache.historicalAnalogFileGeneration([generationProbe])
  fs.appendFileSync(generationProbe, '-after')
  assert.notEqual(
    cache.historicalAnalogFileGeneration([generationProbe]),
    beforeGeneration,
    'same-date source mutations must invalidate historical analog caches',
  )
  return queries
}

async function main(): Promise<void> {
  const concurrency = await testKeyedSingleflight()
  const fixture = await seedSyntheticDatabase()
  await testJpSearch()
  const period = await testPeriodExplorer(fixture.dates)
  const webReadsYield = await testWebReadsYield()
  const tradingDay = await testIntegratedScreenerTradingDay(fixture.dates.at(-1)!)
  const integrated = await testIntegratedScreener(fixture.dates.at(-1)!)
  const presentation = await testAnalogPresentationBatching()
  const analogCacheQueries = await testAnalogEarlyCache(fixture.dates)
  console.log(JSON.stringify({
    ok: true,
    concurrency,
    period,
    webReadsYield,
    tradingDay,
    integrated,
    presentation,
    analogCacheQueries,
  }))
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
