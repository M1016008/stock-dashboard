import { SMA_LINK_PARAMS } from '@/lib/sma-dynamics-link'

// 個別銘柄の 8 つのタブ（⑤ の見本 02 案 A の並び。シナリオは 8 番目）。S4a の後は変えない（S4 計画 2-1）
type StockTabId = 'sma' | 'chart' | 'ml' | 'similar' | 'holders' | 'earnings' | 'fundamental' | 'scenario'
type FundamentalTab = 'summary' | 'performance' | 'financial' | 'valuation' | 'returns'
/** 親で 1 回だけ読む共通の API（useStockTabData） */
type StockTabNeed = 'physical' | 'similars' | 'margin'
/** タブを開いた後に動かす先（最初の画面の「すべて見る」・古い #company・#shikiho） */
type StockTabFocus = 'stage-timeline' | 'company' | 'shikiho'

interface StockTabDefinition {
  id: StockTabId
  label: string
  /** 見出しの横の印（事実か予測か。見本の文のまま） */
  kind: string
  prediction: boolean
  needs: readonly StockTabNeed[]
}

const STOCK_TABS: readonly StockTabDefinition[] = [
  { id: 'sma', label: 'SMA Dynamics', kind: '事実（値動きから計算）', prediction: false, needs: ['physical', 'similars'] },
  { id: 'chart', label: '2年足', kind: '事実', prediction: false, needs: ['physical'] },
  { id: 'ml', label: 'ML予測', kind: '予測・参考・精度検証中', prediction: true, needs: ['physical', 'similars'] },
  { id: 'similar', label: '類似局面', kind: '過去の似た局面を並べたもの（その後の予測ではない）', prediction: false, needs: [] },
  { id: 'holders', label: '大口投資家', kind: '事実（信用残・大量保有の報告）', prediction: false, needs: ['margin'] },
  { id: 'earnings', label: '決算・材料', kind: '事実（会社の予想・四季報の記事を含む）', prediction: false, needs: [] },
  { id: 'fundamental', label: '財務', kind: '事実（決算・有報・四季報）', prediction: false, needs: [] },
  { id: 'scenario', label: 'シナリオ', kind: '予測（シナリオ）・参考・精度検証中｜自分のメモ', prediction: true, needs: [] },
]

const FUNDAMENTAL_HASHES: Record<Exclude<FundamentalTab, 'summary'>, string> = {
  performance: 'performance',
  financial: 'financial',
  valuation: 'valuation',
  returns: 'returns',
}

interface StockTabTarget {
  tab: StockTabId
  fundamentalTab: FundamentalTab
  focus: StockTabFocus | null
  /** URL を書き換えるハッシュ（古い ?tab= は消す）。null は今のまま */
  rewrite: string | null
}

/** URL のハッシュ（と古い ?tab=）から開くタブを決める。タブの名前でないハッシュ（ページの中の印など）は null（今のタブのまま） */
function resolveStockTab(hash: string, search: string): StockTabTarget | null {
  const key = hash.replace(/^#/, '')
  const params = new URLSearchParams(search)
  const query = params.get('tab')
  const legacy = key === 'company' || key === 'shikiho' ? key : query === 'company' || query === 'shikiho' ? query : null
  const open = (tab: StockTabId, fundamentalTab: FundamentalTab = 'summary', focus: StockTabFocus | null = null, rewrite: string | null = null) =>
    ({ tab, fundamentalTab, focus, rewrite })
  if (legacy === 'company') return open('fundamental', 'summary', 'company', 'fundamental')
  if (legacy === 'shikiho') return open('earnings', 'summary', 'shikiho', 'earnings')
  if (key === 'performance' || key === 'financial' || key === 'valuation' || key === 'returns') return open('fundamental', key)
  // SMA の Lab を開くリンク（lib/sma-dynamics-link.ts、米国株と共通）は #chart のまま来る。Lab は SMA Dynamics にある
  if (key === 'chart' && params.get(SMA_LINK_PARAMS.open) === '1') return open('sma', 'summary', null, 'sma')
  // ハッシュなし（「戻る」で最初の URL に戻ったときも）と古い #overview は最初のタブ
  if (key === '' || key === 'overview') return open('sma')
  const tab = STOCK_TABS.find((definition) => definition.id === key)
  return tab ? open(tab.id) : null
}

function stockTabHash(tab: StockTabId, fundamentalTab: FundamentalTab = 'summary'): string {
  return tab === 'fundamental' && fundamentalTab !== 'summary' ? FUNDAMENTAL_HASHES[fundamentalTab] : tab
}

/**
 * タブを選んだ時の URL（パス・クエリ・ハッシュ）。SMA の Lab を開く印（?smalab=1）は SMA のタブの外では消す
 * （残すと、2年足の #chart が読み込み直しで SMA に読み替わる。Codex S4a 1 周目）
 */
function stockTabUrl(href: string, tab: StockTabId, fundamentalTab: FundamentalTab = 'summary'): string {
  const url = new URL(href)
  url.hash = stockTabHash(tab, fundamentalTab)
  if (tab !== 'sma') url.searchParams.delete(SMA_LINK_PARAMS.open)
  return `${url.pathname}${url.search}${url.hash}`
}

function stockTabDefinition(id: StockTabId): StockTabDefinition {
  return STOCK_TABS.find((definition) => definition.id === id) ?? STOCK_TABS[0]
}

export { STOCK_TABS, FUNDAMENTAL_HASHES, resolveStockTab, stockTabHash, stockTabUrl, stockTabDefinition }
export type { StockTabId, FundamentalTab, StockTabNeed, StockTabFocus, StockTabDefinition, StockTabTarget }
