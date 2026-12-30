import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { StageCode, StagePairs, normalizeStageValues, stageCodeLabel } from '@/components/ui/StageCode'

// 値をそろえる
assert.deepEqual(normalizeStageValues('123456'), [1, 2, 3, 4, 5, 6])
assert.deepEqual(normalizeStageValues('12x4'), [1, 2, null, 4, null, null])
assert.deepEqual(normalizeStageValues('1234567'), [1, 2, 3, 4, 5, 6])
assert.deepEqual(normalizeStageValues([0, 7, null, undefined, 3, 2.5]), [null, null, null, null, 3, null])
assert.deepEqual(normalizeStageValues(null), [null, null, null, null, null, null])
assert.equal(stageCodeLabel([1, 2, null, 4, 5, 6]), '6ステージ 日A1 日B2 週A不明 週B4 月A5 月B6')

const render = (props: Parameters<typeof StageCode>[0]) => renderToStaticMarkup(createElement(StageCode, props))

// 全部ないときは「—」だけ
const empty = render({ stages: null })
assert.match(empty, /aria-label="6ステージ 未計算"/)
assert.match(empty, />—</)
assert.equal(render({ stages: '------' }), empty)

// row: 6 つの四角と読み上げの文
const row = render({ stages: '123456' })
assert.match(row, /role="img" aria-label="6ステージ 日A1 日B2 週A3 週B4 月A5 月B6"/)
assert.equal(row.match(/var\(--color-stage-\d-bg\)/g)?.length, 6)
assert.match(row, /title="日足A 1 安定上昇期"/)
assert.doesNotMatch(row, /grid-cols-6/)

// どの並べ方も「日A 日B｜週A 週B｜月A 月B」: 区切りは 2 本で、日足B の後と週足B の後にだけ入る
const separators = (html: string) => html.match(/data-stage-separator/g)?.length ?? 0
const pairOrder = /日足A[^]*日足B[^]*data-stage-separator[^]*週足A[^]*週足B[^]*data-stage-separator[^]*月足A[^]*月足B/
for (const props of [{}, { size: 'sm' }, { summary: true }, { layout: 'grouped' }, { layout: 'stacked' }, { fill: true }] as const) {
  const html = render({ stages: '123456', ...props })
  assert.equal(separators(html), 2, JSON.stringify(props))
  assert.match(html, pairOrder, JSON.stringify(props))
}

// 1 つだけ欠けたときは、その四角を「−」で出す
const partial = render({ stages: [1, null, 3, 4, 5, 6] })
assert.match(partial, /title="日足B 不明"/)
assert.equal(partial.match(/var\(--color-stage-\d-bg\)/g)?.length, 5)

// grouped / stacked は日・週・月の見出しを持つ
for (const layout of ['grouped', 'stacked'] as const) {
  const html = render({ stages: '123456', layout })
  for (const caption of ['日', '週', '月']) assert.match(html, new RegExp(`aria-hidden="true" class="[^"]*">${caption}<`))
}

// summary と fill
assert.match(render({ stages: [1, 2, 3, 4, null, 6], summary: true }), /日 1\/2.*週 3\/4.*月 -\/6/)
const filled = render({ stages: '123456', fill: true })
assert.equal(filled.match(/grid w-full grid-cols-2/g)?.length, 3)
assert.equal(filled.match(/w-full/g)?.length, 11) // 外側 2 + 2 つずつの枠 3 + 四角 6

// md の大きさと、見出しの字に足す class（ホームの売買シグナルは広い画面で字を隠す）
assert.match(render({ stages: '123456', size: 'md' }), /h-6 min-w-\[26px\]/)
const hiddenCaptions = render({ stages: '123456', layout: 'grouped', captionClassName: 'md:sr-only' })
assert.equal(hiddenCaptions.match(/md:sr-only/g)?.length, 3)

// 表の見出しも StagePairs で同じ形にする（四角と位置がそろう）
const header = renderToStaticMarkup(createElement(StagePairs, { fill: true, cells: ['日A', '日B', '週A', '週B', '月A', '月B'] }))
assert.equal(separators(header), 2)
assert.equal(header.match(/grid w-full grid-cols-2/g)?.length, 3)
assert.match(header, /日A日B<\/span><\/span><span aria-hidden="true" data-stage-separator/)

// ③銘柄を探すの画面は、共通の部品を使い、自前の 6 ステージ表示を持たない
const screens = [
  'components/screener/JpScreenerClient.tsx',
  'components/screener/IntegratedScreener.tsx',
  'components/us/UsScreenerClient.tsx',
  'components/commodities/CommodityScreener.tsx',
  'app/explore/ranking/PeriodExplorerClient.tsx',
  'components/explore/ma/JpMonthlyMaMonitor.tsx',
  'components/explore/ma/UsMonthlyMaMonitor.tsx',
  'components/explore/trigger/TriggerDiscoveryClient.tsx',
  'components/us/trigger-discovery/UsTriggerResultsTable.tsx',
  'components/us/trigger-discovery/UsTriggerResultCards.tsx',
  // PR 2: ③の外の画面
  'app/ai/ma-lens/page.tsx',
  'components/ml/PhysicsMlCandidatesPanel.tsx',
  'app/market-momentum/page.tsx',
  'app/sector-etfs/[ticker]/page.tsx',
  'app/sector-etfs/page.tsx',
  'app/us/sector-etfs/[ticker]/page.tsx',
  'app/us/sector-etfs/page.tsx',
  'app/sectors/page.tsx',
  'components/sectors/MlSectorRankingBoard.tsx',
  'components/sectors/SectorStructureBoard.tsx',
  'app/us/page.tsx',
  'app/themes/[themeId]/page.tsx',
  'components/dashboard/KabutanMaterialNews.tsx',
  'components/dashboard/DashboardEarningsAlerts.tsx',
  'components/dashboard/PhysicalMomentumMarket.tsx',
  'components/dashboard/DashboardTradeSignalTableClient.tsx',
  'components/reports/DailyCloseReportView.tsx',
  'components/stock/SimilarityComparisonDetail.tsx',
  'components/us/UsMarketMomentumParts.tsx',
  'components/us/backtest/UsBacktestDetail.tsx',
  'components/us/backtest/UsBacktestResults.tsx',
  'app/backtest/page.tsx',
  'app/commodities/[market]/[ticker]/page.tsx',
  'app/commodities/page.tsx',
  'app/trade/workbench/page.tsx',
  'app/us/trade/workbench/page.tsx',
  'app/us/daily-close/page.tsx',
  'components/earnings/EarningsCalendarPanel.tsx',
  'components/hex/HexSectorSelector.tsx',
]
for (const file of screens) {
  const source = readFileSync(file, 'utf8')
  assert.match(source, /import \{ StageCode(, StagePairs)? \} from '@\/components\/ui\/StageCode'/, file)
  assert.match(source, /<StageCode /, file)
  assert.doesNotMatch(source, /function (StageCode|StageCell|StageCells|GroupedStageCode|stageTone|StageChip|StageSix|StageCodeTags|StageRow|stageDigitClass)\b/, file)
  assert.doesNotMatch(source, /StageDots/, file)
}
assert.doesNotMatch(readFileSync('components/us/trigger-discovery/UsTriggerControls.tsx', 'utf8'), /StageCells/)
assert.equal(existsSync('components/ui/StageDots.tsx'), false, 'StageDots は StageCode に置き換えて消した')
assert.doesNotMatch(readFileSync('components/us/backtest/UsBacktestParts.tsx', 'utf8'), /StageRow/)
for (const file of ['components/explore/trigger/TriggerDiscoveryClient.tsx', 'components/us/trigger-discovery/UsTriggerResultsTable.tsx', 'components/us/backtest/UsBacktestResults.tsx']) {
  const source = readFileSync(file, 'utf8')
  assert.match(source, /<StagePairs/, file)
  assert.doesNotMatch(source, /grid grid-cols-6 gap-1|flex gap-0\.5 text-\[9px\]/, file)
}

// previous：前の 6 桁と違う桁にだけ黒い枠（ウォッチリスト WL2）。どちらかが不明の桁・previous が無い時は付けない
const OUTLINE = /outline-2/g
assert.equal(render({ stages: '133334', previous: '333333' }).match(OUTLINE)?.length, 2)
assert.equal(render({ stages: '133333', previous: null }).match(OUTLINE), null)
assert.equal(render({ stages: '133333' }).match(OUTLINE), null)
assert.equal(render({ stages: '1-3333', previous: '3x3333' }).match(OUTLINE)?.length, 1, '不明の桁は比べない')
assert.match(render({ stages: '133333', previous: '333333', fill: true }), /w-full outline/, 'fill と一緒に使える')

console.log('stage-code tests passed')
