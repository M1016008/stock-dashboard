// ウォッチリストの画面（WL2）の行の組み立て（DB を読まない。'use client' の画面から呼ぶ）。
// 「変わった」の決め方は lib/watchlist-changes.ts、値は GET /api/watchlist/changes と今の quote。
// 見本 design-20261230/04-watchlist.html の案 A（オーナー 12/30 13:08）。米国株は条件・ML の列を出さない（⑤-18 B・⑤-27）。
import {
  WATCHLIST_CHANGE_KINDS,
  buildWatchlistKindInput,
  decideWatchlistChangeKinds,
  isWatchlistSurge,
  sortWatchlistRows,
  type WatchlistChangeKind,
  type WatchlistChangesResult,
  type WatchlistConditionHit,
  type WatchlistKindResult,
  type WatchlistTickerChange,
} from '@/lib/watchlist-changes'
import { normalizeTickerForMarket, type MarketCode } from '@/lib/markets'
import { STAGE_CODE_AXES, changedStageCodeAxes } from '@/lib/stage-transition-scanner'

export type WatchlistKindFilter = 'all' | WatchlistChangeKind

/** ?kind= の値。読めない値は「すべて」に戻す。 */
export function parseWatchlistKind(value: string | null, market: MarketCode = 'JP'): WatchlistKindFilter {
  // 米国株には条件の種類が無い（押すボタンも無い）。?kind=condition で変わった銘柄を隠さない
  if (market === 'US' && value === 'condition') return 'all'
  return value != null && (WATCHLIST_CHANGE_KINDS as readonly string[]).includes(value) ? value as WatchlistChangeKind : 'all'
}

/** quote のうち、この画面が読む欄（types/stock.ts の StockQuote の一部）。 */
export interface WatchlistQuote {
  name: string
  price: number
  changePercent: number
  volume: number
  priceDate?: string
  previousPriceDate?: string
  priceQualityWarning?: string
  isPriceDiscontinuous?: boolean
}

/**
 * 前日比（%）。比べる前の日が無い・前日と比べられない（米国株の出来高 0、lib/us-market-data.ts:29-32）時は null。
 * 今の quote は前の行が無い時に 0 を返す（app/api/quote/[ticker]/route.ts:66-67）ので、0.00% と出さない。
 */
export function comparableChangePercent(quote: WatchlistQuote | null | undefined): number | null {
  if (!quote || !quote.previousPriceDate || quote.isPriceDiscontinuous) return null
  return Number.isFinite(quote.changePercent) ? quote.changePercent : null
}

/** 確認の欄。null＝平常。quote がまだ読めていない（undefined）時は呼ぶ側が「更新中」を出す。 */
export function watchlistCheckLabel(quote: WatchlistQuote | null, market: MarketCode, tradeDate: string | null): string | null {
  if (!quote) return '取得失敗'
  if (market === 'US' && quote.isPriceDiscontinuous) return '出来高 0'
  if (quote.isPriceDiscontinuous) return '価格不連続'
  if (quote.priceQualityWarning) return '品質注意'
  if (tradeDate && quote.priceDate && quote.priceDate !== tradeDate) return '価格日が違う'
  return null
}

export interface WatchlistConditionSummary {
  /** 表に出す 1 つ目（「新しく」を先に）。 */
  first: WatchlistConditionHit
  /** 取引日の当てはめで新しく入った（変わったに数える）。 */
  isNew: boolean
  /** ほかに当てはまっている条件の数。 */
  others: number
}

/** 1 銘柄に条件が 2 つ以上ある時は、「新しく」を先に 1 つ目の名前＋「ほか N」（計画 9 章の 6）。 */
export function summarizeWatchlistConditions(hits: readonly WatchlistConditionHit[], tradeDate: string | null): WatchlistConditionSummary | null {
  if (hits.length === 0) return null
  const isNew = (hit: WatchlistConditionHit) => hit.membership === 'new' && hit.asOf === tradeDate
  const sorted = [...hits].sort((a, b) => Number(isNew(b)) - Number(isNew(a)))
  return { first: sorted[0], isNew: isNew(sorted[0]), others: sorted.length - 1 }
}

export interface WatchlistViewRow {
  ticker: string
  /** undefined＝まだ読んでいる、null＝読めなかった。 */
  quote: WatchlistQuote | null | undefined
  change: WatchlistTickerChange | null
  decision: WatchlistKindResult | null
  changePercent: number | null
  surge: boolean
  kinds: WatchlistChangeKind[]
  conditions: WatchlistConditionSummary | null
  check: string | null
}

export interface WatchlistView {
  changed: WatchlistViewRow[]
  unchanged: WatchlistViewRow[]
  /** 変わったかを読めていない（WL1 が読み込み中・失敗、WL1 の返事に無い銘柄）。「変わらなかった」と混ぜない。 */
  unknown: WatchlistViewRow[]
  counts: Record<WatchlistChangeKind, number>
}

export function buildWatchlistView(input: {
  market: MarketCode
  tickers: readonly string[]
  quotes: Readonly<Record<string, WatchlistQuote | null | undefined>>
  result: WatchlistChangesResult | null
}): WatchlistView {
  const { market, tickers, quotes, result } = input
  const changes = new Map((result?.tickers ?? []).map((change) => [change.ticker, change]))
  const rows: WatchlistViewRow[] = tickers.map((ticker) => {
    const quote = quotes[ticker]
    // WL1 は銘柄コードを市場ごとの形にそろえて返す（米国株の空白・小文字、日本株の .T）。保存した形のままでは引けない
    const change = changes.get(watchlistLookupKey(ticker, market)) ?? changes.get(ticker) ?? null
    const changePercent = comparableChangePercent(quote)
    const decision = result && change
      ? decideWatchlistChangeKinds(buildWatchlistKindInput(result, change, {
        changePercent,
        priceDate: quote?.priceDate ?? null,
      }))
      : null
    return {
      ticker,
      quote,
      change,
      decision,
      changePercent,
      // 判定がある時は判定に合わせる（価格日が取引日と違う前日比には急変の印を付けない）
      surge: decision ? decision.states.surge === 'counted' : isWatchlistSurge(changePercent),
      kinds: decision?.kinds ?? [],
      conditions: change ? summarizeWatchlistConditions(change.conditions, result?.tradeDate ?? null) : null,
      check: quote === undefined ? null : watchlistCheckLabel(quote, market, result?.tradeDate ?? null),
    }
  })
  const counts = Object.fromEntries(WATCHLIST_CHANGE_KINDS.map((kind) => [kind, rows.filter((row) => row.kinds.includes(kind)).length])) as Record<WatchlistChangeKind, number>
  return {
    changed: sortWatchlistRows(rows.filter((row) => row.kinds.length > 0)),
    unchanged: rows.filter((row) => row.decision != null && row.kinds.length === 0),
    unknown: rows.filter((row) => row.decision == null),
    counts,
  }
}

function watchlistLookupKey(ticker: string, market: MarketCode): string {
  try {
    return normalizeTickerForMarket(ticker, market)
  } catch {
    return ticker
  }
}

/** 種類の名前（数の行の押すボタンと、絞った時の見出し）。 */
export const WATCHLIST_KIND_LABELS: Record<WatchlistChangeKind, { button: string; heading: string; none: string }> = {
  stage: { button: 'ステージ', heading: 'ステージが変わった', none: 'ステージが変わった銘柄は無い' },
  condition: { button: '条件に新しく', heading: '条件に新しく当てはまった', none: '新しく条件に当てはまった銘柄は無い' },
  surge: { button: '急変 ±5%', heading: '急変 ±5%', none: '前日比が ±5% 以上動いた銘柄は無い' },
  earnings: { button: '決算 7 日以内', heading: '決算 7 日以内', none: '7 日以内に決算の予定がある銘柄は無い' },
}

/** 「12/29」。日付でなければそのまま。 */
export function shortWatchlistDate(date: string | null): string {
  const match = date ? /^\d{4}-(\d{2})-(\d{2})$/.exec(date) : null
  return match ? `${Number(match[1])}/${Number(match[2])}` : date ?? '—'
}

/** 「日A 2→1・週B 3→1」。どちらかが 6 桁でない・変わっていない時は空（U-T1 の lib/today-us-fold.ts と同じ文。後で 1 つにまとめる）。 */
export function stageMoveText(fromCode: string, toCode: string): string {
  return changedStageCodeAxes(fromCode, toCode).map((axis) => `${axis.label} ${axis.from}→${axis.to}`).join('・')
}

/** 変わった桁の位置（0 = 日A … 5 = 月B）。StageCode の changed に渡す（③ P4 の lib/today-stage-changes.ts と同じ式）。 */
export function stageChangedIndexes(fromCode: string, toCode: string): number[] {
  return changedStageCodeAxes(fromCode, toCode).map((axis) => STAGE_CODE_AXES.findIndex((entry) => entry.key === axis.key))
}
