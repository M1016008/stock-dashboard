// components/explore/explore-links.ts
// 「銘柄探索」の 4 つのタブと市場（?area=jp|us|commodity）の切替の行き先。
// ヘッダーの JP｜US｜COM の切替も /explore の中ではここで行き先を決める（画面の切替と食い違わないように）。
// 画面ごとの絞り込みの `market`（市場区分など）とは別の名前にしてある。

export type ExploreArea = 'jp' | 'us' | 'commodity'
export type ExploreTab = 'screen' | 'ranking' | 'ma' | 'saved'

export const EXPLORE_AREA_PARAM = 'area'
/** 「条件で絞る」の見せ方。`view=matrix` はステージ行列（もとのステージスクリーナー）。無ければ一覧 */
export const EXPLORE_VIEW_PARAM = 'view'
export type ExploreView = 'list' | 'matrix'
/**
 * 「MA 接近」の見せ方。`view=trigger` は条件トリガー。無ければ月足 MA 監視。
 * （`mode` は条件トリガーの画面が期間のスキャン（mode=period）に使っているので、`view` にした）
 */
export type ExploreMaView = 'monthly' | 'trigger'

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

// null はその市場で開ける画面が無いこと（商品はランキング・MA 接近のデータが無く、保存する画面も無い）。
const TAB_HREFS: Record<ExploreTab, Record<ExploreArea, string | null>> = {
  screen: { jp: '/explore', us: `/explore?${EXPLORE_AREA_PARAM}=us`, commodity: `/explore?${EXPLORE_AREA_PARAM}=commodity` },
  ranking: { jp: '/explore/ranking', us: `/explore/ranking?${EXPLORE_AREA_PARAM}=us`, commodity: null },
  ma: { jp: '/explore/ma', us: `/explore/ma?${EXPLORE_AREA_PARAM}=us`, commodity: null },
  saved: { jp: '/explore/saved', us: `/explore/saved?${EXPLORE_AREA_PARAM}=us`, commodity: null },
}

// ステージ行列は日本株と米国株だけ（商品の行列の読み元は無い）
const MATRIX_HREFS: Record<ExploreArea, string | null> = {
  jp: `/explore?${EXPLORE_VIEW_PARAM}=matrix`,
  us: `/explore?${EXPLORE_AREA_PARAM}=us&${EXPLORE_VIEW_PARAM}=matrix`,
  commodity: null,
}

// 条件トリガーも日本株と米国株だけ
const TRIGGER_HREFS: Record<ExploreArea, string | null> = {
  jp: `/explore/ma?${EXPLORE_VIEW_PARAM}=trigger`,
  us: `/explore/ma?${EXPLORE_AREA_PARAM}=us&${EXPLORE_VIEW_PARAM}=trigger`,
  commodity: null,
}

export function parseExploreArea(value: string | null | undefined): ExploreArea {
  return value === 'us' || value === 'commodity' ? value : 'jp'
}

export function parseExploreView(value: string | null | undefined): ExploreView {
  return value === 'matrix' ? 'matrix' : 'list'
}

export function parseExploreMaView(value: string | null | undefined): ExploreMaView {
  return value === 'trigger' ? 'trigger' : 'monthly'
}

/** タブの中の見せ方（?view=）。タブごとに持つ値が違うので、2 つの URL の見せ方を比べるときはこれを使う */
export function exploreViewKey(tab: ExploreTab | null, value: string | null | undefined): string {
  if (tab === 'screen') return parseExploreView(value)
  if (tab === 'ma') return parseExploreMaView(value)
  return ''
}

/** 「条件で絞る」の一覧・行列の行き先。null はその市場に行列が無いこと */
export function exploreViewHref(area: ExploreArea, view: ExploreView): string | null {
  return view === 'matrix' ? MATRIX_HREFS[area] : TAB_HREFS.screen[area]
}

/** 「MA 接近」の月足 MA 監視・条件トリガーの行き先。null はその市場に無いこと */
export function exploreMaViewHref(area: ExploreArea, view: ExploreMaView): string | null {
  return view === 'trigger' ? TRIGGER_HREFS[area] : TAB_HREFS.ma[area]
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

/**
 * 市場を切り替えた行き先。同じタブがその市場に無ければ「条件で絞る」へ（商品はそこだけ開ける）。
 * ステージ行列・条件トリガーを見ているときは、それがある市場ならそのまま切り替える。
 * view は URL の ?view= の値（タブごとに読み方が違う）。
 */
export function exploreAreaHref(tab: ExploreTab, area: ExploreArea, view: string | null = null): string {
  if (tab === 'screen' && parseExploreView(view) === 'matrix' && MATRIX_HREFS[area]) return MATRIX_HREFS[area]
  if (tab === 'ma' && parseExploreMaView(view) === 'trigger' && TRIGGER_HREFS[area]) return TRIGGER_HREFS[area]
  return TAB_HREFS[tab][area] ?? TAB_HREFS.screen[area]!
}

/**
 * 「保存した条件」の一覧から開く画面に、開く条件の id を渡す（?saved=）。
 * 受けた画面は読み込んだ後に URL から消す（takeSavedConditionParam）。
 */
export const SAVED_CONDITION_PARAM = 'saved'

export type SavedConditionKind = 'screener' | 'screen' | 'trigger'

/** 保存する画面。日本株のスクリーナーの保存（ビュー）は従来テクニカル（?mode=legacy）にある */
export function savedConditionScreenHref(kind: SavedConditionKind, area: 'jp' | 'us'): string {
  if (kind === 'trigger') return TRIGGER_HREFS[area]!
  return kind === 'screener' && area === 'jp' ? '/explore?mode=legacy' : TAB_HREFS.screen[area]!
}

/** 保存した条件を開く行き先。screener はスクリーナーの保存（従来テクニカル・US）、screen は統合スクリーナー、trigger は条件トリガー */
export function savedConditionHref(kind: SavedConditionKind, area: 'jp' | 'us', id: string): string {
  const base = savedConditionScreenHref(kind, area)
  return `${base}${base.includes('?') ? '&' : '?'}${SAVED_CONDITION_PARAM}=${encodeURIComponent(id)}`
}

/** 開いた画面で ?saved= を読み、URL から消す（再読込や戻るで、編集した条件を保存した条件で上書きしないように） */
export function takeSavedConditionParam(): string | null {
  const url = new URL(window.location.href)
  const id = url.searchParams.get(SAVED_CONDITION_PARAM)
  if (id == null) return null
  url.searchParams.delete(SAVED_CONDITION_PARAM)
  window.history.replaceState(window.history.state, '', url)
  return id || null
}

export function exploreTabLabel(tab: ExploreTab): string {
  return EXPLORE_TABS.find((item) => item.tab === tab)!.label
}
