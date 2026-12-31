// マーケットの画面（/market、計画 05 の M1）の試験。偽の値で欄を renderToStaticMarkup で描く（DB は開かない）。
// 偽物の出どころ: 数と日付は架空。6 本の線の形は lib/server/stage-distribution.ts の StageDistributionSnapshot、
// 米国株の形は lib/server/us-daily-close-report.ts の UsDailyCloseReport の型のとおりに作った。
import assert from 'node:assert/strict'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MarketPending } from '@/components/market/MarketSection'
import { MarketStageAxes, MarketStageBand } from '@/components/market/MarketStageAxes'
import { MarketUsBreadth, MarketUsIndices, MarketUsMovers, MarketUsStageBand } from '@/components/market/MarketUsBlocks'
import { marketJpMoverDateText, marketJpMoverUrl, pickRows } from '@/components/market/MarketJpMovers'
import {
  formatPoint, formatShare, MARKET_PENDING, marketAxisRows, marketHref, parseMarketArea, stageDistributionUnavailableText, stageShares,
} from '@/lib/market-page'
import type { StageDistributionCounts, StageDistributionSnapshot } from '@/lib/server/stage-distribution'
import type { UsDailyCloseReport, UsDailyCloseTickerRow } from '@/lib/server/us-daily-close-report'

const html = (element: ReactElement) => renderToStaticMarkup(element)

// URL と市場
assert.equal(marketHref('JP'), '/market')
assert.equal(marketHref('US'), '/market?area=us')
assert.deepEqual([undefined, 'us', ['us', 'jp'], 'US', 'jp'].map(parseMarketArea), ['JP', 'US', 'US', 'JP', 'JP'])

// 書き方: 割合は小数 1 桁、差は pt、符号は `−`、0 は符号なし、無いときは「—」
assert.deepEqual([0.1234, 0, null, Number.NaN].map(formatShare), ['12.3%', '0.0%', '—', '—'])
assert.deepEqual([0.0123, -0.0045, 0, -0.0004, null].map(formatPoint), ['+1.2pt', '−0.4pt', '0.0pt', '0.0pt', '—'])

// 割合の分母はステージが決まった銘柄（unknown・excluded は入れない）。決まった銘柄が 0 なら null
const counts = (date: string, stages: StageDistributionCounts['stages'], unknown = 50, excluded = 120): StageDistributionCounts =>
  ({ date, total: stages.reduce((sum, value) => sum + value, 0) + unknown, stages, unknown, excluded })
assert.deepEqual(stageShares(counts('2026-12-29', [300, 100, 100, 200, 200, 100])), { decided: 1000, up: 0.3, down: 0.2 })
assert.equal(stageShares(counts('2026-12-29', [0, 0, 0, 0, 0, 0])), null)
assert.equal(stageShares(null), null)

// 6 本の線：差と、差の前週比。前の週の値が無い線は前週比が「—」
const axes = (['DA', 'DB', 'WA', 'WB', 'MA', 'MB'] as const).map((axis, index) => ({
  axis,
  current: counts('2026-12-29', [300, 100, 100, 200, 200, 100]),
  previousDay: counts('2026-12-26', [290, 100, 110, 200, 200, 100]),
  previousWeek: index === 5 ? null : counts('2026-12-26', [250, 100, 100, 250, 200, 100]),
}))
const snapshot: Extract<StageDistributionSnapshot, { status: 'ok' }> = {
  status: 'ok', market: 'JP', date: '2026-12-29', previousDayDate: '2026-12-26', previousWeekDate: '2026-12-26', axes,
}
const rows = marketAxisRows(snapshot)
assert.equal(rows.length, 6)
assert.equal(rows[0].label, '日足A')
assert.ok(Math.abs((rows[0].spread ?? 0) - 0.1) < 1e-9)
assert.ok(Math.abs((rows[0].spreadWeekChange ?? 0) - 0.1) < 1e-9) // 前の週は 0.25 − 0.25 = 0
assert.equal(rows[5].spreadWeekChange, null)

const axesHtml = html(createElement(MarketStageAxes, { snapshot }))
assert.match(axesHtml, /data-market-axis="DA"/)
assert.match(axesHtml, /30\.0%/)
assert.match(axesHtml, /\+10\.0pt/)
assert.match(axesHtml, /除いた銘柄 120/)
assert.match(axesHtml, /日足Aの内訳/)
assert.equal((axesHtml.match(/data-market-axis=/g) ?? []).length, 6)
// 帯はチップの地の色（決まりの変数）で塗る。線の色の表（STAGE_BORDER_COLORS）は使わない
assert.match(axesHtml, /var\(--color-stage-1-bg\)/)
assert.doesNotMatch(axesHtml, /#C24A42|#C62828/i)
// 帯の全部が 0 なら描かない
assert.equal(html(createElement(MarketStageBand, { stages: [0, 0, 0, 0, 0, 0], label: '日足A' })), '')

// 出せないときの理由（not_ready の 4 つ・no_data・読めなかった）。字は空でない
for (const value of [
  { status: 'not_ready', market: 'JP', reason: 'no_table' },
  { status: 'not_ready', market: 'JP', reason: 'backfill_pending' },
  { status: 'not_ready', market: 'JP', reason: 'basis_mismatch' },
  { status: 'not_ready', market: 'JP', reason: 'incomplete' },
  { status: 'no_data', market: 'JP', requestedDate: null },
  { status: 'failed' },
] as const) {
  assert.ok(stageDistributionUnavailableText(value).length > 0)
}

// 「—」と理由の 1 行。画面の字に開発の言葉（PR・承認）を出さない
const pendingHtml = html(createElement(MarketPending, { label: '日経平均', reason: MARKET_PENDING.nikkei }))
assert.match(pendingHtml, /日経平均/)
assert.match(pendingHtml, /—/)
for (const text of Object.values(MARKET_PENDING)) assert.doesNotMatch(text, /PR|承認|API/)

// 米国株：指数 3 つ、値上がり・値下がり、日足A の帯、上位 5
const tickerRow = (ticker: string, dailyReturn: number): UsDailyCloseTickerRow => ({
  ticker, name: `Company ${ticker}`, sector: null, price: 10, dailyReturn, return5D: null, return10D: null, return20D: null, volumeRatio: null,
  stages: {} as UsDailyCloseTickerRow['stages'], previousStages: {} as UsDailyCloseTickerRow['previousStages'],
})
const report = {
  status: 'ready',
  asOfDate: '2026-12-29',
  snapshotDate: '2026-12-29',
  market: { advances: 2100, declines: 1800, unchanged: 90, unobserved: 12, adjustedTurnoverUsd: 1e11, stageDistribution: [1, 2, 3, 4, 5, 6].map((stage) => ({ stage, count: stage * 100 })) },
  benchmarks: [
    { ticker: 'SPY', label: 'S&P 500', price: 612.3, changePct: 0.42 },
    { ticker: 'QQQ', label: 'NASDAQ 100', price: 530.1, changePct: -0.31 },
    { ticker: 'IWM', label: 'Russell 2000', price: null, changePct: null },
  ],
  leaders: {
    gainers: ['AAA', 'BBB', 'CCC', 'DDD', 'EEE', 'FFF'].map((ticker, index) => tickerRow(ticker, 12 - index)),
    decliners: [tickerRow('ZZZ', -9.5)],
    volumeSpikes: [],
    stageImproving: [],
  },
} as unknown as UsDailyCloseReport
const indicesHtml = html(createElement(MarketUsIndices, { report }))
assert.equal((indicesHtml.match(/data-market-index=/g) ?? []).length, 3)
assert.match(indicesHtml, /\+0\.42%/)
assert.match(indicesHtml, /−0\.31%/)
assert.match(indicesHtml, /—/) // 値が無い指数は「—」
const breadthHtml = html(createElement(MarketUsBreadth, { report }))
assert.match(breadthHtml, /2,100/)
assert.match(breadthHtml, /値が無い 12/)
assert.match(html(createElement(MarketUsStageBand, { report })), /日足Aの内訳/)
assert.doesNotMatch(html(createElement(MarketUsStageBand, { report })), /株価の日と違う/)
// 6 ステージの日が株価の日と違えば、その日を書く。全部が決まらなければ理由を出す（Codex M1 1 周目）
assert.match(html(createElement(MarketUsStageBand, { report: { ...report, snapshotDate: '2026-12-26' } })), /6 ステージは 12\/26（土）.*株価の日と違う/)
const noStage = { ...report, market: { ...report.market, stageDistribution: [1, 2, 3, 4, 5, 6].map((stage) => ({ stage, count: 0 })) } }
assert.match(html(createElement(MarketUsStageBand, { report: noStage })), /ステージが決まった銘柄が無い/)
assert.match(indicesHtml, /12\/29（火） までのいちばん新しい終値/)
const moversHtml = html(createElement(MarketUsMovers, { report }))
assert.equal((moversHtml.match(/<li/g) ?? []).length, 6) // 上位は 5 件まで、下位は 1 件
assert.doesNotMatch(moversHtml, /FFF/)
assert.match(moversHtml, /\/us\/stock\/ZZZ/)
assert.match(html(createElement(MarketUsMovers, { report: { ...report, leaders: { ...report.leaders, decliners: [] } } })), /前日比が出せる銘柄が無い/)

// 日本株の上位は、今ある /api/screener の並べ替えを読むだけ
assert.equal(marketJpMoverUrl('desc'), '/api/screener?sort=changePercent&dir=desc&limit=5')
assert.equal(marketJpMoverUrl('asc'), '/api/screener?sort=changePercent&dir=asc&limit=5')

// 上位の返事：形の違う行は外し、読める行は残す。前日比の無い行も外す
assert.deepEqual(pickRows({ date: '2026-12-29', results: [null, 3, { ticker: '7203.T', name: 'A', changePercent: 1.5 }, { ticker: 'X', name: 'B', changePercent: null }] }),
  { date: '2026-12-29', rows: [{ ticker: '7203.T', name: 'A', changePercent: 1.5 }] })
assert.deepEqual(pickRows(null), { date: null, rows: [] })
// 2 つの一覧の日が違えば両方を書く
assert.match(marketJpMoverDateText('2026-12-29', '2026-12-29'), /^2026-12-29 の終値/)
assert.match(marketJpMoverDateText('2026-12-30', '2026-12-29'), /値上がりは 2026-12-30、値下がりは 2026-12-29/)

console.log('test-market-page: ok')
