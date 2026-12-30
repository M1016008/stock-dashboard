// 「今日」① ステージが変わった銘柄の選び方（DB を読まない）。
// 読み出しは lib/queries/stage-transition-scanner.ts の getTodayStageChanges。
import { getStageTransitionDirection, getStageTransitionTone } from '@/lib/hex-stage'
import { STAGE_CODE_AXES, changedStageCodeAxes } from '@/lib/stage-transition-scanner'

export const TODAY_STAGE_PICK_COUNT = 5

export type TodayStageChangeStatus = 'ok' | 'no_snapshots' | 'no_previous'

/** A stock whose full six-digit code differs between the latest snapshot date and the previous market date. */
export interface TodayStageChangeInputRow {
  ticker: string
  name: string
  fromCode: string
  toCode: string
  close: number | null
  previousClose: number | null
  sharesOutstanding: number | null
  averageTurnover20: number | null
}

export interface TodayStageChangeItem {
  ticker: string
  name: string
  fromCode: string
  toCode: string
  /** 0-based digit positions that changed (0 = 日A … 5 = 月B). */
  changed: number[]
  /** A digit entered 1 (improved side) or 4 (worsened side). */
  entered: boolean
  close: number | null
  /** close ÷ previous market date close − 1; null when either close is missing. */
  changeRate: number | null
  /** close × shares_outstanding when both are above 0, like lib/server/integrated-screener-serving.ts:445; else null. */
  marketCap: number | null
  averageTurnover20: number
}

export interface TodayStageChangePick {
  /** Stocks that entered 1 (improved) or 4 (worsened), largest market cap first. */
  first: TodayStageChangeItem[]
  /** Other changes on the same side filling the rest of the five rows. */
  fill: TodayStageChangeItem[]
}

export interface TodayStageChangeCounts {
  improved: number
  worsened: number
  /** Both better and worse digits: counted only, never listed. */
  mixed: number
  enteredOne: number
  enteredFour: number
  /** Changed stocks below the turnover floor or without a 20-session turnover. */
  belowFloor: number
  /** Improved and worsened stocks without a market cap (sorted last). */
  missingMarketCap: number
}

export interface TodayStageChangeSummary {
  counts: TodayStageChangeCounts
  improved: TodayStageChangePick
  worsened: TodayStageChangePick
}

export interface TodayStageChanges {
  status: TodayStageChangeStatus
  /** Latest daily_snapshots date. */
  date: string | null
  /** Previous market date (one global date, the same as the transition scanner). */
  previousDate: string | null
  /** MAX(ohlcv_daily.date). */
  priceDate: string | null
  /** ohlcv_daily rows on priceDate and on the date before it (null when there is no earlier date), to tell a half-written price date. */
  priceCount: number | null
  previousPriceCount: number | null
  /** MAX(daily_snapshots.computed_at) of the latest date, unix seconds. */
  computedAt: number | null
  /** Stocks with all six digits on the latest date (JP: active tickers only). */
  universeCount: number | null
  /** The same count on the previous market date, to tell a half-written latest date. */
  previousUniverseCount: number | null
  minTurnover: number
  /** Changed stocks dropped by input.onlyTickers before the floor (0 without a filter). */
  excludedByFilter: number
  summary: TodayStageChangeSummary
}

const finiteOrNull = (value: number | null) => (value != null && Number.isFinite(value) ? value : null)

function compareByMarketCap(a: TodayStageChangeItem, b: TodayStageChangeItem): number {
  if (a.marketCap !== b.marketCap) {
    if (a.marketCap == null) return 1
    if (b.marketCap == null) return -1
    return b.marketCap - a.marketCap
  }
  return a.ticker < b.ticker ? -1 : a.ticker > b.ticker ? 1 : 0
}

function pickSide(items: TodayStageChangeItem[]): TodayStageChangePick {
  const sorted = [...items].sort(compareByMarketCap)
  const first = sorted.filter((item) => item.entered).slice(0, TODAY_STAGE_PICK_COUNT)
  const fill = sorted.filter((item) => !item.entered).slice(0, TODAY_STAGE_PICK_COUNT - first.length)
  return { first, fill }
}

export function summarizeTodayStageChanges(
  rows: readonly TodayStageChangeInputRow[],
  minTurnover: number,
): TodayStageChangeSummary {
  const sides: Record<'improved' | 'worsened', TodayStageChangeItem[]> = { improved: [], worsened: [] }
  let mixed = 0
  let belowFloor = 0
  for (const row of rows) {
    const axes = changedStageCodeAxes(row.fromCode, row.toCode)
    if (axes.length === 0) continue
    const turnover = finiteOrNull(row.averageTurnover20)
    if (turnover == null || turnover < minTurnover) {
      belowFloor += 1
      continue
    }
    const better = axes.filter((axis) => getStageTransitionTone(getStageTransitionDirection(axis.from, axis.to)) === 'up').length
    if (better > 0 && better < axes.length) {
      mixed += 1
      continue
    }
    const side = better > 0 ? 'improved' : 'worsened'
    const target = side === 'improved' ? 1 : 4
    const close = finiteOrNull(row.close)
    const previousClose = finiteOrNull(row.previousClose)
    const shares = finiteOrNull(row.sharesOutstanding)
    sides[side].push({
      ticker: row.ticker,
      name: row.name,
      fromCode: row.fromCode,
      toCode: row.toCode,
      changed: axes.map((axis) => STAGE_CODE_AXES.findIndex((entry) => entry.key === axis.key)),
      entered: axes.some((axis) => axis.to === target),
      close,
      changeRate: close != null && previousClose != null && previousClose > 0 ? close / previousClose - 1 : null,
      marketCap: close != null && close > 0 && shares != null && shares > 0 ? close * shares : null,
      averageTurnover20: turnover,
    })
  }
  const listed = [...sides.improved, ...sides.worsened]
  return {
    counts: {
      improved: sides.improved.length,
      worsened: sides.worsened.length,
      mixed,
      enteredOne: sides.improved.filter((item) => item.entered).length,
      enteredFour: sides.worsened.filter((item) => item.entered).length,
      belowFloor,
      missingMarketCap: listed.filter((item) => item.marketCap == null).length,
    },
    improved: pickSide(sides.improved),
    worsened: pickSide(sides.worsened),
  }
}
