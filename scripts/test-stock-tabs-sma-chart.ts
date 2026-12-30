// SMA Dynamics と 2年足のタブ。S4a では今の部品を移した先で、前からの確かめ（scripts/test-stock-decision-summary.ts から移した分）だけ。
// S4b が要点の段・たたむ行の確かめをここに足す。DB は開かない
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
const smaTab = read('components/stock/tabs/SmaTab.tsx')
const chartTab = read('components/stock/tabs/ChartTab.tsx')
const chartParts = read('components/stock/tabs/chart/ChartParts.tsx')
const maStateRows = read('components/stock/tabs/sma/MaStateRows.tsx')
const physicalSource = read('components/stock/tabs/sma/PhysicalMomentumSection.tsx')
const performanceSource = read('components/stock/PerformanceCard.tsx')

function inOrder(source: string, markers: string[], label: string) {
  let previous = -1
  for (const marker of markers) {
    const index = source.indexOf(marker)
    assert.ok(index > previous, `${label}: ${marker}`)
    previous = index
  }
}
const slice = (source: string, from: string, to: string) => {
  const start = source.indexOf(from)
  const end = source.indexOf(to, start + from.length)
  assert.ok(start >= 0 && end > start, `${from} → ${to}`)
  return source.slice(start, end)
}

// SMA Dynamics：MA の状態（今の概要の上の 2 行）→ 物理ステータス → Physical Momentum → SMA Dynamics Lab
inOrder(smaTab, ['<TabHeading tab="sma" />', '<MaStateRows', '<PhysicsAnalysisPanel', '<PhysicalMomentumSection load={ctx.load} />', '<SmaDynamicsSection'], 'SMA tab order')
assert.match(smaTab, /const physicsAnalysis = \(similarsRead\.data\?\.physicsAnalysis \?\? null\) as PhysicsAnalysis \| null/, '物理ステータスは ML の部品と同じ /api/ml/current-similars の値')
assert.match(smaTab, /\{physicsAnalysis && <PhysicsAnalysisPanel analysis=\{physicsAnalysis\} \/>\}/)

// 2年足：チャート（現在の技術構造つき）→ ステージの変遷（B2）→ 月足 MA → 52週・市場データ・騰落 → 指標の見方
inOrder(chartTab, ['<TabHeading tab="chart" />', '<TechnicalChartSnapshot', '<CandlestickChart', '<StageTimeline\n', '<Ma25mMonitorSummary', '<ChartMarketRows', '<PerformanceCard', '<TechnicalSnapshotGuide'], 'chart tab order')
assert.equal((chartTab.match(/<StageTimeline\n/g) ?? []).length, 1, '2年足は StageTimeline を 1 回')
assert.equal((chartTab.match(/<CandlestickChart/g) ?? []).length, 1)
assert.doesNotMatch(chartTab, /<PhysicalMomentumSection|<SmaDynamicsSection/, 'Physical Momentum と Lab は SMA Dynamics のタブ')
assert.match(chartTab, /onSnapshotChange=\{handleStageSnapshot\}/)
assert.match(chartTab, /const momentumSnapshot = momentumSnapshotFromRead\(useStockTabRead\(ctx\.load, 'physical'\)\)/, '運動量は SMA Dynamics と同じ 1 回の読みから')
assert.match(chartTab, /<TechnicalChartSnapshot\s+market="JP"/)
assert.match(chartTab, /Price &amp; moving averages/)
assert.match(chartTab, /toolbarVariant="segmented"/)
assert.match(chartTab, /summaryVariant="strip"/)
assert.match(chartTab, /useChartHeight/)
assert.doesNotMatch(chartTab, /<PhysicalMaFieldMap|<PhysicalActionPoints/)
assert.match(chartTab, /<TabPart><PerformanceCard ticker=\{ticker\} analysisDate=\{analysisDate\} \/><\/TabPart>/, '騰落率は 2年足（携帯は既定で全部出す）')
assert.match(performanceSource, /mobileExpanded = true,/)
assert.match(performanceSource, /mobilePrimary = index === 0 \|\| index === 2/)

// MA の状態の 2 行は自分で API を読まない（物理は共通の読み、6ステージは最初の画面の 1 回）
assert.match(maStateRows, /data-overview-current-state/)
assert.match(maStateRows, /<SheetRow label="現在の状態"/)
assert.match(maStateRows, /<SheetRow label="MA" note="短期 → 長期">/)
assert.match(maStateRows, /const combinedLoading = stageLoading \|\| physicalLoading/)
assert.doesNotMatch(maStateRows, /fetch\(/)

// 52週の位置・市場データ（30日平均出来高・MACD）。時価総額・出来高・6ステージは最初の画面だけ（同じ中身を 2 回出さない）
const marketRows = slice(chartParts, 'function ChartMarketRows', 'export {')
assert.match(marketRows, /<SheetRow label="52週の位置" note="高値・安値レンジ">/)
assert.match(marketRows, /<SheetRow label="市場データ">/)
assert.match(marketRows, /'30日平均出来高'/)
assert.match(marketRows, /label: 'MACD \(12・26・9\)'/)
assert.doesNotMatch(marketRows, /時価総額|label: '出来高'|6ステージ/)

// Physical Momentum：共通の読みを使い、観察プランは ML予測のタブへ（S4 計画 2-2）
const physicalMomentumSection = slice(physicalSource, 'function PhysicalMomentumSection', 'function PhysicalStateSummary')
assert.doesNotMatch(physicalSource, /fetch\(/, 'Physical Momentum は自分で読まない')
assert.equal((physicalMomentumSection.match(/load\('physical'\)/g) ?? []).length, 1)
assert.doesNotMatch(physicalSource, /stock-physical-plan|PhysicalTradePlanCards|mobileDetailsOpen/, '観察プランは ML予測のタブ')
inOrder(physicalMomentumSection, ['<PhysicalStateSummary', '<PhysicalTimeframeConclusionPanel', '<PhysicalMomentumSparkline'], 'physical momentum order')
assert.doesNotMatch(physicalMomentumSection, /<PhysicalActionPoints|<PhysicalMaFieldMap/, 'Duplicate boundary and MA blocks were merged into the Technical blocks')
assert.doesNotMatch(physicalSource, /function PhysicalActionPoints|function PhysicalMaFieldMap/)
assert.doesNotMatch(physicalMomentumSection, /Physical Momentum<\/div>|section-header/, 'Physical Momentum uses the shared section header, not the global gray header bar')
const physicalStateSummary = slice(physicalSource, 'function PhysicalStateSummary', 'function PhysicalTimeframeConclusionPanel')
assert.match(physicalStateSummary, /運動状態\(日足・20営業日\)/)
assert.doesNotMatch(physicalStateSummary, /現在の状態|主要指標|MA角度幅/, 'The Physical conclusion must not compete with the Current State hero')
assert.match(physicalStateSummary, /直近の向き/)
assert.match(physicalStateSummary, /20日変化/)
assert.doesNotMatch(physicalStateSummary, /borderLeft/, 'Only the Current State hero carries the colored left rule')
assert.doesNotMatch(physicalStateSummary, /20日騰落率/, 'The 20-day return lives in the Physical breakdown, not in the state row')
const physicalSparkline = slice(physicalSource, 'function PhysicalMomentumSparkline', 'function PhysicalTrendChip')
assert.doesNotMatch(physicalSparkline, /label="最新"|label="20日変化"/, 'Latest PMS and the 20-day change are shown once (chart end label / state row)')
const physicalTimeframePanel = slice(physicalSource, 'function PhysicalTimeframeConclusionPanel', 'function PhysicalBreakdown')
assert.doesNotMatch(physicalTimeframePanel, /grid-cols-\[3\.5rem/, 'The timeframe label column must be wide enough that 短期 / 日足 never breaks mid-word')
assert.match(physicalTimeframePanel, /sm:contents/, 'Timeframe scores stack with full-width bars on phones and become table columns from sm')
assert.doesNotMatch(physicalMomentumSection, /text-\[(?:8|9|10)px\]/)

console.log('stock tabs SMA / 2年足 tests passed')
