import type { RisingCloseLine } from '@/lib/two-year-candles'
import { evaluateRisingCloseLineAtDate } from '@/lib/two-year-line-registry'

/** チャートの線の点（画面だけ）。足の日付だけに置き、2 つの起点の位置（足か、前後の足の境目）を本数で結ぶ。
 * 起点が足の外なら暦日の値。計算の値（角度・距離）は evaluateRisingCloseLineAtDate のまま。 */
export function projectRisingCloseLineToBars(
  line: RisingCloseLine,
  dates: readonly string[],
): Array<{ time: string; value: number }> {
  const sorted = [...new Set(dates)].sort()
  const [start, end] = line.points
  const position = (date: string) => {
    const index = sorted.findIndex((item) => item >= date)
    return index < 0 ? null : sorted[index] === date ? index : index - 0.5
  }
  const from = position(start.date)
  const to = position(end.date)
  const perBar = from !== null && to !== null && from >= 0 && to > from ? (end.value - start.value) / (to - from) : null
  return sorted
    .map((time, index) => ({
      time,
      value: perBar === null ? evaluateRisingCloseLineAtDate(line, time) : index >= from! ? start.value + perBar * (index - from!) : null,
    }))
    .filter((point): point is { time: string; value: number } => point.value !== null && Number.isFinite(point.value) && point.value > 0)
}
