// 大口投資家・決算・材料・財務のタブ。S4a では今の部品を移した先で、前からの確かめ（scripts/test-stock-decision-summary.ts から移した分）だけ。
// S4c が要点の段・四季報サマリーの確かめをここに足す。DB は開かない
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
const holdersTab = read('components/stock/tabs/HoldersTab.tsx')
const earningsTab = read('components/stock/tabs/EarningsTab.tsx')
const fundamentalTab = read('components/stock/tabs/FundamentalTab.tsx')
const marginSource = read('components/stock/tabs/holders/MarginInfoCard.tsx')
const shikihoSource = read('components/stock/tabs/shikiho/ShikihoParts.tsx')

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

// 大口投資家：信用取引（週次）→ 大口保有。信用残は大口のタブだけが読む（今は画面を開いた時に読んでいた）
inOrder(holdersTab, ['<TabHeading tab="holders" />', '<MarginInfoCard', '<StockLargeHolders'], 'holders tab order')
assert.match(holdersTab, /const marginRead = useStockTabRead\(ctx\.load, 'margin'\)/)
assert.match(holdersTab, /: <MarginInfoCard info=\{marginRead\.data\} fallbackType=\{ctx\.marginType\} \/>\}/)
assert.match(holdersTab, /<StockLargeHolders ticker=\{ticker\} analysisDate=\{analysisDate\}\n\s+analysisParamsReady=\{ctx\.analysisParamsReady\} \/>/, 'StockLargeHolders の props は今のまま')
const marginInfoCard = slice(marginSource, 'function MarginInfoCard', 'const marginEmbeddedStyle')
assert.match(marginInfoCard, /data-margin-info/)
assert.match(marginInfoCard, /grid-cols-1[^"]+sm:grid-cols-2/)
assert.doesNotMatch(marginInfoCard, /min-h-|h-full|flex-grow|gridTemplateColumns/)
for (const label of ['基準週', '信用倍率', '買残', '売残', '買残増減', '売残増減']) {
  assert.match(marginInfoCard, new RegExp(`label="${label}"`))
}

// 決算・材料：次回決算と四季報（古い #shikiho の行き先）→ 業績タイムライン
inOrder(earningsTab, ['<TabHeading tab="earnings" />', 'id="stock-shikiho"', '<EarningsCard ticker={ticker} compact />', '<ShikihoOverviewSection info={ctx.shikihoInfo} loading={ctx.loading} />', '<FinancialPerformanceTimeline ticker={ticker} analysisDate={analysisDate} />'], 'earnings tab order')
assert.match(earningsTab, /if \(focus !== 'shikiho'\) return\n\s+document\.getElementById\('stock-shikiho'\)\?\.scrollIntoView\(\{ behavior: 'auto', block: 'start' \}\)\n\s+onFocused\(\)/)
assert.match(earningsTab, /会社四季報の数字と記事は現在情報のため/)
const shikihoOverview = slice(shikihoSource, 'function ShikihoOverviewSection', 'function ShikihoArticle')
assert.doesNotMatch(shikihoOverview, /profile\.companyFeature|profile\.consolidatedBusiness/, '特色・連結事業は上のカードだけ（重ねて出さない）')
assert.doesNotMatch(shikihoOverview, /<details|<summary/)
assert.doesNotMatch(shikihoOverview, /四季報の指標・記事を見る/)
assert.doesNotMatch(shikihoOverview, /clampLines=\{3\}/)
for (const label of ['四季報サマリー', '業績展望・注目点', '収録号', '発売日']) {
  assert.match(shikihoOverview, new RegExp(label))
}
assert.doesNotMatch(shikihoOverview, /index="0\d"/, 'Shikiho sections read by headings and rules, not ordinal numbers')

// 財務：5 つの切り替え（サブタブの状態は親）→ 会社情報（古い #company の行き先、開いて動かす）
const fundamentalWorkspace = slice(fundamentalTab, 'function FundamentalWorkspace', 'function OverviewCompanyDetails')
inOrder(fundamentalWorkspace, ['サマリー', '業績', '財務', 'バリュエーション', '株主還元'].map((label) => `label: '${label}'`), 'fundamental tab order')
assert.equal((fundamentalWorkspace.match(/\{ id: '/g) ?? []).length, 5)
assert.match(fundamentalWorkspace, /h-11[^\n]+sm:h-9/)
assert.doesNotMatch(fundamentalWorkspace, /label: '企業情報'/)
assert.doesNotMatch(fundamentalWorkspace, /active === 'company'/)
assert.doesNotMatch(fundamentalWorkspace, /<EarningsCard/, 'earnings dates must not be duplicated in Fundamental')
const fundamentalBody = slice(fundamentalTab, 'function FundamentalTabBody', 'export {')
inOrder(fundamentalBody, ['<TabHeading tab="fundamental" />', '<FundamentalWorkspace', 'id="company-info"', '<OverviewCompanyDetails'], 'fundamental body order')
assert.match(fundamentalBody, /active=\{ctx\.fundamentalTab\}\n\s+onSelect=\{ctx\.selectFundamentalTab\}\n\s+revealOnChange=\{ctx\.revealOnChange\}/)
assert.match(fundamentalBody, /<OverviewCompanyDetails ticker=\{ticker\} analysisDate=\{analysisDate\} initiallyExpanded=\{focus === 'company'\} \/>/)
assert.match(fundamentalBody, /if \(focus !== 'company'\) return\n\s+document\.getElementById\('company-info'\)\?\.scrollIntoView\(\{ behavior: 'auto', block: 'start' \}\)\n\s+onFocused\(\)/)
assert.match(fundamentalTab, /const \[expanded, setExpanded\] = useState\(initiallyExpanded\)/)
assert.match(fundamentalTab, /<CompanyInformationDetail ticker=\{ticker\} analysisDate=\{analysisDate\} \/>/)

// 同じ中身を 2 回出さない：決算予定・四季報は決算・材料だけ、会社情報は財務だけ
assert.doesNotMatch(fundamentalTab + holdersTab, /<EarningsCard|<ShikihoOverviewSection/)
assert.doesNotMatch(earningsTab + holdersTab, /<OverviewCompanyDetails|<CompanyInformationDetail/)
assert.doesNotMatch(earningsTab + fundamentalTab, /<StockLargeHolders|<MarginInfoCard/)

console.log('stock tabs 大口投資家 / 決算・材料 / 財務 tests passed')
