// ML予測・類似局面・シナリオのタブ。S4a では今の部品を移した先で、前からの確かめ（scripts/test-stock-decision-summary.ts から移した分）だけ。
// S4d が要点の段・的中率などの「—」と理由・シナリオの確かめをここに足す。DB は開かない
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
const client = read('app/stock/[ticker]/StockDetailClient.tsx')
const mlTab = read('components/stock/tabs/MlTab.tsx')
const similarTab = read('components/stock/tabs/SimilarTab.tsx')
const shortTermSource = read('components/stock/tabs/ml/ShortTermCheck.tsx')
const planSource = read('components/stock/tabs/ml/PhysicalTradePlanCards.tsx')
const mlInsights = read('components/stock/StockMlInsights.tsx')
const physicsPanel = read('components/stock/PhysicsAnalysisPanel.tsx')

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

// ML予測：短期チェック（今の概要の判断シートの行）→ 観察プラン → 値動きの近い銘柄・過去の ML 予測
inOrder(mlTab, ['<TabHeading tab="ml" />', '<ShortTermCheck', '<PhysicalTradePlanPart ticker={ticker} analysisDate={analysisDate} />', '<StockMlInsights ticker={ticker} analysisDate={analysisDate} showPhysicsPanel={false} loadSimilars={loadSimilars} />'], 'ML tab order')
// 物理ステータスは SMA Dynamics のタブに出す（日本株の個別銘柄だけ）。米国株・商品は今のまま ML の部品の中
assert.match(mlInsights, /showPhysicsPanel = true,/)
assert.match(mlInsights, /\{showPhysicsPanel && data\?\.physicsAnalysis && <PhysicsAnalysisPanel analysis=\{data\.physicsAnalysis\} \/>\}/)
assert.match(mlInsights, /import \{ PhysicsAnalysisPanel \} from '@\/components\/stock\/PhysicsAnalysisPanel'/)
assert.doesNotMatch(mlInsights, /^function PhysicsAnalysisPanel/m, '物理ステータスの部品は 1 つのファイルだけ')
assert.match(physicsPanel, /^function PhysicsAnalysisPanel\(/m)
assert.match(read('app/us/stock/[ticker]/UsStockDetailClient.tsx'), /<StockMlInsights ticker=\{quote\.ticker\} market="US" analysisDate=\{analysisDate\} \/>/)
assert.match(read('app/commodities/[market]/[ticker]/page.tsx'), /<StockMlInsights ticker=\{metric\.ticker\} \/>/)
// 親で読んだ類似を渡したときは自分では読まない（同じ URL を 2 回読まない）
assert.match(mlInsights, /loadSimilars \? loadSimilars\(\) as Promise<Partial<ApiResponse>> : requiredJson<Partial<ApiResponse>>\(`\$\{similarEndpoint\}\?\$\{similarParams\.toString\(\)\}`\)/)
assert.match(mlInsights, /\}, \[analysisDate, loadSimilars, market, ticker\]\)/)

// 短期チェック・根拠と条件：中身は今のまま。自分で API を読まない
const shortTerm = slice(shortTermSource, 'function ShortTermCheck', 'export {')
assert.doesNotMatch(shortTermSource, /fetch\(/)
assert.match(shortTerm, /const combinedLoading = summaryLoading \|\| stageLoading \|\| physicalLoading/)
assert.match(shortTerm, /const ml = similarsRead\.data/)
assert.match(shortTerm, /data-overview-signal-row/)
assert.match(shortTerm, /shortTerm\.reading/)
// 短期/中期の根拠の一文化は JP/US 共通の technical-view（JP はそれを呼んで reading を作る）
assert.match(shortTermSource, /shortTermSideReading\('短期', shortSide\)/)
const signalDisclosure = shortTerm.slice(shortTerm.indexOf('<SheetRow label="根拠と条件"'))
assert.ok(shortTerm.includes('<SheetRow label="根拠と条件"'), 'Evidence and conditions live in one sheet row')
assert.match(signalDisclosure, /aria-expanded=\{showSignalDetails\}/)
assert.match(signalDisclosure, /aria-controls=\{signalDetailsId\}/)
assert.match(signalDisclosure, /id=\{signalDetailsId\} hidden=\{!showSignalDetails\}/)
assert.match(signalDisclosure, /shortTerm\.sides\.map/, 'Short/mid evidence keeps every side')
assert.match(signalDisclosure, /aria-label="見方が変わる条件"/)
assert.match(signalDisclosure, /<ConditionList conditions=\{changeConditions\} \/>/)
assert.match(signalDisclosure, /<ConditionList conditions=\{shortTerm\.conditions\} \/>/)

// 観察プラン：/api/stock-physical-plan は ML予測のタブだけが 1 回読む
assert.equal((planSource.match(/fetch\(`\/api\/stock-physical-plan\//g) ?? []).length, 1)
assert.match(planSource, /return <PhysicalTradePlanCards loading=\{planLoading\} error=\{planError\} plan=\{plan\} \/>/)
const physicalPlanCards = slice(planSource, 'function PhysicalTradePlanCards', 'function tradePlanToneStyle')
assert.doesNotMatch(physicalPlanCards, /tone\.background|rgba\(245, 158, 11/, 'Observation plans do not use an amber/tone fill')
assert.doesNotMatch(physicalPlanCards, /<details|<summary/, 'The plan row toggles candidates inline instead of spending a separate row on a <details> summary')
assert.match(physicalPlanCards, /aria-expanded=\{open\}/, 'Candidates and verification dates open from a button inside the condition line')
assert.match(physicalPlanCards, /aria-controls=\{detailsId\}/)
assert.match(physicalPlanCards, /lg:grid-cols-\[6rem_minmax\(0,1\.5fr\)_minmax\(0,\.9fr\)_minmax\(0,1\.3fr\)\]/, 'Plan rows use one compact 4-column row on wide screens')
{
  const planVisible = physicalPlanCards.slice(0, physicalPlanCards.indexOf('{open && ('))
  assert.doesNotMatch(planVisible, /\{horizon\.suggestion\.stance\}/, 'The stance sentence only repeats the chips and headline; it lives in the expanded detail')
}
assert.doesNotMatch(physicalPlanCards, /text-\[(?:8|9|10)px\]/)

// 類似局面：同業・財務の比較 → 過去の近い局面（今の「類似・比較」の上の 2 つ）
inOrder(similarTab, ['<TabHeading tab="similar" />', '<SimilarityComparisonDetail ticker={ctx.ticker} analysisDate={ctx.analysisDate} />', '<HistoricalAnalogExplorer ticker={ctx.ticker} analysisDate={ctx.analysisDate} />'], 'similar tab order')
assert.doesNotMatch(similarTab, /<StockMlInsights/, '値動きの近い銘柄は ML予測のタブ（同じ中身を 2 回出さない）')

// シナリオ：SDC の ScenarioTabBody のまま（新しいファイルから書く API の部品を読まない。S4d だけがこの関数の中を変える）
const scenario = slice(client, 'function ScenarioTabBody', 'const STOCK_TAB_BODIES')
inOrder(scenario, ['<TabHeading tab="scenario" />', '<ScenarioProjectionChart', '<StockMovePeriods ticker={ticker} analysisDate={analysisDate} />', '<TradeScenarioNotebook'], 'scenario tab order')
assert.match(scenario, /onUseLatest=\{\(\) => ctx\.updateAnalysisDate\(null\)\}/)
assert.match(scenario, /context=\{\{\n\s+marketSegment: classifications\.marketSegment \?\? undefined,\n\s+marginType: ctx\.marginType \?\? undefined,\n\s+sector17: classifications\.sector17 \?\? undefined,\n\s+sector33: classifications\.sector33 \?\? undefined,\n\s+\}\}/)
assert.match(scenario, /selectedRange=\{null\}/)

console.log('stock tabs ML / 類似局面 / シナリオ tests passed')
