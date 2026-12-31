// ML予測・類似局面・シナリオのタブ（S4d）。要点の段・的中率などの「—」と理由・部品から外した数・シナリオの並びを確かめる。
// 部品は renderToStaticMarkup で描き、並びはソースを読んで確かめる。DB は開かない。値はどれも架空（型に合わせて作った）
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { KeyPoints } from '@/components/stock/tabs/StockTabFrame'
import { HIT_RATE_HIDDEN_REASON, mlKeyPoints, similarKeyPoints } from '@/components/stock/tabs/ml/key-points'
import { buildShortTermView, ShortTermEvidencePart } from '@/components/stock/tabs/ml/ShortTermCheck'
import { PhysicalTradePlanCards } from '@/components/stock/tabs/ml/PhysicalTradePlanCards'
import { ScenarioKeyPoints } from '@/components/stock/tabs/scenario/ScenarioKeyPoints'
import { MlReliabilityStrip } from '@/components/ml/MlReliabilityStrip'
import type { StockMlSummary } from '@/components/stock/StockMlInsights'
import type { PhysicalPlanHorizon, PhysicalPlanResponse } from '@/components/stock/tabs/types'
import type { MlReliabilityAssessment } from '@/lib/ml/reliability'

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
const client = read('app/stock/[ticker]/StockDetailClient.tsx')
const mlTab = read('components/stock/tabs/MlTab.tsx')
const similarTab = read('components/stock/tabs/SimilarTab.tsx')
const shortTermSource = read('components/stock/tabs/ml/ShortTermCheck.tsx')
const planSource = read('components/stock/tabs/ml/PhysicalTradePlanCards.tsx')
const mlInsights = read('components/stock/StockMlInsights.tsx')
const physicsPanel = read('components/stock/PhysicsAnalysisPanel.tsx')
const reliabilityStrip = read('components/ml/MlReliabilityStrip.tsx')
const comparison = read('components/stock/SimilarityComparisonDetail.tsx')
const analogs = read('components/stock/HistoricalAnalogExplorer.tsx')
const projection = read('components/stock/ScenarioProjectionChart.tsx')
const movePeriods = read('components/stock/StockMovePeriods.tsx')
const notebook = read('components/stock/TradeScenarioNotebook.tsx')
const scenarioKeyPointsSource = read('components/stock/tabs/scenario/ScenarioKeyPoints.tsx')
const usClient = read('app/us/stock/[ticker]/UsStockDetailClient.tsx')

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
const html = (items: Parameters<typeof KeyPoints>[0]['items']) => renderToStaticMarkup(createElement(KeyPoints, { items }))
const HIDDEN = '学習と同じ期間の行で数えた値なので、別の期間で測り直すまで出さない'
assert.equal(HIT_RATE_HIDDEN_REASON, HIDDEN, 'オーナー 12/30 の文のまま')

// ---------- ML予測 ----------
// 要点 → 短期チェックの根拠と条件（たたむ）→ 観察プラン → 値動きの近い銘柄・過去の ML 予測と実績
inOrder(mlTab, [
  '<TabHeading tab="ml" asOf=',
  '<KeyPoints items={mlKeyPoints(shortTerm, ml)} />',
  '<ShortTermEvidencePart view={shortTerm} />',
  '<PhysicalTradePlanPart ticker={ticker} analysisDate={analysisDate} />',
  '<StockMlInsights ticker={ticker} analysisDate={analysisDate} showPhysicsPanel={false} loadSimilars={loadSimilars} showReading={false} onSummary={setMl} />',
], 'ML tab order')
assert.match(mlTab, /`特徴量 \$\{ml\.featureDate \?\? '—'\}・モデル学習 \$\{ml\.modelDate \?\? '—'\}`/, 'いつの値か（特徴量日・モデル学習日）は見出しの横')
assert.doesNotMatch(mlTab, /次の 6 ステージ[^']*'[^']*FoldedPart|<FoldedPart title="次の 6 ステージ/, '次の 6 ステージのたたむ部品は S5 まで作らない')

// 物理ステータスは SMA Dynamics のタブに出す（日本株の個別銘柄だけ）。米国株・商品は今のまま ML の部品の中
assert.match(mlInsights, /showPhysicsPanel = true,/)
assert.match(mlInsights, /\{showPhysicsPanel && data\?\.physicsAnalysis && <PhysicsAnalysisPanel analysis=\{data\.physicsAnalysis\} \/>\}/)
assert.match(mlInsights, /import \{ PhysicsAnalysisPanel \} from '@\/components\/stock\/PhysicsAnalysisPanel'/)
assert.doesNotMatch(mlInsights, /^function PhysicsAnalysisPanel/m, '物理ステータスの部品は 1 つのファイルだけ')
assert.match(physicsPanel, /^function PhysicsAnalysisPanel\(/m)
// 米国株・商品は新しい props を渡さない（読み方の段・日付・類似候補は今のまま出る）
assert.match(usClient, /<StockMlInsights ticker=\{quote\.ticker\} market="US" analysisDate=\{analysisDate\} \/>/)
assert.match(read('app/commodities/[market]/[ticker]/page.tsx'), /<StockMlInsights ticker=\{metric\.ticker\} \/>/)
assert.match(mlInsights, /showReading = true,/)
assert.match(mlInsights, /\{showReading && mlReading && \(/, '読み方の段は日本株の ML予測のタブだけ外す')
assert.match(mlInsights, /<MlReliabilityStrip assessment=\{reliability\} showDatesAndCandidates=\{showReading\} \/>/)
assert.match(reliabilityStrip, /showDatesAndCandidates = true \}/)
// 要点へ渡す値は早めの return（当時のモデルなし）より前の hook で渡す（hook の数を変えない）
assert.ok(mlInsights.indexOf('    if (!onSummary) return\n    onSummary(data ? {') < mlInsights.indexOf('  if (unavailableText) {'), 'onSummary の useEffect は早めの return より前')
// 親で読んだ類似を渡したときは自分では読まない（同じ URL を 2 回読まない）
assert.match(mlInsights, /loadSimilars \? loadSimilars\(\) as Promise<Partial<ApiResponse>> : requiredJson<Partial<ApiResponse>>\(`\$\{similarEndpoint\}\?\$\{similarParams\.toString\(\)\}`\)/)
assert.match(mlInsights, /\}, \[analysisDate, loadSimilars, market, ticker\]\)/)

// 信頼性チェック：日本株の ML予測のタブは特徴量日・学習日・類似候補を外す。銘柄別の過去一致率は件数と「参考」を添えて残す（B6、オーナー 12/30）
{
  const assessment: MlReliabilityAssessment = {
    tone: 'good', label: '架空', summary: '架空の評価', outOfDistribution: false,
    featureDate: '2026-11-10', modelDate: '2026-11-08', similarCount: 24, topSimilarity: 0.91,
    completedPredictions: 10, hitPredictions: 6, historicalAccuracy: 0.6, validationRuns: 3, validationSamples: 1200,
    warnings: [], notes: [],
  }
  const full = renderToStaticMarkup(createElement(MlReliabilityStrip, { assessment }))
  for (const text of ['特徴量基準日', 'モデル学習日', '類似候補', '銘柄別の過去一致率', '全体検証']) assert.ok(full.includes(text), `米国株・商品は今のまま: ${text}`)
  const jp = renderToStaticMarkup(createElement(MlReliabilityStrip, { assessment, showDatesAndCandidates: false }))
  for (const text of ['特徴量基準日', 'モデル学習日', '類似候補']) assert.ok(!jp.includes(text), `日本株は外す: ${text}`)
  // オーナー 12/30：実際の予測の結果なので出すが、件数と「参考」を必ず添える（米国株・商品も同じ部品）
  for (const html of [full, jp]) for (const text of ['銘柄別の過去一致率', '60% (6/10 件)', '参考（この銘柄の過去の予測の結果）', '全体検証']) assert.ok(html.includes(text), `残す: ${text}`)
  const waiting = renderToStaticMarkup(createElement(MlReliabilityStrip, { assessment: { ...assessment, completedPredictions: 0, hitPredictions: 0, historicalAccuracy: null }, showDatesAndCandidates: false }))
  assert.ok(waiting.includes('実績確定待ち（確定 0 件）') && waiting.includes('参考（'), '確定が無い時も件数と参考')
}

// 短期チェック：判定と上昇強度は要点、根拠と条件はたたむ部品。自分で API を読まない
assert.doesNotMatch(shortTermSource, /fetch\(|useState/)
const shortTermBuild = slice(shortTermSource, 'function buildShortTermView', 'type ShortTermView')
assert.match(shortTermBuild, /const combinedLoading = summaryLoading \|\| stageLoading \|\| physicalLoading/)
assert.match(shortTermBuild, /const ml = similarsRead\.data/)
const evidence = slice(shortTermSource, 'function ShortTermEvidencePart', 'export {')
assert.match(evidence, /<FoldedPart\n\s+title="短期チェック：根拠と条件"/)
assert.match(evidence, /data-overview-signal-row/)
assert.match(evidence, /shortTerm\.reading/)
assert.match(shortTermSource, /shortTermSideReading\('短期', shortSide\)/, '短期/中期の根拠の一文化は JP/US 共通の technical-view')
const signalDisclosure = evidence.slice(evidence.indexOf('<SheetRow label="根拠と条件"'))
assert.ok(evidence.includes('<SheetRow label="根拠と条件"'), 'Evidence and conditions live in one sheet row')
assert.doesNotMatch(evidence, /aria-expanded|hidden=\{/, '開け閉めは <details>（今のボタンは要らない）')
assert.match(signalDisclosure, /shortTerm\.sides\.map/, 'Short/mid evidence keeps every side')
assert.match(signalDisclosure, /aria-label="見方が変わる条件"/)
assert.doesNotMatch(shortTermSource, /changeConditions|MA力場|maFieldChangeConditions/, 'MA 力場の「見方が変わる条件」は SMA Dynamics の MA の表（計画 5-1、二重に出さない）')
assert.match(signalDisclosure, /<ConditionList conditions=\{shortTerm\.conditions\} \/>/)
{
  const idle = { loading: false, data: null, error: '' }
  const view = buildShortTermView({ quote: null, physicalRead: idle, similarsRead: idle, latestStage: null, stageLoading: false })
  const part = renderToStaticMarkup(createElement(ShortTermEvidencePart, { view }))
  assert.match(part, /^<details/, 'たたんで置く')
  for (const text of ['短期チェック：根拠と条件', '変わる条件', '見方が変わる条件', '短期と中期']) assert.ok(part.includes(text), text)
  // 3 つの値がどれも無い時は「中立」と言わず「—」と理由（Codex・見直し 12/30）
  assert.equal(view.noInputs, true)
  assert.equal(mlKeyPoints(view, null)[1].reason, '6ステージ・Physical Momentum・近い銘柄の値をどれも読めなかった')
  const points = html(mlKeyPoints({ ...view, noInputs: false }, null))
  assert.ok(points.includes(`<dd class="m-0 text-[15px] font-bold text-[var(--color-text-primary)]">${view.decision.label}</dd>`), '短期チェックの判定は要点')
  assert.ok(points.includes('決まりの点（学習したモデルではない）'))
  const loadingView = buildShortTermView({ quote: null, physicalRead: { ...idle, loading: true }, similarsRead: idle, latestStage: null, stageLoading: false })
  assert.equal(mlKeyPoints(loadingView, null)[1].reason, '読み込み中')
}

// 要点：次の 6 ステージはいつも「—」、観察プランの的中率などは「—」と理由、値動きの近い銘柄は部品が読んだ値
{
  const idle = { loading: false, data: null, error: '' }
  const view = buildShortTermView({ quote: null, physicalRead: idle, similarsRead: idle, latestStage: null, stageLoading: false })
  const base: StockMlSummary = { featureDate: '2026-11-10', modelDate: '2026-11-08', unavailable: null, reading: '類似形状は上方向寄り', up: 6, down: 2, reference: 16, similarCount: 24, topSimilarity: 0.91 }
  const ready = mlKeyPoints(view, base)
  assert.deepEqual(ready.map((item) => item.label), ['次の 6 ステージ', '短期チェック', '値動きの近い銘柄', '観察プランの的中率・基準率・Lift'])
  assert.deepEqual([ready[0].value, ready[0].reason], [null, '次の 6 ステージの見込みは準備中'])
  assert.deepEqual([ready[3].value, ready[3].reason], [null, `${HIDDEN}（「信頼」「統計」の印も同じ）`])
  assert.equal(ready[2].value, '類似形状は上方向寄り')
  assert.equal(ready[2].sub, '上昇寄り 6・下落寄り 2・参考類似 16（類似候補 24 件・最高 91%）')
  const rendered = html(ready)
  assert.ok(rendered.includes('次の 6 ステージの見込みは準備中') && rendered.includes('—'))
  assert.equal(mlKeyPoints(view, null)[2].reason, '読み込み中')
  assert.equal(mlKeyPoints(view, { ...base, reading: null, up: 0, down: 0 })[2].reason, '該当する銘柄はありません(特徴量が未生成、または十分に近いMA形状がないため)')
  assert.equal(mlKeyPoints(view, { ...base, unavailable: '当時利用可能なモデルなし' })[2].reason, '当時利用可能なモデルなし')
}

// 観察プラン：/api/stock-physical-plan は ML予測のタブだけが 1 回読む。的中率・基準率・Lift と「信頼」は出さない
assert.equal((planSource.match(/fetch\(`\/api\/stock-physical-plan\//g) ?? []).length, 1)
assert.match(planSource, /return <PhysicalTradePlanCards loading=\{planLoading\} error=\{planError\} plan=\{plan\} \/>/)
const physicalPlanCards = slice(planSource, 'function PhysicalTradePlanCards', 'function tradePlanToneStyle')
assert.doesNotMatch(physicalPlanCards, /tone\.background|rgba\(245, 158, 11/, 'Observation plans do not use an amber/tone fill')
assert.doesNotMatch(physicalPlanCards, /<details|<summary/, 'The plan row toggles candidates inline instead of spending a separate row on a <details> summary')
assert.match(physicalPlanCards, /aria-expanded=\{open\}/, 'Candidates and verification dates open from a button inside the condition line')
assert.match(physicalPlanCards, /aria-controls=\{detailsId\}/)
assert.match(physicalPlanCards, /lg:grid-cols-\[6rem_minmax\(0,1\.5fr\)_minmax\(0,1\.3fr\)\]/, '広い画面は期間・結論と構造・価格の 3 列')
assert.doesNotMatch(physicalPlanCards, /hitRate|baseRate|horizon\.lift|confidenceLabel|physicalPlanStatisticsLabel/)
{
  const planVisible = physicalPlanCards.slice(0, physicalPlanCards.indexOf('{open && ('))
  assert.doesNotMatch(planVisible, /\{horizon\.suggestion\.stance\}/, 'The stance sentence only repeats the chips and headline; it lives in the expanded detail')
}
assert.doesNotMatch(physicalPlanCards, /text-\[(?:8|9|10)px\]/)
{
  const level = (label: string, value: number) => ({ label, value, distancePct: -0.02 })
  const horizon: PhysicalPlanHorizon = {
    label: '短期', horizonDays: 5, description: '架空', statusLabel: '上昇継続', targetDirection: 'up',
    hitRate: 0.61, baseRate: 0.52, lift: 1.17, confidenceScore: 0.7, confidenceLabel: '中', sampleCount: 3200,
    adverseRate: 0.2, avgReturnPct: 1.2, avgMaxReturnPct: 3.4, avgMinReturnPct: -2.1, medianReturnPct: 0.9,
    evaluationDate: '2026-11-01', candidates: [],
    levels: { baseDate: '2026-11-10', close: 2900, support: level('支持', 2800), resistance: level('抵抗', 3050), breakdown: level('割れ注意', 2700) },
    suggestion: {
      tone: 'positive', stance: '小さく打診。5日線維持が条件。統計も同方向', headline: '上昇継続を観察', summary: '架空', checklist: [], conditionLabel: '支持の上', invalidation: '割れ注意を割ったら見直す',
      decision: { direction: 'up', structureDirection: 'up', momentumDirection: 'up', candidateDirection: 'wait', calibrationDirection: 'up', statisticsQuality: 'supportive', caution: false },
    },
  }
  const plan: PhysicalPlanResponse = { ok: true, available: true, ticker: '7203.T', featureAsOfDate: '2026-11-10', horizons: [horizon] }
  const rendered = renderToStaticMarkup(createElement(PhysicalTradePlanCards, { loading: false, error: '', plan }))
  for (const text of ['的中率', '基準率', 'Lift', '信頼', '61.0%', '52.0%', '1.17', '統計も同方向']) assert.ok(!rendered.includes(text), `出さない: ${text}`)
  for (const text of ['統計 —', '測り直す前の値も使った計算', '支持', '抵抗', '割れ注意', '候補・検証日', '上昇継続を観察']) assert.ok(rendered.includes(text), `残す: ${text}`)
  // 開いた所の文（API の形「…。統計も同方向」）も末尾の統計の文を外す（見直し 12/30）
  assert.match(planSource, /stance\.replace\(\/。統計\[\^。\]\*\$\/, ''\)/)
  assert.equal('小さく打診。5日線維持が条件。統計も同方向'.replace(/。統計[^。]*$/, ''), '小さく打診。5日線維持が条件')
}

// ---------- 類似局面 ----------
inOrder(similarTab, [
  '<TabHeading tab="similar" />',
  '<KeyPoints items={similarKeyPoints(peer, analog)} />',
  '<SimilarityComparisonDetail ticker={ctx.ticker} analysisDate={ctx.analysisDate} showSummaryCounts={false} onSummary={setPeer} />',
  '<HistoricalAnalogExplorer ticker={ctx.ticker} analysisDate={ctx.analysisDate} showSummaryCounts={false} onSummary={setAnalog} />',
], 'similar tab order')
assert.doesNotMatch(similarTab, /<StockMlInsights/, '値動きの近い銘柄は ML予測のタブ（同じ中身を 2 回出さない）')
// 同業・財務の比較：要約の数は要点へ。近い銘柄の並び・「比較候補が少ない」の注意・定義の文は残す。米国株は使わない
assert.match(comparison, /showSummaryCounts = true, onSummary \}: SimilarityComparisonDetailProps/)
assert.equal((comparison.match(/\{showSummaryCounts && <SummaryList /g) ?? []).length, 3)
assert.match(comparison, /hidden=\{!showSummaryCounts && !fewCandidates\}/)
assert.match(comparison, /\{fewCandidates && <span className="border border-amber-300 bg-amber-50 px-1\.5 text-amber-800">比較候補が少ないため参考値<\/span>\}/)
assert.match(comparison, /\{model\.sectorDistribution\.definition\}/)
assert.match(comparison, /近い銘柄 <span/)
assert.match(comparison, /#similar`\} className=/, '比較の表の銘柄へのリンクは類似局面のタブへ')
assert.doesNotMatch(comparison, /#ml`/)
// 過去の近い局面：同一・他・中央値の段を外し、「表示 N 件」「最新の類似局面」は 1 行で残す。米国株は今のまま
assert.match(analogs, /showSummaryCounts = true,\n\s+onSummary,/)
assert.match(analogs, /\{showSummaryCounts \? \(\n\s+<div className="mx-3 mt-3 grid grid-cols-2/)
assert.match(analogs, /表示 <b className="font-mono">\{data\.summary\.displayedCount\}<\/b>件 ・ 最新の類似局面 <span className="font-mono">\{data\.summary\.latestMatchEndDate \?\? '-'\}<\/span>/)
assert.match(usClient, /<HistoricalAnalogExplorer ticker=\{quote\.ticker\} market="US" analysisDate=\{analysisDate\} \/>/)
{
  const loading = similarKeyPoints(null, null)
  assert.deepEqual(loading.map((item) => item.label), ['33業種の分布と比べた位置', '比べた母集団', '過去の近い局面', '類似度の中央値'])
  assert.deepEqual(loading.map((item) => item.reason), ['読み込み中', '読み込み中', '検索すると出る（下の「過去の近い局面を検索」）', '検索すると出る（下の「過去の近い局面を検索」）'])
  const peer = {
    loading: false, error: null, sectorName: '機械',
    position: { above: 4, below: 2, typical: 2, total: 8 },
    coverage: { sectorPeers: 52, metricPercent: 93.4, candidates: 12 },
  }
  const summary = { matchCount: 38, displayedCount: 20, sameTickerCount: 6, otherTickerCount: 32, latestMatchEndDate: '2026-10-01', medianSimilarity: 0.46 }
  const ready = similarKeyPoints(peer, { started: true, loading: false, error: '', summary })
  assert.deepEqual(ready.map((item) => [item.value, item.sub]), [
    ['P75 超 4・P25 未満 2', '業種並み 2・比較できた 8 指標'],
    ['52 社', '33業種 機械・指標の充足 93%・類似候補 12 件'],
    ['38 件', '同一銘柄 6・他銘柄 32'],
    ['46%', '38 件の真ん中'],
  ])
  const empty = similarKeyPoints(
    { ...peer, position: { above: 0, below: 0, typical: 0, total: 0 }, coverage: { ...peer.coverage, sectorPeers: 0 } },
    { started: true, loading: false, error: '', summary: { ...summary, matchCount: 0, sameTickerCount: 0, otherTickerCount: 0, medianSimilarity: null } },
  )
  assert.deepEqual(empty.map((item) => item.value ?? item.reason), ['比べる業種の値が無い', '比べる業種の値が無い', '0 件', '該当が無い'])
  assert.equal(empty[2].sub, '指定条件に合う過去の近い局面は見つかりませんでした')
  // 読み直し中・失敗の間は、部品に残った前の数を出さない（Codex・見直し 12/30）
  assert.deepEqual(similarKeyPoints({ ...peer, loading: true }, null).slice(0, 2).map((item) => [item.value, item.reason]), [[null, '読み込み中'], [null, '読み込み中']])
  assert.deepEqual(similarKeyPoints({ ...peer, error: 'HTTP 500' }, null).slice(0, 2).map((item) => [item.value, item.reason]), [[null, 'HTTP 500'], [null, 'HTTP 500']])
  const failed = similarKeyPoints({ ...peer, position: null, coverage: null, error: 'HTTP 500' }, { started: true, loading: false, error: '過去の近い局面を検索できませんでした。', summary: null })
  assert.deepEqual(failed.map((item) => item.reason), ['HTTP 500', 'HTTP 500', '過去の近い局面を検索できませんでした。', '過去の近い局面を検索できませんでした。'])
  assert.ok(html(ready).includes('P75 超 4・P25 未満 2'))
}

// ---------- シナリオ ----------
// SDC の ScenarioTabBody のまま（新しいファイルから書く API の部品を読まない。S4d だけがこの関数の中を変える）
const scenario = slice(client, 'function ScenarioTabBody', 'const STOCK_TAB_BODIES')
inOrder(scenario, [
  '<TabHeading tab="scenario" />',
  '<ScenarioKeyPoints direction={direction} moves={moves} memos={memos} />',
  '<ScenarioProjectionChart',
  'showSummaryPanels={false}',
  'onDirectionSummary={setDirection}',
  '<StockMovePeriods ticker={ticker} analysisDate={analysisDate} onCount={setMoves} />',
  '<TradeScenarioNotebook',
  'onCount={setMemos}',
], 'scenario tab order')
assert.match(scenario, /onUseLatest=\{\(\) => ctx\.updateAnalysisDate\(null\)\}/)
assert.match(scenario, /context=\{\{\n\s+marketSegment: classifications\.marketSegment \?\? undefined,\n\s+marginType: ctx\.marginType \?\? undefined,\n\s+sector17: classifications\.sector17 \?\? undefined,\n\s+sector33: classifications\.sector33 \?\? undefined,\n\s+\}\}/)
assert.match(scenario, /selectedRange=\{null\}/)
assert.match(client, /^import \{ ScenarioKeyPoints, type ScenarioKeyPointsProps \} from '@\/components\/stock\/tabs\/scenario\/ScenarioKeyPoints'$/m)
assert.doesNotMatch(scenarioKeyPointsSource, /fetch\(|ScenarioProjection|TradeScenario/, '要点は表示だけ（読み込み・書き込みの部品を読まない）')
// 方向の割合の欄と「過去検証（保存値）」の欄は日本株だけ外す（B5）。ATR は図の下の 1 行。米国株は今のまま
assert.match(projection, /showSummaryPanels = true,\n\s+onDirectionSummary,/)
assert.match(projection, /\{showSummaryPanels && <DirectionSummaryPanel data=\{data\} \/>\}/)
assert.match(projection, /\{showSummaryPanels && <CalibrationStrip stats=\{data\.stats\} calibrationDate=\{data\.sourceDates\.calibration\} \/>\}/)
assert.match(projection, /\{!showSummaryPanels && data\.stats\.atrPct != null && \(\n\s+<p style=\{noteStyle\}>ATR \{data\.stats\.atrPct\.toFixed\(2\)\}%（値動きから計算）<\/p>/)
assert.match(projection, /periodLabel: `\$\{activeTab\.label\} \$\{activeTab\.note\}`/, '方向は下で選んだ期間')
assert.doesNotMatch(slice(usClient, '<ScenarioProjectionChart', '/>'), /showSummaryPanels/)
// 最上位カードの根拠とスコアの説明に、過去検証の的中率・lift を出さない（日本株の新しい画面だけ。見直し 12/30）
assert.match(projection, /hideValidation=\{!showSummaryPanels\}/)
assert.match(projection, /^const withoutValidation = \(evidence: string\[\]\) => evidence\.filter\(\(item\) => !item\.startsWith\('過去検証'\)\)$/m)
assert.match(projection, /const evidence = \(hideValidation \? withoutValidation\(scenario\.evidence\) : scenario\.evidence\)\.slice\(0, 4\)/)
// オーナー 12/30：新しく作るメモの本文に的中率・lift を入れない（日本株の新しい画面）。前のメモ・context は変えない
assert.match(slice(projection, 'thesis: [', '].join'), /`根拠: \$\{\(showSummaryPanels \? scenario\.evidence : withoutValidation\(scenario\.evidence\)\)\.join\(' \/ '\)\}`/)
assert.match(slice(projection, 'context: {', 'const res'), /scoreBreakdown: scenario\.scoreBreakdown,/)
// 説明文（ルール・AI）は過去検証の値を入力にするので、日本株の新しいメモは決まった一文（scenario.thesis）。米国株・商品は今のまま
assert.match(slice(projection, 'thesis: [', '].join'), /showSummaryPanels \? scenario\.narrative : scenario\.thesis,/)
assert.doesNotMatch(read('lib/stock-scenarios/projections.ts').slice(read('lib/stock-scenarios/projections.ts').indexOf("type: 'continuation'")), /thesis: '[^']*(過去検証|的中|lift)/i, '決まった一文に検証値の字は無い')
// オーナー 12/30：スコア寄与の「過去検証」は棒と点を残し、「過去検証を含む」と小さく書く
assert.match(projection, /値\/上限\{scenario\.scoreBreakdown\.some\(hideValidationPart\) && '・過去検証を含む'\}/, '検証値がある時だけ')
assert.match(projection, /const hideValidationPart = \(part: ScenarioScoreBreakdown\) => hideValidation && part\.key === 'historical_validation' && part\.availability === 'available'/, '判定不能の行は元の説明')
assert.match(projection, /detail=\{hideValidationPart\(part\) \? HIT_RATE_HIDDEN_REASON : part\.detail\}/)
// 画面の filter は作る側の根拠の字の先頭「過去検証」に頼る（lib/stock-scenarios/projections.ts）
assert.match(read('lib/stock-scenarios/projections.ts'), /\? `過去検証 的中\$\{Math\.round/)
assert.equal((projection.match(/title=\{detail\}/g) ?? []).length, 2, 'ScoreRow の 2 つの形とも')
// 件数は今の一覧の数（書く形は足さない）
assert.match(movePeriods, /onCount\?\.\(loading \? null : \{/)
assert.match(notebook, /onCount\?\.\(\{ loading, count: scenarios\.length, error \}\)/)
// S4d は読む・書く数を変えない（S4a の時と同じ fetch の数）
for (const [source, count, label] of [[notebook, 3, 'TradeScenarioNotebook'], [movePeriods, 1, 'StockMovePeriods'], [projection, 2, 'ScenarioProjectionChart'], [comparison, 1, 'SimilarityComparisonDetail'], [analogs, 2, 'HistoricalAnalogExplorer'], [mlInsights, 2, 'StockMlInsights']] as const) {
  assert.equal((source.match(/fetch\(/g) ?? []).length, count, label)
}
{
  const render = (props: Parameters<typeof ScenarioKeyPoints>[0]) => renderToStaticMarkup(createElement(ScenarioKeyPoints, props))
  const loading = render({ direction: null, moves: null, memos: null })
  assert.ok(loading.includes('方向（下で選んだ期間）') && loading.includes('読み込み中'))
  assert.ok(loading.includes(`${HIDDEN}（的中率・基準率・Lift・平均最大上昇・平均最大下落）`), '過去検証（保存値）はいつも「—」と理由')
  const ready = render({
    direction: { periodLabel: '週足 20営業日', status: 'ready', message: null, primary: 'up', totals: { up: 46.2, range: 30.8, down: 23 }, calibrationDate: '2026-11-01' },
    moves: { up: 2, down: 2 },
    memos: { loading: false, count: 2, error: '' },
  })
  for (const text of [
    '方向（下で選んだ期間：週足 20営業日）', '上昇 46%', '横ばい 31%・下落 23%・方向ごとの相対ウェイト（起きる確率ではない）・測り直す前の値も使った計算',
    `${HIDDEN}（的中率・基準率・Lift・平均最大上昇・平均最大下落。検証 2026-11-01）`,
    '一覧 4 件', '上昇 2・下落 2（大きい順に最大 8 件）・この銘柄の過去の事実', '2 件', '自分のメモ（DB に保存、端末をまたいで残る）',
  ]) assert.ok(ready.includes(text), text)
  const mixed = render({
    direction: { periodLabel: '日足 5営業日', status: 'ready', message: null, primary: 'mixed', totals: { up: 36, range: 34, down: 30 }, calibrationDate: null },
    moves: { up: 0, down: 0 },
    memos: { loading: false, count: 0, error: '' },
  })
  for (const text of ['方向は拮抗', '上昇 36%・横ばい 34%・下落 30%・方向ごとの相対ウェイト（起きる確率ではない）・測り直す前の値も使った計算', '0 件']) assert.ok(mixed.includes(text), text)
  const failed = render({
    direction: { periodLabel: '日足 5営業日', status: 'empty', message: '価格データが不足しているため、シナリオを表示できません。', primary: null, totals: null, calibrationDate: null },
    moves: null,
    memos: { loading: false, count: 0, error: 'HTTP 500' },
  })
  for (const text of ['価格データが不足しているため、シナリオを表示できません。', 'シナリオメモを読めませんでした（HTTP 500）']) assert.ok(failed.includes(text), text)
}

// シナリオのチャート：幅が変わったら全体を合わせ直す（390 から広げると右端に縮んでいた、オーナー 12/31）。自分で拡大・移動した後は戻さない
{
  const chartSource = readFileSync('components/stock/ScenarioProjectionChart.tsx', 'utf8')
  assert.match(chartSource, /applyOptions\(\{ width: containerRef\.current\.clientWidth \}\)\n\s+if \(!userMoved\) chartRef\.current\.timeScale\(\)\.fitContent\(\)/)
  assert.match(chartSource, /\['wheel', 'pointermove', 'touchmove'\] as const/, 'クリック・タップだけでは数えない')
  assert.match(chartSource, /event instanceof PointerEvent\) \|\| event\.buttons !== 0\) userMoved = true/, 'ボタンを押していない pointermove は数えない')
  assert.doesNotMatch(chartSource, /'pointerdown'|'touchstart'/)
  assert.match(chartSource, /removeEventListener\(name, markMoved\)/)
}
// オーナー 12/31：日本株の新しい画面は使わない AI の説明文を頼まない（llm=0）。米国株は今のまま。API は変えない
{
  const effect = slice(projection, 'const params = new URLSearchParams({', '}, [ticker, activeTab')
  assert.match(effect, /^\s+if \(!showSummaryPanels\) params\.set\('llm', '0'\)$/m, '行の頭から（// で外していない）')
  assert.match(projection, /^\s+showSummaryPanels = true,$/m, '既定は今のまま（米国株は AI に頼む）')
  assert.match(projection, /\}, \[ticker, activeTab, analysisDate, showActual, market, refreshNonce, showSummaryPanels\]\)/)
  assert.match(slice(client, '<ScenarioProjectionChart', '/>'), /showSummaryPanels=\{false\}/, '日本株の新しい画面だけ')
  assert.doesNotMatch(slice(usClient, '<ScenarioProjectionChart', '/>'), /showSummaryPanels/, '米国株は AI に頼むまま')
  // 見た目は変わらない：説明文は画面に描かず、使うのは米国株のメモの 1 か所だけ
  assert.equal((projection.match(/\bnarrative\b/g) ?? []).length, 2, '型の 1 か所と米国株のメモの 1 か所だけ（分割代入でも読まない）')
  assert.match(projection, /showSummaryPanels \? scenario\.narrative : scenario\.thesis,/)
  // シナリオの数字は変わらない：API は llm=0 なら頼まずにそのまま返し、頼む時も説明文だけを置きかえる
  const route = read('app/api/stock-scenario-projections/[ticker]/route.ts')
  assert.match(route, /&& request\.nextUrl\.searchParams\.get\('llm'\) !== '0'/)
  assert.equal((route.match(/\bllmEnabled\b/g) ?? []).length, 2, 'llm の値は説明文を頼むかだけに使う（数字を作る側へ渡さない）')
  assert.match(route, /if \(!enabled\) \{\n\s+return \{ projection, status: \{ attempted: false, used: false, model: config\.model, reason: 'disabled_by_query' \} \}/)
  assert.match(route, /scenarios: projection\.scenarios\.map\(\(scenario\) => \(\{\n\s+\.\.\.scenario,\n\s+narrative: narratives\[scenario\.id\] \?\? scenario\.narrative,\n\s+\}\)\),/)
  // 帯の字は API の答えどおり（頼まなければ「ルールベース説明」）
  assert.match(projection, /data\.llmNarrative\?\.used \? `AI説明 \$\{data\.llmNarrative\.model\}` : 'ルールベース説明',/)
}

console.log('stock tabs ML / 類似局面 / シナリオ tests passed')
