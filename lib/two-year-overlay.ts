import type { TwoYearCandle, TwoYearCandleStatus } from '@/lib/two-year-candles'

/** 画面に描く 2 年足の箱 1 つ（位置は足の番号。計算の値は変えず、描く位置だけを決める） */
export interface TwoYearOverlayBox {
  /** 箱の左端・右端・真ん中（足の番号、半端あり） */
  fromLogical: number
  toLogical: number
  midLogical: number
  open: number
  high: number
  low: number
  close: number
  rising: boolean
  status: TwoYearCandleStatus
  /** 上に出す期間の名前（例：2024〜2025、形成中・不完全の箱は「（形成中）」「（不完全）」つき） */
  label: string
}

/** 2 年足だけの表示の目盛り（例：2022-23） */
export function twoYearTickLabel(startYear: number): string {
  return `${startYear}-${String(startYear + 1).slice(-2)}`
}

/**
 * 2 年足の箱を、今の時間足の足の並び（barDates、古い順）の上の位置に直す。
 * - mode 'two-year'：2 年足だけの表示。箱は足 1 本の幅いっぱい（隙間なし）
 * - mode 'overlay'：日足・週足・月足に重ねる。箱は期間に入る最初の足から最後の足まで。
 *   期間の終わりがまだ来ていない箱（形成中）は、最近の足の間隔で先の足の数を見積もって延ばす
 */
export function buildTwoYearOverlayBoxes(
  candles: readonly TwoYearCandle[],
  barDates: readonly string[],
  mode: 'two-year' | 'overlay',
): TwoYearOverlayBox[] {
  const lastDate = barDates.at(-1)
  if (!lastDate) return []
  const boxes: TwoYearOverlayBox[] = []
  for (const [index, candle] of candles.entries()) {
    let fromLogical = index - 0.5
    let toLogical = index + 0.5
    if (mode === 'overlay') {
      const first = lowerBound(barDates, candle.periodStart)
      const last = lowerBound(barDates, nextDay(candle.periodEnd)) - 1
      if (first >= barDates.length || last < first) continue
      fromLogical = first - 0.5
      toLogical = last + 0.5 + (candle.status === 'forming' && candle.periodEnd > lastDate ? estimateBarsAhead(barDates, candle.periodEnd) : 0)
    }
    boxes.push({
      fromLogical,
      toLogical,
      midLogical: (fromLogical + toLogical) / 2,
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close,
      rising: candle.close >= candle.open,
      status: candle.status,
      label: `${candle.startYear}〜${candle.startYear + 1}${candle.status === 'forming' ? '（形成中）' : candle.status === 'incomplete' ? '（不完全）' : ''}`,
    })
  }
  return boxes
}

/** 足の番号の範囲 [start, end] にかかる箱の高値・安値（無ければ null）。価格の軸に入れる */
export function twoYearRangeAutoscale(
  boxes: readonly TwoYearOverlayBox[],
  start: number,
  end: number,
): { priceRange: { minValue: number; maxValue: number } } | null {
  const visible = boxes.filter((box) => box.toLogical > start && box.fromLogical < end)
  if (visible.length === 0) return null
  return {
    priceRange: {
      minValue: Math.min(...visible.map((box) => box.low)),
      maxValue: Math.max(...visible.map((box) => box.high)),
    },
  }
}

/** 最後の足から endDate までに来る足の数の見込み（最近の最大 60 本の平均の間隔で割る） */
export function estimateBarsAhead(barDates: readonly string[], endDate: string): number {
  const lastDate = barDates.at(-1)
  if (!lastDate || endDate <= lastDate) return 0
  const span = Math.min(60, barDates.length - 1)
  if (span < 1) return 0
  const daysPerBar = dayNumber(lastDate) - dayNumber(barDates[barDates.length - 1 - span])
  if (daysPerBar <= 0) return 0
  return Math.round((dayNumber(endDate) - dayNumber(lastDate)) / (daysPerBar / span))
}

/** 足 1 本の幅がこれ未満のとき、重ねる表示の足は終値の線にする（見分けられる幅の目安） */
export const TWO_YEAR_OVERLAY_CANDLE_MIN_SPACING_PX = 4

function lowerBound(dates: readonly string[], target: string): number {
  let lo = 0
  let hi = dates.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (dates[mid] < target) lo = mid + 1
    else hi = mid
  }
  return lo
}

function dayNumber(isoDate: string): number {
  return Date.parse(`${isoDate}T00:00:00Z`) / 86_400_000
}

function nextDay(isoDate: string): string {
  return new Date(Date.parse(`${isoDate}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
}
