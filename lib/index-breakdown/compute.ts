// 日経平均の計算（設計書 6-2〜6-4）。価格は J-Quants の調整前の終値 C（ohlcv_daily・toOhlcv は調整後なので使わない）。
// 記号: P = その日の株価、B = 基準価格、F = その日の係数、D = その日の除数、O = 公式の終値。
// - B = 前の営業日の P × その日の AdjFactor（分割・併合の権利落ちの日の理論値。ふだんは AdjFactor = 1）。
// - D(t) = Σ F(t) × B(t) ÷ O(t−1)（つながりの除数。前の営業日の公式の終値が無い日は計算しない）。
// - 計算値 = Σ F × P ÷ D、寄与 = F × (P − B) ÷ D、寄与の合計 = 計算値 − O(t−1)、公式との差 = 計算値 − O(t)。
// - 値が無い銘柄は P = B（寄与 0）。前の日の値も無ければ、最後に使った値。一度も値が無い銘柄は計算から外して数える。
// - 係数: CSV の係数は anchorIndex の日のもの。AdjFactor ≠ 1 の日をまたぐ日は「前の係数 ÷ AdjFactor」
//   （昔へたどるときは「後の係数 × AdjFactor」）で仮に直し、仮の係数の銘柄として出す（設計書 4-4）。
// DB は開かない。

export interface ConstituentBar {
  close: number | null // 調整前の終値（J-Quants の C）
  adjFactor: number | null // J-Quants の AdjFactor（無ければ 1）
}

export interface BreakdownInput {
  dates: string[] // 本当の取引日を古い順に。dates[0] は基準の前日で、計算しない
  bars: Map<string, Map<string, ConstituentBar>> // 日付 → 銘柄 → 行
  factors: Map<string, number> // 銘柄 → CSV の係数
  anchorIndex: number // CSV の係数をそのまま使う日（dates の番号）
  officialCloses: Map<string, number>
  previousDayMissing?: Set<string> // 前の取引日の J-Quants の行が無かった日。古い日と比べないので計算しない（設計書 3-7）
}

export interface BreakdownDay {
  date: string
  // computed_incomplete: 値は出すが、基準価格の無い銘柄（要確認、設計書 6-2）を外して計算した日
  status: 'computed' | 'computed_incomplete' | 'no_previous_official' | 'previous_day_missing' | 'no_base_prices'
  computed: number | null
  officialClose: number | null
  previousOfficialClose: number | null
  diff: number | null // 計算値 − 公式の終値（その日の公式の終値がまだ無ければ null）
  contributionSum: number | null
  divisor: number | null // このサイトの値。公表の除数とは別（画面・API・出力の JSON には出さない）
  contributions: Map<string, number>
  missingPrice: string[] // その日の値が無く、基準価格で埋めた銘柄
  noBase: string[] // 基準価格が無く、計算から外した銘柄
  provisionalFactor: string[] // 仮の係数を使った銘柄
  rows: BreakdownRow[] // 計算に入れた銘柄の使った値（PR A の表に入れる）
}

export interface BreakdownRow { ticker: string; factor: number; price: number; base: number; adjFactor: number; carried: boolean }

function adjustmentOf(bar: ConstituentBar | undefined): number {
  const value = bar?.adjFactor
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 1
}

function priceOf(bar: ConstituentBar | undefined): number | null {
  const value = bar?.close
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

/** 銘柄ごとの、日ごとの係数と、それが仮の係数か。 */
export function factorPath(base: number, adjustments: number[], anchorIndex: number):
  { factors: number[]; provisional: boolean[] } {
  const factors = adjustments.map(() => base)
  const provisional = adjustments.map(() => false)
  for (let index = anchorIndex + 1; index < adjustments.length; index += 1) {
    factors[index] = factors[index - 1] / adjustments[index]
    provisional[index] = provisional[index - 1] || adjustments[index] !== 1
  }
  for (let index = anchorIndex - 1; index >= 0; index -= 1) {
    factors[index] = factors[index + 1] * adjustments[index + 1]
    provisional[index] = provisional[index + 1] || adjustments[index + 1] !== 1
  }
  return { factors, provisional }
}

export function computeBreakdown(input: BreakdownInput): BreakdownDay[] {
  const { dates, bars, factors, officialCloses } = input
  if (dates.length < 2) throw new Error('計算には 2 日以上の取引日が要ります')
  if (!Number.isInteger(input.anchorIndex) || input.anchorIndex < 0 || input.anchorIndex >= dates.length) {
    throw new Error('anchorIndex が dates の範囲の外です')
  }
  const tickers = [...factors.keys()].sort()
  const paths = new Map(tickers.map((ticker) => [ticker, factorPath(
    factors.get(ticker)!,
    dates.map((date) => adjustmentOf(bars.get(date)?.get(ticker))),
    input.anchorIndex,
  )]))
  const lastPrice = new Map<string, number>()
  for (const ticker of tickers) {
    const price = priceOf(bars.get(dates[0])?.get(ticker))
    if (price !== null) lastPrice.set(ticker, price)
  }

  const days: BreakdownDay[] = []
  for (let index = 1; index < dates.length; index += 1) {
    const date = dates[index]
    const dayBars = bars.get(date)
    const rows: BreakdownRow[] = []
    const missingPrice: string[] = []
    const noBase: string[] = []
    const provisionalFactor: string[] = []
    for (const ticker of tickers) {
      const bar = dayBars?.get(ticker)
      const traded = priceOf(bar)
      const previous = lastPrice.get(ticker)
      if (previous === undefined) {
        noBase.push(ticker)
        if (traded !== null) lastPrice.set(ticker, traded)
        continue
      }
      const base = previous * adjustmentOf(bar)
      const price = traded ?? base
      if (traded === null) missingPrice.push(ticker)
      const path = paths.get(ticker)!
      if (path.provisional[index]) provisionalFactor.push(ticker)
      rows.push({ ticker, factor: path.factors[index], price, base, adjFactor: adjustmentOf(bar), carried: traded === null })
      lastPrice.set(ticker, price)
    }

    const previousOfficialClose = officialCloses.get(dates[index - 1]) ?? null
    const officialClose = officialCloses.get(date) ?? null
    const sumBase = rows.reduce((sum, row) => sum + row.factor * row.base, 0)
    const status = input.previousDayMissing?.has(date) ? 'previous_day_missing'
      : previousOfficialClose === null ? 'no_previous_official' : sumBase <= 0 ? 'no_base_prices'
        : noBase.length > 0 ? 'computed_incomplete' : 'computed'
    const day: BreakdownDay = {
      date, status, computed: null, officialClose, previousOfficialClose, diff: null, contributionSum: null,
      divisor: null, contributions: new Map(), missingPrice, noBase, provisionalFactor, rows,
    }
    if (status === 'computed' || status === 'computed_incomplete') {
      const divisor = sumBase / previousOfficialClose!
      day.divisor = divisor
      day.computed = rows.reduce((sum, row) => sum + row.factor * row.price, 0) / divisor
      for (const row of rows) day.contributions.set(row.ticker, row.factor * (row.price - row.base) / divisor)
      day.contributionSum = [...day.contributions.values()].reduce((sum, value) => sum + value, 0)
      day.diff = officialClose === null ? null : day.computed - officialClose
    }
    days.push(day)
  }
  return days
}
