// SMA Dynamics と 2年足のタブ（S4a で移した部品に、S4b が要点の段とたたむ形を足した。⑤ の見本 02 案 A・S4 計画 5-1・5-2）。
// 部品は renderToStaticMarkup で描き、画面の並びはソースを読んで確かめる。DB は開かない
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { PhysicsAnalysisPanel } from '@/components/stock/PhysicsAnalysisPanel'
import { pctFromHistory, pctYearToDate, yearToDateInfo } from '@/components/stock/PerformanceCard'
import { TechnicalChartSnapshot } from '@/components/stock/TechnicalChartSnapshot'
import { PhysicalBreakdown, PhysicalMomentumSparkline } from '@/components/stock/tabs/sma/PhysicalMomentumSection'
import { buildMaFieldInsight, EMPTY_MOMENTUM_SNAPSHOT, type StageEntry } from '@/components/stock/technical-view'
import type { Ma25mClusterState } from '@/components/stock/Ma25mMonitorSummary'
import { ChartKeyPoints, listingOf } from '@/components/stock/tabs/chart/ChartKeyPoints'
import { SmaKeyPoints, summarizeTimeframeAlignment } from '@/components/stock/tabs/sma/SmaKeyPoints'
import { buildPhysicalRawMetricView } from '@/lib/physical-momentum-view'
import type { PhysicalMomentumApiRow, PhysicalMomentumResponse, PhysicalMomentumTimeframeView } from '@/components/stock/tabs/types'
import type { SummaryHistory } from '@/lib/stock-summary'
import type { StockQuote } from '@/types/stock'

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
const smaTab = read('components/stock/tabs/SmaTab.tsx')
const chartTab = read('components/stock/tabs/ChartTab.tsx')
const chartParts = read('components/stock/tabs/chart/ChartParts.tsx')
const maStateRows = read('components/stock/tabs/sma/MaStateRows.tsx')
const physicalSource = read('components/stock/tabs/sma/PhysicalMomentumSection.tsx')
const performanceSource = read('components/stock/PerformanceCard.tsx')
const ma25mSource = read('components/stock/Ma25mMonitorSummary.tsx')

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
const render = (element: ReactNode) => renderToStaticMarkup(element)
const text = (html: string) => html.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&')
/** 要点 1 つ（ラベル → 値 → 下の行）を文で取り出す */
function keyPoint(html: string, label: string): string {
  const match = html.match(new RegExp(`<dt[^>]*>${label.replace(/[()（）]/g, '\\$&')}</dt>((?:<dd[^>]*>.*?</dd>)+?)(?=<\\/div>)`))
  assert.ok(match, `要点 ${label}`)
  return text(match[1].replace(/<\/dd><dd[^>]*>/, ' | '))
}

// ---------------------------------------------------------------------------
// 1. SMA Dynamics：見出し → 要点 4 つ → MA の表（たたむ）・物理ステータス → Physical Momentum → Lab
inOrder(smaTab, ['<TabHeading tab="sma"', '<SmaKeyPoints', '<TabParts>', '<FoldedPart title="MA の表（傾きと終値の位置）"', '<MaStateRows', '<PhysicsAnalysisPanel', '<TabPart full><PhysicalMomentumSection load={ctx.load} /></TabPart>', '<SmaDynamicsSection'], 'SMA tab order')
assert.match(smaTab, /const physicsAnalysis = \(similarsRead\.data\?\.physicsAnalysis \?\? null\) as PhysicsAnalysis \| null/, '物理ステータスは ML の部品と同じ /api/ml/current-similars の値')
assert.match(smaTab, /<PhysicsAnalysisPanel analysis=\{physicsAnalysis\} emptyReason=\{physicsEmptyReason\} \/>/, '無いときも欄を出し「—」と理由')
assert.match(smaTab, /analysisDate \? '過去の日は計算していない'/)
// 要点と部品は同じ 1 回の読み（Physical Momentum と同じ load）。要点のために API を足さない
assert.match(smaTab, /<SmaKeyPoints physicalRead=\{physicalRead\} latestStage=\{ctx\.latestStage\} stageLoading=\{stageLoading\} history=\{ctx\.firstScreen\.history\} \/>/)
for (const source of [smaTab, chartTab, read('components/stock/tabs/sma/SmaKeyPoints.tsx'), read('components/stock/tabs/chart/ChartKeyPoints.tsx')]) {
  assert.doesNotMatch(source, /fetch\(/, '新しい読みは無い')
}

// MA の表（たたんだ中身）：状態の名前（要点 1）は外し、根拠の文・表・見方が変わる条件
assert.match(maStateRows, /data-overview-current-state/)
assert.match(maStateRows, /<SheetRow label="現在の状態"/)
assert.match(maStateRows, /<SheetRow label="MA" note="短期 → 長期">/)
assert.match(maStateRows, /<SheetRow label="見方が変わる条件" note=\{`MA力場「\$\{field\?\.label\}」`\}>/)
assert.match(maStateRows, /<ConditionList conditions=\{changeConditions\} \/>/)
assert.doesNotMatch(maStateRows, /text-\[22px\]|className="card"/, '状態の名前の大きな字と、たたむ枠の中の 2 重の枠は無い')
assert.match(maStateRows, /const combinedLoading = stageLoading \|\| physicalLoading/)
assert.doesNotMatch(maStateRows, /fetch\(/)

// 物理ステータスが無いとき（過去の日・特徴量がそろわない）
const physicsEmpty = render(createElement(PhysicsAnalysisPanel, { analysis: null, emptyReason: '過去の日は計算していない' }))
assert.match(physicsEmpty, /data-physics-empty/)
assert.match(text(physicsEmpty), /物理ステータス—過去の日は計算していない/)

// Physical Momentum：運動状態の欄と、整合の見出しのまとめの言葉・数は外した（要点へ）。表・推移・内訳は今のまま
const physicalMomentumSection = slice(physicalSource, 'function PhysicalMomentumSection', 'function PhysicalTimeframeConclusionPanel')
assert.doesNotMatch(physicalSource, /fetch\(/, 'Physical Momentum は自分で読まない')
assert.equal((physicalMomentumSection.match(/load\('physical'\)/g) ?? []).length, 1)
assert.doesNotMatch(physicalSource, /stock-physical-plan|PhysicalTradePlanCards|mobileDetailsOpen/, '観察プランは ML予測のタブ')
assert.doesNotMatch(physicalSource, /PhysicalStateSummary|data-physical-state|運動状態\(日足・20営業日\)/, '運動状態の欄は要点 3 へ')
inOrder(physicalMomentumSection, ['結論は保留中', '<PhysicalTimeframeConclusionPanel', '<PhysicalMomentumSparkline'], 'physical momentum order')
assert.doesNotMatch(physicalMomentumSection, /<PhysicalActionPoints|<PhysicalMaFieldMap/)
assert.doesNotMatch(physicalMomentumSection, /Physical Momentum<\/div>|section-header/)
const physicalTimeframePanel = slice(physicalSource, 'function PhysicalTimeframeConclusionPanel', 'function PhysicalBreakdown')
assert.doesNotMatch(physicalTimeframePanel, /▲|▼|強\{|弱\{|すべての時間軸|向きが分かれる/, '整合のまとめの言葉と数は要点 4 へ')
assert.match(physicalTimeframePanel, /<PhysicalTimeframeConclusionCard key=\{view\.interval\} view=\{view\} \/>/, '足ごとの表は今のまま')
assert.doesNotMatch(physicalTimeframePanel, /grid-cols-\[3\.5rem/)
assert.match(physicalTimeframePanel, /sm:contents/)
const physicalSparkline = slice(physicalSource, 'function PhysicalMomentumSparkline', 'function PhysicalTrendChip')
assert.doesNotMatch(physicalSparkline, /label="最新"|label="20日変化"/, '最新の PMS と 20日変化は 1 回（グラフの端・要点 3）')
assert.doesNotMatch(physicalMomentumSection, /text-\[(?:8|9|10)px\]/)

// ---------------------------------------------------------------------------
// 2. SMA Dynamics の要点（作った値。数は ⑤ の見本 02 の SMA Dynamics と同じ形）
const rad = (deg: number | null) => (deg == null ? null : (deg * Math.PI) / 180)
const day = (index: number) => new Date(Date.UTC(2026, 5, 1) + index * 86_400_000).toISOString().slice(0, 10)
function momentumRow(index: number, angles: Array<number | null>, pms: number | null): PhysicalMomentumApiRow {
  const [ma5, ma25, ma75, ma200] = angles.map(rad)
  return {
    date: day(index), velocity: 0.84, acceleration: 0.12, momentum: 0.5, force: 0.42,
    ma5Angle: ma5, ma25Angle: ma25, ma75Angle: ma75, ma200Angle: ma200, maAngleAvg: null, energy: null,
    physicalMomentumScore: pms, physicalForceScore: 0.62, physicalEnergyScore: 0.35,
  }
}
function view(interval: PhysicalMomentumTimeframeView['interval'], pms: number | null, pfs: number | null): PhysicalMomentumTimeframeView {
  return {
    interval, label: interval, basis: '', latestDate: day(29), lookbackBars: 20, approxTradingDays: null,
    scoreSource: interval === 'D' ? 'market_z' : 'local_timeframe_z', historyCount: 30,
    physicalMomentumScore: pms, physicalForceScore: pfs, physicalEnergyScore: 0, trend: 'rising',
  }
}
function physical(count: number, angles: Array<number | null>, views: PhysicalMomentumTimeframeView[]): PhysicalMomentumResponse {
  // PMS は 20 本前より +0.88（見本の 20日変化）
  const history = Array.from({ length: count }, (_, index) => momentumRow(index, angles, index === count - 1 ? 1.24 : index === count - 21 ? 0.36 : 0.5))
  return { latest: history.at(-1) ?? null, history, rank: 412, totalRanked: 3804, trend: 'rising', latestScoredDate: day(count - 1), isScoreFresh: true, scoreSource: 'stored', timeframeViews: views }
}
const fourViews = [view('D', 1.24, 0.62), view('2D', 1.05, 0.48), view('W', 0.31, 0.12), view('M', -0.42, -0.46)]
const stage: StageEntry = {
  date: day(29), close: 2845, ma_5: 2800, ma_25: 2700, ma_75: 2600, ma_300: 3000,
  daily_a_stage: 1, daily_b_stage: 1, weekly_a_stage: 1, weekly_b_stage: 1, monthly_a_stage: 1, monthly_b_stage: 1,
}
const read2 = (data: PhysicalMomentumResponse | null, loading = false, error = '') => ({ loading, data, error })
const twoYears: SummaryHistory = { rows: [{ date: '2024-12-02', open: 1, high: 1, low: 1, close: 1, volume: 1 }, { date: '2026-11-30', open: 1, high: 1, low: 1, close: 1, volume: 1 }], marketSessions: [], marketAsOfDate: null }

const sma = render(createElement(SmaKeyPoints, { physicalRead: read2(physical(30, [1.8, 0.9, 0.7, -0.1], fourViews)), latestStage: stage, stageLoading: false, history: twoYears }))
assert.match(sma, /aria-label="要点"/)
assert.match(sma, /md:grid-cols-4/)
// どの行も同じ角度なので、角度幅の前回比は 0
assert.equal(keyPoint(sma, '現在の状態（MA 力場）'), '上方向へ力が拡散 | 4 本のうち上向き 3・下向き 0（±0.2° で判定）・角度幅は前回比 +0.0°（変わらず）')
assert.equal(keyPoint(sma, 'MA の傾き 5・25・75・200日'), '+1.8°・+0.9°・+0.7°・−0.1° | 終値は 5・25・75日線の上、300日線の下')
assert.match(keyPoint(sma, '運動状態（日足・20 営業日）'), /^.+ \| PMS 市場内 412／3,804 位・直近の向き ↗ 上昇中・20日変化 \+0\.88$/)
assert.equal(keyPoint(sma, '時間軸の整合'), '時間軸で向きが分かれる | 方向 PFS ▲2 ▼1／4・強さ PMS 強 2 弱 0／4 つの足・週足・月足は暫定（形成途中の足を含む）')

// 20日変化が直近の向きと食い違うときは、どちらかを選ばず相反の印を並べる（前の運動状態の欄と同じ）
const falling = physical(30, [1.8, 0.9, 0.7, -0.1], fourViews)
falling.history[29] = { ...falling.history[29], physicalMomentumScore: -0.34 }
falling.latest = falling.history[29]
assert.match(keyPoint(render(createElement(SmaKeyPoints, { physicalRead: read2(falling), latestStage: stage, stageLoading: false, history: twoYears })), '運動状態（日足・20 営業日）'), /直近の向き ↗ 上昇中・20日変化 −0\.70相反（窓が異なる）$/)

// スコアが古い日は、使った行の日を要点に書く。スコアの行が無い日は結論を作らない（Codex 12/30）
const older = { ...physical(30, [1.8, 0.9, 0.7, -0.1], fourViews), latestScoredDate: day(28), isScoreFresh: false }
assert.match(keyPoint(render(createElement(SmaKeyPoints, { physicalRead: read2(older), latestStage: stage, stageLoading: false, history: twoYears })), '運動状態（日足・20 営業日）'), new RegExp(`^.+ \\| PMS 市場内 412／3,804 位・スコアは ${day(28)} の値（その後の標準化が済んでいない）・直近の向き`))
const unscored = { ...physical(30, [1.8, 0.9, 0.7, -0.1], fourViews), latestScoredDate: '2020-01-01', isScoreFresh: false }
assert.equal(keyPoint(render(createElement(SmaKeyPoints, { physicalRead: read2(unscored), latestStage: stage, stageLoading: false, history: twoYears })), '運動状態（日足・20 営業日）'), '— | その日のスコアの行が無い')

// ±0.2° の境い目：0.19° は上向きに数えず、0.21° は数える（MA 力場の判定と同じ）
const below = keyPoint(render(createElement(SmaKeyPoints, { physicalRead: read2(physical(30, [1.8, 0.9, 0.19, 0.19], fourViews)), latestStage: stage, stageLoading: false, history: twoYears })), '現在の状態（MA 力場）')
assert.match(below, /上向き 2・下向き 0/)
assert.doesNotMatch(below, /^上方向へ力が拡散/)
const above = keyPoint(render(createElement(SmaKeyPoints, { physicalRead: read2(physical(30, [1.8, 0.9, 0.21, 0.21], fourViews)), latestStage: stage, stageLoading: false, history: twoYears })), '現在の状態（MA 力場）')
assert.match(above, /^上方向へ力が拡散 \| 4 本のうち上向き 4・下向き 0/)

// 上場して間もない銘柄：200日線が無い・PMS の履歴が 20 本未満・月足の値が無い
const listed: SummaryHistory = { rows: Array.from({ length: 100 }, (_, index) => ({ date: day(index), open: 1, high: 1, low: 1, close: 1, volume: 1 })), marketSessions: [], marketAsOfDate: null }
assert.deepEqual(listingOf(listed), { date: day(0), sessions: 100 })
assert.equal(listingOf(twoYears), null, '2 年分そろっていれば最初の日からの数を書かない')
const thinViews = [view('D', 1.24, 0.62), view('2D', 1.05, 0.48), view('W', 0.31, 0.12), view('M', null, null)]
const thin = render(createElement(SmaKeyPoints, { physicalRead: read2(physical(15, [1.8, 0.9, 0.7, null], thinViews)), latestStage: { ...stage, ma_300: null }, stageLoading: false, history: listed }))
assert.equal(keyPoint(thin, 'MA の傾き 5・25・75・200日'), '+1.8°・+0.9°・+0.7°・— | 200日線はまだ無い（値動きは 100 営業日分）。終値は 5・25・75日線の上')
assert.equal(keyPoint(thin, '運動状態（日足・20 営業日）'), '— | 結論は保留中（PMS の履歴が 15 営業日分だけ）')
assert.equal(keyPoint(thin, '時間軸の整合'), '一部の時間軸だけに向き | 方向 PFS ▲2 ▼0／3・強さ PMS 強 2 弱 0／3 つの足（月足は値が足りない）・週足・月足は暫定（形成途中の足を含む）')
// 読み込み中・失敗は「—」と理由
const loading = render(createElement(SmaKeyPoints, { physicalRead: read2(null, true), latestStage: null, stageLoading: true, history: null }))
for (const label of ['現在の状態（MA 力場）', 'MA の傾き 5・25・75・200日', '運動状態（日足・20 営業日）', '時間軸の整合']) {
  assert.equal(keyPoint(loading, label), '— | 読み込み中', label)
}
assert.equal(keyPoint(render(createElement(SmaKeyPoints, { physicalRead: read2(null, false, 'HTTP 500'), latestStage: null, stageLoading: false, history: null })), '現在の状態（MA 力場）'), '— | 取得できませんでした（HTTP 500）')
const noRows = render(createElement(SmaKeyPoints, { physicalRead: read2({ ...physical(0, [null, null, null, null], []), latest: null }), latestStage: null, stageLoading: false, history: null }))
assert.equal(keyPoint(noRows, '現在の状態（MA 力場）'), '— | PMS の行がまだ無い')
assert.equal(keyPoint(noRows, '時間軸の整合'), '— | 時間軸ごとの値がまだ無い')

// 整合の数：PFS ±0.35・PMS ±1 で数える（前の見出しと同じ線）。値の無い足は数えない
const edge = summarizeTimeframeAlignment([view('D', 1, 0.35), view('2D', 0.99, 0.34), view('W', -1, -0.35), view('M', null, null)])
assert.deepEqual(edge, { alignment: '時間軸で向きが分かれる', forceUp: 1, forceDown: 1, strong: 1, weak: 1, forced: 3, powered: 3, missing: ['月足'] })
// 足が 4 つそろわない時は「すべての時間軸」と言わない。PFS と PMS は別々に数え、片方だけ無い足も「足りない」に入れる（見直し・Codex 12/30）
assert.equal(summarizeTimeframeAlignment([view('D', 0, 0.5), view('W', 0, 0.4)])?.alignment, '値のある 2 つの足すべてで上向き')
assert.equal(summarizeTimeframeAlignment(fourViews.map((item) => ({ ...item, physicalForceScore: 0.5 })))?.alignment, 'すべての時間軸で上向き')
assert.equal(summarizeTimeframeAlignment([view('D', 0, 0.1)])?.alignment, '値のある 1 つの足の向きは中立')
assert.deepEqual(summarizeTimeframeAlignment([view('D', 1.2, null), view('2D', 0, 0.5), view('W', null, -0.5), view('M', 0, 0)]),
  { alignment: '時間軸で向きが分かれる', forceUp: 1, forceDown: 1, strong: 1, weak: 0, forced: 3, powered: 3, missing: ['日足', '週足'] })
assert.equal(summarizeTimeframeAlignment([view('D', 1.2, null)])?.alignment, '向き（PFS）の値が無い')
assert.equal(summarizeTimeframeAlignment([]), null)

// ---------------------------------------------------------------------------
// 3. 2年足：見出し → 要点 4 つ → チャート（現在の技術構造はたたむ）→ ステージの変遷（B2）→ 月足 MA → 指標の見方
inOrder(chartTab, ['<TabHeading tab="chart"', '<ChartKeyPoints', '<TechnicalChartSnapshot', 'foldTechnical={(technical, asOf) => (', '<FoldedPart title="現在の技術構造"', '<CandlestickChart', '<StageTimeline\n', '<Ma25mMonitorSummary ticker={ticker} analysisDate={analysisDate} onClusters={setClusters} />', '<TechnicalSnapshotGuide'], 'chart tab order')
assert.equal((chartTab.match(/<StageTimeline\n/g) ?? []).length, 1, '2年足は StageTimeline を 1 回')
assert.equal((chartTab.match(/<CandlestickChart/g) ?? []).length, 1)
assert.doesNotMatch(chartTab, /<PhysicalMomentumSection|<SmaDynamicsSection/, 'Physical Momentum と Lab は SMA Dynamics のタブ')
assert.doesNotMatch(chartTab, /<PerformanceCard|<ChartMarketRows|52週の位置" note|直近の変化率/, '52週の欄・直近の変化率・MACD の欄は消して値は要点へ（⑤-15）')
assert.doesNotMatch(chartParts, /function ChartMarketRows|function LedgerItem/)
assert.match(chartTab, /onSnapshotChange=\{handleStageSnapshot\}/)
assert.match(chartTab, /const momentumSnapshot = momentumSnapshotFromRead\(useStockTabRead\(ctx\.load, 'physical'\)\)/, '運動量は SMA Dynamics と同じ 1 回の読みから')
assert.match(chartTab, /<TechnicalChartSnapshot\s+market="JP"/)
assert.match(chartTab, /Price &amp; moving averages/)
assert.match(chartTab, /toolbarVariant="segmented"/)
assert.match(chartTab, /summaryVariant="strip"/)
assert.match(chartTab, /useChartHeight/)
assert.match(chartTab, /history=\{ctx\.firstScreen\.history\}\n\s+historyFailed=\{ctx\.firstScreen\.historyFailed\}/, '騰落は最初の画面の値動きから（新しい読みは無い）')
// PerformanceCard は米国株と共通なので残し、騰落の計算だけ export（米国株は今のまま）
assert.match(performanceSource, /export function pctFromHistory\(/)
assert.match(performanceSource, /export function yearToDateInfo\(/)
assert.match(performanceSource, /mobileExpanded = true,/)
assert.match(performanceSource, /mobilePrimary = index === 0 \|\| index === 2/)
// 月足 MA：onClusters を渡したときだけ集中帯の行を出さず、要点へ渡す（渡さないときは今のまま）
assert.match(ma25mSource, /\{clusters\.length > 0 && !onClusters && \(/)
assert.match(ma25mSource, /onClusters\?\.\(loading \? \{ status: 'loading' \} : failed \? \{ status: 'failed' \}\n\s+: payload\?\.monitors\?\.length \? \{ status: 'ready', clusters: payload\.clusters \?\? \[\] \} : \{ status: 'missing' \}\)/)

// 現在の技術構造：渡すとチャートの下にたたむ。渡さない（米国株）ときは今の並び
const snapshotProps = {
  market: 'JP' as const,
  stage: { status: 'loading' as const, date: null, stages: null, message: null },
  momentum: { ...EMPTY_MOMENTUM_SNAPSHOT, status: 'loading' as const, message: null },
  analysisDate: null,
  chart: createElement('div', { id: 'chart-probe' }, 'チャート'),
}
const folded = render(createElement(TechnicalChartSnapshot, { ...snapshotProps, foldTechnical: (technical: ReactNode, asOf: string) => createElement('details', { title: asOf }, technical) }))
assert.ok(folded.indexOf('id="chart-probe"') < folded.indexOf('<details title="基準日 ---">'), 'チャートの下にたたむ')
const foldedInside = folded.slice(folded.indexOf('<details'))
for (const marker of ['data-technical-current-state', 'data-technical-ma-evidence', 'data-technical-scores', 'data-technical-stage-map']) {
  assert.match(foldedInside, new RegExp(marker), `${marker} はたたんだ中`)
}
assert.doesNotMatch(folded, /xl:grid-cols-1|xl:grid-cols-\[minmax\(0,1fr\)_minmax\(400px,440px\)\]/, 'たたむときはチャートの横の列を作らない')
const rail = render(createElement(TechnicalChartSnapshot, snapshotProps))
assert.ok(rail.indexOf('data-technical-current-state') < rail.indexOf('id="chart-probe"') && rail.indexOf('id="chart-probe"') < rail.indexOf('data-technical-stage-map'), '米国株は結論 → チャート → 6ステージのまま')
assert.match(rail, /xl:grid-cols-\[minmax\(0,1fr\)_minmax\(400px,440px\)\]/)
assert.match(rail, /class="grid gap-3 lg:grid-cols-2 xl:grid-cols-1"/)
assert.match(rail, /id="technical-snapshot-title"/)

// ---------------------------------------------------------------------------
// 4. 2年足の要点（作った値。52週・騰落・集中帯・MACD）
const quote = (overrides: Partial<StockQuote> = {}): StockQuote => ({
  ticker: '6123.T', market: 'JP', name: 'テスト', price: 2845, change: 64, changePercent: 2.3, volume: 1, currency: 'JPY',
  fiftyTwoWeekHigh: 3180, fiftyTwoWeekLow: 2140, priceDate: '2026-11-10',
  technicals: { asOfDate: '2026-11-10', averageVolume30: 980_000, averageVolumeObservationCount: 30, macd: { relation: 'golden', value: 1.2, signal: 0.8, histogram: 0.4, lastCrossType: 'golden', lastCrossDate: '2026-10-28' } },
  ...overrides,
})
// 2025-01-06 からの 2 年分（営業日の代わりに毎日。値は終値＝行の番号＋1000）
const rows = Array.from({ length: 700 }, (_, index) => {
  const date = new Date(Date.UTC(2025, 0, 6) + index * 86_400_000).toISOString().slice(0, 10)
  return { date, open: 1000 + index, high: 1005 + index, low: 995 + index, close: 1000 + index, volume: 1 }
})
const longHistory: SummaryHistory = { rows, marketSessions: [], marketAsOfDate: null }
const ready: Ma25mClusterState = {
  status: 'ready',
  clusters: [
    { clusterKey: 'a', periods: [15, 20, 25], isStrong: 1, bandLow: 2779, bandHigh: 2830, spreadPct: 1, distancePct: 1, isApproaching: 0, approachDirection: 'none', touchAgeSessions: null, lastCrossDirection: null, crossAgeSessions: null },
    { clusterKey: 'b', periods: [3, 5], isStrong: 0, bandLow: 2650, bandHigh: 2712, spreadPct: 1, distancePct: 1, isApproaching: 0, approachDirection: 'none', touchAgeSessions: null, lastCrossDirection: null, crossAgeSessions: null },
  ],
}
const chartProps = { quote: quote(), quoteLoading: false, analysisDate: null, history: longHistory, historyFailed: false, clusters: ready }
const chart = render(createElement(ChartKeyPoints, chartProps))
assert.equal(keyPoint(chart, '52週の位置'), '68% | 安値 2,140〜高値 3,180 円・安値比 +32.94%・高値比 −10.53%')
const lastRows = rows
const six = pctFromHistory(lastRows, 126)
const ytdPct = pctYearToDate(lastRows)
const ytd = yearToDateInfo(lastRows)
assert.ok(six != null && ytdPct != null && ytd.high != null)
assert.equal(
  keyPoint(chart, '騰落 6ヶ月・年初来'),
  `+${six.toFixed(2)}%・+${ytdPct.toFixed(2)}% | 年初来高値 ${ytd.high.toLocaleString('ja-JP')} 円（${ytd.highDate}）・安値 ${ytd.low?.toLocaleString('ja-JP')} 円（${ytd.lowDate}）。1日〜3ヶ月は最初の画面の前日比・5/20/60日騰落`,
  '直近の変化率の欄と同じ計算（PerformanceCard の関数）',
)
assert.equal(keyPoint(chart, '月足 MA の集中帯'), '2,779〜2,830 円 | 15M・20M・25M が集まる（強）・3M・5M 2,650〜2,712 円・暫定（形成中の月を含む）')
// 2 つ目から先の帯も「強」を出す（前の月足 MA の行と同じ。見直し 12/30）
assert.match(keyPoint(render(createElement(ChartKeyPoints, { ...chartProps, clusters: { status: 'ready', clusters: [ready.clusters[0], { ...ready.clusters[1], isStrong: 1 }] } })), '月足 MA の集中帯'), /・3M・5M 2,650〜2,712 円（強）・暫定/)
assert.equal(keyPoint(chart, 'MACD（12・26・9）'), 'ゴールデンクロス側 | 直近 GC 2026-10-28・30日平均出来高 98.0万株')

// 値動きが途中から始まる銘柄（上場して間もない・取り込みの抜け）：52週は最初の日からの値、6ヶ月は足りない、年初来は最初の日から。「上場」とは言わない（Codex 12/30）
const recent = { rows: rows.slice(-100), marketSessions: [], marketAsOfDate: null }
const thinChart = render(createElement(ChartKeyPoints, { ...chartProps, history: recent, clusters: { status: 'missing' } }))
assert.equal(keyPoint(thinChart, '52週の位置'), `68% | 値動きの最初の日（${recent.rows[0].date}）からの安値 2,140〜高値 3,180 円で計算（52 週に足りない）・安値比 +32.94%・高値比 −10.53%`)
assert.match(keyPoint(thinChart, '騰落 6ヶ月・年初来'), /^—・\+[\d.]+% \| 6ヶ月（126 営業日前）の値が無い（値動きは 100 営業日分）。年初来は値動きの最初の日の終値から。年初来高値 .+。1日〜3ヶ月は/)
assert.equal(keyPoint(thinChart, '月足 MA の集中帯'), '— | 月足 MA の算出履歴が足りない')
// 過去の日：technicals は無い → MACD は「—」と理由。読み込み中・失敗も理由を出す
const past = render(createElement(ChartKeyPoints, { ...chartProps, quote: quote({ technicals: undefined }), analysisDate: '2026-06-30', history: null, historyFailed: true, clusters: { status: 'failed' } }))
assert.equal(keyPoint(past, 'MACD（12・26・9）'), '— | 過去の日は計算していない')
// MACD が無い日も平均出来高は出す（前の「市場データ」の欄。見直し・Codex 12/30）
assert.equal(keyPoint(render(createElement(ChartKeyPoints, { ...chartProps, quote: quote({ technicals: { asOfDate: '2026-11-10', averageVolume30: 120_000, averageVolumeObservationCount: 20, macd: null } }) })), 'MACD（12・26・9）'), '— | 日足の値が足りない・20日平均出来高 12.0万株')
// ちょうど 126 本：6ヶ月（126 営業日前）の値はまだ無い。株価だけ無い時に「高値と安値が同じ」と出さない
assert.match(keyPoint(render(createElement(ChartKeyPoints, { ...chartProps, history: { rows: rows.slice(-126), marketSessions: [], marketAsOfDate: null } })), '騰落 6ヶ月・年初来'), /^—・\+[\d.]+% \| 6ヶ月（126 営業日前）の値が無い（値動きは 126 営業日分）。/)
assert.equal(keyPoint(render(createElement(ChartKeyPoints, { ...chartProps, quote: quote({ price: undefined as unknown as number }) })), '52週の位置'), '— | 株価が無い')
assert.equal(keyPoint(past, '騰落 6ヶ月・年初来'), '— | 値動きを読めなかった')
assert.equal(keyPoint(past, '月足 MA の集中帯'), '— | 月足 MA を取得できなかった（下の欄で再読込）')
assert.equal(keyPoint(render(createElement(ChartKeyPoints, { ...chartProps, quote: quote({ fiftyTwoWeekHigh: undefined }) })), '52週の位置'), '— | 52週の高値・安値が無い')
assert.equal(keyPoint(render(createElement(ChartKeyPoints, { ...chartProps, quote: quote({ fiftyTwoWeekHigh: 2845, fiftyTwoWeekLow: 2845 }) })), '52週の位置'), '— | 高値と安値が同じ')
const waiting = render(createElement(ChartKeyPoints, { ...chartProps, quote: null, quoteLoading: true, history: null, clusters: { status: 'loading' } }))
for (const label of ['52週の位置', '騰落 6ヶ月・年初来', '月足 MA の集中帯', 'MACD（12・26・9）']) assert.equal(keyPoint(waiting, label), '— | 読み込み中', label)
assert.equal(keyPoint(render(createElement(ChartKeyPoints, { ...chartProps, clusters: { status: 'ready', clusters: [] } })), '月足 MA の集中帯'), 'なし | MA が集まる帯は無い・暫定（形成中の月を含む）')

// ---------------------------------------------------------------------------
// 5. 上でも下でもない言葉は赤にしない（オーナー 12/30：「横ばい」「力の変化は小さい」は普通の字の色）。上・下の色は今のまま
const RED = /price-up|market-red|class="up"/
/** 言葉を包むいちばん内側の開きタグ（style・class）を返す */
function tagOf(html: string, word: string): string {
  const at = html.indexOf(`>${word}<`)
  assert.ok(at >= 0, `「${word}」がある`)
  return html.slice(html.lastIndexOf('<', at), at + 1)
}
function assertNotRed(html: string, words: string[]) {
  for (const word of words) assert.doesNotMatch(tagOf(html, word), RED, `「${word}」は赤でない`)
}
const scoredRows = (scores: number[]) => scores.map((score, index) => momentumRow(index, [0.1, 0.1, 0.1, 0.1], score))
// PMS の履歴が少ない形（20 本未満）：最新 +0.20 は「市場平均付近」、全期間 +0.10 は ±0.35 未満で「横ばい」
const flatSpark = render(createElement(PhysicalMomentumSparkline, { history: scoredRows([0.1, 0.12, 0.15, 0.18, 0.2]), breakdown: null }))
assertNotRed(flatSpark, ['市場平均付近', '横ばい'])
assert.match(flatSpark, /style="color:var\(--price-up\)">\+0\.10</, '全期間の差（数）は符号のまま赤')
const upSpark = render(createElement(PhysicalMomentumSparkline, { history: scoredRows([0.2, 0.5, 0.8, 1.0, 1.24]), breakdown: null }))
assert.match(tagOf(upSpark, '市場より強い'), /price-up/, '上の言葉は赤のまま')
assert.match(tagOf(upSpark, '改善'), /price-up/)
assert.match(tagOf(render(createElement(PhysicalMomentumSparkline, { history: scoredRows([-0.2, -0.5, -0.9, -1.1]), breakdown: null })), '悪化'), /price-down/)
// 内訳は値の符号ではなく判定の向き：出来高を加味した力 +0.4%（力の変化は小さい）は普通の字の色
const force = buildPhysicalRawMetricView('force', 0.004)
assert.equal(force.interpretation, '力の変化は小さい')
assertNotRed(render(createElement(PhysicalBreakdown, { label: force.label, help: force.detail, value: force.value, tone: 0 })), ['力の変化は小さい'])
assert.match(render(createElement(PhysicalBreakdown, { label: '20日騰落率', help: '', value: '+4.0%', tone: 1 })), /color:var\(--price-up\)">\+4\.0%/)
for (const name of ['velocity', 'acceleration', 'force']) {
  assert.match(physicalSource, new RegExp(`tone=\\{${name}Metric\\.tone === 'up' \\? 1 : ${name}Metric\\.tone === 'down' \\? -1 : 0\\}`), `${name} は判定の向きで色`)
}
assert.match(physicalSource, /tone=\{trendLabel === '改善' \? 1 : trendLabel === '悪化' \? -1 : 0\}/, '直近方向は言葉の向きで色')
assert.doesNotMatch(physicalSource, /tone >= 0 \?/, '0 を上として赤にしない')
// 要点：中立の MA 力場・時間軸・運動状態の向き（横ばい）・MACD の中立
const neutralViews = [view('D', 0.2, 0.1), view('2D', 0.1, 0.05), view('W', 0, 0), view('M', -0.1, -0.1)]
const neutralData = { ...physical(30, [0.1, 0.1, 0.1, 0.1], neutralViews), trend: 'flat' as const }
const neutralSma = render(createElement(SmaKeyPoints, { physicalRead: read2(neutralData), latestStage: stage, stageLoading: false, history: twoYears }))
assertNotRed(neutralSma, ['力場は中立', 'どの時間軸も向きは中立'])
assert.match(keyPoint(neutralSma, '運動状態（日足・20 営業日）'), /直近の向き → 横ばい/)
assert.doesNotMatch(neutralSma.slice(neutralSma.indexOf('直近の向き'), neutralSma.indexOf('直近の向き') + 40), RED)
assert.match(tagOf(sma, '上方向へ力が拡散'), /price-up/, '上の MA 力場は赤のまま')
const neutralMacd = render(createElement(ChartKeyPoints, { ...chartProps, quote: quote({ technicals: { ...quote().technicals!, macd: { relation: 'neutral', value: 0, signal: 0, histogram: 0, lastCrossType: null, lastCrossDate: null } } }) }))
assertNotRed(neutralMacd, ['中立'])
assert.match(tagOf(chart, 'ゴールデンクロス側'), /market-red/)
// 月足 MA の終値比 0% は普通の字の色（上・下は今のまま）
assert.match(ma25mSource, /point\.distancePct > 0 \? 'text-\[var\(--price-up\)\]' : point\.distancePct < 0 \? 'text-\[var\(--price-down\)\]' : 'text-\[var\(--color-text-primary\)\]'/)

// 「力場が拡散中」：上向きと下向きの本数が同じなら普通の字の色、多い方の向きなら赤・青（オーナー 12/30、米国株と共通）
{
  const rad = (deg: number) => (deg * Math.PI) / 180
  const flat = { ma5Angle: 0, ma25Angle: 0, ma75Angle: 0, ma200Angle: 0 }
  const even = buildMaFieldInsight({ ma5Angle: rad(6), ma25Angle: rad(-6), ma75Angle: 0, ma200Angle: 0 }, flat)
  assert.deepEqual([even.label, even.color], ['力場が拡散中', 'var(--text-secondary)'])
  const up = buildMaFieldInsight({ ma5Angle: rad(6), ma25Angle: 0, ma75Angle: 0, ma200Angle: 0 }, flat)
  assert.deepEqual([up.label, up.color], ['力場が拡散中', 'var(--price-up)'])
  const down = buildMaFieldInsight({ ma5Angle: rad(-6), ma25Angle: 0, ma75Angle: 0, ma200Angle: 0 }, flat)
  assert.deepEqual([down.label, down.color], ['力場が拡散中', 'var(--price-down)'])
}

console.log('stock tabs SMA / 2年足 tests passed')
