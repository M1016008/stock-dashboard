// 個別銘柄の 8 つのタブの枠（S4a）。並び・古い URL の送り先・API を 1 回ずつ・role と 44px・要点の段・たたむ行・過去の日の注意。
// DB は開かない。部品は renderToStaticMarkup で描き、画面の並びはソースを読んで確かめる（scripts/test-stock-summary.ts と同じ書き方）
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { STOCK_TABS, resolveStockTab, stockTabHash, stockTabUrl } from '@/components/stock/tabs/stock-tabs'
import { StockTabsNav } from '@/components/stock/tabs/StockTabsNav'
import { FoldedPart, KeyPoints, TabHeading } from '@/components/stock/tabs/StockTabFrame'
import { stockTabDataUrl, useStockTabData, type StockTabLoad } from '@/components/stock/tabs/useStockTabData'
import { SMA_LINK_PARAMS } from '@/lib/sma-dynamics-link'

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
const client = read('app/stock/[ticker]/StockDetailClient.tsx')
const tabsDir = 'components/stock/tabs'
function listFiles(dir: string): string[] {
  return readdirSync(new URL(`../${dir}`, import.meta.url)).flatMap((name) => {
    const path = `${dir}/${name}`
    return statSync(new URL(`../${path}`, import.meta.url)).isDirectory() ? listFiles(path) : [path]
  })
}
const tabFiles = listFiles(tabsDir).filter((file) => /\.tsx?$/.test(file))
const tabSources = new Map(tabFiles.map((file) => [file, read(file)]))
const tab = (name: string) => {
  const source = tabSources.get(`${tabsDir}/${name}`)
  assert.ok(source, `${name} がある`)
  return source
}

// 1. 8 つの並びと名前（⑤ の見本 02 案 A）。予測のタブは ML予測とシナリオだけ
assert.deepEqual(STOCK_TABS.map((definition) => definition.id), ['sma', 'chart', 'ml', 'similar', 'holders', 'earnings', 'fundamental', 'scenario'])
assert.deepEqual(STOCK_TABS.map((definition) => definition.label), ['SMA Dynamics', '2年足', 'ML予測', '類似局面', '大口投資家', '決算・材料', '財務', 'シナリオ'])
assert.deepEqual(STOCK_TABS.filter((definition) => definition.prediction).map((definition) => definition.id), ['ml', 'scenario'])
assert.equal(STOCK_TABS.find((definition) => definition.id === 'similar')?.kind, '過去の似た局面を並べたもの（その後の予測ではない）')

// 2. 古い URL の送り先（S4 計画 2-3）
const open = (hash: string, search = '') => resolveStockTab(hash, search)
assert.deepEqual(open(''), { tab: 'sma', fundamentalTab: 'summary', focus: null, rewrite: null }, 'ハッシュなし（「戻る」で最初の URL に戻ったときも）は最初のタブ（REVIEW_BACKLOG 12/30 の readTab の行）')
assert.deepEqual(open('#'), open(''))
assert.equal(open('#stage-timeline'), null, 'タブの名前でないハッシュ（ページの中の印）は今のタブのまま')
assert.deepEqual(open('#overview'), { tab: 'sma', fundamentalTab: 'summary', focus: null, rewrite: null })
assert.deepEqual(open('#sma'), { tab: 'sma', fundamentalTab: 'summary', focus: null, rewrite: null })
assert.deepEqual(open('#chart'), { tab: 'chart', fundamentalTab: 'summary', focus: null, rewrite: null }, '#chart は 2年足（id は chart のまま）')
assert.deepEqual(open('#chart', `?${SMA_LINK_PARAMS.open}=1&${SMA_LINK_PARAMS.timeframe}=D`), { tab: 'sma', fundamentalTab: 'summary', focus: null, rewrite: 'sma' }, 'SMA の Lab を開くリンクは SMA Dynamics')
assert.deepEqual(open('#chart', `?${SMA_LINK_PARAMS.open}=0`), { tab: 'chart', fundamentalTab: 'summary', focus: null, rewrite: null })
assert.deepEqual(open('#fundamental'), { tab: 'fundamental', fundamentalTab: 'summary', focus: null, rewrite: null })
for (const sub of ['performance', 'financial', 'valuation', 'returns'] as const) {
  assert.deepEqual(open(`#${sub}`), { tab: 'fundamental', fundamentalTab: sub, focus: null, rewrite: null }, `#${sub}`)
  assert.equal(stockTabHash('fundamental', sub), sub)
}
assert.deepEqual(open('#company'), { tab: 'fundamental', fundamentalTab: 'summary', focus: 'company', rewrite: 'fundamental' }, '#company は財務の会社情報')
assert.deepEqual(open('', '?tab=company'), { tab: 'fundamental', fundamentalTab: 'summary', focus: 'company', rewrite: 'fundamental' })
assert.deepEqual(open('#shikiho'), { tab: 'earnings', fundamentalTab: 'summary', focus: 'shikiho', rewrite: 'earnings' }, '#shikiho は決算・材料の四季報')
assert.deepEqual(open('', '?tab=shikiho'), { tab: 'earnings', fundamentalTab: 'summary', focus: 'shikiho', rewrite: 'earnings' })
for (const id of ['ml', 'similar', 'holders', 'earnings', 'scenario'] as const) {
  assert.deepEqual(open(`#${id}`), { tab: id, fundamentalTab: 'summary', focus: null, rewrite: null }, `#${id}`)
}
assert.equal(stockTabHash('fundamental'), 'fundamental')
// タブを選んだ時の URL：Lab のリンク（?smalab=1#chart → #sma）から 2年足を押すと smalab を消す。消さないと読み込み直しで SMA に戻る（Codex S4a 1 周目）
const labHref = `https://example.test/stock/7203.T?${SMA_LINK_PARAMS.open}=1&${SMA_LINK_PARAMS.timeframe}=D&date=2026-06-30#sma`
assert.equal(stockTabUrl(labHref, 'chart'), `/stock/7203.T?${SMA_LINK_PARAMS.timeframe}=D&date=2026-06-30#chart`)
assert.deepEqual(open('#chart', new URL(`https://example.test${stockTabUrl(labHref, 'chart')}`).search)?.tab, 'chart', '読み込み直しても 2年足')
assert.equal(stockTabUrl(labHref, 'sma'), `/stock/7203.T?${SMA_LINK_PARAMS.open}=1&${SMA_LINK_PARAMS.timeframe}=D&date=2026-06-30#sma`, 'SMA のタブでは残す')
assert.equal(stockTabUrl('https://example.test/stock/7203.T?date=2026-06-30#sma', 'fundamental', 'valuation'), '/stock/7203.T?date=2026-06-30#valuation', 'ほかのクエリ（?date=）はそのまま')
assert.equal(client.match(/window\.history\.replaceState\(null, '', stockTabUrl\(window\.location\.href, /g)?.length, 2, 'タブと財務の小タブの両方')
assert.equal(stockTabHash('chart'), 'chart')
// 古い ?tab= は消して、ハッシュを書き換える（戻るで古い形に戻さない）
assert.match(client, /if \(target\.rewrite != null\) \{\n\s+const url = new URL\(window\.location\.href\)\n\s+url\.searchParams\.delete\('tab'\)\n\s+url\.hash = target\.rewrite\n\s+window\.history\.replaceState/)

// 3. タブの帯：role=tablist/tab・aria-selected・押す所 44px・携帯は 1 行で横に動かし右端を薄く＋「›」
const nav = renderToStaticMarkup(createElement(StockTabsNav, { active: 'ml', onSelect: () => undefined, revealOnChange: { current: false } }))
assert.match(nav, /role="tablist" aria-label="詳しい情報"/)
const navTabs = nav.match(/<button[^>]*role="tab"[^>]*>[^<]*<\/button>/g) ?? []
assert.equal(navTabs.length, 8)
assert.deepEqual(navTabs.map((button) => button.replace(/<[^>]+>/g, '')), STOCK_TABS.map((definition) => definition.label))
for (const button of navTabs) {
  assert.match(button, /class="inline-flex h-11 /, '押す所は 44px（広い画面も見本の 44px）')
  assert.match(button, /aria-controls="stock-tab-panel"/)
}
assert.deepEqual(navTabs.map((button) => /aria-selected="true"/.test(button)), STOCK_TABS.map((definition) => definition.id === 'ml'))
assert.match(nav, /overflow-x-auto/)
assert.match(nav, /max-md:after:bg-\[linear-gradient\(to_right,rgba\(255,255,255,0\),#fff\)\]/, '携帯は右端を薄く')
assert.match(nav, /<span aria-hidden="true" class="[^"]*md:hidden">›<\/span>/)

// 4. 見出し・要点の段・たたむ行
const factHeading = renderToStaticMarkup(createElement(TabHeading, { tab: 'chart' }))
assert.match(factHeading, /<h2[^>]*>2年足<\/h2>/)
assert.match(factHeading, /data-tab-kind="fact"[^>]*>事実</)
const predictionHeading = renderToStaticMarkup(createElement(TabHeading, { tab: 'ml', asOf: '2026-12-29 時点' }))
assert.match(predictionHeading, /data-tab-kind="prediction"[^>]*>予測・参考・精度検証中</)
assert.match(predictionHeading, /2026-12-29 時点/)
const four = renderToStaticMarkup(createElement(KeyPoints, {
  items: [
    { label: '的中率', value: null, reason: '新しい画面では出さない（S4d）' },
    { label: 'B', value: '1' },
    { label: 'C', value: '2', sub: '補足' },
    { label: 'D', value: '3' },
  ],
  note: '注意の 1 行',
}))
assert.match(four, /<dl class="[^"]*md:grid-cols-4"[^>]*aria-label="要点"/)
assert.match(four, /<dt[^>]*>的中率<\/dt><dd[^>]*>—<\/dd><dd[^>]*>新しい画面では出さない（S4d）<\/dd>/, '値が無いときは「—」と理由')
assert.match(four, /補足/)
assert.match(four, /注意の 1 行/)
const five = renderToStaticMarkup(createElement(KeyPoints, { items: ['A', 'B', 'C', 'D', 'E'].map((label) => ({ label, value: label })) }))
assert.match(five, /md:grid-cols-5/, '財務は 5 つ')
const folded = renderToStaticMarkup(createElement(FoldedPart, { title: '現在の技術構造', summary: '日足', children: '中身' }))
assert.match(folded, /^<details class="[^"]*"><summary class="[^"]*min-h-11[^"]*">/, '閉じた 1 行（開いたかは <details> が読み上げに伝える）')
assert.doesNotMatch(folded, /<details[^>]* open/, '最初は閉じている')
assert.match(folded, /現在の技術構造/)
assert.match(folded, /中身/)

// 5. 共通の API は銘柄と日付ごとに 1 回（S4 計画 2-4）。失敗は覚えず、次に読み直す
assert.equal(stockTabDataUrl('physical', '7203.T', null), '/api/physical-momentum/7203.T?market=JP&limit=260')
assert.equal(stockTabDataUrl('physical', '7203.T', '2026-06-30'), '/api/physical-momentum/7203.T?market=JP&limit=260&date=2026-06-30')
assert.equal(stockTabDataUrl('similars', '7203.T', null), '/api/ml/current-similars?ticker=7203&limit=6')
assert.equal(stockTabDataUrl('similars', '7203.T', '2026-06-30'), '/api/ml/current-similars?ticker=7203&limit=6&date=2026-06-30&fallback=1')
assert.equal(stockTabDataUrl('margin', '7203.T', '2026-06-30'), '/api/stock-margin/7203.T', '信用残は今の値だけ（過去の日は大口のタブが注意を出す）')
// 画面（SDC）は quote・sector-master・shikiho だけを自分で読む。タブの部品は共通の読みを使う
assert.equal(client.match(/fetch\(/g)?.length, 3)
for (const api of ['physical-momentum', 'ml/current-similars', 'stock-margin']) {
  const readers = [['app/stock/[ticker]/StockDetailClient.tsx', client] as const, ...tabSources].filter(([, source]) => new RegExp(`[\`'"]/api/${api}`).test(source))
  assert.deepEqual(readers.map(([file]) => file), [`${tabsDir}/useStockTabData.ts`], `/api/${api} は useStockTabData だけが読む`)
}
assert.match(client, /const load = useStockTabData\(ticker, analysisDate\)/)
assert.match(client, /const latestStage = firstScreen\.stage\.status === 'ready' \? firstScreen\.stage\.entries\.at\(-1\) \?\? null : null/)
assert.match(tab('MlTab.tsx'), /const loadSimilars = useCallback\(\(\) => load\('similars'\), \[load\]\)/, 'ML予測の部品は親で読んだ類似を使う')
for (const name of ['SmaTab.tsx', 'MlTab.tsx']) assert.match(tab(name), /useStockTabRead\(ctx\.load, 'similars'\)|useStockTabRead\(load, 'similars'\)/)

// 6. タブの中身は表から引き、欄が画面に入るかタブを押すまで描かない（中の部品が API を読むのもその後）
const bodies = client.slice(client.indexOf('const STOCK_TAB_BODIES'))
for (const definition of STOCK_TABS) assert.match(bodies, new RegExp(`\\n  ${definition.id}: [A-Za-z]+,`), `表に ${definition.id}`)
assert.match(client, /const TabBody = STOCK_TAB_BODIES\[activeTab\]/)
assert.match(client, /<section\n\s+ref=\{panelRef\}\n\s+id="stock-tab-panel"\n\s+role="tabpanel"\n\s+aria-labelledby=\{`stock-tab-\$\{activeTab\}`\}/)
assert.match(client, /\{panelSeen \? <TabBody ctx=\{ctx\} \/> : \(/)
assert.match(client, /new IntersectionObserver\(/)
assert.match(client, /if \(typeof IntersectionObserver === 'undefined'\) \{\n\s+setPanelSeen\(true\)/)
assert.match(client, /const selectTab = \(tab: StockTabId, subTab: FundamentalTab = 'summary'\) => \{\n\s+revealTabRef\.current = true\n\s+setActiveTab\(tab\)\n\s+setPanelSeen\(true\)/)
assert.match(client, /if \(target\.focus \|\| target\.rewrite != null\) setPanelSeen\(true\)/, '古いリンク・Lab のリンクから来たときはすぐ描く')

// 7. 最初の画面の並び：価格の注意 → カード → 最初の画面 → 業種内の位置（B3）→ 固定の帯（タブ）→ 過去の日の帯 → タブの欄
const page = client.slice(client.indexOf('  return (\n    <div className="flex min-w-0 flex-col gap-4">'))
const pageOrder = ['価格データを取得できませんでした', '<StockSummaryCard', '<StockChartStagePanels', '<StockDecisionSummary', '<div className="stock-detail-sticky', '<StockTabsNav', '<HistoricalAnalysisModeBar', 'id="stock-tab-panel"']
let previousIndex = -1
for (const marker of pageOrder) {
  const index = page.indexOf(marker)
  assert.ok(index > previousIndex, `page order: ${marker}`)
  previousIndex = index
}
assert.match(page, /<StockDecisionSummary ticker=\{ticker\} analysisDate=\{analysisDate\} quote=\{displayedQuote\} variant="sector" \/>/, '業種内の位置の段だけ（オーナー B3）')
assert.equal(client.match(/<StockDecisionSummary/g)?.length, 1)
// ③ S1：上の帯は「銘柄の概要」のカード。固定の帯はタブと細い 1 行（Q5）
const stockHeader = client.slice(client.indexOf('<StockSummaryCard'), client.indexOf('<HistoricalAnalysisModeBar'))
assert.match(stockHeader, /onOutOfViewChange=\{setSummaryOutOfView\}/)
assert.match(stockHeader, /shikiho=\{shikihoInfo\?\.profile \?\? null\}/)
assert.match(stockHeader, /quote=\{displayedQuote\}/)
assert.match(stockHeader, /history=\{firstScreen\.history\}\n\s+historyFailed=\{firstScreen\.historyFailed\}/)
const stickyBar = stockHeader.slice(stockHeader.indexOf('<div className="stock-detail-sticky'))
assert.match(stickyBar, /\{summaryOutOfView && \(/)
assert.match(stickyBar, /hidden h-9 shrink-0 items-center gap-2 min-\[1440px\]:flex/)
assert.ok(stickyBar.indexOf('data-stock-compact-identity') < stickyBar.indexOf('<StockTabsNav'), '細い 1 行はタブの左')
assert.match(stickyBar, /\{analysisDate && \([\s\S]*?過去終値 \{displayedQuote\?\.priceDate \?\? analysisDate\}/)
assert.doesNotMatch(client, /function StockHeaderClassifications|<PriceDisplay/)

// 8. 過去の日（?date=）の今の注意 3 つは残す
assert.match(tab('HoldersTab.tsx'), /\{analysisDate\n\s+\? <CurrentOnlyDataNotice label="信用残は現在情報のため、過去の短期判断には含めていません。" \/>/)
assert.match(tab('EarningsTab.tsx'), /\{analysisDate\n\s+\? <CurrentOnlyDataNotice label="決算予定は現在情報のため、過去分析モードでは非表示にしています。" compact \/>/)
assert.match(tab('EarningsTab.tsx'), /<CurrentOnlyDataNotice label="会社四季報の数字と記事は現在情報のため、過去分析モードでは表示していません。分類は現在属性として表示しています。" compact \/>/)

// 9. 新しいファイルはシナリオの 2 部品（書く API を呼ぶ）を import しない。シナリオは SDC の ScenarioTabBody のまま（S4 計画 3 章）
for (const [file, source] of [...tabSources, ['components/stock/PhysicsAnalysisPanel.tsx', read('components/stock/PhysicsAnalysisPanel.tsx')] as const]) {
  assert.doesNotMatch(source, /ScenarioProjectionChart|TradeScenarioNotebook/, `${file} はシナリオの部品を読まない`)
}
assert.match(client, /^function ScenarioTabBody\(\{ ctx \}: \{ ctx: StockTabContext \}\) \{/m)
// 同じ中身を 2 回出さない：6ステージの帯・時価総額・出来高は最初の画面だけ（タブには出さない）
for (const [file, source] of tabSources) {
  assert.doesNotMatch(source, /data-overview-stage-ribbon|label="6ステージ"|function StageRibbon/, `${file}: 6ステージは最初の画面だけ`)
  assert.doesNotMatch(source, /label: '時価総額'|label: '出来高'/, `${file}: 時価総額・出来高はカードだけ`)
  assert.doesNotMatch(source, /<StockClassificationBar/)
}

// fetch を差し替えて、useStockTabData の load を本当に呼ぶ（ソースの形ではなく動きを確かめる）
async function checkSharedReads() {
  const calls: string[] = []
  const replies = new Map<string, Array<{ ok: boolean; status: number; body: unknown }>>()
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input)
    calls.push(url)
    const reply = replies.get(url)?.shift() ?? { ok: true, status: 200, body: { url } }
    return { ok: reply.ok, status: reply.status, json: async () => reply.body } as Response
  }) as typeof fetch
  try {
    let load: StockTabLoad | null = null
    function Probe() {
      load = useStockTabData('7203.T', null)
      return null
    }
    renderToStaticMarkup(createElement(Probe))
    assert.ok(load)
    const loadOf = load as StockTabLoad
    const [first, second] = await Promise.all([loadOf('physical'), loadOf('physical')])
    assert.deepEqual(first, second)
    await loadOf('physical')
    assert.deepEqual(calls, ['/api/physical-momentum/7203.T?market=JP&limit=260'], '3 回読んでも API は 1 回')
    replies.set('/api/ml/current-similars?ticker=7203&limit=6', [{ ok: false, status: 503, body: null }, { ok: true, status: 200, body: { similars: [] } }])
    await assert.rejects(loadOf('similars'), /HTTP 503/)
    assert.deepEqual(await loadOf('similars'), { similars: [] }, '失敗の後は読み直す')
    replies.set('/api/stock-margin/7203.T', [{ ok: false, status: 404, body: null }])
    assert.equal(await loadOf('margin'), null, '信用残が無いときは null（今の部品と同じ）')
    assert.equal(calls.length, 4)
    // 信用残の 500 は覚えない。次に開いた時に読み直す（Codex S4a 1 周目）
    const marginDated = '/api/stock-margin/6758.T'
    let loadMargin: StockTabLoad | null = null
    function MarginProbe() {
      loadMargin = useStockTabData('6758.T', null)
      return null
    }
    renderToStaticMarkup(createElement(MarginProbe))
    replies.set(marginDated, [{ ok: false, status: 500, body: null }, { ok: true, status: 200, body: { marginType: '貸借' } }])
    await assert.rejects((loadMargin as unknown as StockTabLoad)('margin'), /HTTP 500/)
    assert.deepEqual(await (loadMargin as unknown as StockTabLoad)('margin'), { marginType: '貸借' }, '500 の後は読み直す')
    assert.equal(calls.filter((url) => url === marginDated).length, 2)
  } finally {
    globalThis.fetch = originalFetch
  }
}

// シナリオメモの context_json に、値が無い項目を null で入れない（前の画面と同じく、キーごと外す。別の agent の見直し）
{
  const scenarioContext = client.slice(client.indexOf('<TradeScenarioNotebook'), client.indexOf('/>', client.indexOf('<TradeScenarioNotebook')))
  for (const key of ['marketSegment', 'marginType', 'sector17', 'sector33']) {
    assert.match(scenarioContext, new RegExp(`${key}: [^,\\n]+ \\?\\? undefined,`), `${key} は値が無い時にキーごと外す`)
  }
}

checkSharedReads().then(
  () => console.log('stock tabs tests passed'),
  (error: unknown) => {
    console.error(error)
    process.exitCode = 1
  },
)
