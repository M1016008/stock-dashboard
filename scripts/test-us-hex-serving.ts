import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
// @ts-expect-error Node 22+ provides node:sqlite; the installed @types/node version predates it.
import { DatabaseSync } from 'node:sqlite'
import {
  US_HEX_HISTORICAL_ROWS_SQL,
  US_HEX_MOMENTUM_GENERATION_SQL,
  US_HEX_PRICE_GENERATION_SQL,
  US_HEX_ROWS_SQL,
  buildUsHexRow,
  compactUsHexRow,
  usHexRowsParams,
  type UsHexRawRow,
} from '@/lib/server/us-hex-serving'
import { decodeUsHexColumnar, encodeUsHexColumnar } from '@/lib/us-hex-wire'

const db = new DatabaseSync(':memory:')
db.exec(`
  CREATE TABLE market_universe (
    market TEXT NOT NULL,
    ticker TEXT NOT NULL,
    name TEXT,
    exchange TEXT,
    asset_type TEXT,
    sector TEXT,
    industry TEXT,
    shares_outstanding REAL,
    active INTEGER NOT NULL
  );
  CREATE INDEX market_universe_market_active_idx ON market_universe(market, active, ticker);

  CREATE TABLE market_daily_snapshots (
    market TEXT NOT NULL,
    ticker TEXT NOT NULL,
    date TEXT NOT NULL,
    daily_a_stage INTEGER,
    daily_b_stage INTEGER,
    weekly_a_stage INTEGER,
    weekly_b_stage INTEGER,
    monthly_a_stage INTEGER,
    monthly_b_stage INTEGER,
    ma_5 REAL,
    ma_25 REAL,
    ma_75 REAL,
    ma_300 REAL
  );
  CREATE INDEX market_snapshots_market_date_ticker_idx
    ON market_daily_snapshots(market, date, ticker);

  CREATE TABLE market_classifications (
    market TEXT NOT NULL,
    ticker TEXT NOT NULL,
    taxonomy TEXT NOT NULL,
    effective_from TEXT NOT NULL,
    sector_name TEXT,
    industry_name TEXT
  );

  CREATE TABLE market_ohlcv_daily (
    market TEXT NOT NULL,
    ticker TEXT NOT NULL,
    date TEXT NOT NULL,
    close REAL,
    adj_close REAL,
    imported_at INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX market_ohlcv_market_date_ticker_idx
    ON market_ohlcv_daily(market, date, ticker);
`)

const insertUniverse = db.prepare(`
  INSERT INTO market_universe
    (market, ticker, name, exchange, asset_type, sector, industry, shares_outstanding, active)
  VALUES ('US', ?, ?, 'NASDAQ', 'Stock', ?, ?, ?, ?)
`)
insertUniverse.run('AAA', 'Alpha', 'Fallback sector', 'Fallback industry', 1000, 1)
insertUniverse.run('BBB', 'Beta', 'Fallback sector', null, 2000, 1)
insertUniverse.run('ATEST', 'Test artifact', 'Ignored', null, 1, 1)
insertUniverse.run('OLD', 'Old Co.', 'Historical sector', 'Historical industry', 3000, 0)

db.prepare(`
  INSERT INTO market_classifications
    (market, ticker, taxonomy, effective_from, sector_name, industry_name)
  VALUES ('US', 'AAA', ?, '0000-01-01', 'Technology', 'Software')
`).run(usHexRowsParams('2026-10-09').at(-1) as string)

const insertSnapshot = db.prepare(`
  INSERT INTO market_daily_snapshots
    (market, ticker, date, daily_a_stage, daily_b_stage, weekly_a_stage, weekly_b_stage,
     monthly_a_stage, monthly_b_stage, ma_5, ma_25, ma_75, ma_300)
  VALUES ('US', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`)
insertSnapshot.run('AAA', '2026-10-07', 2, 2, 3, 3, 4, 4, 90, 80, 70, 60)
insertSnapshot.run('AAA', '2026-10-08', 1, 2, 3, 4, 5, 6, 100, 90, 80, 70)
insertSnapshot.run('AAA', '2026-10-09', 1, 1, 2, 2, 3, 3, 110, 100, 90, 80)
insertSnapshot.run('OLD', '2026-10-08', 6, 5, 4, 3, 2, 1, 20, 21, 22, 23)

const insertPrice = db.prepare(`
  INSERT INTO market_ohlcv_daily (market, ticker, date, close, adj_close)
  VALUES ('US', ?, ?, ?, ?)
`)
for (const [date, close, adjusted] of [
  ['2025-12-31', 50, 55],
  ['2026-04-09', 60, null],
  ['2026-07-09', 70, null],
  ['2026-09-09', 80, null],
  ['2026-10-02', 90, null],
  ['2026-10-08', 100, null],
  ['2026-10-09', 105, 110],
] as const) {
  insertPrice.run('AAA', date, close, adjusted)
}

const rows = db.prepare(US_HEX_ROWS_SQL).all(...usHexRowsParams('2026-10-09')) as unknown as UsHexRawRow[]
assert.deepEqual(rows.map((row) => row.ticker), ['AAA', 'BBB'])

const alpha = rows[0]
assert.equal(alpha.sector, 'Technology')
assert.equal(alpha.industry, 'Software')
assert.equal(alpha.price, 110, 'adjusted close must take precedence')
assert.equal(alpha.perf_1d, 10)
assert.ok(Math.abs((alpha.perf_1w ?? 0) - 22.2222222222) < 1e-8)
assert.equal(alpha.perf_1m, 37.5)
assert.ok(Math.abs((alpha.perf_3m ?? 0) - 57.1428571429) < 1e-8)
assert.ok(Math.abs((alpha.perf_6m ?? 0) - 83.3333333333) < 1e-8)
assert.equal(alpha.perf_ytd, 100, 'YTD must use the latest market date on or before January 1')
assert.equal(alpha.daily_a_stage, 1)
assert.equal(alpha.prev_ma_5, 100)
assert.equal(alpha.prev2_ma_5, 90)

const beta = rows[1]
assert.equal(beta.snapshot_ticker, null)
assert.equal(beta.price, null)
assert.equal(beta.perf_1d, null)
assert.equal(beta.sector, 'Fallback sector')

const historicalRows = db.prepare(US_HEX_HISTORICAL_ROWS_SQL)
  .all(...usHexRowsParams('2026-10-08', true)) as unknown as UsHexRawRow[]
assert.deepEqual(historicalRows.map((row) => row.ticker), ['AAA', 'OLD'])
const historicalOld = historicalRows[1]
assert.equal(historicalOld.snapshot_ticker, 'OLD')
assert.equal(historicalOld.name, 'Old Co.')
assert.equal(historicalOld.exchange, null)
assert.equal(historicalOld.asset_type, null)
assert.equal(historicalOld.sector, 'Unclassified')
assert.equal(historicalOld.industry, null)
assert.equal(historicalOld.shares_outstanding, null)
assert.equal(buildUsHexRow(historicalOld, 'daily', new Map()).market_cap, null)

assert.equal((US_HEX_ROWS_SQL.match(/JOIN market_ohlcv_daily/g) ?? []).length, 1)
// 値動きは 7 つの日を外側にして日ごとに索引で読む（CROSS JOIN で順を固定。market だけで全部の行を読まない）
for (const [sql, params] of [[US_HEX_ROWS_SQL, usHexRowsParams('2026-10-09')], [US_HEX_HISTORICAL_ROWS_SQL, usHexRowsParams('2026-10-08', true)]] as const) {
  assert.match(sql, /CROSS JOIN market_ohlcv_daily p INDEXED BY market_ohlcv_market_date_ticker_idx/)
  const plan = (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{ detail: string }>).map((row) => row.detail)
  assert.ok(plan.some((detail) => /SEARCH p USING INDEX market_ohlcv_market_date_ticker_idx \(market=\? AND date=\?\)/.test(detail)), plan.join('\n'))
  assert.ok(!plan.some((detail) => /SEARCH p USING INDEX market_ohlcv_market_date_ticker_idx \(market=\?\)/.test(detail)), plan.join('\n'))
}
assert.match(US_HEX_ROWS_SQL, /INDEXED BY market_ohlcv_market_date_ticker_idx/)
assert.doesNotMatch(US_HEX_ROWS_SQL, /LEFT JOIN market_ohlcv_daily/)

// 世代（キャッシュの鍵）は、画面が読む値動きの日（今の日と比べる 6 つの日）の行だけを見る。
// 米国株の値動きを古い日まで全部たどると、本番の大きさでは Web が数分止まった（12/25 の本番の点検）。
type PriceGeneration = { priceDates: string | null; priceRows: number; priceImportedAt: number | null }
const priceGeneration = () => db.prepare(US_HEX_PRICE_GENERATION_SQL)
  .get(...usHexRowsParams('2026-10-09', true)) as unknown as PriceGeneration
db.prepare(`UPDATE market_ohlcv_daily SET imported_at = 100`).run()
const anchorDates = '2025-12-31,2026-04-09,2026-07-09,2026-09-09,2026-10-02,2026-10-08,2026-10-09'
assert.deepEqual({ ...priceGeneration() }, { priceDates: anchorDates, priceRows: 7, priceImportedAt: 100 })
// 画面が読まない日（10/05 は 1 週前の 10/02 より後で、前の日の 10/08 より前）の取り込みでは変わらない
db.prepare(`INSERT INTO market_ohlcv_daily (market, ticker, date, close, imported_at) VALUES ('US', 'AAA', '2026-10-05', 95, 999)`).run()
assert.deepEqual({ ...priceGeneration() }, { priceDates: anchorDates, priceRows: 7, priceImportedAt: 100 })
// 読む日の行を取り込み直すと変わる（3 か月前の 7/09）
db.prepare(`UPDATE market_ohlcv_daily SET imported_at = 200 WHERE ticker = 'AAA' AND date = '2026-07-09'`).run()
assert.equal(priceGeneration().priceImportedAt, 200)
// 読む日の行が増えると、取り込みの時刻が古くても行の数で変わる
db.prepare(`INSERT INTO market_ohlcv_daily (market, ticker, date, close, imported_at) VALUES ('US', 'BBB', '2026-10-09', 10, 1)`).run()
assert.equal(priceGeneration().priceRows, 8)
const pricePlan = (db.prepare(`EXPLAIN QUERY PLAN ${US_HEX_PRICE_GENERATION_SQL}`)
  .all(...usHexRowsParams('2026-10-09', true)) as Array<{ detail: string }>).map((row) => row.detail)
assert.ok(pricePlan.some((detail) => /SEARCH p USING INDEX market_ohlcv_market_date_ticker_idx \(market=\? AND date=\?\)/.test(detail)), pricePlan.join('\n'))
// 値動きの表を日の範囲で表の行まで読むのは、MAX(date) の covering index だけにする
assert.ok(!pricePlan.some((detail) => /market_ohlcv_daily USING INDEX .*date<\?/.test(detail)), pricePlan.join('\n'))
db.prepare(`DELETE FROM market_ohlcv_daily WHERE date = '2026-10-05' OR (ticker = 'BBB' AND date = '2026-10-09')`).run()

// 勢いの世代は、画面が読む日（基準日以前の最新の 1 日）の行だけを見る
const momentumDb = new DatabaseSync(':memory:')
momentumDb.exec(`
  CREATE TABLE physical_momentum_metrics (market TEXT, symbol TEXT, date TEXT, physical_momentum_score REAL, updated_at INT);
  CREATE INDEX physical_momentum_market_date_idx ON physical_momentum_metrics(market, date);
  INSERT INTO physical_momentum_metrics VALUES
    ('US', 'AAA', '2026-10-07', 1, 500),
    ('US', 'AAA', '2026-10-08', 1, 10),
    ('US', 'BBB', '2026-10-08', 2, 20),
    ('US', 'AAA', '2026-10-09', 3, 900),
    ('JP', '7203', '2026-10-08', 4, 700);
`)
assert.deepEqual({ ...momentumDb.prepare(US_HEX_MOMENTUM_GENERATION_SQL).get('2026-10-08') as object },
  { momentumDate: '2026-10-08', momentumGeneration: 20 })
assert.deepEqual({ ...momentumDb.prepare(US_HEX_MOMENTUM_GENERATION_SQL).get('2026-10-01') as object },
  { momentumDate: null, momentumGeneration: null })
const momentumPlan = (momentumDb.prepare(`EXPLAIN QUERY PLAN ${US_HEX_MOMENTUM_GENERATION_SQL}`)
  .all('2026-10-08') as Array<{ detail: string }>).map((row) => row.detail)
assert.ok(!momentumPlan.some((detail) => /^SCAN physical_momentum_metrics|physical_momentum_metrics USING INDEX .*date<\?/.test(detail)), momentumPlan.join('\n'))
momentumDb.close()

// SQL fixture → route と同じ行構築 → columnar wire → decode が compact 行と一致すること
const momentum = new Map<string, number | null>([['AAA', -1.25]])
const built = rows.map((row) => buildUsHexRow(row, 'weekly', momentum))
assert.equal(built[0].stage, 2, 'weekly stage must follow weekly_a_stage')
assert.equal(built[0].data_status, 'ready')
assert.equal(built[0].physical_momentum_score, -1.25)
assert.equal(built[0].sma_angles.sma5, 10)
assert.ok(Math.abs((built[0].prev_sma_angles.sma5 ?? 0) - 11.1111111111) < 1e-8)
assert.equal(built[1].data_status, 'price_pending')
assert.equal(built[1].market_cap, null)
assert.equal(built[1].physical_momentum_score, null)
const compactRows = JSON.parse(JSON.stringify(built.map(compactUsHexRow)))
const wireBody = JSON.parse(JSON.stringify({
  success: true,
  ...encodeUsHexColumnar(built.map(compactUsHexRow)),
  count: built.length,
  date: '2026-10-09',
  timeframe: 'weekly',
  source: 'tiingo',
}))
assert.deepStrictEqual(decodeUsHexColumnar(wireBody).rows, compactRows)

const routeSource = readFileSync('app/api/us/hex/route.ts', 'utf8')
const servingSource = readFileSync('lib/server/us-hex-serving.ts', 'utf8')
const viewSource = readFileSync('components/hex/HexStageMapView.tsx', 'utf8')
assert.match(routeSource, /compact-v1/)
assert.match(routeSource, /columnar-v1/)
assert.match(routeSource, /US_HEX_HISTORICAL_ROWS_SQL/)
assert.match(routeSource, /membership: 'SNAPSHOT_DATE'/)
assert.match(routeSource, /requestedDates\.length > 1/)
assert.match(routeSource, /const cached = historical \? null : cache\.get\(cacheKey\)/)
assert.match(routeSource, /cached && cached\.expiresAt > Date\.now\(\)[\s\S]*readGeneration\(date, historical\)[\s\S]*sameGeneration\(startingGeneration, completedGeneration\)/)
assert.match(routeSource, /sameGeneration\(startingGeneration, completedGeneration\)/)
assert.match(routeSource, /setBoundedCache\(cacheKey/)
assert.match(routeSource, /US_HEX_PRICE_GENERATION_SQL,\s*usHexRowsParams\(date, true\)/)
assert.match(routeSource, /US_HEX_MOMENTUM_GENERATION_SQL/)
assert.doesNotMatch(routeSource, /MAX\(imported_at\) FROM market_ohlcv_daily/)
assert.doesNotMatch(routeSource, /MAX\(updated_at\) AS momentumGeneration/)
assert.match(servingSource, /delete compact\.ml_candidate_direction/)
assert.match(viewSource, /params\.set\(US_HEX_WIRE_PARAM, US_HEX_WIRE_REQUEST\)/)
assert.doesNotMatch(viewSource, /params\.set\('compact', '1'\)/)
assert.match(viewSource, /error === 'us_hex_generation_changed'[\s\S]*元データの世代が切り替わりました/)

db.close()
console.log('US HEX serving query tests: PASS')
