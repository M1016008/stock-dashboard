// 「今日」の米国株の株だけの絞りと本体 DB の日付・条件トリガーの数（lib/server/us-today-stock-only.ts）の試験。
// 使い捨ての DB（node:sqlite の :memory:）に、読み出しが使う列と索引だけを作る。
// 偽物の出どころ：表・索引は lib/db/migrate.ts（market_universe :200-218、market_ohlcv_market_date_idx :259、
// market_snapshots_market_date_idx :299）と lib/db/schema.ts の trigger_definitions。
// asset_type の値 'Stock'・'ETF'・'Mutual Fund' は lib/us-status.ts:176-177 の数え方から写した。空（NULL）は株として扱う（app/us/page.tsx:185）。
// 銘柄と日付は本物の DB を開かずに作った架空の値。
import assert from 'node:assert/strict'
// @ts-expect-error The pinned Node types predate Node 24's built-in SQLite module.
import { DatabaseSync } from 'node:sqlite'
import {
  countUsSavedTriggers,
  getUsTodayDates,
  loadUsTodayStockFilter,
  UsTodayStockListEmptyError,
  type UsTodayQueryExecutor,
} from '@/lib/server/us-today-stock-only'

function createDb() {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE market_universe (
      market TEXT NOT NULL, ticker TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, asset_type TEXT,
      PRIMARY KEY (market, ticker)
    );
    CREATE TABLE market_ohlcv_daily (market TEXT NOT NULL, ticker TEXT NOT NULL, date TEXT NOT NULL, PRIMARY KEY (market, ticker, date));
    CREATE INDEX market_ohlcv_market_date_idx ON market_ohlcv_daily(market, date);
    CREATE TABLE market_daily_snapshots (market TEXT NOT NULL, ticker TEXT NOT NULL, date TEXT NOT NULL, PRIMARY KEY (market, ticker, date));
    CREATE INDEX market_snapshots_market_date_idx ON market_daily_snapshots(market, date);
    CREATE TABLE trigger_definitions (id TEXT PRIMARY KEY, market TEXT NOT NULL DEFAULT 'JP', name TEXT NOT NULL, archived_at INTEGER);
  `)
  const executor: UsTodayQueryExecutor = {
    async all<T>(sql: string, args: readonly unknown[] = []) { return db.prepare(sql).all(...args) as T[] },
    async get<T>(sql: string, args: readonly unknown[] = []) { return db.prepare(sql).get(...args) as T | undefined },
  }
  const run = (sql: string, ...args: unknown[]) => db.prepare(sql).run(...args)
  return { executor, run }
}

async function stockFilterTests() {
  const { executor, run } = createDb()
  const universe: Array<[string, string, string | null]> = [
    ['US', 'AAPL', 'Stock'],
    ['US', 'BRK.B', 'Stock'],
    ['US', 'F', null], // asset_type が空は株
    ['US', 'SNOW', 'Stock'], // 4 文字で末尾 W は株のまま
    ['US', 'SPY', 'ETF'],
    ['US', 'VFIAX', 'Mutual Fund'],
    ['US', 'ABCDW', 'Stock'], // 5 文字以上で末尾 W（ワラント）
    ['US', 'ABCDU', 'Stock'], // ユニット
    ['US', 'ABCDR', 'Stock'], // 権利
    ['US', 'ZXZZT', 'Stock'], // 試験用の銘柄（lib/us-symbol-quality.ts）
    ['US', '1234567', 'Stock'], // 6 桁以上の数字だけ（取り込みのかけら）
    ['JP', '7203', 'Stock'], // 日本株の行は読まない
  ]
  for (const row of universe) run('INSERT INTO market_universe (market, ticker, asset_type) VALUES (?, ?, ?)', ...row)
  const filter = await loadUsTodayStockFilter(executor)
  const allowed = ['AAPL', 'BRK.B', 'F', 'SNOW', 'SPY', 'VFIAX', 'ABCDW', 'ABCDU', 'ABCDR', 'ZXZZT', '1234567', '7203', 'TSLA']
    .filter((ticker) => filter.allows(ticker))
  assert.deepEqual(allowed, ['AAPL', 'BRK.B', 'F', 'SNOW'], 'ETF・投資信託・W/U/R・試験用・かけら・一覧に無い銘柄（TSLA）・日本株は除く')
  assert.equal(filter.stockCount, 4)
  assert.equal(filter.allows('aapl'), false, 'ホームと同じくそのままの形で照らす')
  assert.equal(filter.allows(' AAPL '), false)

  // 大文字・小文字だけ違う 2 行（`spy` は Stock、`SPY` は ETF）があっても SPY は通さない（Codex 12/30 2 周目 P2）
  const mixedCase = createDb()
  for (const row of [['US', 'spy', 'Stock'], ['US', 'SPY', 'ETF']] as const) mixedCase.run('INSERT INTO market_universe (market, ticker, asset_type) VALUES (?, ?, ?)', ...row)
  const mixedFilter = await loadUsTodayStockFilter(mixedCase.executor)
  assert.equal(mixedFilter.allows('SPY'), false, 'ETF の SPY は通さない')
  assert.equal(mixedFilter.allows('spy'), true)

  await assert.rejects(loadUsTodayStockFilter(createDb().executor), UsTodayStockListEmptyError, '一覧が空なら投げる（絞らずに出さない）')

  // 株でない行だけ（ETF・投資信託・空文字・小文字の stock）も 0 件なので投げる（Codex 12/30 P3）。LOWX はほかの除き方（5 文字・末尾 W/U/R）に当たらない形（2 周目 P3）
  const nonStock = createDb()
  for (const row of [['US', 'SPY', 'ETF'], ['US', 'VFIAX', 'Mutual Fund'], ['US', 'EMPTY', ''], ['US', 'LOWX', 'stock']] as const) {
    nonStock.run('INSERT INTO market_universe (market, ticker, asset_type) VALUES (?, ?, ?)', ...row)
  }
  await assert.rejects(loadUsTodayStockFilter(nonStock.executor), UsTodayStockListEmptyError, '株でない行だけでも絞らずに出さない')
  // 読み込みが失敗した時は、その失敗をそのまま投げる（0 件の失敗と分ける）
  const broken = new Error('架空の読み込みの失敗')
  await assert.rejects(
    loadUsTodayStockFilter({ all: async () => { throw broken }, get: async () => { throw broken } }),
    (error: unknown) => error === broken,
  )
}

async function dateAndTriggerTests() {
  const { executor, run } = createDb()
  assert.deepEqual(await getUsTodayDates(executor), { priceDate: null, stageDate: null })
  assert.equal(await countUsSavedTriggers(executor), 0)

  run("INSERT INTO market_ohlcv_daily VALUES ('US', 'AAPL', '2026-12-28'), ('US', 'AAPL', '2026-12-29'), ('JP', '7203', '2026-12-30')")
  run("INSERT INTO market_daily_snapshots VALUES ('US', 'AAPL', '2026-12-28'), ('JP', '7203', '2026-12-30')")
  assert.deepEqual(
    await getUsTodayDates(executor),
    { priceDate: '2026-12-29', stageDate: '2026-12-28' },
    '株価は届き 6 ステージがまだの日を出せる。日本株の日付は使わない',
  )

  run("INSERT INTO trigger_definitions VALUES ('u1', 'US', '押し目', NULL), ('u2', 'US', '高値', NULL), ('u3', 'US', 'しまった', 1798000000), ('j1', 'JP', '日本株', NULL)")
  assert.equal(await countUsSavedTriggers(executor), 2, 'アーカイブと日本株の条件は数えない')
}

async function main() {
  await stockFilterTests()
  await dateAndTriggerTests()
  console.log('US today stock-only tests passed')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
