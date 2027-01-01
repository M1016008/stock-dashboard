import './lib/require-isolated-test-db'
// 日本株の今日の数（/api/market/today、計画 05 の M2）の試験。数え方は偽の行で、読み出しと API は試験用の一時的な DB で確かめる。
// 偽物の出どころ: 銘柄・値・日付は架空。表の列は lib/db/migrate.ts の daily_snapshots・ohlcv_daily・ticker_universe の定義のとおり。
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { NextRequest } from 'next/server'
import { GET } from '@/app/api/market/today/route'
import { MarketStageChanges, MarketTopCodes } from '@/components/market/MarketJpToday'
import { MarketMovers } from '@/components/market/MarketMovers'
import { parseMarketFloor } from '@/lib/market-page'
import { execRun } from '@/lib/db/client'
import {
  buildMarketToday, classifyStageChange, stageAxesOf, marketComparisonDates, marketCompareReasons, previousMissingText, moverPoolOf, sectorStagesOf, countBreadth, countHighsLows, maShare, topStageCodes, type MarketTodayBody, type MarketTodayRow,
} from '@/lib/market-today'
import { jpHeroMaRows } from '@/lib/market-hero'
import { getJpTradingDates, getPreviousJpTradingDate } from '@/lib/server/jp-market-calendar'
import { loadJpIndexTiles, loadUsIndexTiles } from '@/lib/server/market-indices'
import { getUsMarketToday } from '@/lib/server/market-us-today'
import { getMarketToday, getMarketTodayCached, marketToday52wStart, turnoverWindowStart } from '@/lib/server/market-today'

const ma = (value: number | null) => ({ ma_5: value, ma_25: value, ma_75: value, ma_150: value, ma_300: value })
const row = (ticker: string, close: number | null, code: string | null, maValue: number | null = 100): MarketTodayRow =>
  ({ ticker, close, code, stages: code ? code.split('').map(Number) : [null, null, null, null, null, null], ma: ma(maValue) })

// 値上がり・値下がり：前の日の終値が無いものは比べられない
const prev = new Map<string, number | null>([['A', 100], ['B', 100], ['C', 100], ['E', 100]])
assert.deepEqual(countBreadth([row('A', 101, null), row('B', 99, null), row('C', 100, null), row('D', 50, null), row('E', null, null)], prev),
  { advances: 1, declines: 1, unchanged: 1, unobserved: 2 })

// 線より上：同じ値は上に入れない、終値か線の無い銘柄は分母に入れない
assert.deepEqual(maShare([row('A', 101, null), row('B', 100, null), row('C', 99, null), row('D', null, null), row('E', 10, null, null)], 'ma_25'),
  { above: 1, counted: 3, share: 1 / 3 })
assert.deepEqual(maShare([], 'ma_5'), { above: 0, counted: 0, share: null })

// 52 週：前の取引日が 200 日に足りない銘柄は数えない、同じ値は新高値にしない
assert.deepEqual(countHighsLows([
  { ticker: 'A', high: 120, low: 100, priorHigh: 110, priorLow: 90, priorSessions: 240 },
  { ticker: 'B', high: 100, low: 80, priorHigh: 110, priorLow: 90, priorSessions: 240 },
  { ticker: 'C', high: 110, low: 90, priorHigh: 110, priorLow: 90, priorSessions: 240 },
  { ticker: 'D', high: 999, low: 1, priorHigh: 110, priorLow: 90, priorSessions: 199 },
]), { newHighs: 1, newLows: 1, counted: 3 })
assert.equal(marketToday52wStart('2026-12-29'), '2025-12-30')

// 6 桁：改善・悪化・混在・変わらず（「今日」① と同じ決め方）。形の悪い並びは数えない
assert.equal(classifyStageChange('211111', '111111'), 'improved')
assert.equal(classifyStageChange('311111', '411111'), 'worsened')
assert.equal(classifyStageChange('216111', '161111'), 'mixed')
assert.equal(classifyStageChange('111111', '111111'), 'unchanged')
assert.equal(classifyStageChange('11111', '111111'), null)

// 上位の並び：数の多い順、同じ数は字の順。前の日の数も付ける
assert.deepEqual(topStageCodes([row('A', 1, '111111'), row('B', 1, '111111'), row('C', 1, '444444'), row('D', 1, '222222'), row('E', 1, null)],
  [row('A', 1, '111111'), row('C', 1, '222222')], 2), [{ code: '111111', count: 2, previousCount: 1 }, { code: '222222', count: 1, previousCount: 1 }])
assert.equal(topStageCodes([row('A', 1, '111111')], null)[0].previousCount, null)

// 画面の欄：数・割合・上位
const body: MarketTodayBody = buildMarketToday({
  date: '2026-12-29', previousDate: '2026-12-26', baseDate: '2026-11-27', excluded: 7,
  today: [row('A', 110, '111111'), row('B', 90, '444444')],
  previous: [row('A', 100, '211111'), row('B', 100, '311111')],
  base: [row('A', 90, '211111'), row('B', 90, '311111')],
  extremes: [{ ticker: 'A', high: 111, low: 100, priorHigh: 105, priorLow: 80, priorSessions: 240 }],
})
assert.deepEqual(body.stageChanges, { improved: 1, worsened: 1, mixed: 0, unchanged: 0, uncounted: 0 })
const countsHtml = renderToStaticMarkup(createElement(MarketStageChanges, { body }))

// 業種（M6）：業種の無い銘柄は数えない、ステージの決まらない銘柄は分母に入れない、差の大きい順
assert.deepEqual(sectorStagesOf(
  [row('A', 1, '111111'), row('B', 1, '444444'), row('C', 1, '111111'), row('D', 1, null), row('E', 1, '111111'),
    // 月足B だけ決まらない銘柄も日足A で数える（Codex M3〜M6 1 周目）
    { ticker: 'F', close: 1, code: null, stages: [1, 1, 1, 1, 1, null], ma: ma(100) }],
  new Map([['A', { code: '3050', name: '食料品' }], ['B', { code: '3050', name: '食料品' }], ['C', { code: '3650', name: '電気機器' }], ['D', { code: '3650', name: '電気機器' }], ['F', { code: '3650', name: '電気機器' }]]),
), [{ code: '3650', name: '電気機器', decided: 2, spread: 1 }, { code: '3050', name: '食料品', decided: 2, spread: 0 }])
assert.deepEqual(body.sectors, [])

// 上位の元：前の日と比べられる銘柄すべて（下限は画面で絞る）。売買代金が無い銘柄は null
assert.deepEqual(body.moverPool.map((item) => [item.ticker, item.code, item.turnover]), [['A', '111111', null], ['B', '444444', null]])
{
  const pool = moverPoolOf(
    [row('A', 105, null), row('B', 110, null), row('F', 50, null), row('G', 120, null)],
    new Map<string, number | null>([['A', 100], ['B', 100], ['F', null], ['G', 0]]),
    new Map([['B', 'ビー']]),
    new Map([['A', { turnover: 3e9, avgTurnover: 1.5e9 }]]))
  // 前の日の終値が無い・0 の銘柄は入らない
  assert.deepEqual(pool.map((item) => item.ticker), ['A', 'B'])
  assert.equal(pool[1].name, 'ビー')
  assert.deepEqual([pool[0].turnover, pool[0].avgTurnover, pool[1].avgTurnover], [3e9, 1.5e9, null])
}
const moversHtml = renderToStaticMarkup(createElement(MarketMovers, { body: { ...body, moverPool: body.moverPool.map((item) => ({ ...item, avgTurnover: 2e9 })) }, area: 'JP', floor: parseMarketFloor('JP', undefined) }))
assert.match(moversHtml, /href="\/stock\/A"/)
assert.match(moversHtml, /\+10\.00%/)
assert.match(moversHtml, /12\/29（火） の終値を前の日（12\/26（土））と比べた/)
assert.match(countsHtml, /ステージの改善 <b[^>]*>1<\/b>/)
assert.match(renderToStaticMarkup(createElement(MarketTopCodes, { body })), /data-market-today="top-codes"/)
// 比べる値が無い時は 0 ではなく「—」と理由（Codex M2 1 周目）
const noPrior = renderToStaticMarkup(createElement(MarketStageChanges, { body: { ...body, previousDate: null } }))
assert.match(noPrior, /data-market-pending="ステージの改善・悪化"/)
assert.doesNotMatch(noPrior, /ステージの改善 <b/)
// 6 本の線は線ごとに数える：月足B だけ決まらない銘柄も、日足A では数える（6 ステージの分布と同じ。Codex M3〜M6 1 周目）
{
  const partial: MarketTodayRow = { ticker: 'P', close: 1, code: null, stages: [1, 2, null, null, null, null], ma: ma(1) }
  const axes = stageAxesOf([partial, row('Q', 1, '444444')], null)
  assert.deepEqual(axes[0].today, [1, 0, 0, 1, 0, 0])
  assert.deepEqual(axes[1].today, [0, 1, 0, 1, 0, 0])
  assert.deepEqual(axes[5].today, [0, 0, 0, 1, 0, 0])
}
// 前の営業日の行はあるが終値が 1 つも比べられない：0 件でなく理由を出す
assert.deepEqual(marketCompareReasons({ previousDate: '2026-12-28', missingPreviousDate: null, breadth: { advances: 0, declines: 0, unchanged: 0, unobserved: 3 } }),
  { previousReason: null, breadthReason: '前の営業日（12/28（月））と比べられる終値が無い', lineReason: '前の営業日（12/28（月））の 6 ステージ・線の値が無い' })
assert.deepEqual(marketCompareReasons({ previousDate: '2026-12-28', previousSnapshotDate: '2026-12-28', missingPreviousDate: null, breadth: { advances: 0, declines: 0, unchanged: 1, unobserved: 0 } }),
  { previousReason: null, breadthReason: null, lineReason: null })
// 比べる日の行はあるが中身が空（分母 0）の日：差を出さず「—」と理由（④ 1/1。日次・週次が途中で止まった日）
{
  const empty: MarketTodayRow = { ticker: 'A', close: 100, code: null, stages: [null, null, null, null, null, null], ma: ma(null) }
  const hollow = buildMarketToday({
    date: '2026-12-29', previousDate: '2026-12-28', weekDate: '2026-12-22', baseDate: '2026-11-27', excluded: 0,
    today: [row('A', 110, '111111')], previous: [empty], week: [empty], base: [empty], extremes: [], previousCloses: new Map([['A', 100]]),
  })
  assert.equal(hollow.stageChanges, null)
  assert.equal(hollow.topCodes[0].previousCount, null) // 「+1」でなく「—」
  assert.ok(hollow.stageAxes.every((axis) => axis.week === null))
  assert.equal(hollow.aboveMa.ma_25.previousDay?.share, null) // 分母 0：割合は無い（差も出さない）
  assert.equal(hollow.aboveMa.ma_25.base?.share, null)
  assert.deepEqual(hollow.breadth, { advances: 1, declines: 0, unchanged: 0, unobserved: 0 }) // 終値では比べられる
  assert.match(renderToStaticMarkup(createElement(MarketStageChanges, { body: hollow })), /前の日の 6 ステージの値が無い/)
  assert.match(renderToStaticMarkup(createElement(MarketTopCodes, { body: hollow })), /右の増減は「—」：前の営業日（12\/28（月））の 6 ステージの値が無い/)
  // 一部の線だけ空：日足A だけ決まった 5 営業日前は、日足A の前週だけある
  const partWeek = stageAxesOf([row('A', 1, '111111')], [{ ...empty, stages: [4, null, null, null, null, null] }])
  assert.deepEqual(partWeek[0].week, [0, 0, 0, 1, 0, 0])
  assert.equal(partWeek[1].week, null)
}
// 前の日の 6 ステージの行が丸ごと無い日：値上がり・値下がりは終値で比べ、改善・悪化と並びの増減は「—」
{
  const noPreviousRows = buildMarketToday({
    date: '2026-12-29', previousDate: '2026-12-26', baseDate: null, excluded: 0,
    today: [row('A', 110, '111111')], previous: [], base: [], extremes: [], previousCloses: new Map([['A', 100]]),
  })
  assert.equal(noPreviousRows.previousSnapshotDate, null)
  assert.equal(noPreviousRows.stageChanges, null) // API にも「0 件」でなく null で出る
  assert.deepEqual(noPreviousRows.breadth, { advances: 1, declines: 0, unchanged: 0, unobserved: 0 })
  assert.equal(noPreviousRows.topCodes[0].previousCount, null)
  assert.equal(noPreviousRows.aboveMa.ma_5.previousDay, null)
  assert.equal(noPreviousRows.aboveMa.ma_5.base, null)
  assert.match(renderToStaticMarkup(createElement(MarketStageChanges, { body: noPreviousRows })), /前の日の 6 ステージの値が無い/)
  assert.equal(body.previousSnapshotDate, '2026-12-26')
}
// 比べる日は休場を除いた暦で数える。値の無い日とは比べない（オーナー 1/1）
{
  const all = getJpTradingDates('2026-11-01', '2027-01-08')
  const full = marketComparisonDates('2027-01-08', all, getPreviousJpTradingDate, { week: 5, base: 21 })
  assert.deepEqual(full, { previousDate: '2027-01-07', weekDate: '2026-12-30', baseDate: '2026-12-08', missingPreviousDate: null })
  const monday = marketComparisonDates('2026-12-28', all, getPreviousJpTradingDate, { week: 5, base: 21 })
  assert.equal(monday.previousDate, '2026-12-25')
  const newYear = marketComparisonDates('2027-01-04', all, getPreviousJpTradingDate, { week: 5, base: 21 })
  assert.equal(newYear.previousDate, '2026-12-30')
  const missing = marketComparisonDates('2027-01-08', all.filter((date) => date !== '2027-01-07' && date !== '2026-12-30'), getPreviousJpTradingDate, { week: 5, base: 21 })
  assert.deepEqual(missing, { previousDate: null, weekDate: null, baseDate: '2026-12-08', missingPreviousDate: '2027-01-07' })
}

// 線より上の割合は箱の行に（今日は A だけが線より上、前の日と 21 営業日前は終値が線と同じか下で 0）
assert.deepEqual(jpHeroMaRows(body)[0], { label: '5 日線', today: 0.5, previousDay: 0, base: 0 })
// 6 本の線の数：5 営業日前の行が無ければ week は null
assert.deepEqual(body.stageAxes[0], { axis: 'DA', today: [1, 0, 0, 1, 0, 0], week: null })
assert.equal(body.weekDate, null)
{
  const withWeek = buildMarketToday({
    date: '2026-12-29', previousDate: null, baseDate: null, weekDate: '2026-12-22', excluded: 0,
    today: [row('A', 1, '111111')], previous: null, base: null, week: [row('A', 1, '211111')], extremes: [],
  })
  assert.equal(withWeek.weekDate, '2026-12-22')
  assert.deepEqual(withWeek.stageAxes[0].week, [0, 1, 0, 0, 0, 0])
}

// API：引数の決まりと、一時的な DB からの読み出し
const request = (query: string) => GET(new NextRequest(`http://127.0.0.1/api/market/today${query}`))
const json = async (response: Response) => ({ status: response.status, body: await response.json() as Record<string, unknown> })

async function main() {
  assert.deepEqual((await json(await request('?foo=1'))).body, { error: 'unknown_param', param: 'foo' })
  assert.deepEqual((await json(await request('?date=2026-12-29&date=2026-12-26'))).body, { error: 'duplicate_param', param: 'date' })
  assert.equal((await json(await request('?market=US'))).status, 400)
  assert.equal((await json(await request('?date=2026-02-30'))).status, 400)

  await execRun(`CREATE TABLE IF NOT EXISTS ticker_universe (ticker TEXT PRIMARY KEY, name TEXT, active INTEGER NOT NULL DEFAULT 1, added_at INTEGER NOT NULL DEFAULT (unixepoch()), sector33_code TEXT)`)
  await execRun(`CREATE TABLE IF NOT EXISTS historical_universe (ticker TEXT PRIMARY KEY, sector33_code TEXT)`)
  await execRun(`CREATE TABLE IF NOT EXISTS daily_snapshots (ticker TEXT NOT NULL, date TEXT NOT NULL, ma_5 REAL, ma_25 REAL, ma_75 REAL, ma_150 REAL, ma_300 REAL,
    daily_a_stage INTEGER, daily_b_stage INTEGER, weekly_a_stage INTEGER, weekly_b_stage INTEGER, monthly_a_stage INTEGER, monthly_b_stage INTEGER,
    computed_at INTEGER NOT NULL DEFAULT (unixepoch()), PRIMARY KEY (ticker, date))`)
  await execRun(`CREATE TABLE IF NOT EXISTS ohlcv_daily (ticker TEXT NOT NULL, date TEXT NOT NULL, open REAL NOT NULL, high REAL NOT NULL, low REAL NOT NULL, close REAL NOT NULL, volume INTEGER NOT NULL, PRIMARY KEY (ticker, date))`)

  assert.deepEqual((await json(await request(''))).body, { status: 'no_data', market: 'JP', requestedDate: null })

  // 1001 は数える、9999 は「その他」で除く
  await execRun(`INSERT INTO ticker_universe (ticker, name, sector33_code) VALUES ('1001', 'A', '3050'), ('1002', 'B', '9999')`)
  const snap = async (ticker: string, date: string, maValue: number, code: string) => execRun(
    `INSERT INTO daily_snapshots (ticker, date, ma_5, ma_25, ma_75, ma_150, ma_300, daily_a_stage, daily_b_stage, weekly_a_stage, weekly_b_stage, monthly_a_stage, monthly_b_stage)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [ticker, date, maValue, maValue, maValue, maValue, maValue, ...code.split('').map(Number)])
  const px = async (ticker: string, date: string, close: number, high = close, low = close) =>
    execRun(`INSERT INTO ohlcv_daily (ticker, date, open, high, low, close, volume) VALUES (?, ?, ?, ?, ?, ?, 1000)`, [ticker, date, close, high, low, close])
  for (const ticker of ['1001', '1002']) {
    await snap(ticker, '2026-12-25', 100, '211111')
    await snap(ticker, '2026-12-28', 100, '111111')
    await px(ticker, '2026-12-25', 99)
    await px(ticker, '2026-12-28', 105, 106, 104)
  }
  // 金（12/25）→ 月（12/28）：週末をまたいで前の営業日と比べる
  const ok = await json(await request('?date=2026-12-30'))
  assert.equal(ok.status, 200)
  assert.equal(ok.body.date, '2026-12-28')
  assert.equal(ok.body.previousDate, '2026-12-25')
  assert.equal(ok.body.baseDate, null)
  assert.equal(ok.body.universe, 1)
  assert.equal(ok.body.excluded, 1)
  assert.deepEqual(ok.body.breadth, { advances: 1, declines: 0, unchanged: 0, unobserved: 0 })
  assert.deepEqual(ok.body.stageChanges, { improved: 1, worsened: 0, mixed: 0, unchanged: 0, uncounted: 0 })
  assert.deepEqual(ok.body.highsLows, { newHighs: 0, newLows: 0, counted: 0 }) // 前の 52 週が 1 日だけ
  assert.deepEqual((ok.body.aboveMa as MarketTodayBody['aboveMa']).ma_25.today, { above: 1, counted: 1, share: 1 })
  // 業種の表：ticker_universe の 33 業種（名前が無ければコード）。除く銘柄（9999）は入らない
  assert.deepEqual((ok.body.sectors as MarketTodayBody['sectors']).map((item) => [item.code, item.decided, item.spread]), [['3050', 1, 1]])
  assert.equal((await json(await request('?date=2026-12-01'))).body.status, 'no_data')

  // 前の日の snapshot が無くても、前の日の終値があれば値上がり・値下がりに数える（Codex M2 1 周目）
  await execRun(`INSERT INTO ticker_universe (ticker, name, sector33_code) VALUES ('1003', 'C', '3050')`)
  await snap('1003', '2026-12-28', 100, '111111')
  await px('1003', '2026-12-25', 110)
  await px('1003', '2026-12-28', 100)
  const more = await json(await request('?date=2026-12-28'))
  assert.deepEqual(more.body.breadth, { advances: 1, declines: 1, unchanged: 0, unobserved: 0 })
  assert.deepEqual(more.body.stageChanges, { improved: 1, worsened: 0, mixed: 0, unchanged: 0, uncounted: 1 })
  // API の上位にも銘柄名が入る（ticker_universe の名前）
  // API は上位の元を返さず、既定の下限（10 億円）の上位 5 だけ（一時的な DB の売買代金は 100×1000 で下限より下 → 0 件）
  assert.equal('moverPool' in more.body, false)
  assert.deepEqual(more.body.movers, { up: [], down: [], eligible: 0 })
  // 画面の読み出しには名前と売買代金が入る（ticker_universe の名前、終値×出来高）
  const screen = await getMarketToday({ date: '2026-12-29' })
  assert.ok(screen.status === 'ok' && screen.moverPool.some((item) => item.ticker === '1003' && item.name === 'C' && item.turnover === 100_000))

  // 画面の読み出しは、済んだ日を 10 分だけ持つ。まだ無い日は持たない
  const first = await getMarketTodayCached({ date: '2026-12-28' }, 1_000_000)
  await px('1003', '2026-12-27', 1) // 持っている間は読み直さない
  assert.deepEqual(await getMarketTodayCached({ date: '2026-12-28' }, 1_000_000 + 9 * 60_000), first)
  // 前の営業日（12/29）の snapshot が丸ごと無い 12/30：12/28 と黙って比べず「—」と理由（オーナー 1/1）
  await snap('1001', '2026-12-30', 100, '111111')
  await px('1001', '2026-12-30', 110)
  const gap = (await json(await request('?date=2026-12-30'))).body as MarketTodayBody
  assert.equal(gap.date, '2026-12-30')
  assert.equal(gap.previousDate, null)
  assert.equal(gap.missingPreviousDate, '2026-12-29')
  assert.equal(gap.stageChanges, null)
  assert.equal(gap.aboveMa.ma_25.previousDay, null)
  assert.match(previousMissingText(gap.missingPreviousDate), /前の営業日（12\/29（火））の値が無い/)
  assert.deepEqual(marketCompareReasons(gap), { previousReason: '前の営業日（12/29（火））の値が無い', breadthReason: '前の営業日（12/29（火））の値が無い', lineReason: '前の営業日（12/29（火））の値が無い' })
  assert.match(renderToStaticMarkup(createElement(MarketTopCodes, { body: gap })), /右の増減は「—」：前の営業日（12\/29（火））の値が無い/)
  // 年末年始（12/31〜1/3 休場）：1/4 は 12/30 と比べる
  await snap('1001', '2027-01-04', 100, '211111')
  await px('1001', '2027-01-04', 121)
  const newYear = (await json(await request('?date=2027-01-04'))).body as MarketTodayBody
  assert.equal(newYear.previousDate, '2026-12-30')
  assert.equal(newYear.missingPreviousDate, null)
  assert.deepEqual(newYear.breadth, { advances: 1, declines: 0, unchanged: 0, unobserved: 0 })
  assert.equal((await getMarketTodayCached({ date: '2026-11-01' }, 1_000_000)).status, 'no_data')
  // 指数（TOPIX・グロース250）：株の日までのいちばん新しい 21 点。株の日より後の点は読まない
  await execRun(`CREATE TABLE IF NOT EXISTS indices_daily (code TEXT NOT NULL, date TEXT NOT NULL, open REAL, high REAL, low REAL, close REAL, PRIMARY KEY (code, date))`)
  for (let day = 1; day <= 25; day += 1) {
    await execRun(`INSERT INTO indices_daily (code, date, close) VALUES ('0000', ?, ?)`, [`2026-12-${String(day).padStart(2, '0')}`, 2000 + day])
  }
  await execRun(`INSERT INTO indices_daily (code, date, close) VALUES ('0000', '2026-12-30', 9999)`)
  const tiles = await loadJpIndexTiles('2026-12-29')
  assert.deepEqual(tiles.map((item) => item.label), ['TOPIX', 'グロース250'])
  assert.equal(tiles[0].series.length, 21)
  assert.deepEqual(tiles[0].last, { date: '2026-12-25', close: 2025 })
  assert.equal(tiles[0].series[0].date, '2026-12-05')
  assert.equal(tiles[1].last, null)
  // 前日比は前の営業日（12/25 金 → 12/24 木）とだけ比べる
  assert.equal(tiles[0].changePercent, (2025 / 2024 - 1) * 100)
  assert.equal(tiles[0].missingPreviousDate, null)
  // 12/30 の前の営業日 12/29 が欠けた：12/25 と比べず「—」
  const gapTiles = await loadJpIndexTiles('2026-12-31')
  assert.deepEqual(gapTiles[0].last, { date: '2026-12-30', close: 9999 })
  assert.equal(gapTiles[0].changePercent, null)
  assert.equal(gapTiles[0].missingPreviousDate, '2026-12-29')
  // 米国株（M4）：株だけ（ETF を除く）、終値は補正後、日は 6 ステージの最新の日、前の日・5 営業日前は休場を除いた暦（us-data-freshness）
  // 表は試験用の一時的な DB にもう作られている（lib/db/migrate.ts の market_universe・market_ohlcv_daily・market_daily_snapshots）
  assert.deepEqual(await getUsMarketToday({ date: null }), { status: 'no_data', market: 'US', requestedDate: null })
  await execRun(`INSERT INTO market_universe (market, ticker, name, asset_type, source) VALUES ('US', 'AAPL', 'Apple', 'Stock', 'test'), ('US', 'MSFT', 'Microsoft', NULL, 'test'), ('US', 'SPY', 'SPDR', 'ETF', 'test')`)
  const usDays = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-28', '2026-12-29'] // 12/25 は休場
  for (const [index, day] of usDays.entries()) {
    for (const ticker of ['AAPL', 'MSFT', 'SPY']) {
      // AAPL は補正前の終値が高いが、補正後（adj_close）で比べる。MSFT は最後の日に下がる
      const adj = ticker === 'MSFT' && index === usDays.length - 1 ? 90 : 100 + index
      await execRun(`INSERT INTO market_ohlcv_daily (market, ticker, date, open, high, low, close, volume, adj_high, adj_low, adj_close, source) VALUES ('US', ?, ?, 1, ?, ?, ?, 1, ?, ?, ?, 'test')`,
        [ticker, day, adj * 4, adj * 4, adj * 4, adj, adj, adj])
    }
  }
  const usSnap = (ticker: string, day: string, maValue: number, code: string) => execRun(
    `INSERT INTO market_daily_snapshots (market, ticker, date, ma_5, ma_25, ma_75, ma_150, ma_300, daily_a_stage, daily_b_stage, weekly_a_stage, weekly_b_stage, monthly_a_stage, monthly_b_stage)
     VALUES ('US', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [ticker, day, maValue, maValue, maValue, maValue, maValue, ...code.split('').map(Number)])
  for (const ticker of ['AAPL', 'MSFT', 'SPY']) {
    await usSnap(ticker, '2026-12-21', 200, '444444')
    await usSnap(ticker, '2026-12-28', 100, '211111')
    await usSnap(ticker, '2026-12-29', 100, '111111')
  }
  const us = await getUsMarketToday({ date: '2026-12-31' })
  assert.equal(us.status, 'ok')
  const usBody = us as MarketTodayBody
  assert.equal(usBody.market, 'US')
  assert.equal(usBody.date, '2026-12-29')
  assert.equal(usBody.previousDate, '2026-12-28')
  assert.equal(usBody.weekDate, '2026-12-21') // 暦で 5 営業日前（12/25 の休場をまたぐ）
  assert.equal(usBody.universe, 2) // SPY（ETF）は除く
  assert.equal(usBody.excluded, 1)
  assert.deepEqual(usBody.breadth, { advances: 1, declines: 1, unchanged: 0, unobserved: 0 })
  // 補正後の終値 105 と 90 を線 100 と比べる（補正前の 424・360 なら両方が上になる）
  assert.deepEqual(usBody.aboveMa.ma_25.today, { above: 1, counted: 2, share: 0.5 })
  assert.deepEqual(usBody.stageAxes[0].today, [2, 0, 0, 0, 0, 0])
  assert.deepEqual(usBody.stageAxes[0].week, [0, 0, 0, 2, 0, 0])
  assert.deepEqual(usBody.stageChanges, { improved: 2, worsened: 0, mixed: 0, unchanged: 0, uncounted: 0 })
  const usTiles = await loadUsIndexTiles('2026-12-29')
  assert.deepEqual(usTiles[0].last, { date: '2026-12-29', close: 105 })
  assert.equal(usTiles[0].series.length, 6)
  assert.equal(usTiles[0].changePercent?.toFixed(6), (105 / 104 * 100 - 100).toFixed(6))
  // 前の営業日（12/30）の SPY が丸ごと欠けた 12/31：12/29 と比べず「—」と理由（オーナー 1/1）
  for (const ticker of ['AAPL', 'MSFT', 'SPY']) {
    await execRun(`INSERT INTO market_ohlcv_daily (market, ticker, date, open, high, low, close, volume, adj_high, adj_low, adj_close, source) VALUES ('US', ?, '2026-12-31', 1, 120, 120, 120, 1, 120, 120, 120, 'test')`, [ticker])
    await usSnap(ticker, '2026-12-31', 100, '111111')
  }
  // 米国のクリスマス（12/25 休場）をまたぐ：12/28 の前の営業日は 12/24
  const usChristmas = (await getUsMarketToday({ date: '2026-12-28' })) as MarketTodayBody
  assert.equal(usChristmas.date, '2026-12-28')
  assert.equal(usChristmas.previousDate, '2026-12-24')
  assert.equal(usChristmas.missingPreviousDate, null)
  assert.equal(usChristmas.previousSnapshotDate, null) // 12/24 は終値だけあり 6 ステージの行が無い
  assert.equal(marketCompareReasons(usChristmas).lineReason, '前の営業日（12/24（木））の 6 ステージ・線の値が無い')
  assert.deepEqual(usChristmas.breadth, { advances: 2, declines: 0, unchanged: 0, unobserved: 0 })
  const usGap = (await getUsMarketToday({ date: '2026-12-31' })) as MarketTodayBody
  assert.equal(usGap.date, '2026-12-31')
  assert.equal(usGap.previousDate, null)
  assert.equal(usGap.missingPreviousDate, '2026-12-30')
  assert.equal(usGap.stageChanges, null)
  assert.equal(usGap.weekDate, null) // 暦で 5 営業日前は 12/23。その日の 6 ステージの行が無いので前週は無い
  const usGapTiles = await loadUsIndexTiles('2026-12-31')
  assert.equal(usGapTiles[0].changePercent, null)
  assert.equal(usGapTiles[0].missingPreviousDate, '2026-12-30')
  assert.equal(usTiles[1].last, null) // QQQ の行は無い
  assert.deepEqual(usBody.sectors, []) // 米国株は業種の分け方を決めてから
  // 米国株の売買代金は補正後の終値×出来高（出来高 1）
  assert.ok(usBody.moverPool.some((item) => item.ticker === 'AAPL' && item.turnover === 105))
  // 売買代金の平均の最初の日：20 営業日目、足りなければいちばん古い日
  assert.equal(turnoverWindowStart(Array.from({ length: 22 }, (_, index) => `d${String(index).padStart(2, '0')}`)), 'd19')
  assert.equal(turnoverWindowStart(['b', 'a']), 'a')
  assert.equal(turnoverWindowStart([]), null)
  console.log('test-market-today: ok')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
