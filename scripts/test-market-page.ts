// マーケットの画面（/market、計画 05 の M1）の試験。偽の値で欄を renderToStaticMarkup で描く（DB は開かない）。
// 偽物の出どころ: 数と日付は架空。6 本の線の形は lib/market-hero.ts の MarketHeroStageAxis、
// 米国株の形は lib/server/us-daily-close-report.ts の UsDailyCloseReport の型のとおりに作った。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { getPreviousJpTradingDate } from '@/lib/server/jp-market-calendar'
import { MarketPending } from '@/components/market/MarketSection'
import { MarketHero, MarketPendingLine, type MarketHeroData } from '@/components/market/MarketHero'
import { MarketStageBand } from '@/components/market/MarketStageAxes'
import { MarketUsBreadth, MarketUsIndices, MarketUsMovers, MarketUsStageBand } from '@/components/market/MarketUsBlocks'
import {
  countStagesByAxis, JP_MARKET_PENDING, MARKET_HERO_AXES, marketHeroAxisRows, marketIndexTile, sparklinePath, type MarketHeroStageAxis,
} from '@/lib/market-hero'
import { formatPoint, formatShare, MARKET_PENDING, marketHref, parseMarketArea, stageShares } from '@/lib/market-page'
import type { StageDistributionCounts } from '@/lib/server/stage-distribution'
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

// 「今日の市場」の箱（M3）：6 本の線ごとの数、差と前週比。前週の値が無い線は前週比が「—」
// 線ごとに数える。決まらない線（null・7・小数）はその線だけ数えない
assert.deepEqual(countStagesByAxis([[1, 1, 1, 1, 1, 1], [4, 1, 2, 3, 4, 5], [null, null, null, null, null, null], [1, 7, 1.5, 1, 1, null]]).map((row) => row.slice(0, 4)),
  [[2, 0, 0, 1], [2, 0, 0, 0], [1, 1, 0, 0], [2, 0, 1, 0], [2, 0, 0, 1], [1, 0, 0, 0]])
const heroAxes: MarketHeroStageAxis[] = MARKET_HERO_AXES.map((axis, index) => ({
  axis, today: [300, 100, 100, 200, 200, 100], week: index === 5 ? null : [250, 100, 100, 250, 200, 100],
}))
const rows = marketHeroAxisRows(heroAxes)
assert.equal(rows.length, 6)
assert.equal(rows[0].label, '日足A')
assert.ok(Math.abs((rows[0].spread ?? 0) - 0.1) < 1e-9)
assert.ok(Math.abs((rows[0].spreadWeekChange ?? 0) - 0.1) < 1e-9) // 前の週は 0.25 − 0.25 = 0
assert.equal(rows[5].spreadWeekChange, null)

// 指数：点は日付の順に並べ、終値の無い点は外す。前日比は前の点と比べる。小さい線は 2 点から
const tile = marketIndexTile('0000', 'TOPIX', [{ date: '2026-12-29', close: 2750 }, { date: '2026-12-26', close: 2500 }, { date: '2026-12-25', close: null }])
assert.deepEqual(tile.last, { date: '2026-12-29', close: 2750 })
assert.ok(Math.abs((tile.changePercent ?? 0) - 10) < 1e-9)
assert.equal(marketIndexTile('0070', 'グロース250', []).last, null)
assert.equal(sparklinePath([1], 96, 26), null)
assert.equal(sparklinePath([1, 3, 2], 100, 20), 'M0.0,20.0 L50.0,0.0 L100.0,10.0')

const heroData: MarketHeroData = {
  date: '2026-12-29',
  indices: [tile, marketIndexTile('0070', 'グロース250', [{ date: '2026-12-26', close: 700 }])],
  breadth: { advances: 600, declines: 300, unchanged: 100 },
  highsLows: { newHighs: 48, newLows: 12 },
  stageAxes: heroAxes,
  weekDate: '2026-12-22',
  aboveMa: [{ label: '5 日線', today: 0.64, previousDay: 0.6, base: 0.51 }, { label: '25 日線', today: 0.58, previousDay: 0.59, base: 0.49 }],
  baseDate: '2026-11-27',
  universeNote: '数えた 1,000 銘柄',
}
const heroHtml = html(createElement(MarketHero, { data: heroData }))
// 比べられない所は「—」と理由（オーナー 1/1、Codex 前の営業日の直しの確かめ）
{
  const reason = '前の営業日（12/29（火））の値が無い'
  const noCompare = html(createElement(MarketHero, { data: { ...heroData, breadth: null, previousReason: reason, breadthReason: reason, weekDate: null, baseDate: null } }))
  assert.match(noCompare, /— 前の営業日（12\/29（火））の値が無い/)
  assert.match(noCompare, /右の前の日からの差は「—」：前の営業日（12\/29（火））の値が無い/)
  assert.match(noCompare, /縦の印は無い：21 営業日前の値が無い/)
  assert.match(noCompare, /前週の増減は「—」：5 営業日前の値が無い/)
  assert.match(noCompare, /前週の値は「—」：5 営業日前の値が無い/)
}
// 暦を渡すと、前の営業日の点とだけ比べる（12/29 火の前は 12/28 月。12/26 の点とは比べない）
const gapTile = marketIndexTile('0000', 'TOPIX', [{ date: '2026-12-29', close: 2750 }, { date: '2026-12-26', close: 2500 }], getPreviousJpTradingDate)
assert.equal(gapTile.changePercent, null)
assert.equal(gapTile.missingPreviousDate, '2026-12-28')
assert.match(html(createElement(MarketHero, { data: { ...heroData, indices: [gapTile] } })), /前日比は「—」：前の営業日（12\/28（月））の値が無い/)
assert.equal(marketIndexTile('0000', 'TOPIX', [{ date: '2026-12-28', close: 2750 }, { date: '2026-12-25', close: 2500 }], getPreviousJpTradingDate).changePercent?.toFixed(6), '10.000000')
assert.equal((heroHtml.match(/data-market-index=/g) ?? []).length, 2)
assert.match(heroHtml, /\+10\.00%/)
assert.match(heroHtml, /12\/26（土） の値/) // 株の日と違う指数は指数の日を書く
assert.match(heroHtml, /<path d="M/)
assert.match(heroHtml, /data-market-fact="advances"[\s\S]*?60\.0%/)
assert.match(heroHtml, /data-market-fact="ma25"[\s\S]*?58\.0%[\s\S]*?−1\.0pt/)
assert.match(heroHtml, /48 \/ 12/)
assert.equal((heroHtml.match(/data-market-axis=/g) ?? []).length, 6)
assert.match(heroHtml, /日足Aの内訳/)
// 帯はチップの地の色（決まりの変数）で塗る。狭い所（15% 未満）は帯に書かず、下の表に割合を出す
assert.match(heroHtml, /var\(--color-stage-1-bg\)/)
assert.doesNotMatch(heroHtml, /#C24A42|#C62828/i)
assert.doesNotMatch(heroHtml, /2　10%/)
assert.match(heroHtml, /1　30%/)
assert.match(heroHtml, /data-market-hero="stage-table"[\s\S]*?上昇変化期①[\s\S]*?10\.0%/)
// 6 ステージの前週からの増減は赤青にしない（オーナー 1/1）
const stageTable = heroHtml.slice(heroHtml.indexOf('data-market-hero="stage-table"'), heroHtml.indexOf('data-market-hero="axis-spread"'))
assert.match(stageTable, /−5\.0pt/)
assert.doesNotMatch(stageTable, /price-up|price-down/)
// 「強い・弱い」の言葉は出さない
assert.doesNotMatch(heroHtml, /強い|弱い/)
// 比べる値が無い時は「—」
const heroEmpty = html(createElement(MarketHero, { data: { ...heroData, indices: [], breadth: null, highsLows: null, stageAxes: null, aboveMa: null } }))
assert.match(heroEmpty, /前の日の値が無い/)
assert.match(heroEmpty, /ステージが決まった銘柄が無い/)
assert.doesNotMatch(heroEmpty, /data-market-index=/)
// 帯の全部が 0 なら描かない
assert.equal(html(createElement(MarketStageBand, { stages: [0, 0, 0, 0, 0, 0], label: '日足A' })), '')

// 準備中は 1 行にまとめる。日経平均だけが指数の準備中（TOPIX・グロース250 は出す。オーナー 1/1）
const pendingLine = html(createElement(MarketPendingLine, { items: JP_MARKET_PENDING }))
assert.match(pendingLine, /準備中 3 件/)
assert.match(pendingLine, /<details/)
assert.doesNotMatch(pendingLine, /TOPIX|グロース/)
assert.equal(html(createElement(MarketPendingLine, { items: [] })), '')
for (const item of JP_MARKET_PENDING) assert.doesNotMatch(item.reason, /PR|承認|API/)

// 「—」と理由の 1 行。画面の字に開発の言葉（PR・承認）を出さない
const pendingHtml = html(createElement(MarketPending, { label: '指数', reason: MARKET_PENDING.usBreadth }))
assert.match(pendingHtml, /指数/)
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

// /market はスクリーナー（作り直しのある API）を呼ばない（オーナー 1/1）
for (const file of ['app/market/page.tsx', 'components/market/MarketSection.tsx', 'components/market/MarketStageAxes.tsx', 'components/market/MarketUsBlocks.tsx', 'components/market/MarketJpToday.tsx', 'components/market/MarketHero.tsx', 'lib/market-hero.ts', 'lib/server/market-indices.ts', 'lib/market-today.ts', 'lib/server/market-today.ts', 'app/api/market/today/route.ts']) {
  assert.doesNotMatch(readFileSync(file, 'utf8'), /api\/screener/, file)
}
console.log('test-market-page: ok')
