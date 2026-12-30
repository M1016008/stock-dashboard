// 「今日」① getTodayStageChanges / summarizeTodayStageChanges の試験（使い捨ての DB、:memory:）。
// 偽物の出どころ: 表の形は lib/db/migrate.ts の daily_snapshots・ohlcv_daily・ticker_universe、
// 作りは scripts/test-stage-transition-scanner.ts と同じ。6 桁の並びは本物の DB を開かずに作った架空の値で、
// 改善・悪化の向きは lib/hex-stage.ts の隣りの表と強さの差（3→1 は改善、6→4 は悪化）に合わせた。
import assert from 'node:assert/strict'
// @ts-expect-error The pinned Node types predate Node 24's built-in SQLite module.
import { DatabaseSync } from 'node:sqlite'
import { NIKKEI225_TICKERS } from '@/lib/market-universe'
import {
  StageTransitionInputError,
  getTodayStageChanges,
  type StageTransitionQueryExecutor,
} from '@/lib/queries/stage-transition-scanner'
import { summarizeTodayStageChanges, type TodayStageChangeItem } from '@/lib/today-stage-changes'

const OLDER = '2026-12-25'
const PREV = '2026-12-28'
const LATEST = '2026-12-29'
const FUTURE = '2026-12-30'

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
  const stage = (ticker: string, date: string, code: string, computedAt = 1798600000) => db
    .prepare('INSERT INTO daily_snapshots VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(ticker, date, ...[...code].map((digit) => (digit === '0' ? null : Number(digit))), computedAt)
  const price = (ticker: string, date: string, close: number, volume: number) => db
    .prepare('INSERT INTO ohlcv_daily VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(ticker, date, close, close, close, close, volume)
  type Seed = { prev?: string; older?: string; close?: number; prevClose?: number | null; volume?: number; shares?: number | null; active?: 0 | 1 }
  const seed = (ticker: string, latest: string, options: Seed = {}) => {
    const { close = 100, prevClose = close, volume = 1e7, shares = 1e9, active = 1 } = options
    db.prepare('INSERT INTO ticker_universe VALUES (?, ?, ?, ?)').run(ticker, `銘柄${ticker}`, active, shares)
    stage(ticker, LATEST, latest, 1798700000)
    if (options.prev) stage(ticker, PREV, options.prev)
    if (options.older) stage(ticker, OLDER, options.older)
    if (volume > 0) {
      price(ticker, LATEST, close, volume)
      if (prevClose != null) price(ticker, PREV, prevClose, volume)
    }
  }
  return { db, executor, stage, price, seed }
}

const tickers = (items: TodayStageChangeItem[]) => items.map((item) => item.ticker)

async function run() {
  const { executor, stage, price, seed } = createDb()
  // 改善: 1 に入った 3 つ（3→1 の飛び越しと時価総額の無い銘柄を含む）、ほかの改善 4 つ
  seed('7203', '111111', { prev: '211111', close: 110, prevClose: 100 })
  seed('9984', '111116', { prev: '311116', shares: 5e8 })
  seed('8306', '122111', { prev: '222111', shares: null })
  seed('6758', '222255', { prev: '322244', shares: 1e10 })
  seed('A002', '555555', { prev: '455555' })
  seed('A003', '555555', { prev: '455555' })
  seed('A005', '666666', { prev: '566666', volume: 1e6, shares: 1e6 }) // 売買代金がちょうど 1 億
  seed('A006', '666666', { prev: '566666', volume: 5e5 }) // 下限より下
  seed('A007', '666666', { prev: '566666', volume: 0 }) // 株価が無い
  seed('A008', '121111', { prev: '211111', shares: 1e12 }) // 混在（1 に入ったが悪化の桁もある）
  seed('A009', '111111', { prev: '211111', shares: 1e11, active: 0 })
  seed('A010', '111111', { older: '211111' }) // 前の営業日の行が無い（つながない）
  seed('A011', '011111', { prev: '211111' }) // その日の 6 桁がそろわない
  seed('A012', '111111', { prev: '111111' })
  // 悪化: 4 に入った 6 つ（6→4 の飛び越しを含む）、ほかの悪化 1 つ
  seed('W001', '433333', { prev: '333333', shares: 6e9 })
  seed('W002', '455555', { prev: '655555', shares: 5e9, prevClose: null })
  seed('W003', '455555', { prev: '555555', shares: 4e9 })
  seed('W004', '433333', { prev: '333333', shares: 3e9 })
  seed('W005', '433333', { prev: '333333', shares: 2e9 })
  seed('W006', '433333', { prev: '333333', shares: 1e9 })
  seed('W007', '221111', { prev: '211111', shares: 1e11 })
  stage('B001', LATEST, '123456', 1798700400) // 株価の無い銘柄でも computed_at は日の最大
  price('7203', FUTURE, 999, 1e12) // 株価の日は先に進んでも、平均には入らない

  const jp = await getTodayStageChanges({ minTurnover: 1e8 }, executor)
  assert.equal(jp.status, 'ok')
  assert.deepEqual([jp.date, jp.previousDate, jp.priceDate, jp.computedAt], [LATEST, PREV, FUTURE, 1798700400])
  assert.equal(jp.universeCount, 19, 'active tickers with all six digits on the latest date')
  // 書いている途中の日を見分ける数: 株価の日（FUTURE、7203 の 1 行）とその前の日（LATEST、出来高 0 の A007 を除く 20 行）、
  // 前の営業日の 6 桁がそろった active な銘柄（PREV の行がある 21 から older だけの A010 と active=0 の A009 を除く 19）
  assert.deepEqual([jp.priceCount, jp.previousPriceCount, jp.previousUniverseCount], [1, 20, 19])
  assert.deepEqual(jp.summary.counts, {
    improved: 7, worsened: 7, mixed: 1, enteredOne: 3, enteredFour: 6, belowFloor: 2, missingMarketCap: 1,
  })
  assert.deepEqual(tickers(jp.summary.improved.first), ['7203', '9984', '8306'], 'entered 1 first, market cap desc, missing last')
  assert.deepEqual(tickers(jp.summary.improved.fill), ['6758', 'A002'], 'fill by market cap, ties by code')
  assert.deepEqual(tickers(jp.summary.worsened.first), ['W001', 'W002', 'W003', 'W004', 'W005'], '6→4 is worse; five only')
  assert.deepEqual(jp.summary.worsened.fill, [], 'no fill when five entered 4')
  const [toyota, softbank] = jp.summary.improved.first
  assert.ok(Math.abs((toyota.changeRate ?? 0) - 0.1) < 1e-12)
  assert.deepEqual([toyota.marketCap, toyota.averageTurnover20, toyota.changed], [1.1e11, 1.05e9, [0]])
  assert.equal(softbank.changeRate, 0)
  assert.deepEqual(jp.summary.improved.fill[0].changed, [0, 4, 5])
  assert.equal(jp.summary.worsened.first[1].changeRate, null, 'no previous close row')
  const listed = [...jp.summary.improved.first, ...jp.summary.improved.fill, ...jp.summary.worsened.first]
  assert.equal(listed.some((item) => ['A008', 'A009', 'A010', 'A011', 'A012'].includes(item.ticker)), false)

  // onlyTickers（米国株の「株だけ」の口）は下限より前に絞る。落とした数は excludedByFilter で、belowFloor に入れない
  assert.equal(jp.excludedByFilter, 0, 'no filter, nothing excluded')
  assert.deepEqual(await getTodayStageChanges({ minTurnover: 1e8, onlyTickers: { allows: () => true } }, executor), jp, 'allowing every stock is the same answer')
  const dropped = new Set(['7203', 'A006', 'W001'])
  const filtered = await getTodayStageChanges({ minTurnover: 1e8, onlyTickers: { allows: (ticker) => !dropped.has(ticker) } }, executor)
  assert.equal(filtered.excludedByFilter, 3)
  assert.deepEqual([filtered.summary.counts.improved, filtered.summary.counts.worsened, filtered.summary.counts.belowFloor], [6, 6, 1], 'A006 is filtered before the floor')
  assert.deepEqual(tickers(filtered.summary.improved.first), ['9984', '8306'])

  const us = await getTodayStageChanges({ minTurnover: 1e8, requireActiveTicker: false }, executor)
  assert.equal(us.universeCount, 21, 'US also counts tickers missing from ticker_universe')
  assert.deepEqual(tickers(us.summary.improved.first), ['A009', '7203', '9984', '8306'], 'US keeps inactive tickers')
  assert.deepEqual(tickers(us.summary.improved.fill), ['6758'])

  const floorAbove = await getTodayStageChanges({ minTurnover: 1e8 + 1 }, executor)
  assert.deepEqual([floorAbove.summary.counts.improved, floorAbove.summary.counts.belowFloor], [6, 3], 'the exact floor is included')

  assert.ok(['7203', '9984', '8306', '6758'].every((code) => (NIKKEI225_TICKERS as readonly string[]).includes(code)))
  const nikkei = await getTodayStageChanges({ minTurnover: 1e8, universeFilter: 'nikkei225' }, executor)
  assert.equal(nikkei.universeCount, 4)
  assert.deepEqual([nikkei.summary.counts.improved, nikkei.summary.counts.worsened, nikkei.summary.counts.mixed], [4, 0, 0])
  assert.deepEqual(tickers(nikkei.summary.improved.fill), ['6758'])

  for (const minTurnover of [-1, Number.NaN]) {
    await assert.rejects(() => getTodayStageChanges({ minTurnover }, executor),
      (error: unknown) => error instanceof StageTransitionInputError && error.code === 'invalid_numeric_filter')
  }

  const empty = createDb()
  const none = await getTodayStageChanges({ minTurnover: 1e8 }, empty.executor)
  assert.deepEqual([none.status, none.date, none.priceDate, none.universeCount, none.excludedByFilter], ['no_snapshots', null, null, null, 0])
  assert.deepEqual([none.priceCount, none.previousPriceCount, none.previousUniverseCount], [null, null, null])
  assert.equal(none.summary.counts.improved, 0)
  empty.seed('7203', '111111')
  const single = await getTodayStageChanges({ minTurnover: 1e8 }, empty.executor)
  assert.deepEqual([single.status, single.date, single.previousDate, single.universeCount], ['no_previous', LATEST, null, 1])
  // 6 ステージの前の日が無いときは前の数も無い（0 と書かない）。株価は seed が PREV にも書くので前の日がある
  assert.deepEqual([single.priceCount, single.previousPriceCount, single.previousUniverseCount], [1, 1, null])
  const onePriceDay = createDb()
  onePriceDay.price('7203', LATEST, 100, 1e7)
  const onlyPrice = await getTodayStageChanges({ minTurnover: 1e8 }, onePriceDay.executor)
  assert.deepEqual([onlyPrice.priceDate, onlyPrice.priceCount, onlyPrice.previousPriceCount], [LATEST, null, null], '株価の前の日が無いときは数を出さない')
  empty.stage('7203', PREV, '111111')
  const unchanged = await getTodayStageChanges({ minTurnover: 1e8 }, empty.executor)
  assert.deepEqual([unchanged.status, unchanged.previousDate, unchanged.universeCount], ['ok', PREV, 1], 'no change is not "no snapshots"')
  assert.equal(unchanged.previousUniverseCount, 1)
  assert.deepEqual(Object.values(unchanged.summary.counts), [0, 0, 0, 0, 0, 0, 0])

  // 米国株: active で、試験用・形のおかしい記号を除く（米国株の 6 ステージの画面と同じ）。発行株数 0 は時価総額なし
  const usDb = createDb()
  usDb.seed('AAPL', '111111', { prev: '211111', shares: 1e9 })
  usDb.seed('ATEST1', '111111', { prev: '211111', shares: 1e12 })
  usDb.seed('1234567', '111111', { prev: '211111', shares: 1e12 })
  usDb.seed('OLDCO', '111111', { prev: '211111', shares: 1e12, active: 0 })
  usDb.seed('ZERO', '111111', { prev: '211111', shares: 0 })
  const usOnly = await getTodayStageChanges({ minTurnover: 1e8, requireActiveTicker: true, usInvestableOnly: true }, usDb.executor)
  assert.equal(usOnly.universeCount, 2, 'AAPL and ZERO')
  assert.deepEqual(tickers(usOnly.summary.improved.first), ['AAPL', 'ZERO'])
  assert.deepEqual([usOnly.summary.improved.first[1].marketCap, usOnly.summary.counts.missingMarketCap], [null, 1], 'zero shares has no market cap')

  // 20 日平均は直近 20 本だけ（21 本目より古い日と先の日の大きな値は入らない）
  const window20 = createDb()
  window20.seed('7203', '111111', { prev: '211111', close: 100, volume: 2e6 })
  for (let day = 1; day <= 18; day += 1) window20.price('7203', `2026-11-${String(day).padStart(2, '0')}`, 100, 2e6)
  for (let day = 1; day <= 5; day += 1) window20.price('7203', `2026-10-${String(day).padStart(2, '0')}`, 100, 1e12)
  window20.price('7203', FUTURE, 100, 1e12)
  const w = await getTodayStageChanges({ minTurnover: 0 }, window20.executor)
  assert.equal(w.summary.improved.first[0]?.averageTurnover20, 2e8, 'only the latest 20 sessions up to the stage date')

  const pure = summarizeTodayStageChanges([
    { ticker: 'X1', name: 'X1', fromCode: '11111', toCode: '211111', close: 1, previousClose: 1, sharesOutstanding: 1, averageTurnover20: 1 },
    { ticker: 'X2', name: 'X2', fromCode: '111111', toCode: '211111', close: 1, previousClose: 0, sharesOutstanding: null, averageTurnover20: 0 },
  ], 0)
  assert.deepEqual([pure.counts.worsened, pure.counts.belowFloor, pure.worsened.fill[0]?.changeRate], [1, 0, null], 'invalid codes are skipped')
}

run().then(() => console.log('today stage changes tests passed'))
