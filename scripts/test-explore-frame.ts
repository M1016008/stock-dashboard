// 「銘柄探索」(/explore) の枠: 4 つのタブ・市場の切替（?area=）・ヘッダーの JP｜US｜COM との一致・古い URL の飛ばし。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import nextConfig from '../next.config'
import { ExploreNav } from '@/components/explore/ExploreNav'
import { EXPLORE_AREAS, EXPLORE_TABS, exploreAreaHref, exploreMaViewHref, exploreTabFromPath, exploreTabHref, exploreViewHref, exploreViewKey, parseExploreArea, parseExploreMaView, parseExploreView, savedConditionHref, savedConditionScreenHref, takeSavedConditionParam, type ExploreArea, type ExploreTab } from '@/components/explore/explore-links'
import { buildMarketSwitchLinks, resolveHeaderArea } from '@/components/layout/market-switch'
import { ChoiceChips, Chip } from '@/components/explore/ScreenerFilterParts'
import { readSavedViews, writeSavedViews } from '@/components/ui/SavedViewManager'
import { hasAnyStage, screenerField, SCREENER_FIELDS, toggleStage } from '@/lib/explore/screener-fields'

// area の読み方。market（画面の絞り込み）とは別の名前で、知らない値は日本株
assert.equal(parseExploreArea('us'), 'us')
assert.equal(parseExploreArea('commodity'), 'commodity')
assert.equal(parseExploreArea('US'), 'jp')
assert.equal(parseExploreArea(null), 'jp')
assert.equal(exploreTabFromPath('/explore'), 'screen')
assert.equal(exploreTabFromPath('/explore/ranking'), 'ranking')
assert.equal(exploreTabFromPath('/explore/ranking/x'), null)
assert.equal(exploreTabFromPath('/period-explorer'), null)

// ランキングは /explore に移した。商品のランキング・MA 接近・保存した条件は無い
assert.equal(exploreTabHref('ranking', 'jp'), '/explore/ranking')
assert.equal(exploreTabHref('ranking', 'us'), '/explore/ranking?area=us')
assert.equal(exploreTabHref('ranking', 'commodity'), null)
assert.equal(exploreTabHref('ma', 'commodity'), null)
assert.equal(exploreTabHref('saved', 'jp'), '/explore/saved')
assert.equal(exploreTabHref('saved', 'us'), '/explore/saved?area=us')
assert.equal(exploreTabHref('saved', 'commodity'), null)
assert.equal(exploreAreaHref('saved', 'commodity'), '/explore?area=commodity')
assert.equal(exploreAreaHref('ranking', 'commodity'), '/explore?area=commodity')

// 条件で絞る: 3 つの市場とも /explore（日本株の一覧は PR 9 で /screener から移した）。ステージ行列は ?view=matrix（商品には無い）
assert.equal(parseExploreView('matrix'), 'matrix')
assert.equal(parseExploreView('MATRIX'), 'list')
assert.equal(parseExploreView(null), 'list')
assert.equal(exploreTabHref('screen', 'jp'), '/explore')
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
    for (const view of ['list', 'matrix', 'trigger'] as const) {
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
assert.match(html, /<a class="view-tab" href="\/explore\/ma\?area=us"><svg[^]*?<\/svg>MA 接近<\/a>/)
assert.match(html, /<a class="view-tab" href="\/explore\/saved\?area=us"><svg[^]*?<\/svg>保存した条件<\/a>/)
assert.match(html, /<nav aria-label="銘柄探索" class="view-tabs flex-wrap">/, 'スマホの幅で 4 つ目のタブがはみ出ないように折り返す')
assert.match(html, /<a class="view-tab" href="\/explore\/ranking">日本株<\/a>/)
assert.match(html, /<a aria-current="page" class="view-tab" href="\/explore\/ranking\?area=us">米国株<\/a>/)
assert.match(html, /<a class="view-tab" href="\/explore\?area=commodity">商品<\/a>/)
assert.doesNotMatch(html, /aria-label="見せ方"/, '一覧・行列の切替は条件で絞るの中だけ')
const commodity = renderToStaticMarkup(createElement(ExploreNav, { tab: 'screen', area: 'commodity' }))
assert.match(commodity, /title="商品のランキングはありません"/)
assert.match(commodity, /title="商品のMA 接近はありません"/)
assert.match(commodity, /title="商品の保存した条件はありません"/)
assert.match(commodity, /<span aria-disabled="true" title="商品のステージ行列はありません" class="view-tab"><svg[^]*?<\/svg>ステージ行列で選ぶ<\/span>/)
const usMatrix = renderToStaticMarkup(createElement(ExploreNav, { tab: 'screen', area: 'us', view: 'matrix' }))
assert.match(usMatrix, /<a class="view-tab" href="\/explore\?area=us"><svg[^]*?<\/svg>一覧で絞る<\/a>/)
assert.match(usMatrix, /<a aria-current="page" class="view-tab" href="\/explore\?area=us&amp;view=matrix"><svg[^]*?<\/svg>ステージ行列で選ぶ<\/a>/)
assert.match(usMatrix, /<a class="view-tab" href="\/explore\?view=matrix">日本株<\/a>/)
assert.match(usMatrix, /<a class="view-tab" href="\/explore\?area=commodity">商品<\/a>/)
// MA 接近の見せ方: 月足 MA 監視と条件トリガー（?view=trigger）。市場を替えても条件トリガーのまま（商品は「条件で絞る」へ）
const usTrigger = renderToStaticMarkup(createElement(ExploreNav, { tab: 'ma', area: 'us', view: 'trigger' }))
assert.match(usTrigger, /<a aria-current="page" class="view-tab" href="\/explore\/ma\?area=us"><svg[^]*?<\/svg>MA 接近<\/a>/)
assert.match(usTrigger, /<a class="view-tab" href="\/explore\/ma\?area=us"><svg[^]*?<\/svg>月足 MA 監視<\/a>/)
assert.match(usTrigger, /<a aria-current="page" class="view-tab" href="\/explore\/ma\?area=us&amp;view=trigger"><svg[^]*?<\/svg>条件トリガー<\/a>/)
assert.match(usTrigger, /<a class="view-tab" href="\/explore\/ma\?view=trigger">日本株<\/a>/)
assert.match(usTrigger, /<a class="view-tab" href="\/explore\?area=commodity">商品<\/a>/)
const jpMonthly = renderToStaticMarkup(createElement(ExploreNav, { tab: 'ma', area: 'jp' }))
assert.match(jpMonthly, /<a aria-current="page" class="view-tab" href="\/explore\/ma"><svg[^]*?<\/svg>月足 MA 監視<\/a>/)
assert.match(jpMonthly, /<a class="view-tab" href="\/explore\/ma\?view=trigger"><svg[^]*?<\/svg>条件トリガー<\/a>/)
assert.match(jpMonthly, /<a class="view-tab" href="\/explore\/ma\?area=us">米国株<\/a>/)

// 古い URL は一時的な飛ばし（307）。問い合わせは Next.js がそのまま付ける
void Promise.resolve(nextConfig.redirects!()).then((redirects) => assert.deepEqual(redirects, [
  { source: '/period-explorer', destination: '/explore/ranking', permanent: false },
  { source: '/us/period-explorer', destination: '/explore/ranking?area=us', permanent: false },
  { source: '/us/screener', destination: '/explore?area=us', permanent: false },
  { source: '/commodities/screener', destination: '/explore?area=commodity', permanent: false },
  { source: '/stage-screener', destination: '/explore?view=matrix', permanent: false },
  { source: '/us/stage-screener', destination: '/explore?area=us&view=matrix', permanent: false },
  { source: '/screener', destination: '/explore', permanent: false },
  { source: '/ma25m-monitor', destination: '/explore/ma', permanent: false },
  { source: '/us/ma25m-monitor', destination: '/explore/ma?area=us', permanent: false },
  { source: '/trigger-discovery', destination: '/explore/ma?view=trigger', permanent: false },
  { source: '/us/trigger-discovery', destination: '/explore/ma?area=us&view=trigger', permanent: false },
  { source: '/ai/research', has: [{ type: 'query', key: 'market', value: 'US' }], destination: '/explore?area=us', permanent: false },
  { source: '/ai/research', destination: '/explore', permanent: false },
])).then(() => console.log('explore frame tests passed'))

// 画面: 商品は「条件で絞る」へ。期間ランキングは /explore/ranking の上で URL を書き換える
const page = readFileSync('app/explore/ranking/page.tsx', 'utf8')
assert.match(page, /if \(area === 'commodity'\) redirect\(exploreAreaHref\('ranking', 'commodity'\)\)/)
const client = readFileSync('app/explore/ranking/PeriodExplorerClient.tsx', 'utf8')
assert.match(client, /<ExploreNav tab="ranking" area=\{isUs \? 'us' : 'jp'\} \/>/)
assert.doesNotMatch(client, /['`]\/(us\/)?period-explorer/)

// 条件で絞る: 商品の行列は一覧へ。日本株の一覧は /explore の上で出し、URL も /explore のまま書き換える
const screen = readFileSync('app/explore/page.tsx', 'utf8')
assert.match(screen, /if \(view === 'matrix'\) redirect\(exploreViewHref\('commodity', 'list'\)!\)/)
assert.match(screen, /if \(area === 'jp'\) return <JpScreenerClient \/>/)
assert.doesNotMatch(screen, /jpListHref|['`]\/screener/)
const jpScreen = readFileSync('components/screener/JpScreenerClient.tsx', 'utf8')
assert.match(jpScreen, /<ExploreNav tab="screen" area="jp" \/>/)
for (const file of ['components/screener/JpScreenerClient.tsx', 'components/screener/IntegratedScreener.tsx']) {
  assert.doesNotMatch(readFileSync(file, 'utf8'), /['`"]\/screener/, `${file} must not link to the old /screener`)
}

// 絞り込みの段: 番号と見出しは欄の定義から出す。市場で使えない段は飛ばして番号を詰める
assert.deepEqual(
  SCREENER_FIELDS.filter((field) => field.areas.includes('jp')).map((field) => field.id),
  ['segment', 'sector', 'margin', 'volume', 'earnings', 'ma200', 'marketCap', 'shortTerm', 'physical', 'twoYearLine', 'stage'],
)
assert.deepEqual(
  SCREENER_FIELDS.filter((field) => field.areas.includes('us')).map((field) => field.id),
  ['exchange', 'sector', 'assetQuality', 'volume', 'earnings', 'ma200', 'marketCap', 'shortTerm', 'physical', 'twoYearLine', 'stage'],
)
assert.deepEqual(screenerField('jp', 'margin'), { step: 3, label: '貸借/信用で絞り込み（任意）' })
assert.deepEqual(screenerField('us', 'assetQuality'), { step: 3, label: '資産種別・価格データ品質で絞り込み（任意）' })
assert.deepEqual(screenerField('us', 'sector'), { step: 2, label: '業種で絞り込み（株式）' })
assert.equal(screenerField('jp', 'marketCap').label, '時価総額で絞り込み（任意 / 複数選択可）')
assert.equal(screenerField('jp', 'stage').step, 11)
assert.equal(screenerField('us', 'stage').step, 11)
assert.throws(() => screenerField('us', 'margin'))
assert.throws(() => screenerField('jp', 'exchange'))
// ステージの付け外し: 軸の中は小さい順、空の軸は消す
assert.deepEqual(toggleStage({}, 'daily_a', 3), { daily_a: [3] })
assert.deepEqual(toggleStage({ daily_a: [3] }, 'daily_a', 1), { daily_a: [1, 3] })
assert.deepEqual(toggleStage({ daily_a: [3], weekly_b: [2] }, 'daily_a', 3), { weekly_b: [2] })
assert.equal(hasAnyStage({}), false)
assert.equal(hasAnyStage({ daily_a: [] }), false)
assert.equal(hasAnyStage({ monthly_b: [6] }), true)
// 1 つだけ選ぶチップ: 押し直すと空（'' か null）に戻る。disabled は全体と選択肢ごと。「全て」は選択肢の disabled に引きずられない
type ChipProps = { active: boolean; disabled?: boolean; onClick: () => void; title?: string; style?: unknown; children: unknown }
function chipsOf(element: unknown): ChipProps[] {
  const found: ChipProps[] = []
  const walk = (node: unknown) => {
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (!node || typeof node !== 'object' || !('props' in node)) return
    const el = node as { type: unknown; props: { children?: unknown } }
    if (el.type === Chip) found.push(el.props as ChipProps)
    else walk(el.props.children)
  }
  walk(element)
  return found
}
function pressChips<T>(props: Parameters<typeof ChoiceChips<T>>[0]) {
  const changes: T[] = []
  const chips = chipsOf(ChoiceChips({ ...props, onChange: (value: T) => changes.push(value) }))
  return { chips, changes, press: (index: number) => { chips[index].onClick(); return changes.at(-1) } }
}
{
  const exchange = pressChips<string>({ value: 'NASDAQ', empty: '', allLabel: '全て', options: [{ value: 'NASDAQ', label: 'NASDAQ' }, { value: 'NYSE', label: 'NYSE', disabled: true, title: 't', style: { color: 'red' } }], onChange: () => {} })
  assert.deepEqual(exchange.chips.map((chip) => chip.children), ['全て', 'NASDAQ', 'NYSE'])
  assert.deepEqual(exchange.chips.map((chip) => chip.active), [false, true, false])
  assert.deepEqual(exchange.chips.map((chip) => Boolean(chip.disabled)), [false, false, true])
  assert.equal(exchange.chips[2].title, 't')
  assert.deepEqual(exchange.chips[2].style, { color: 'red' })
  assert.equal(exchange.press(1), '', '選んでいるものを押し直すと空に戻る')
  assert.equal(exchange.press(2), 'NYSE')
  assert.equal(exchange.press(0), '')
  const volume = pressChips<number | null>({ value: 100000, empty: null, options: [{ value: 100000, label: '10万' }, { value: 300000, label: '30万' }], onChange: () => {} })
  assert.equal(volume.chips.length, 2, 'allLabel が無ければ「全て」は出さない')
  assert.equal(volume.press(0), null, '空が null の欄は null に戻る')
  assert.equal(volume.press(1), 300000)
  const locked = pressChips<string>({ value: '', empty: '', allLabel: '全て', disabled: true, options: [{ value: 'a', label: 'a' }], onChange: () => {} })
  assert.deepEqual(locked.chips.map((chip) => Boolean(chip.disabled)), [true, true])
}
// 日本株・米国株の一覧は同じ部品を使い、手元に段・チップ・ステージ軸の部品を持たない
const usScreen = readFileSync('components/us/UsScreenerClient.tsx', 'utf8')
for (const [area, client] of [['jp', jpScreen], ['us', usScreen]] as const) {
  assert.match(client, /from '@\/components\/explore\/ScreenerFilterParts'/)
  assert.equal((client.match(new RegExp(`<FilterSection area="${area}" field="`, 'g')) ?? []).length, 11, `${area} must render all 11 fields`)
  assert.match(client, /<StageAxesFilter value=\{stages\} onChange=\{setStages\}/)
  assert.doesNotMatch(client, /^function (Section|Chip|NumberFilter|AxisCard|MomentumNumberInput)\b/m)
  assert.doesNotMatch(client, /<Section step=|^const AXES\b/m)
}
assert.match(screen, /<HexStageMapView market=\{us \? 'US' : 'JP'\} \/>/)
const commodityScreen = readFileSync('components/commodities/CommodityScreener.tsx', 'utf8')
assert.match(commodityScreen, /<form className="panel" action="\/explore" aria-label="絞り込み条件">\s*<input type="hidden" name="area" value="commodity" \/>/)
// MA 接近: 月足 MA 監視は /explore/ma。日本株・米国株は同じ API（area=us）を読み、商品は「条件で絞る」へ
assert.equal(exploreTabHref('ma', 'jp'), '/explore/ma')
assert.equal(exploreTabHref('ma', 'us'), '/explore/ma?area=us')
assert.equal(exploreTabHref('ma', 'commodity'), null)
assert.equal(exploreTabFromPath('/explore/ma'), 'ma')
const maPage = readFileSync('app/explore/ma/page.tsx', 'utf8')
assert.match(maPage, /if \(area === 'commodity'\) redirect\(exploreAreaHref\('ma', 'commodity'\)\)/)
assert.match(maPage, /\{us \? <UsMonthlyMaMonitor \/> : <JpMonthlyMaMonitor \/>\}/)
const jpMa = readFileSync('components/explore/ma/JpMonthlyMaMonitor.tsx', 'utf8')
const usMa = readFileSync('components/explore/ma/UsMonthlyMaMonitor.tsx', 'utf8')
assert.match(jpMa, /<ExploreNav tab="ma" area="jp" \/>/)
assert.match(usMa, /<ExploreNav tab="ma" area="us" \/>/)
assert.match(jpMa, /fetch\(`\/api\/ma25m-monitor\?\$\{apiQueryString\}`/)
// 画面は知らない area・重複を日本株にする。日本株の一覧は area を付けずに API を呼ぶ（付けると API が 400 にする）
for (const value of ['US', '', 'jp']) assert.equal(parseExploreArea(value), 'jp')
assert.match(jpMa, /const query = new URLSearchParams\(queryString\)\n\s*\/\/[^\n]*\n\s*query\.delete\(EXPLORE_AREA_PARAM\)/)
assert.match(maPage, /const first = \(value: string \| string\[\] \| undefined\) => Array\.isArray\(value\) \? value\[0\] : value/, 'a repeated area must use the first value, as the header does')
assert.match(maPage, /area: parseExploreArea\(first\(params\[EXPLORE_AREA_PARAM\]\)\)/)
assert.match(maPage, /view: parseExploreMaView\(first\(params\[EXPLORE_VIEW_PARAM\]\)\)/)
// 条件トリガー: MA 接近の ?view=trigger（日本株・米国株だけ）。`mode` は条件トリガーの画面が期間のスキャン（mode=period）に使うので view
assert.equal(parseExploreMaView('trigger'), 'trigger')
assert.equal(parseExploreMaView('TRIGGER'), 'monthly')
assert.equal(parseExploreMaView('matrix'), 'monthly')
assert.equal(parseExploreMaView(null), 'monthly')
assert.equal(exploreMaViewHref('jp', 'trigger'), '/explore/ma?view=trigger')
assert.equal(exploreMaViewHref('us', 'trigger'), '/explore/ma?area=us&view=trigger')
assert.equal(exploreMaViewHref('commodity', 'trigger'), null)
assert.equal(exploreMaViewHref('us', 'monthly'), '/explore/ma?area=us')
assert.equal(exploreAreaHref('ma', 'us', 'trigger'), '/explore/ma?area=us&view=trigger', '条件トリガーを見ていれば条件トリガーのまま市場を替える')
assert.equal(exploreAreaHref('ma', 'commodity', 'trigger'), '/explore?area=commodity')
assert.equal(exploreAreaHref('screen', 'us', 'trigger'), '/explore?area=us', 'trigger は MA 接近の中だけ')
assert.equal(exploreAreaHref('ma', 'us', 'matrix'), '/explore/ma?area=us', 'matrix は条件で絞るの中だけ')
assert.equal(exploreViewKey('ma', 'trigger'), 'trigger')
assert.equal(exploreViewKey('ma', null), 'monthly')
assert.equal(exploreViewKey('screen', 'trigger'), 'list')
assert.equal(exploreViewKey('ranking', 'matrix'), '')
assert.match(maPage, /if \(view === 'trigger'\) \{[^]*?\{us \? <UsTriggerDiscovery \/> : <JpTriggerDiscovery \/>\}/)
const jpTrigger = readFileSync('components/explore/trigger/TriggerDiscoveryClient.tsx', 'utf8')
const usTriggerPage = readFileSync('components/explore/trigger/UsTriggerDiscovery.tsx', 'utf8')
const usTriggerClient = readFileSync('components/explore/trigger/UsTriggerDiscoveryClient.tsx', 'utf8')
assert.match(jpTrigger, /<ExploreNav tab="ma" area="jp" view="trigger" \/>/)
assert.match(usTriggerPage, /<ExploreNav tab="ma" area="us" view="trigger" \/>/)
for (const [file, source] of [['TriggerDiscoveryClient', jpTrigger], ['UsTriggerDiscovery', usTriggerPage], ['UsTriggerDiscoveryClient', usTriggerClient], ['UsSavedTriggerBar', readFileSync('components/us/trigger-discovery/UsSavedTriggerBar.tsx', 'utf8')], ['HistoricalScanWorkspace', readFileSync('components/trigger-discovery/HistoricalScanWorkspace.tsx', 'utf8')]] as const) {
  assert.doesNotMatch(source, /['`"]\/(us\/)?trigger-discovery|\/api\/us\/trigger-discovery|\/api\/trigger-discovery\/options/, `${file} must not use the old trigger URLs or the options API`)
}
for (const client of [jpMa, usMa]) {
  assert.match(client, /from '@\/components\/explore\/ma\/MaMonitorParts'/)
  assert.match(client, /<MonitorPager offset=\{offset\} limit=\{limit\} total=\{total\}/)
  assert.doesNotMatch(client, /^function (SelectField|ScoreBadge|formatPct|pct)\b|^const (PERIODS|PERIOD_OPTIONS) =/m)
  assert.doesNotMatch(client, /['`"]\/(us\/)?ma25m-monitor/, 'must not link to the old monthly MA URLs')
}
const maApi = readFileSync('app/api/ma25m-monitor/route.ts', 'utf8')
assert.match(maApi, /if \(area === 'us'\) return usMonthlyMaMonitorResponse\(request\)/)
// 保存した条件: /explore/saved。3 つの保存を読むだけで一覧にし、「開く」は ?saved= で保存した画面へ（受けた画面は URL から消す）
assert.equal(exploreTabFromPath('/explore/saved'), 'saved')
assert.equal(savedConditionHref('screener', 'jp', 'a b'), '/explore?mode=legacy&saved=a%20b', '日本株のスクリーナーのビューは従来テクニカルにある')
assert.equal(savedConditionHref('screener', 'us', 'v1'), '/explore?area=us&saved=v1')
assert.equal(savedConditionHref('screen', 'jp', 'd1'), '/explore?saved=d1')
assert.equal(savedConditionHref('trigger', 'jp', 't&1'), '/explore/ma?view=trigger&saved=t%261')
assert.equal(savedConditionHref('trigger', 'us', 't1'), '/explore/ma?area=us&view=trigger&saved=t1')
assert.equal(savedConditionScreenHref('trigger', 'us'), '/explore/ma?area=us&view=trigger')
const savedPage = readFileSync('app/explore/saved/page.tsx', 'utf8')
assert.match(savedPage, /if \(area === 'commodity'\) redirect\(exploreAreaHref\('saved', 'commodity'\)\)/)
assert.match(savedPage, /return <SavedConditionsClient area=\{area\} \/>/)
assert.match(savedPage, /return parseExploreArea\(Array\.isArray\(value\) \? value\[0\] : value\)/, 'a repeated area must use the first value, as the header does')
const savedClient = readFileSync('components/explore/saved/SavedConditionsClient.tsx', 'utf8')
assert.match(savedClient, /<ExploreNav tab="saved" area=\{area\} \/>/)
assert.match(savedClient, /readSavedViews\(SCREENER_VIEW_STORAGE_KEYS\[area\]\)/)
assert.match(savedClient, /if \(area === 'jp'\) load\('\/api\/integrated-screener\/saved', screenRows, setScreens\)/, '統合スクリーナーは日本株だけ')
assert.match(savedClient, /load\(triggerDiscoveryApiUrl\('saved', area === 'us' \? 'US' : 'JP'\), triggerRows, setTriggers\)/)
assert.doesNotMatch(savedClient, /method: '(POST|PUT|PATCH|DELETE)'|localStorage\.setItem/, '一覧は読むだけ（保存・変更・削除は各画面）')
const savedViews = readFileSync('components/ui/SavedViewManager.tsx', 'utf8')
assert.match(savedViews, /const requested = takeSavedConditionParam\(\)\n\s*const view = requested \? stored\.find\(\(item\) => item\.id === requested\) : undefined/)
assert.match(savedViews, /\} else if \(requested\) \{\n\s*setNotFound\(true\)/, '見つからないビューは知らせる（別の条件のまま黙らない）')
const integratedScreener = readFileSync('components/screener/IntegratedScreener.tsx', 'utf8')
assert.match(integratedScreener, /requestedSavedId\.current = takeSavedConditionParam\(\)[^]*?const requested = definitions\.find\(\(item\) => item\.id === requestedId\)[^]*?openSavedDefinition\(requested\)\n\s*\} else if \(requestedId\) \{\n\s*setSavedError\(/)
assert.match(jpTrigger, /const requestedSaved = takeSavedConditionParam\(\)\n\s*if \(requestedSaved\) \{\n\s*void loadSavedTrigger\(requestedSaved\)/)
assert.match(jpTrigger, /fetch\(`\/api\/trigger-discovery\/saved\/\$\{encodeURIComponent\(id\)\}`/, 'the id from the URL must be encoded')
// Strict Mode で効果が 2 回動いても、2 回目に同じ id で読み直す（URL からはもう消えている）
assert.match(readFileSync('components/us/trigger-discovery/UsSavedTriggerBar.tsx', 'utf8'), /requestedSavedId\.current \?\?= takeSavedConditionParam\(\)\n\s*if \(requestedSavedId\.current\) void loadSelected\(requestedSavedId\.current\)/)
for (const [file, key] of [['components/screener/JpScreenerClient.tsx', 'jp'], ['components/us/UsScreenerClient.tsx', 'us']] as const) {
  assert.match(readFileSync(file, 'utf8'), new RegExp(`storageKey=\\{SCREENER_VIEW_STORAGE_KEYS\\.${key}\\}`), `${file} must use the shared storage key`)
}
// 形の違うビューは読まない（開いて当てたときに画面が落ちないように）
{
  const g = globalThis as unknown as { window?: unknown }
  const previous = g.window
  const stored: Record<string, string> = {
    good: JSON.stringify([{ id: 'a', name: 'A', value: { x: 1 }, updatedAt: 1 }, { id: 'b', name: 'B' }, { id: 'c', name: 'C', value: null }, null, 'x', { id: 1, name: 'D', value: {} }]),
    broken: '{',
    object: '{"id":"a"}',
  }
  g.window = { localStorage: { getItem: (key: string) => stored[key] ?? null } }
  try {
    assert.deepEqual(readSavedViews('good').map((view) => view.id), ['a'])
    assert.deepEqual(readSavedViews('broken'), [])
    assert.deepEqual(readSavedViews('object'), [])
    assert.deepEqual(readSavedViews('missing'), [])
  } finally {
    g.window = previous
  }
}
// 保存・削除で書き直すときも、読むときに除いた項目は消さない（Codex PR12-R2 の P1）
{
  const g = globalThis as unknown as { window?: unknown }
  const previous = g.window
  const bad = [{ id: 'b', name: 'B' }, { id: 'c', name: 'C', value: null }, 'x']
  const stored: Record<string, string> = {
    mixed: JSON.stringify([{ id: 'a', name: 'A', value: { x: 1 }, updatedAt: 1 }, ...bad]),
  }
  g.window = { localStorage: { getItem: (key: string) => stored[key] ?? null, setItem: (key: string, value: string) => { stored[key] = value } } }
  try {
    writeSavedViews('mixed', [{ id: 'n', name: 'N', value: { y: 2 }, updatedAt: 2 }])
    assert.deepEqual(JSON.parse(stored.mixed), [{ id: 'n', name: 'N', value: { y: 2 }, updatedAt: 2 }, ...bad])
    writeSavedViews('mixed', [])
    assert.deepEqual(JSON.parse(stored.mixed), bad)
    assert.deepEqual(readSavedViews('mixed'), [])
  } finally {
    g.window = previous
  }
}
assert.match(readFileSync('components/ui/SavedViewManager.tsx', 'utf8'), /setViews\(next\)\n\s+writeSavedViews\(storageKey, next\)/)
// ?saved= を読んで URL から消す（history.state は残す）
{
  const replaced: Array<{ state: unknown; url: string }> = []
  const g = globalThis as unknown as { window?: unknown }
  const previous = g.window
  const fakeWindow = {
    location: { href: 'https://stockboard.invalid/explore/ma?view=trigger&saved=t%261&x=1' },
    history: { state: { keep: 1 }, replaceState: (state: unknown, _: string, url: URL) => { replaced.push({ state, url: String(url) }); fakeWindow.location.href = String(url) } },
  }
  g.window = fakeWindow
  try {
    assert.equal(takeSavedConditionParam(), 't&1')
    assert.deepEqual(replaced, [{ state: { keep: 1 }, url: 'https://stockboard.invalid/explore/ma?view=trigger&x=1' }])
    assert.equal(takeSavedConditionParam(), null, '2 回目は読まない')
    assert.equal(replaced.length, 1)
  } finally {
    g.window = previous
  }
}

// 古い画面のファイルは消した（URL は飛ばしで残る）
for (const old of ['app/trigger-discovery/page.tsx', 'app/us/trigger-discovery/page.tsx', 'app/us/trigger-discovery/loading.tsx', 'app/api/trigger-discovery/options/route.ts', 'app/api/us/trigger-discovery/options/route.ts', 'app/api/us/trigger-discovery/search/route.ts', 'app/api/us/trigger-discovery/mini-charts/route.ts', 'app/api/us/trigger-discovery/saved/route.ts', 'app/ma25m-monitor/page.tsx', 'app/us/ma25m-monitor/page.tsx', 'app/api/us/ma25m-monitor/route.ts', 'app/screener/page.tsx', 'app/screener/layout.tsx', 'app/us/screener/page.tsx', 'app/commodities/screener/page.tsx', 'app/stage-screener/page.tsx', 'app/us/stage-screener/page.tsx']) {
  assert.throws(() => readFileSync(old), `${old} must be removed`)
}

