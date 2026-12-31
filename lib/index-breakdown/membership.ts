// 構成銘柄の変わり方を見分ける部分（設計書 4-2・4-3・6-7）。DB は開かない。
// - 固定の一覧（lib/market-universe.ts の NIKKEI225_TICKERS）と、係数の CSV の銘柄が 1 銘柄でも違えば知らせる。
//   次の入れ替え（定期見直し・臨時）で、固定の一覧の直し漏れに気づくため。一覧そのものは自動で書き換えない（人が PR で直す）。
// - 係数の CSV が前の一覧と半分以上違えば、書かずに rejected（3-6）。
import { NIKKEI225_TICKERS } from '@/lib/market-universe'
import { getNextJpTradingDate } from '@/lib/server/jp-market-calendar'

export interface ListDifference { remove: string[]; add: string[] }

/** fixed にあって official に無い銘柄（固定の一覧から外す）と、その逆（足す）。 */
export function listDifference(official: Iterable<string>, fixed: readonly string[] = NIKKEI225_TICKERS): ListDifference {
  const officialSet = new Set(official)
  const fixedSet = new Set(fixed)
  return {
    remove: [...fixedSet].filter((ticker) => !officialSet.has(ticker)).sort(),
    add: [...officialSet].filter((ticker) => !fixedSet.has(ticker)).sort(),
  }
}

export const FIXED_LIST_DIFF_TAG = 'INDEX_BREAKDOWN_FIXED_LIST_DIFF'

/** 夜の記録と画面の 1 行。違いが無ければ null。 */
export function fixedListDifferenceLine(difference: ListDifference): string | null {
  if (difference.remove.length === 0 && difference.add.length === 0) return null
  const part = (label: string, tickers: string[]) => `${label}（${tickers.length > 0 ? tickers.join('・') : 'なし'}）`
  return `固定の一覧と公式の違い：${part('外す', difference.remove)}・${part('足す', difference.add)}`
}

/** 定期見直しの有効日（4 月と 10 月の第 1 営業日、算出要領 2(2)。カレンダーは目安）。 */
export function isPeriodicReviewDate(date: string): boolean {
  const year = date.slice(0, 4)
  return date === getNextJpTradingDate(`${year}-03-31`) || date === getNextJpTradingDate(`${year}-09-30`)
}

export interface FactorChange {
  added: string[]
  removed: string[]
  factorChanged: string[] // 両方にあって係数が違う銘柄
  bigChange: boolean // 前の一覧と半分以上違う
}

const FACTOR_TOLERANCE = 1e-9

export function sameFactor(a: number, b: number): boolean {
  return Math.abs(a - b) <= FACTOR_TOLERANCE * Math.max(1, Math.abs(a), Math.abs(b))
}

export function compareFactorTables(current: Map<string, number>, next: Map<string, number>): FactorChange {
  const added = [...next.keys()].filter((ticker) => !current.has(ticker)).sort()
  const removed = [...current.keys()].filter((ticker) => !next.has(ticker)).sort()
  const factorChanged = [...next.keys()].filter((ticker) => current.has(ticker) && !sameFactor(current.get(ticker)!, next.get(ticker)!)).sort()
  return { added, removed, factorChanged, bigChange: current.size > 0 && added.length * 2 >= current.size }
}
