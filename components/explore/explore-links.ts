// components/explore/explore-links.ts
// 「銘柄探索」の 4 つのタブと市場（?area=jp|us|commodity）の切替の行き先。
// ヘッダーの JP｜US｜COM の切替も /explore の中ではここで行き先を決める（画面の切替と食い違わないように）。
// 画面ごとの絞り込みの `market`（市場区分など）とは別の名前にしてある。

export type ExploreArea = 'jp' | 'us' | 'commodity'
export type ExploreTab = 'screen' | 'ranking' | 'ma' | 'saved'

export const EXPLORE_AREA_PARAM = 'area'

export const EXPLORE_AREAS = [
  { area: 'jp', label: '日本株' },
  { area: 'us', label: '米国株' },
  { area: 'commodity', label: '商品' },
] as const satisfies ReadonlyArray<{ area: ExploreArea; label: string }>

export const EXPLORE_TABS = [
  { tab: 'screen', label: '条件で絞る' },
  { tab: 'ranking', label: 'ランキング' },
  { tab: 'ma', label: 'MA 接近' },
  { tab: 'saved', label: '保存した条件' },
] as const satisfies ReadonlyArray<{ tab: ExploreTab; label: string }>

// /explore にまだ移していないタブは今の画面を開く（条件で絞る・MA 接近・保存した条件は後の PR で移す）。
// null はその市場で開ける画面が無いこと（商品はランキング・MA 接近のデータが無い。保存した条件の一覧はまだ無い）。
const TAB_HREFS: Record<ExploreTab, Record<ExploreArea, string | null>> = {
  screen: { jp: '/screener', us: '/us/screener', commodity: '/commodities/screener' },
  ranking: { jp: '/explore/ranking', us: `/explore/ranking?${EXPLORE_AREA_PARAM}=us`, commodity: null },
  ma: { jp: '/ma25m-monitor', us: '/us/ma25m-monitor', commodity: null },
  saved: { jp: null, us: null, commodity: null },
}

export function parseExploreArea(value: string | null | undefined): ExploreArea {
  return value === 'us' || value === 'commodity' ? value : 'jp'
}

/** /explore の中なら area の市場（AI の引き出しの文脈用。ここの `market` は絞り込みなので見ない）。外なら null */
export function exploreAreaMarket(pathname: string, areaParam: string | null | undefined): 'JP' | 'US' | 'COMMODITY' | null {
  if (!exploreTabFromPath(pathname)) return null
  const area = parseExploreArea(areaParam)
  return area === 'us' ? 'US' : area === 'commodity' ? 'COMMODITY' : 'JP'
}

/** /explore の中の画面ならそのタブ。外なら null */
export function exploreTabFromPath(pathname: string): ExploreTab | null {
  if (pathname === '/explore') return 'screen'
  const match = /^\/explore\/(ranking|ma|saved)$/.exec(pathname)
  return match ? match[1] as ExploreTab : null
}

export function exploreTabHref(tab: ExploreTab, area: ExploreArea): string | null {
  return TAB_HREFS[tab][area]
}

/** 市場を切り替えた行き先。同じタブがその市場に無ければ「条件で絞る」へ（商品はそこだけ開ける） */
export function exploreAreaHref(tab: ExploreTab, area: ExploreArea): string {
  return TAB_HREFS[tab][area] ?? TAB_HREFS.screen[area]!
}

export function exploreTabLabel(tab: ExploreTab): string {
  return EXPLORE_TABS.find((item) => item.tab === tab)!.label
}
