// 「銘柄探索」(/explore) の枠: 4 つのタブ・市場の切替（?area=）・ヘッダーの JP｜US｜COM との一致・古い URL の飛ばし。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import nextConfig from '../next.config'
import { ExploreNav } from '@/components/explore/ExploreNav'
import { EXPLORE_AREAS, EXPLORE_TABS, exploreAreaHref, exploreAreaMarket, exploreTabFromPath, exploreTabHref, exploreViewHref, parseExploreArea, parseExploreView, type ExploreArea, type ExploreTab } from '@/components/explore/explore-links'
import { buildMarketSwitchLinks, resolveHeaderArea } from '@/components/layout/market-switch'

// area の読み方。market（画面の絞り込み）とは別の名前で、知らない値は日本株
assert.equal(parseExploreArea('us'), 'us')
assert.equal(parseExploreArea('commodity'), 'commodity')
assert.equal(parseExploreArea('US'), 'jp')
assert.equal(parseExploreArea(null), 'jp')
assert.equal(exploreTabFromPath('/explore'), 'screen')
assert.equal(exploreTabFromPath('/explore/ranking'), 'ranking')
assert.equal(exploreTabFromPath('/explore/ranking/x'), null)
assert.equal(exploreTabFromPath('/period-explorer'), null)

// ランキングは /explore に移した。商品のランキング・MA 接近は無く、保存した条件の一覧はまだ無い
assert.equal(exploreTabHref('ranking', 'jp'), '/explore/ranking')
assert.equal(exploreTabHref('ranking', 'us'), '/explore/ranking?area=us')
// AI の引き出しの市場: /explore の中は area で決め、market（絞り込み）は見ない（Codex R4）
assert.equal(exploreAreaMarket('/explore/ranking', 'us'), 'US')
assert.equal(exploreAreaMarket('/explore', 'commodity'), 'COMMODITY')
assert.equal(exploreAreaMarket('/explore/ranking', null), 'JP')
assert.equal(exploreAreaMarket('/us/stock/AAPL', 'us'), null, 'outside /explore the drawer keeps its own rules')
assert.match(readFileSync('components/assistant/AssistantDrawer.tsx', 'utf8'), /const exploreMarket = exploreAreaMarket\(pathname, areaParam\)\s+if \(exploreMarket\) return exploreMarket/)
assert.equal(exploreTabHref('ranking', 'commodity'), null)
assert.equal(exploreTabHref('ma', 'commodity'), null)
for (const { area } of EXPLORE_AREAS) assert.equal(exploreTabHref('saved', area), null)
assert.equal(exploreAreaHref('ranking', 'commodity'), '/explore?area=commodity')

// 条件で絞る: 米国・商品は /explore、日本株の一覧はまだ /screener（PR 9）。ステージ行列は ?view=matrix（商品には無い）
assert.equal(parseExploreView('matrix'), 'matrix')
assert.equal(parseExploreView('MATRIX'), 'list')
assert.equal(parseExploreView(null), 'list')
assert.equal(exploreTabHref('screen', 'jp'), '/screener')
assert.equal(exploreTabHref('screen', 'us'), '/explore?area=us')
assert.equal(exploreTabHref('screen', 'commodity'), '/explore?area=commodity')
assert.equal(exploreViewHref('jp', 'matrix'), '/explore?view=matrix')
assert.equal(exploreViewHref('us', 'matrix'), '/explore?area=us&view=matrix')
assert.equal(exploreViewHref('commodity', 'matrix'), null)
assert.equal(exploreAreaHref('screen', 'us', 'matrix'), '/explore?area=us&view=matrix', '行列を見ていれば行列のまま市場を替える')
assert.equal(exploreAreaHref('screen', 'commodity', 'matrix'), '/explore?area=commodity', '商品は行列が無いので一覧へ')
assert.equal(exploreAreaHref('ranking', 'us', 'matrix'), '/explore/ranking?area=us', 'view は条件で絞るの中だけ')

// ヘッダーの切替と画面の切替が同じ行き先を指す（/explore の全タブ × 全市場）
const HEADER_AREA: Record<ExploreArea, string> = { jp: 'jp', us: 'us', commodity: 'commodities' }
const tabPaths: Record<ExploreTab, string> = { screen: '/explore', ranking: '/explore/ranking', ma: '/explore/ma', saved: '/explore/saved' }
for (const { tab } of EXPLORE_TABS) {
  for (const { area: current } of EXPLORE_AREAS) {
    for (const view of ['list', 'matrix'] as const) {
      assert.equal(resolveHeaderArea(tabPaths[tab], 'プライム', current), HEADER_AREA[current], `${tab}?area=${current} header area`)
      const links = buildMarketSwitchLinks({ pathname: tabPaths[tab], marketParam: 'プライム', areaParam: current, viewParam: view })
      for (const { area } of EXPLORE_AREAS) {
        const link = links.find((item) => item.area === HEADER_AREA[area])!
        assert.equal(link.active, area === current, `${tab}?area=${current}: only ${current} is active`)
        if (!link.active) assert.equal(link.href, exploreAreaHref(tab, area, view), `${tab}?area=${current}&view=${view} -> ${area}: header and screen must agree`)
      }
    }
  }
}

// 画面の部品: 4 つのタブと 3 つの市場。選べないタブは理由つきで押せない
const html = renderToStaticMarkup(createElement(ExploreNav, { tab: 'ranking', area: 'us' }))
assert.match(html, /<nav aria-label="銘柄探索"/)
assert.match(html, /<nav aria-label="市場"/)
assert.match(html, /<a class="view-tab" href="\/explore\?area=us"><svg[^]*?<\/svg>条件で絞る<\/a>/)
assert.match(html, /<a aria-current="page" class="view-tab" href="\/explore\/ranking\?area=us"><svg[^]*?<\/svg>ランキング<\/a>/)
assert.match(html, /<a class="view-tab" href="\/us\/ma25m-monitor"><svg[^]*?<\/svg>MA 接近<\/a>/)
assert.match(html, /<span aria-disabled="true" title="保存した条件の一覧は準備中です" class="view-tab"><svg[^]*?<\/svg>保存した条件<\/span>/)
assert.match(html, /<a class="view-tab" href="\/explore\/ranking">日本株<\/a>/)
assert.match(html, /<a aria-current="page" class="view-tab" href="\/explore\/ranking\?area=us">米国株<\/a>/)
assert.match(html, /<a class="view-tab" href="\/explore\?area=commodity">商品<\/a>/)
assert.doesNotMatch(html, /aria-label="見せ方"/, '一覧・行列の切替は条件で絞るの中だけ')
const commodity = renderToStaticMarkup(createElement(ExploreNav, { tab: 'screen', area: 'commodity' }))
assert.match(commodity, /title="商品のランキングはありません"/)
assert.match(commodity, /title="商品のMA 接近はありません"/)
assert.match(commodity, /<span aria-disabled="true" title="商品のステージ行列はありません" class="view-tab"><svg[^]*?<\/svg>ステージ行列で選ぶ<\/span>/)
const usMatrix = renderToStaticMarkup(createElement(ExploreNav, { tab: 'screen', area: 'us', view: 'matrix' }))
assert.match(usMatrix, /<a class="view-tab" href="\/explore\?area=us"><svg[^]*?<\/svg>一覧で絞る<\/a>/)
assert.match(usMatrix, /<a aria-current="page" class="view-tab" href="\/explore\?area=us&amp;view=matrix"><svg[^]*?<\/svg>ステージ行列で選ぶ<\/a>/)
assert.match(usMatrix, /<a class="view-tab" href="\/explore\?view=matrix">日本株<\/a>/)
assert.match(usMatrix, /<a class="view-tab" href="\/explore\?area=commodity">商品<\/a>/)

// 古い URL は一時的な飛ばし（307）。問い合わせは Next.js がそのまま付ける
void Promise.resolve(nextConfig.redirects!()).then((redirects) => assert.deepEqual(redirects, [
  { source: '/period-explorer', destination: '/explore/ranking', permanent: false },
  { source: '/us/period-explorer', destination: '/explore/ranking?area=us', permanent: false },
  { source: '/us/screener', destination: '/explore?area=us', permanent: false },
  { source: '/commodities/screener', destination: '/explore?area=commodity', permanent: false },
  { source: '/stage-screener', destination: '/explore?view=matrix', permanent: false },
  { source: '/us/stage-screener', destination: '/explore?area=us&view=matrix', permanent: false },
  { source: '/ai/research', has: [{ type: 'query', key: 'market', value: 'US' }], destination: '/explore?area=us', permanent: false },
  { source: '/ai/research', destination: '/explore', permanent: false },
])).then(() => console.log('explore frame tests passed'))

// 画面: 商品は「条件で絞る」へ。期間ランキングは /explore/ranking の上で URL を書き換える
const page = readFileSync('app/explore/ranking/page.tsx', 'utf8')
assert.match(page, /if \(area === 'commodity'\) redirect\(exploreAreaHref\('ranking', 'commodity'\)\)/)
const client = readFileSync('app/explore/ranking/PeriodExplorerClient.tsx', 'utf8')
assert.match(client, /<ExploreNav tab="ranking" area=\{isUs \? 'us' : 'jp'\} \/>/)
assert.doesNotMatch(client, /['`]\/(us\/)?period-explorer/)

// 条件で絞る: 商品の行列は一覧へ、日本株の一覧は /screener へ（area・view 以外の問い合わせは付けて渡す）
const screen = readFileSync('app/explore/page.tsx', 'utf8')
assert.match(screen, /if \(view === 'matrix'\) redirect\(exploreViewHref\('commodity', 'list'\)!\)/)
assert.match(screen, /if \(area === 'jp'\) redirect\(jpListHref\(params\)\)/)
assert.match(screen, /<HexStageMapView market=\{us \? 'US' : 'JP'\} \/>/)
const commodityScreen = readFileSync('components/commodities/CommodityScreener.tsx', 'utf8')
assert.match(commodityScreen, /<form className="panel" action="\/explore" aria-label="絞り込み条件">\s*<input type="hidden" name="area" value="commodity" \/>/)
// 古い画面のファイルは消した（URL は飛ばしで残る）
for (const old of ['app/us/screener/page.tsx', 'app/commodities/screener/page.tsx', 'app/stage-screener/page.tsx', 'app/us/stage-screener/page.tsx']) {
  assert.throws(() => readFileSync(old), `${old} must be removed`)
}

