// lib/market-trend.ts
// マーケットの推移の図（設計 05-market-trend-design.md の 1 章、T3）。market_breadth_daily の行から 3 つの図の点を作る。
// ここは DB を読まない部分。読み出しは lib/server/market-trend.ts、描くのは components/market/MarketTrend.tsx。

/** 表の 1 行のうち、図に使う列 */
export type MarketTrendRow = {
  date: string
  advances: number | null
  declines: number | null
  above_25: number | null
  counted_25: number | null
  above_75: number | null
  counted_75: number | null
  above_150: number | null
  counted_150: number | null
  s1_da: number | null
  s4_da: number | null
  decided_da: number | null
  s1_wa: number | null
  s4_wa: number | null
  decided_wa: number | null
  s1_ma: number | null
  s4_ma: number | null
  decided_ma: number | null
}

export const MARKET_TREND_MA = ['25', '75', '150'] as const
export const MARKET_TREND_AXES = [
  { key: 'da', label: '日足A' },
  { key: 'wa', label: '週足A' },
  { key: 'ma', label: '月足A' },
] as const

export type MarketTrendSeries = {
  dates: string[]
  /** 線より上の割合（0〜1）。分母 0 の日は null */
  above: Record<(typeof MARKET_TREND_MA)[number], (number | null)[]>
  /** 騰落ライン（値上がり − 値下がりの、最初の日からの累計）。比べられない日は null（線を切り、累計はそのまま続ける） */
  adLine: (number | null)[]
  /** 上昇（1）の割合 − 下降（4）の割合（0〜1 の単位）。決まった銘柄が 0 の日は null */
  spread: Record<(typeof MARKET_TREND_AXES)[number]['key'], (number | null)[]>
  /** 重ねる指数の終値（日本株 TOPIX・米国株 SPY）。無い日は null */
  index: (number | null)[]
}

const ratio = (part: number | null, whole: number | null) => (part != null && whole != null && whole > 0 ? part / whole : null)

/** rows は日付の順でなくてよい（並べ直す）。index は日付 → 終値 */
export function marketTrendSeries(rows: readonly MarketTrendRow[], index: ReadonlyMap<string, number>): MarketTrendSeries {
  const sorted = [...rows].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
  let total = 0
  const adLine = sorted.map((row) => {
    if (row.advances == null || row.declines == null) return null
    total += row.advances - row.declines
    return total
  })
  const spreadOf = (key: 'da' | 'wa' | 'ma') => sorted.map((row) => {
    const decided = row[`decided_${key}`]
    const up = row[`s1_${key}`]
    const down = row[`s4_${key}`]
    return up != null && down != null && decided != null && decided > 0 ? (up - down) / decided : null
  })
  return {
    dates: sorted.map((row) => row.date),
    above: {
      25: sorted.map((row) => ratio(row.above_25, row.counted_25)),
      75: sorted.map((row) => ratio(row.above_75, row.counted_75)),
      150: sorted.map((row) => ratio(row.above_150, row.counted_150)),
    },
    adLine,
    spread: { da: spreadOf('da'), wa: spreadOf('wa'), ma: spreadOf('ma') },
    index: sorted.map((row) => index.get(row.date) ?? null),
  }
}

/** 値の最小・最大（null を除く）。値が無ければ null */
export function seriesRange(...series: readonly (readonly (number | null)[])[]): { min: number; max: number } | null {
  const values = series.flat().filter((value): value is number => value != null && Number.isFinite(value))
  if (values.length === 0) return null
  return { min: Math.min(...values), max: Math.max(...values) }
}

/**
 * 折れ線の SVG の path。null の所で線を切る。range は縦の幅（同じ図の線をそろえるため外から渡す）。
 * 点が 1 つも無ければ null
 */
export function trendPath(values: readonly (number | null)[], width: number, height: number, range: { min: number; max: number }): string | null {
  const span = range.max - range.min || 1
  const step = values.length > 1 ? width / (values.length - 1) : 0
  let path = ''
  let drawing = false
  values.forEach((value, index) => {
    if (value == null || !Number.isFinite(value)) { drawing = false; return }
    const x = (index * step).toFixed(1)
    const y = (height - ((value - range.min) / span) * height).toFixed(1)
    path += `${drawing ? 'L' : 'M'}${x},${y} `
    drawing = true
  })
  return path ? path.trim() : null
}
