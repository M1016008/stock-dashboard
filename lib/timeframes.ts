import type { OHLCV } from '@/types/stock'
import { calculateStageFromThreeMa } from '@/lib/stage-classification'

export type TimeframeUnit = 'day' | 'week' | 'month' | 'year'
export type ChartIntervalCode =
  | 'D' | '2D' | '3D'
  | 'W' | '2W' | '3W'
  | 'M' | '2M' | '3M' | '6M'
  | 'Y' | '2Y' | '3Y' | '5Y'

export const CLOSE_TIMEFRAMES = [
  'D', '2D', '3D', '5D',
  'W', '2W', '3W', '5W',
  'M', '2M', '3M', '5M',
] as const

export type CloseTimeframe = (typeof CLOSE_TIMEFRAMES)[number]
export type TimeframeIntervalCode = ChartIntervalCode | CloseTimeframe

export interface TimeframeSpec {
  timeframe: TimeframeUnit
  multiplier: number
}

export interface TimeframeBucketContext {
  tradingDateIndex: ReadonlyMap<string, number>
  tradingYearDateIndex: ReadonlyMap<string, number>
  tradingYearWeekIndex: ReadonlyMap<string, number>
  anchorDate: string | null
}

export const CALENDAR_WEEK_ANCHOR_MONDAY = '1970-01-05'

export const CHART_INTERVAL_OPTIONS: Array<{
  code: ChartIntervalCode
  label: string
  spec: TimeframeSpec
  defaultPeriod: string
  initialVisiblePeriod: string
  defaultMaLines: number[]
}> = [
  { code: 'D', label: '日足', spec: { timeframe: 'day', multiplier: 1 }, defaultPeriod: '1y', initialVisiblePeriod: '1y', defaultMaLines: [5, 25, 75, 200] },
  { code: '2D', label: '2日足', spec: { timeframe: 'day', multiplier: 2 }, defaultPeriod: '2y', initialVisiblePeriod: '1y', defaultMaLines: [5, 25, 75, 200] },
  { code: '3D', label: '3日足', spec: { timeframe: 'day', multiplier: 3 }, defaultPeriod: '5y', initialVisiblePeriod: '2y', defaultMaLines: [5, 25, 75, 200] },
  { code: 'W', label: '週足', spec: { timeframe: 'week', multiplier: 1 }, defaultPeriod: '5y', initialVisiblePeriod: '5y', defaultMaLines: [13, 26, 52] },
  { code: '2W', label: '2週足', spec: { timeframe: 'week', multiplier: 2 }, defaultPeriod: '10y', initialVisiblePeriod: '5y', defaultMaLines: [13, 26, 52] },
  { code: '3W', label: '3週足', spec: { timeframe: 'week', multiplier: 3 }, defaultPeriod: 'all', initialVisiblePeriod: '10y', defaultMaLines: [13, 26, 52] },
  { code: 'M', label: '月足', spec: { timeframe: 'month', multiplier: 1 }, defaultPeriod: '10y', initialVisiblePeriod: '10y', defaultMaLines: [9, 24, 60] },
  { code: '2M', label: '2ヶ月足', spec: { timeframe: 'month', multiplier: 2 }, defaultPeriod: '10y', initialVisiblePeriod: '10y', defaultMaLines: [9, 24, 60] },
  { code: '3M', label: '3ヶ月足', spec: { timeframe: 'month', multiplier: 3 }, defaultPeriod: 'all', initialVisiblePeriod: '10y', defaultMaLines: [9, 24, 60] },
  { code: '6M', label: '6ヶ月足', spec: { timeframe: 'month', multiplier: 6 }, defaultPeriod: 'all', initialVisiblePeriod: 'all', defaultMaLines: [9, 24, 60] },
  { code: 'Y', label: '年足', spec: { timeframe: 'year', multiplier: 1 }, defaultPeriod: 'all', initialVisiblePeriod: 'all', defaultMaLines: [3, 5, 10] },
  { code: '2Y', label: '2年足', spec: { timeframe: 'year', multiplier: 2 }, defaultPeriod: 'all', initialVisiblePeriod: 'all', defaultMaLines: [3, 5, 10] },
  { code: '3Y', label: '3年足', spec: { timeframe: 'year', multiplier: 3 }, defaultPeriod: 'all', initialVisiblePeriod: 'all', defaultMaLines: [3, 5, 10] },
  { code: '5Y', label: '5年足', spec: { timeframe: 'year', multiplier: 5 }, defaultPeriod: 'all', initialVisiblePeriod: 'all', defaultMaLines: [3, 5, 10] },
]

const OPTION_BY_CODE = new Map(CHART_INTERVAL_OPTIONS.map((option) => [option.code, option]))

export function intervalToSpec(interval: TimeframeIntervalCode): TimeframeSpec {
  const configured = OPTION_BY_CODE.get(interval as ChartIntervalCode)?.spec
  if (configured) return configured
  const match = /^(\d+)?([DWM])$/.exec(interval)
  if (!match) return { timeframe: 'day', multiplier: 1 }
  const unit = match[2] === 'W' ? 'week' : match[2] === 'M' ? 'month' : 'day'
  return { timeframe: unit, multiplier: Number(match[1] ?? '1') }
}

export function intervalLabel(interval: ChartIntervalCode): string {
  return OPTION_BY_CODE.get(interval)?.label ?? interval
}

export function defaultPeriodForInterval(interval: ChartIntervalCode): string {
  return OPTION_BY_CODE.get(interval)?.defaultPeriod ?? '1y'
}

export function initialVisiblePeriodForInterval(interval: ChartIntervalCode): string {
  return OPTION_BY_CODE.get(interval)?.initialVisiblePeriod ?? '1y'
}

export function defaultMaLinesForInterval(interval: ChartIntervalCode): number[] {
  return OPTION_BY_CODE.get(interval)?.defaultMaLines ?? [5, 25, 75, 200]
}

export function parseInterval(value: string | null | undefined): ChartIntervalCode | null {
  if (!value) return null
  const normalized = value.trim().toUpperCase()
  return OPTION_BY_CODE.has(normalized as ChartIntervalCode) ? normalized as ChartIntervalCode : null
}

export function parseTimeframeSpec(args: {
  interval?: string | null
  timeframe?: string | null
  multiplier?: string | null
}): TimeframeSpec | null {
  const interval = parseInterval(args.interval)
  if (interval) return intervalToSpec(interval)

  const timeframe = args.timeframe?.trim().toLowerCase()
  if (timeframe !== 'day' && timeframe !== 'week' && timeframe !== 'month' && timeframe !== 'year') return null

  const multiplier = Number(args.multiplier ?? '1')
  if (!Number.isInteger(multiplier) || multiplier < 1 || multiplier > 12) return null
  return { timeframe, multiplier }
}

export function specToIntervalCode(spec: TimeframeSpec): ChartIntervalCode | null {
  for (const option of CHART_INTERVAL_OPTIONS) {
    if (option.spec.timeframe === spec.timeframe && option.spec.multiplier === spec.multiplier) {
      return option.code
    }
  }
  return null
}

export function createTimeframeBucketContext(tradingDates: readonly string[]): TimeframeBucketContext {
  const uniqueDates = [...new Set(tradingDates)].sort()
  const tradingYearDateIndex = new Map<string, number>()
  const tradingYearWeekIndex = new Map<string, number>()
  const nextDateIndexByYear = new Map<string, number>()
  const weekIndexByYear = new Map<string, Map<string, number>>()

  for (const date of uniqueDates) {
    const year = date.slice(0, 4)
    const dateIndex = nextDateIndexByYear.get(year) ?? 0
    tradingYearDateIndex.set(date, dateIndex)
    nextDateIndexByYear.set(year, dateIndex + 1)

    const weekStart = calendarWeekStart(date)
    const yearWeeks = weekIndexByYear.get(year) ?? new Map<string, number>()
    if (!weekIndexByYear.has(year)) weekIndexByYear.set(year, yearWeeks)
    let weekIndex = yearWeeks.get(weekStart)
    if (weekIndex == null) {
      weekIndex = yearWeeks.size
      yearWeeks.set(weekStart, weekIndex)
    }
    tradingYearWeekIndex.set(date, weekIndex)
  }

  return {
    tradingDateIndex: new Map(uniqueDates.map((date, index) => [date, index])),
    tradingYearDateIndex,
    tradingYearWeekIndex,
    anchorDate: uniqueDates[0] ?? null,
  }
}

export function requiresTradingSessionCalendar(spec: TimeframeSpec): boolean {
  return spec.timeframe === 'day' && Math.max(1, Math.floor(spec.multiplier)) > 1
}

/**
 * Multi-session daily candles are anchored to the exchange calendar. A sparse
 * symbol history cannot define where a 2D/3D block begins.
 */
export function resampleOhlcvWithTradingSessions(
  rows: OHLCV[],
  spec: TimeframeSpec,
  tradingDates: readonly string[],
): OHLCV[] {
  if (!requiresTradingSessionCalendar(spec)) return resampleOhlcv(rows, spec)
  if (rows.length === 0) return []
  if (tradingDates.length === 0) throw new Error('market_trading_sessions_required')
  return resampleOhlcv(rows, spec, createTimeframeBucketContext(tradingDates))
}

/**
 * Multi-session candles for one symbol whose history may be longer than the calendar (a benchmark's
 * sessions: SPY starts in 1993, AAPL in 1980). Rows before the first session cannot be placed in a block
 * and are left out. A row inside the calendar's range that the calendar lacks is a data gap (or the
 * benchmark's day not imported yet): null comes back, so a caller can leave the view out instead of failing.
 */
export function resampleOhlcvOnCoveredTradingSessions(
  rows: OHLCV[],
  spec: TimeframeSpec,
  tradingDates: readonly string[],
): OHLCV[] | null {
  if (!requiresTradingSessionCalendar(spec)) return resampleOhlcv(rows, spec)
  if (tradingDates.length === 0) return null
  const sessions = new Set(tradingDates)
  const firstSession = [...sessions].sort()[0]
  const covered = rows.filter((row) => row.date >= firstSession)
  if (covered.some((row) => !sessions.has(row.date))) return null
  return resampleOhlcvWithTradingSessions(covered, spec, tradingDates)
}

export function getTimeframeBucketKey(
  isoDate: string,
  spec: TimeframeSpec,
  context?: TimeframeBucketContext,
): string {
  const multiplier = Math.max(1, Math.floor(spec.multiplier))

  if (spec.timeframe === 'day') {
    if (multiplier === 1) return `day:${isoDate}`
    const tradingIndex = context?.tradingYearDateIndex.get(isoDate)
    if (tradingIndex == null) {
      throw new Error(`Trading-year session index is required for ${multiplier}D bucket: ${isoDate}`)
    }
    return `day:${isoDate.slice(0, 4)}:${multiplier}:${Math.floor(tradingIndex / multiplier)}`
  }

  if (spec.timeframe === 'week' && multiplier > 1) {
    const bucket = tradingViewWeekBucket(isoDate, multiplier)
    return `week:${bucket.year}:${multiplier}:${bucket.index}`
  }

  if (spec.timeframe === 'month') {
    const month = Number(isoDate.slice(5, 7)) - 1
    return `month:${isoDate.slice(0, 4)}:${multiplier}:${Math.floor(month / multiplier)}`
  }

  const rawKey = spec.timeframe === 'week'
    ? calendarWeekBucket(isoDate)
    : yearBucket(isoDate)
  return `${spec.timeframe}:${multiplier}:${Math.floor(rawKey / multiplier)}`
}

export function resampleOhlcv(
  rows: OHLCV[],
  spec: TimeframeSpec,
  context?: TimeframeBucketContext,
): OHLCV[] {
  const multiplier = Math.max(1, Math.floor(spec.multiplier))
  const sorted = rows
    .filter((row) => row.date && Number.isFinite(row.open) && Number.isFinite(row.high) && Number.isFinite(row.low) && Number.isFinite(row.close))
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date))

  if (sorted.length === 0 || (spec.timeframe === 'day' && multiplier === 1)) {
    return sorted.map((row) => ({ ...row }))
  }

  const bucketContext = context ?? createTimeframeBucketContext(sorted.map((row) => row.date))
  const grouped: OHLCV[] = []
  let currentKey: string | null = null
  let current: OHLCV | null = null
  for (const row of sorted) {
    const key = getTimeframeBucketKey(row.date, { ...spec, multiplier }, bucketContext)

    if (key !== currentKey) {
      if (current) grouped.push(current)
      currentKey = key
      current = { ...row }
      continue
    }

    current = mergeCandle(current, row)
  }

  if (current) grouped.push(current)
  return grouped
}

export function smaAt(rows: OHLCV[], period: number, index = rows.length - 1): number | null {
  if (!Number.isInteger(period) || period <= 0 || index < period - 1 || index >= rows.length) return null
  let sum = 0
  for (let i = index - period + 1; i <= index; i += 1) {
    const close = rows[i]?.close
    if (!Number.isFinite(close)) return null
    sum += close
  }
  return sum / period
}

export function smaSeries(rows: OHLCV[], period: number): Array<number | null> {
  const out: Array<number | null> = []
  let sum = 0
  for (let i = 0; i < rows.length; i += 1) {
    sum += rows[i].close
    if (i >= period) sum -= rows[i - period].close
    out.push(i >= period - 1 ? sum / period : null)
  }
  return out
}

export function stageFromThreeMa(ma1: number | null, ma2: number | null, ma3: number | null): number | null {
  return calculateStageFromThreeMa(ma1, ma2, ma3)
}

export function angleDeg(current: number | null | undefined, previous: number | null | undefined, bars: number): number | null {
  if (current == null || previous == null || !Number.isFinite(current) || !Number.isFinite(previous) || previous === 0 || bars <= 0) return null
  const slope = (((current - previous) / previous) * 100) / bars
  return Math.atan(slope) * (180 / Math.PI)
}

function mergeCandle(current: OHLCV | null, row: OHLCV): OHLCV {
  if (!current) return { ...row }
  return {
    date: row.date,
    open: current.open,
    high: Math.max(current.high, row.high),
    low: Math.min(current.low, row.low),
    close: row.close,
    volume: current.volume + row.volume,
    adjustedClose: row.adjustedClose ?? current.adjustedClose ?? null,
  }
}

export function calendarWeekBucket(isoDate: string): number {
  const monday = Date.parse(`${calendarWeekStart(isoDate)}T00:00:00Z`)
  const epochMonday = Date.parse(`${CALENDAR_WEEK_ANCHOR_MONDAY}T00:00:00Z`)
  return Math.floor((monday - epochMonday) / (7 * 86_400_000))
}

/**
 * TradingView multi-week bars restart from the exchange year's first trading
 * week. A calendar week spanning New Year remains attached to the year in
 * which its Monday falls, so US sessions on Dec 31 and Jan 2 stay in the same
 * bar while a JP year-end followed by the next Monday still closes the bar.
 */
export function tradingViewWeekBucketIndex(isoDate: string, multiplier = 1): number {
  return tradingViewWeekBucket(isoDate, multiplier).index
}

function tradingViewWeekBucket(isoDate: string, multiplier = 1): { year: string; index: number } {
  const normalizedMultiplier = Math.max(1, Math.floor(multiplier))
  const weekStart = calendarWeekStart(isoDate)
  const year = weekStart.slice(0, 4)
  const firstSession = new Date(`${year}-01-04T00:00:00Z`)
  if (firstSession.getUTCDay() === 6) firstSession.setUTCDate(firstSession.getUTCDate() + 2)
  if (firstSession.getUTCDay() === 0) firstSession.setUTCDate(firstSession.getUTCDate() + 1)
  const firstWeek = Date.parse(`${calendarWeekStart(firstSession.toISOString().slice(0, 10))}T00:00:00Z`)
  const currentWeek = Date.parse(`${weekStart}T00:00:00Z`)
  const weekIndex = Math.floor((currentWeek - firstWeek) / (7 * 86_400_000))
  return { year, index: Math.floor(weekIndex / normalizedMultiplier) }
}

/** Monotonic numeric key for ordering TradingView-compatible multi-week bars. */
export function tradingViewWeekBucketOrdinal(isoDate: string, multiplier = 1): number {
  const bucket = tradingViewWeekBucket(isoDate, multiplier)
  return Number(bucket.year) * 100 + bucket.index
}

export function calendarWeekStart(isoDate: string): string {
  return mondayUtc(isoDate).toISOString().slice(0, 10)
}

export function calendarMonthBucket(isoDate: string): number {
  const year = Number(isoDate.slice(0, 4))
  const month = Number(isoDate.slice(5, 7))
  return (year - 1970) * 12 + (month - 1)
}

function yearBucket(isoDate: string): number {
  return Number(isoDate.slice(0, 4)) - 1970
}

function mondayUtc(isoDate: string): Date {
  const date = new Date(`${isoDate}T00:00:00Z`)
  const day = date.getUTCDay()
  const daysFromMonday = day === 0 ? 6 : day - 1
  date.setUTCDate(date.getUTCDate() - daysFromMonday)
  date.setUTCHours(0, 0, 0, 0)
  return date
}
