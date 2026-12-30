// 「今日」米国株（U-T1）：上の帯の「対象 N 銘柄」を onlyTickers（U-T2 の株だけの絞り）で数える試験（使い捨ての DB、:memory:）。
// 偽物の出どころ: 表の形と作り方は scripts/test-today-stage-changes.ts の createDb の写し（lib/db/migrate.ts の
// daily_snapshots・ohlcv_daily・ticker_universe）。銘柄と 6 桁は本物の DB を開かずに作った架空の値。
// ③ と 12/30 に決めた条件：onlyTickers が無い時は今の COUNT のまま、数える条件は変化の行と同じ allows。
import assert from 'node:assert/strict'
// @ts-expect-error The pinned Node types predate Node 24's built-in SQLite module.
import { DatabaseSync } from 'node:sqlite'
import { getTodayStageChanges, type StageTransitionQueryExecutor } from '@/lib/queries/stage-transition-scanner'

const PREV = '2026-12-28'
const LATEST = '2026-12-29'

function createDb() {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE daily_snapshots (
      ticker TEXT NOT NULL, date TEXT NOT NULL,
      daily_a_stage INTEGER, daily_b_stage INTEGER, weekly_a_stage INTEGER,
      weekly_b_stage INTEGER, monthly_a_stage INTEGER, monthly_b_stage INTEGER,
      computed_at INTEGER NOT NULL DEFAULT 1798600000,
      PRIMARY KEY (ticker, date)
    );
    CREATE INDEX snapshots_date_idx ON daily_snapshots(date);
    CREATE TABLE ohlcv_daily (
      ticker TEXT NOT NULL, date TEXT NOT NULL, open REAL NOT NULL, high REAL NOT NULL,
      low REAL NOT NULL, close REAL NOT NULL, volume INTEGER NOT NULL,
      PRIMARY KEY (ticker, date)
    );
    CREATE TABLE ticker_universe (
      ticker TEXT PRIMARY KEY, name TEXT, active INTEGER NOT NULL DEFAULT 1, shares_outstanding INTEGER
    );
  `)
  const executor: StageTransitionQueryExecutor = {
    async all<T>(sql: string, args: readonly unknown[] = []) { return db.prepare(sql).all(...args) as T[] },
    async get<T>(sql: string, args: readonly unknown[] = []) { return db.prepare(sql).get(...args) as T | undefined },
  }
  const stage = (ticker: string, date: string, code: string) => db
    .prepare('INSERT INTO daily_snapshots VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(ticker, date, ...[...code].map((digit) => (digit === '0' ? null : Number(digit))), 1798700000)
  const seed = (ticker: string, latest: string, prev: string | null, active: 0 | 1 = 1) => {
    db.prepare('INSERT INTO ticker_universe VALUES (?, ?, ?, ?)').run(ticker, `Stock ${ticker}`, active, 1e9)
    stage(ticker, LATEST, latest)
    if (prev) stage(ticker, PREV, prev)
    for (const date of [PREV, LATEST]) db.prepare('INSERT INTO ohlcv_daily VALUES (?, ?, ?, ?, ?, ?, ?)').run(ticker, date, 100, 100, 100, 100, 1e6)
  }
  return { executor, seed }
}

async function run() {
  const { executor, seed } = createDb()
  seed('AAPL', '111111', '211111') // 株・変わった
  seed('MSFT', '222222', '222222') // 株・変わらない
  seed('NVDA', '333333', null) // 株・前の日が無い
  seed('SPY', '111111', '211111') // ETF・変わった（絞りで落ちる）
  seed('QQQ', '444444', '444444') // ETF・変わらない（絞りで落ちる）
  seed('TSLA', '110111', '211111') // 株・6 桁がそろわない（どちらでも数えない）
  seed('GONE', '111111', '211111', 0) // 株・active でない（どちらでも数えない）
  const stocks = new Set(['AAPL', 'MSFT', 'NVDA', 'TSLA', 'GONE'])
  const onlyTickers = { allows: (ticker: string) => stocks.has(ticker) }
  const base = { minTurnover: 0, requireActiveTicker: true, usInvestableOnly: true }

  const without = await getTodayStageChanges(base, executor)
  assert.equal(without.universeCount, 5, 'onlyTickers が無い時は今の COUNT のまま（ETF も入る）')
  assert.equal(without.previousUniverseCount, 5, '前の営業日も今の COUNT のまま（AAPL・MSFT・SPY・QQQ・TSLA）')
  assert.equal(without.excludedByFilter, 0)

  const withFilter = await getTodayStageChanges({ ...base, onlyTickers }, executor)
  assert.equal(withFilter.universeCount, 3, '株だけ・6 桁がそろう・active（AAPL・MSFT・NVDA）')
  assert.equal(withFilter.previousUniverseCount, 3, '前の営業日も同じ絞りで数える（AAPL・MSFT・TSLA）')
  assert.equal(withFilter.excludedByFilter, 1, '変化の行も同じ allows で落とす（SPY）')
  assert.deepEqual(withFilter.summary.improved.first.map((item) => item.ticker), ['AAPL'])

  const nothing = await getTodayStageChanges({ ...base, onlyTickers: { allows: () => false } }, executor)
  assert.equal(nothing.universeCount, 0)

  const inactiveToo = await getTodayStageChanges({ ...base, requireActiveTicker: false, onlyTickers }, executor)
  assert.equal(inactiveToo.universeCount, 4, 'requireActiveTicker が false なら active でない株も数える（COUNT と同じ条件）')

  // 前の営業日が無い日（no_previous）も、帯の数は絞った後の数
  const fresh = createDb()
  fresh.seed('AAPL', '111111', null)
  fresh.seed('SPY', '111111', null)
  const noPrevious = await getTodayStageChanges({ ...base, onlyTickers }, fresh.executor)
  assert.equal(noPrevious.status, 'no_previous')
  assert.equal(noPrevious.universeCount, 1)

  console.log('today US universe count tests passed')
}

run().catch((error) => {
  console.error(error)
  process.exit(1)
})
