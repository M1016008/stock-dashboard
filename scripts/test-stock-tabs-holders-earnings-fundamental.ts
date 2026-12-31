// 大口投資家・決算・材料・財務のタブ（S4c）。要点の段は純な関数を renderToStaticMarkup で描き、画面の並びはソースを読んで確かめる。
// 前からの確かめ（scripts/test-stock-decision-summary.ts から S4a で移した分）も続ける。DB は開かない
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { KeyPoints, type KeyPoint } from '@/components/stock/tabs/StockTabFrame'
import { holderKeyPoints } from '@/components/stock/tabs/HoldersTab'
import { earningsKeyPoints } from '@/components/stock/tabs/EarningsTab'
import { ShikihoOverviewSection } from '@/components/stock/tabs/shikiho/ShikihoParts'
import { comparedForecastMetrics, latestForecastRevisions, type ForecastRevisionState } from '@/components/stock/FinancialPerformanceTimeline'
import { FundamentalSummaryBoard, useFundamentalGlance } from '@/components/stock/fundamentals/FundamentalSummaryBoard'
import { stockLargeHolderFailureMessage, type StockLargeHolderSummary } from '@/components/large-holders/StockLargeHolders'
import type { SnapshotInfo } from '@/components/stock/tabs/earnings/earnings-summary'
import type { ShikihoInfo, StockMarginInfo } from '@/components/stock/tabs/types'
import type { FinancialPerformanceTimelineReadModel } from '@/lib/financial-performance-timeline'

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
const holdersTab = read('components/stock/tabs/HoldersTab.tsx')
const earningsTab = read('components/stock/tabs/EarningsTab.tsx')
const fundamentalTab = read('components/stock/tabs/FundamentalTab.tsx')
const shikihoSource = read('components/stock/tabs/shikiho/ShikihoParts.tsx')
const largeHoldersSource = read('components/large-holders/StockLargeHolders.tsx')
const timelineSource = read('components/stock/FinancialPerformanceTimeline.tsx')
const boardSource = read('components/stock/fundamentals/FundamentalSummaryBoard.tsx')
const summarySource = read('components/stock/StockDecisionSummary.tsx')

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
const render = (items: KeyPoint[]) => renderToStaticMarkup(createElement(KeyPoints, { items }))
const html = (node: ReactNode) => renderToStaticMarkup(createElement('div', null, node))

// ---- 大口投資家：要点（信用倍率・買残売残の増減・大口保有・直近 90 日）→ 失敗の 1 行 → 大口保有の表 → 会社情報への 1 行
inOrder(holdersTab, ['<TabHeading tab="holders"', '<KeyPoints', '信用残は現在情報のため、過去の短期判断には含めていません。', 'data-margin-error', '<StockLargeHolders', 'href="#company"'], 'holders tab order')
assert.match(holdersTab, /const marginRead = useStockTabRead\(ctx\.load, 'margin'\)/, '信用残は大口のタブだけが読む（useStockTabData は変えない）')
assert.match(holdersTab, /: marginRead\.error && \(/, '読めなかった時（500 など）は失敗の 1 行')
assert.match(holdersTab, /showCounts=\{false\} onData=\{onHolderData\} \/>/, '数の 2 行は要点へ')
assert.match(holdersTab, /財務 › 会社情報へ →<\/a>/)
assert.doesNotMatch(holdersTab, /<MarginInfoCard/)
// ②の部品：既定は今のまま（数の 2 行を出す）。onData は読めた数だけ渡す
assert.match(largeHoldersSource, /showCounts = true, onData \}/)
assert.match(largeHoldersSource, /const shownData = analysisParamsReady && !analysisDate \? data : null/)
assert.match(largeHoldersSource, /useEffect\(\(\) => \{ onData\?\.\(shownData, shownFailure\) \}, \[onData, shownData, shownFailure\]\)/)
// 下の欄と要点の段は同じ言葉（stockLargeHolderFailureMessage の 1 か所）
assert.match(largeHoldersSource, /<p>\{stockLargeHolderFailureMessage\(/)
inOrder(slice(largeHoldersSource, '{showCounts && <>', '</>}'), ['data-holder-summary', 'data-holder-activity-summary'], 'counts rows behind showCounts')

const margin: StockMarginInfo = {
  latest: { marginType: '貸借', asOfDate: '2026-11-07', longMargin: 1_240_000, shortMargin: 360_000, longChange: -120_000, shortChange: 40_000, creditRatio: 3.42, shortRatio: null },
  history: [],
}
const holders: StockLargeHolderSummary = {
  currentState: 'CURRENT', certificationAsOf: '2026-11-10', activityWindowEnd: '2026-11-10', totalObservedHolders: 7,
  holderCountByClass: { INSTITUTIONAL: 5, INDIVIDUAL: 1, OTHER: 1, UNCLASSIFIED: 0 },
  activityCounts: { NEW_5PCT: 1, INCREASE: 2, DECREASE: 1, EXIT_5PCT: 0 },
}
const ready = { loading: false, data: margin, error: '' }
{
  const out = render(holderKeyPoints({ analysisDate: null, margin: ready, fallbackType: null, holders }))
  assert.match(out, /3\.42<\/span> 倍/)
  assert.match(out, /貸借・基準週 11\/7/)
  assert.match(out, /<span class="down">−12\.0万<\/span>・<span class="up">\+4\.00万<\/span> 株/, '万株、増は赤・減は青')
  assert.match(out, /残高 買 124\.0万・売 36\.0万 株/)
  assert.match(out, /7<\/span> 人・社/)
  assert.match(out, /機関 5・個人 1・その他 1（0 株を除く）/)
  assert.match(out, /NEW 1・買増 2・減少 1/)
  assert.match(out, /EXIT 0・11\/10 まで/)
  assert.doesNotMatch(out, /更新を保留中の数/)
}
{
  const out = render(holderKeyPoints({ analysisDate: null, margin: ready, fallbackType: null, holders: { ...holders, currentState: 'CURRENT_STATE_BLOCKED_BY_SOURCE' } }))
  assert.match(out, /text-\[#92400e\]">更新を保留中の数/)
}
{
  const none = { ...holders, totalObservedHolders: 0, holderCountByClass: { INSTITUTIONAL: 0, INDIVIDUAL: 0, OTHER: 0, UNCLASSIFIED: 0 }, activityCounts: { NEW_5PCT: 0, INCREASE: 0, DECREASE: 0, EXIT_5PCT: 0 } }
  const out = render(holderKeyPoints({ analysisDate: null, margin: ready, fallbackType: null, holders: none }))
  assert.match(out, />無し</)
  assert.match(out, /大量保有の報告が無い（EDINET・開示基準 11\/10）/)
  assert.match(out, /報告が無いので数えられない/)
}
{
  const past = render(holderKeyPoints({ analysisDate: '2026-06-30', margin: ready, fallbackType: null, holders }))
  assert.equal(past.match(/>—</g)?.length, 4, '過去の日は 4 つとも「—」')
  assert.equal(past.match(/信用残は現在情報のため/g)?.length, 2)
  assert.equal(past.match(/大口保有は現在情報のため/g)?.length, 2)
  const loading = render(holderKeyPoints({ analysisDate: null, margin: { loading: true, data: null, error: '' }, fallbackType: '信用', holders: null }))
  assert.match(loading, /読み込み中</)
  assert.equal(loading.match(/読み込み中</g)?.length, 4, '読み込み中は 4 つとも「読み込み中」')
  // 読めない時は下の欄と同じ言葉（オーナー 12/31：設定されていない時も「読み込み中」のままだった）
  for (const [failure, text] of [['NOT_CONFIGURED', '大口保有データはまだ設定されていません'], ['NO_DATA', '大口保有データはまだありません'], ['ERROR', '大口保有を読み込めませんでした']] as const) {
    const out = render(holderKeyPoints({ analysisDate: null, margin: ready, fallbackType: null, holders: null, holderFailure: failure }))
    assert.equal(out.split(text).length - 1, 2, `${failure} の言葉が大口の 2 つに出る`)
    assert.doesNotMatch(out, /読み込み中/)
    assert.equal(stockLargeHolderFailureMessage(failure).startsWith(text), true)
  }
  const failed = render(holderKeyPoints({ analysisDate: null, margin: { loading: false, data: null, error: 'HTTP 500' }, fallbackType: null, holders }))
  assert.equal(failed.match(/信用残を読み込めなかった/g)?.length, 2)
  const missing = render(holderKeyPoints({ analysisDate: null, margin: { loading: false, data: null, error: '' }, fallbackType: null, holders }))
  assert.equal(missing.match(/信用残のデータが無い/g)?.length, 2, '404 は「データが無い」')
  // 最初の週など、増減が両方無い：「—・— 株」にせず「—」と理由
  const firstWeek = render(holderKeyPoints({ analysisDate: null, margin: { ...ready, data: { ...margin, latest: { ...margin.latest!, longChange: null, shortChange: null } } }, fallbackType: null, holders }))
  assert.match(firstWeek, /買残・売残の増減<\/dt><dd[^>]*>—<\/dd><dd[^>]*>前の週の値が無い</)
  assert.doesNotMatch(firstWeek, /—・—/)
}

// ---- 決算・材料：要点（次回決算・前回の発表・直近の予想修正・四季報の見出し）→ 四季報の記事（たたむ）→ 業績タイムライン
inOrder(earningsTab, ['<TabHeading tab="earnings"', '<KeyPoints', '決算予定は現在情報のため、過去分析モードでは非表示にしています。', 'id="stock-shikiho"', '<FoldedPart title="四季報：業績展望・注目点"', 'part="articles"', '<FinancialPerformanceTimeline ticker={ticker} analysisDate={analysisDate} onRevisions={setRevisions} />'], 'earnings tab order')
assert.match(earningsTab, /if \(focus !== 'shikiho'\) return\n\s+const target = document\.getElementById\('stock-shikiho'\)\n\s+const details = target\?\.querySelector\('details'\)\n\s+if \(details\) details\.open = true\n\s+target\?\.scrollIntoView\(\{ behavior: 'auto', block: 'start' \}\)\n\s+onFocused\(\)/, '古い #shikiho は記事を開いて動かす')
assert.match(earningsTab, /useEarningsSnapshot\(analysisDate \? null : ticker\)/, '過去の日は決算予定を読まない')
assert.match(earningsTab, /会社四季報の数字と記事は現在情報のため/)
assert.doesNotMatch(earningsTab, /<EarningsCard/)
assert.doesNotMatch(timelineSource, />直近の予想修正</, 'タイムラインの「直近の予想修正」の行は要点へ移した')
assert.match(timelineSource, /onRevisions\?\.\(loading \? \{ status: 'loading', revisions: \[\], compared: 0 \}/)

const snapshot: SnapshotInfo = {
  ticker: '7203.T', date: '2026-12-30', earningsLastDate: '2026-11-07', earningsNextDate: '2099-02-06',
  earningsNextDateKind: 'confirmed', earningsLastActualTime: '13:25', earningsNextTime: '15:00', earningsNextTimeKind: 'predicted',
  earningsNextPredictedTime: '15:00', earningsNextPredictionSampleCount: 8, earningsNextPredictionModeCount: 6,
}
const shikiho = { ticker: '7203.T', source: '会社四季報CSV', profile: { headline1: '【増額】', headline2: '【新工場】', issueLabel: '2026年4集' } } as unknown as ShikihoInfo
const revisions: ForecastRevisionState = {
  status: 'ready',
  revisions: [
    { period: 'FY2027', metric: '営業利益', ratePercent: 8.2, publishedAt: '2026-11-07T06:30:00.000Z' },
    { period: 'FY2027', metric: '売上高', ratePercent: 3.1, publishedAt: '2026-11-07T06:30:00.000Z' },
    { period: 'FY2028', metric: 'EPS', ratePercent: -2, publishedAt: '2026-11-07T06:30:00.000Z' },
  ],
  compared: 5,
}
{
  const out = render(earningsKeyPoints({ analysisDate: null, snapshot: { data: snapshot, loading: false, failed: false }, revisions, shikiho, shikihoLoading: false }))
  assert.match(out, /2\/6<span[^>]+>確定<\/span>/)
  assert.match(out, /あと \d+ 日（暦日）・15:00頃（予想時刻）・過去8回のうち6回が15:00前後に開示/, '時刻と根拠も下の行に残す')
  assert.match(out, />11\/7</)
  assert.match(out, /\d+ 日前（暦日）・13:25 に開示/)
  assert.match(out, /営業利益 <span class="num up">\+8\.20%<\/span>/)
  assert.match(out, /FY2027・11\/7 公表/)
  assert.match(out, /・売上高 <span class="num up">\+3\.10%<\/span>/)
  assert.match(out, /・FY2028 EPS <span class="num down">−2\.00%<\/span>/)
  assert.match(out, /（会社の予想）/)
  assert.match(out, /【増額】・【新工場】/)
  assert.match(out, /2026年4集/)
}
{
  // 比べられる予想が無い時は「修正なし」と言わず「—」と理由。比べた上で修正が無い時だけ「修正なし」（Codex 12/30）
  const none = render(earningsKeyPoints({ analysisDate: null, snapshot: { data: null, loading: false, failed: false }, revisions: { status: 'ready', revisions: [], compared: 0 }, shikiho: null, shikihoLoading: false }))
  assert.equal(none.match(/決算日情報は未取得/g)?.length, 2)
  assert.doesNotMatch(none, /修正なし/)
  assert.match(none, /比べる前の予想が無い/)
  const unchanged = render(earningsKeyPoints({ analysisDate: null, snapshot: { data: null, loading: false, failed: false }, revisions: { status: 'ready', revisions: [], compared: 2 }, shikiho: null, shikihoLoading: false }))
  assert.match(unchanged, />修正なし<[^]*会社の予想 2 項目の最新を、その前の予想と比べた/)
  // 読み直している間・読めなかった時は、前の決算日を出さない（Codex 12/30）
  const reloading = render(earningsKeyPoints({ analysisDate: null, snapshot: { data: snapshot, loading: true, failed: false }, revisions, shikiho, shikihoLoading: false }))
  assert.doesNotMatch(reloading, /2\/6<span/)
  assert.equal(reloading.match(/読み込み中/g)?.length, 2)
  const snapshotFailed = render(earningsKeyPoints({ analysisDate: null, snapshot: { data: null, loading: false, failed: true }, revisions, shikiho, shikihoLoading: false }))
  assert.equal(snapshotFailed.match(/決算日を読めなかった/g)?.length, 2)
  assert.match(none, />未収録</)
  const loading = render(earningsKeyPoints({ analysisDate: null, snapshot: { data: null, loading: true, failed: false }, revisions: { status: 'loading', revisions: [], compared: 0 }, shikiho: null, shikihoLoading: true }))
  assert.equal(loading.match(/読み込み中/g)?.length, 4)
  const failed = render(earningsKeyPoints({ analysisDate: null, snapshot: { data: snapshot, loading: false, failed: false }, revisions: { status: 'error', revisions: [], compared: 0 }, shikiho, shikihoLoading: false }))
  assert.match(failed, /業績タイムラインを取得できなかった/)
  const past = render(earningsKeyPoints({ analysisDate: '2026-06-30', snapshot: { data: snapshot, loading: false, failed: false }, revisions, shikiho, shikihoLoading: false }))
  assert.equal(past.match(/決算予定は現在情報のため/g)?.length, 2)
  assert.match(past, /四季報は現在情報のため/)
  assert.doesNotMatch(past, /【増額】/)
}
{
  // 予想修正：FY の会社予想・翌期予想だけ、据え置き（0.00%）は数えず、公表日の新しい順に最大 3 件（選んだ期間種別・年数によらない）
  const value = (ratePercent: number | null, publishedAt = '2026-11-07') => ({ value: 1, unit: 'JPY', publishedAt, revision: ratePercent == null ? null : { previousValue: 1, previousPublishedAt: '2026-08-01', ratePercent } })
  const period = (label: string, pointType: string, metrics: Record<string, unknown>) => ({ key: label, label, pointType, metrics: { revenue: null, operating_profit: null, eps_basic: null, ...metrics } })
  const model = {
    modes: {
      FY: { periods: [
        period('FY2026', 'actual', { revenue: value(5, '2026-12-01') }),
        period('FY2027 会社予想', 'forecast', { revenue: value(3.1, '2026-05-10'), operating_profit: value(8.2, '2026-08-07'), eps_basic: value(null) }),
        period('FY2028 翌期予想', 'forecast', { revenue: value(0, '2026-12-20'), operating_profit: value(-0.004, '2026-12-20'), eps_basic: value(-2, '2026-11-07') }),
      ] },
      Q: { periods: [period('Q 予想', 'forecast', { revenue: value(99, '2026-12-25') })] },
    },
  } as unknown as FinancialPerformanceTimelineReadModel
  assert.deepEqual(latestForecastRevisions(model).map((item) => `${item.period} ${item.metric} ${item.ratePercent}`), ['FY2028 EPS -2', 'FY2027 営業利益 8.2', 'FY2027 売上高 3.1'], '据え置きの 0.00% は数えず、新しい順')
  const unchanged = { modes: { FY: { periods: [period('FY2027 会社予想', 'forecast', { revenue: value(0), operating_profit: value(0.001) })] } } } as unknown as FinancialPerformanceTimelineReadModel
  assert.deepEqual(latestForecastRevisions(unchanged), [], '据え置きだけなら「修正なし」')
  assert.deepEqual(latestForecastRevisions(null), [])
  // 比べられた予想の数（実績・前の予想が無い項目は数えない）
  assert.equal(comparedForecastMetrics(model), 5)
  assert.equal(comparedForecastMetrics(unchanged), 2)
  assert.equal(comparedForecastMetrics(null), 0)
}
{
  // 四季報：財務のタブは数字（metrics）、決算・材料のタブは記事（articles）。どちらもたたんだ中
  const profile = { headline1: '【増額】', description1: '本文 1', headline2: '【新工場】', description2: '本文 2', issueLabel: '2026年4集', releaseDate: '2026-09-18', forecastPer: 12.3, actualPbr: 1.1, forecastRoe: 9.8, dividendYield: 2.5 }
  const info = { ticker: '7203.T', source: '会社四季報CSV', profile } as unknown as ShikihoInfo
  const metrics = html(createElement(ShikihoOverviewSection, { info, loading: false, part: 'metrics' }))
  const articles = html(createElement(ShikihoOverviewSection, { info, loading: false, part: 'articles' }))
  assert.match(metrics, /四季報サマリー/)
  assert.match(metrics, /予想PER/)
  assert.doesNotMatch(metrics, /業績展望・注目点|【増額】/)
  assert.match(articles, /業績展望・注目点/)
  assert.match(articles, /【増額】/)
  assert.doesNotMatch(articles, /四季報サマリー|予想PER/)
  for (const out of [metrics, articles]) {
    assert.match(out, /収録号/)
    assert.match(out, /発売日/)
  }
}
const shikihoOverview = slice(shikihoSource, 'function ShikihoOverviewSection', 'function ShikihoArticle')
assert.doesNotMatch(shikihoOverview, /profile\.companyFeature|profile\.consolidatedBusiness/, '特色・連結事業は上のカードだけ（重ねて出さない）')
assert.doesNotMatch(shikihoOverview, /<details|<summary/, 'たたむのはタブの FoldedPart')
assert.doesNotMatch(shikihoOverview, /clampLines=\{3\}/)
assert.doesNotMatch(shikihoOverview, /index="0\d"/, 'Shikiho sections read by headings and rules, not ordinal numbers')

// ---- 財務：要点（5軸の現在地、タブで 1 回読む）→ 5 つの切り替え → 四季報の数字（たたむ）→ 会社情報（一番下）
const fundamentalWorkspace = slice(fundamentalTab, 'function FundamentalWorkspace', 'function OverviewCompanyDetails')
inOrder(fundamentalWorkspace, ['サマリー', '業績', '財務', 'バリュエーション', '株主還元'].map((label) => `label: '${label}'`), 'fundamental tab order')
assert.equal((fundamentalWorkspace.match(/\{ id: '/g) ?? []).length, 5)
assert.match(fundamentalWorkspace, /h-11[^\n]+sm:h-9/)
assert.doesNotMatch(fundamentalWorkspace, /label: '企業情報'/)
assert.doesNotMatch(fundamentalWorkspace, /active === 'company'/)
assert.match(fundamentalWorkspace, /fundamentalBoard=\{board\}/)
const fundamentalBody = slice(fundamentalTab, 'function FundamentalTabBody', 'export {')
inOrder(fundamentalBody, ['<TabHeading tab="fundamental"', '<KeyPoints', '<FundamentalWorkspace', '<FoldedPart title="四季報の数字"', 'part="metrics"', 'id="company-info"', '<OverviewCompanyDetails'], 'fundamental body order')
assert.equal(fundamentalBody.match(/useFundamentalGlance\(/g)?.length, 1, '要点はタブで 1 回読む')
assert.match(fundamentalBody, /board=\{\{ showGlance: false, shared: glance\.shared \}\}/, 'サマリーの 5軸の段は外し、読んだ値を渡す')
assert.match(fundamentalBody, /ctx\.selectFundamentalTab\('summary'\)\n\s+setJumpTo\(item\.id\)/, '押すとサマリーへ替える')
assert.match(fundamentalBody, /if \(!jumpTo \|\| ctx\.fundamentalTab !== 'summary'\) return\n\s+document\.getElementById\(`fundamental-axis-\$\{jumpTo\}`\)\?\.scrollIntoView/, '替えた後に節へ動く')
assert.match(fundamentalBody, /active=\{ctx\.fundamentalTab\}\n\s+onSelect=\{ctx\.selectFundamentalTab\}\n\s+revealOnChange=\{ctx\.revealOnChange\}/)
assert.match(fundamentalBody, /<OverviewCompanyDetails ticker=\{ticker\} analysisDate=\{analysisDate\} initiallyExpanded=\{focus === 'company'\} \/>/)
assert.match(fundamentalBody, /if \(focus !== 'company'\) return\n\s+document\.getElementById\('company-info'\)\?\.scrollIntoView\(\{ behavior: 'auto', block: 'start' \}\)\n\s+onFocused\(\)/)
assert.match(fundamentalTab, /const \[expanded, setExpanded\] = useState\(initiallyExpanded\)/)
assert.match(fundamentalTab, /<CompanyInformationDetail ticker=\{ticker\} analysisDate=\{analysisDate\} \/>/)
// サマリーの部品：既定は今のまま（5軸の段を出し、自分で読む）
// 財務の要点：値が無い・読み込み中・失敗はボタンにせず「—」と理由（Codex 12/30）
assert.match(fundamentalBody, /value: item\.unavailable \|\| \(glance\.failed && item\.id !== 'safety'\) \? null : \(/)
assert.match(fundamentalBody, /reason: item\.value === '読み込み中' \? '読み込み中' : item\.value === '取得不可' \? '財務の詳細を読み込めなかった'\n\s+: glance\.failed && item\.id !== 'safety' \? '財務の概要を読み込めなかった' : item\.value !== '—' \? item\.value : '決算の値が無い',/)
assert.match(boardSource, /showGlance = true,/)
assert.match(boardSource, /\{showGlance && <div [^\n]+aria-label="5軸の現在地">/)
assert.match(boardSource, /useRemote<FinancialDetailReadModel>\(shared \? null : detailUrl\('\/api\/financial-detail'/)
assert.match(summarySource, /onSelectTab=\{onSelectFundamentalTab\}\n\s+\{\.\.\.fundamentalBoard\}/)
{
  const props = { ticker: '7203.T', analysisDate: null, financial: null, loading: true, failed: false, financialAsOf: '2026-12-30' }
  assert.match(renderToStaticMarkup(createElement(FundamentalSummaryBoard, props)), /5軸の現在地/)
  assert.doesNotMatch(renderToStaticMarkup(createElement(FundamentalSummaryBoard, { ...props, showGlance: false })), /5軸の現在地/)
  function GlanceProbe() {
    const glance = useFundamentalGlance('7203.T', null)
    return createElement(KeyPoints, { items: glance.items.map((item) => ({ label: item.label, value: item.value, sub: item.sub })) })
  }
  const out = renderToStaticMarkup(createElement(GlanceProbe))
  inOrder(out, ['成長', '収益性', '財務安全性', '株価の位置', '株主還元'], 'glance key points')
  assert.match(out, /md:grid-cols-5/)
  assert.equal(out.match(/読み込み中/g)?.length, 5)
}

// 同じ中身を 2 回出さない：決算予定・四季報の記事は決算・材料だけ、四季報の数字・会社情報は財務だけ、大口保有は大口投資家だけ
assert.doesNotMatch(fundamentalTab + holdersTab, /<EarningsCard|earningsKeyPoints|part="articles"/)
assert.doesNotMatch(earningsTab + holdersTab, /<OverviewCompanyDetails|<CompanyInformationDetail|part="metrics"/)
assert.doesNotMatch(earningsTab + fundamentalTab, /<StockLargeHolders|<MarginInfoCard/)

console.log('stock tabs 大口投資家 / 決算・材料 / 財務 tests passed')
