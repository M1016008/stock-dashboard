import { execAll, execGet, type Args } from '@/lib/db/client'
import { universeSqlCondition, type UniverseFilterValue } from '@/lib/market-universe'
import { usInvestableSymbolSql } from '@/lib/us-symbol-quality'
import { summarizeTodayStageChanges, type TodayStageChanges } from '@/lib/today-stage-changes'
import {
  STAGE_TRANSITION_AVERAGE_SESSIONS,
  STAGE_TRANSITION_MAX_CUSTOM_DAYS,
  changedStageCodeAxes,
  inclusiveCalendarDays,
  isIsoDate,
  isStageCode,
  isStageCodeFilter,
  startOfMonth,
  startOfWeek,
  type StageTransitionRow,
  type StageTransitionSearchInput,
  type StageTransitionSort,
} from '@/lib/stage-transition-scanner'

export interface StageTransitionQueryExecutor {
  all<T>(sql: string, args?: readonly unknown[]): Promise<T[]>
  get<T>(sql: string, args?: readonly unknown[]): Promise<T | undefined>
}

const defaultExecutor: StageTransitionQueryExecutor = {
  all: (sql, args = []) => execAll(sql, args as Args),
  get: (sql, args = []) => execGet(sql, args as Args),
}

export interface StageTransitionResolvedRange {
  latestDate: string
  requestedStartDate: string
  requestedEndDate: string
  startDate: string
  endDate: string
  previousMarketDate: string | null
}

export interface StageTransitionFilterOptions {
  industries33: string[]
  marketSegments: string[]
}

export interface StageTransitionSearchResult {
  rows: StageTransitionRow[]
  total: number
  page: number
  pageSize: number
  totalPages: number
  range: StageTransitionResolvedRange
}

export interface StageTransitionSearchOptions {
  /** JP defaults to its current investable universe; US PIT searches keep historical inactive tickers. */
  requireActiveTicker?: boolean
}

type RawTransitionRow = {
  ticker: string
  name: string | null
  transition_date: string
  from_code: string
  to_code: string
  sector33_name: string | null
  market_segment: string | null
  close: number | null
  avg_volume: number | null
  avg_turnover: number | null
  total_count: number
}

const SORT_SQL: Record<StageTransitionSort, string> = {
  date: 'transition_date',
  ticker: 'ticker',
  industry: 'sector33_name',
  price: 'close',
  avgVolume: 'avg_volume',
  avgTurnover: 'avg_turnover',
}

const STAGE_COLUMNS = [
  'daily_a_stage',
  'daily_b_stage',
  'weekly_a_stage',
  'weekly_b_stage',
  'monthly_a_stage',
  'monthly_b_stage',
] as const

function stageCodeSql(alias: string) {
  return `CASE
  WHEN ${alias}.daily_a_stage BETWEEN 1 AND 6
   AND ${alias}.daily_b_stage BETWEEN 1 AND 6
   AND ${alias}.weekly_a_stage BETWEEN 1 AND 6
   AND ${alias}.weekly_b_stage BETWEEN 1 AND 6
   AND ${alias}.monthly_a_stage BETWEEN 1 AND 6
   AND ${alias}.monthly_b_stage BETWEEN 1 AND 6
  THEN printf('%d%d%d%d%d%d',
    ${alias}.daily_a_stage, ${alias}.daily_b_stage, ${alias}.weekly_a_stage,
    ${alias}.weekly_b_stage, ${alias}.monthly_a_stage, ${alias}.monthly_b_stage
  )
END`
}

export class StageTransitionInputError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message)
    this.name = 'StageTransitionInputError'
  }
}

export async function resolveStageTransitionRange(
  input: Pick<StageTransitionSearchInput, 'period' | 'customFrom' | 'customTo'>,
  executor: StageTransitionQueryExecutor = defaultExecutor,
): Promise<StageTransitionResolvedRange> {
  const latest = await executor.get<{ date: string | null }>(
    'SELECT MAX(date) AS date FROM daily_snapshots',
  )
  if (!latest?.date) throw new StageTransitionInputError('stage_data_unavailable', 'ステージ履歴がありません。')

  let requestedEndDate = latest.date
  let requestedStartDate = latest.date
  if (input.period === 'week') requestedStartDate = startOfWeek(latest.date)
  if (input.period === 'month') requestedStartDate = startOfMonth(latest.date)
  if (input.period === 'custom') {
    if (!input.customFrom || !input.customTo || !isIsoDate(input.customFrom) || !isIsoDate(input.customTo)) {
      throw new StageTransitionInputError('custom_range_required', '期間指定には開始日と終了日が必要です。')
    }
    if (input.customFrom > input.customTo) {
      throw new StageTransitionInputError('custom_range_reversed', '終了日は開始日以降にしてください。')
    }
    if (inclusiveCalendarDays(input.customFrom, input.customTo) > STAGE_TRANSITION_MAX_CUSTOM_DAYS) {
      throw new StageTransitionInputError(
        'custom_range_too_large',
        `期間指定は${STAGE_TRANSITION_MAX_CUSTOM_DAYS}日以内にしてください。`,
      )
    }
    requestedStartDate = input.customFrom
    requestedEndDate = input.customTo
  }

  const end = await executor.get<{ date: string | null }>(
    'SELECT MAX(date) AS date FROM daily_snapshots WHERE date <= ?',
    [requestedEndDate],
  )
  if (!end?.date) throw new StageTransitionInputError('range_unavailable', '指定期間のステージ履歴がありません。')

  const start = await executor.get<{ date: string | null }>(
    'SELECT MIN(date) AS date FROM daily_snapshots WHERE date >= ? AND date <= ?',
    [requestedStartDate, end.date],
  )
  if (!start?.date) throw new StageTransitionInputError('range_unavailable', '指定期間のステージ履歴がありません。')
  const previous = await executor.get<{ date: string | null }>(
    'SELECT MAX(date) AS date FROM daily_snapshots WHERE date < ?',
    [start.date],
  )

  return {
    latestDate: latest.date,
    requestedStartDate,
    requestedEndDate,
    startDate: start.date,
    endDate: end.date,
    previousMarketDate: previous?.date ?? null,
  }
}

export async function getStageTransitionFilterOptions(
  executor: StageTransitionQueryExecutor = defaultExecutor,
): Promise<StageTransitionFilterOptions> {
  const [industries, markets] = await Promise.all([
    executor.all<{ value: string }>(
      `SELECT DISTINCT sector33_name AS value
       FROM ticker_universe
       WHERE active = 1 AND sector33_name IS NOT NULL AND TRIM(sector33_name) <> ''
       ORDER BY sector33_name`,
    ),
    executor.all<{ value: string }>(
      `SELECT DISTINCT market_segment AS value
       FROM ticker_universe
       WHERE active = 1 AND market_segment IS NOT NULL AND TRIM(market_segment) <> ''
       ORDER BY market_segment`,
    ),
  ])
  return {
    industries33: industries.map((row) => row.value),
    marketSegments: markets.map((row) => row.value),
  }
}

function assertSearchInput(input: StageTransitionSearchInput) {
  if (!isStageCodeFilter(input.fromCode) || !isStageCodeFilter(input.toCode)) {
    throw new StageTransitionInputError('invalid_stage_code', '6桁すべてに1〜6の数字を入力するか、Anyを指定してください。')
  }
  if (isStageCode(input.fromCode) && input.fromCode === input.toCode) {
    throw new StageTransitionInputError('unchanged_stage_code', '遷移前と遷移後には異なるコードを指定してください。')
  }
  const ranges: Array<[number | null, number | null, string]> = [
    [input.minPrice, input.maxPrice, '株価'],
    [input.minAvgVolume, input.maxAvgVolume, '平均出来高'],
    [input.minAvgTurnover, input.maxAvgTurnover, '平均売買代金'],
  ]
  for (const [min, max, label] of ranges) {
    if ((min != null && (!Number.isFinite(min) || min < 0)) || (max != null && (!Number.isFinite(max) || max < 0))) {
      throw new StageTransitionInputError('invalid_numeric_filter', `${label}には0以上の数値を入力してください。`)
    }
    if (min != null && max != null && min > max) {
      throw new StageTransitionInputError('reversed_numeric_filter', `${label}の下限は上限以下にしてください。`)
    }
  }
  if (!Number.isInteger(input.page) || input.page < 1) {
    throw new StageTransitionInputError('invalid_page', 'ページ番号が不正です。')
  }
  if (![25, 50, 100].includes(input.pageSize)) {
    throw new StageTransitionInputError('invalid_page_size', '表示件数が不正です。')
  }
}

export function buildStageTransitionSearchSql(
  input: StageTransitionSearchInput,
  range: StageTransitionResolvedRange,
  options: StageTransitionSearchOptions = {},
): { sql: string; args: unknown[] } {
  const toIsExact = isStageCode(input.toCode)
  const fromIsExact = isStageCode(input.fromCode)
  const args: unknown[] = []
  const universe = universeSqlCondition('current.ticker', input.universeFilter)
  const currentConditions = toIsExact
    ? STAGE_COLUMNS.map((column) => `current.${column} = ?`)
    : [`${stageCodeSql('current')} IS NOT NULL`]
  if (toIsExact) args.push(...[...input.toCode].map(Number))
  args.push(range.startDate, range.endDate)
  args.push(...universe.params)
  const previousConditions = fromIsExact
    ? STAGE_COLUMNS.map((column) => `previous.${column} = ?`)
    : [`${stageCodeSql('previous')} IS NOT NULL`]
  if (fromIsExact) args.push(...[...input.fromCode].map(Number))
  const filters: string[] = []
  const addFilter = (sql: string, value: unknown) => {
    filters.push(sql)
    args.push(value)
  }
  if (input.industry33) addFilter('sector33_name = ?', input.industry33)
  if (input.marketSegment) addFilter('market_segment = ?', input.marketSegment)
  if (input.minPrice != null) addFilter('close >= ?', input.minPrice)
  if (input.maxPrice != null) addFilter('close <= ?', input.maxPrice)
  if (input.minAvgVolume != null) addFilter('avg_volume >= ?', input.minAvgVolume)
  if (input.maxAvgVolume != null) addFilter('avg_volume <= ?', input.maxAvgVolume)
  if (input.minAvgTurnover != null) addFilter('avg_turnover >= ?', input.minAvgTurnover)
  if (input.maxAvgTurnover != null) addFilter('avg_turnover <= ?', input.maxAvgTurnover)

  const sortColumn = SORT_SQL[input.sort]
  const direction = input.direction === 'asc' ? 'ASC' : 'DESC'
  const orderSql = input.sort === 'date'
    ? `transition_date ${direction}, ticker ASC`
    : `${sortColumn} IS NULL ASC, ${sortColumn} ${direction}, transition_date DESC, ticker ASC`
  args.push(input.pageSize, (input.page - 1) * input.pageSize)

  return {
    sql: `WITH current_candidates AS MATERIALIZED (
      SELECT current.ticker,
             current.date AS transition_date,
             ${stageCodeSql('current')} AS to_code
      FROM daily_snapshots AS current
      WHERE ${currentConditions.join('\n        AND ')}
        AND current.date BETWEEN ? AND ?
        ${universe.sql ? `AND ${universe.sql}` : ''}
    ),
    transitions AS (
      SELECT current.ticker,
             current.transition_date,
             ${stageCodeSql('previous')} AS from_code,
             current.to_code
      FROM current_candidates AS current
      JOIN daily_snapshots AS previous
        ON previous.ticker = current.ticker
       AND previous.date = (
         SELECT MAX(prior.date)
         FROM daily_snapshots AS prior
         WHERE prior.date < current.transition_date
       )
      WHERE ${previousConditions.join('\n        AND ')}
        AND ${stageCodeSql('previous')} <> current.to_code
    ),
    enriched AS MATERIALIZED (
      SELECT transitions.ticker,
             COALESCE(NULLIF(TRIM(ticker_universe.name), ''), transitions.ticker) AS name,
             transitions.transition_date,
             transitions.from_code,
             transitions.to_code,
             ticker_universe.sector33_name,
             ticker_universe.market_segment,
             event_price.close,
             (
               SELECT AVG(recent.volume)
               FROM (
                 SELECT volume
                 FROM ohlcv_daily
                 WHERE ticker = transitions.ticker
                   AND date <= transitions.transition_date
                 ORDER BY date DESC
                 LIMIT ${STAGE_TRANSITION_AVERAGE_SESSIONS}
               ) AS recent
             ) AS avg_volume,
             (
               SELECT AVG(recent.close * recent.volume)
               FROM (
                 SELECT close, volume
                 FROM ohlcv_daily
                 WHERE ticker = transitions.ticker
                   AND date <= transitions.transition_date
                 ORDER BY date DESC
                 LIMIT ${STAGE_TRANSITION_AVERAGE_SESSIONS}
               ) AS recent
             ) AS avg_turnover
      FROM transitions
      LEFT JOIN ticker_universe ON ticker_universe.ticker = transitions.ticker
      LEFT JOIN ohlcv_daily AS event_price
        ON event_price.ticker = transitions.ticker
       AND event_price.date = transitions.transition_date
      ${options.requireActiveTicker === false ? '' : 'WHERE ticker_universe.active = 1'}
    ),
    filtered AS (
      SELECT *
      FROM enriched
      ${filters.length > 0 ? `WHERE ${filters.join(' AND ')}` : ''}
    )
    SELECT *, COUNT(*) OVER () AS total_count
    FROM filtered
    ORDER BY ${orderSql}
    LIMIT ? OFFSET ?`,
    args,
  }
}

export async function searchStageTransitions(
  input: StageTransitionSearchInput,
  executor: StageTransitionQueryExecutor = defaultExecutor,
  options: StageTransitionSearchOptions = {},
): Promise<StageTransitionSearchResult> {
  assertSearchInput(input)
  const range = await resolveStageTransitionRange(input, executor)
  const query = buildStageTransitionSearchSql(input, range, options)
  const rows = await executor.all<RawTransitionRow>(query.sql, query.args)
  let total = Number(rows[0]?.total_count ?? 0)

  // COUNT(*) OVER() has no row to carry the count when OFFSET is past the last
  // page. Re-read a single first-page row only for that exceptional URL state so
  // the UI can preserve the real total and offer a return to page 1.
  if (rows.length === 0 && input.page > 1) {
    const countCarrierQuery = buildStageTransitionSearchSql(
      { ...input, page: 1, pageSize: 25 },
      range,
      options,
    )
    const countCarrier = await executor.all<RawTransitionRow>(countCarrierQuery.sql, countCarrierQuery.args)
    total = Number(countCarrier[0]?.total_count ?? 0)
  }
  return {
    rows: rows.map((row) => ({
      ticker: row.ticker,
      name: row.name ?? row.ticker,
      transitionDate: row.transition_date,
      fromCode: row.from_code,
      toCode: row.to_code,
      changedAxes: changedStageCodeAxes(row.from_code, row.to_code),
      sector33: row.sector33_name,
      marketSegment: row.market_segment,
      price: row.close == null ? null : Number(row.close),
      averageVolume20: row.avg_volume == null ? null : Number(row.avg_volume),
      averageTurnover20: row.avg_turnover == null ? null : Number(row.avg_turnover),
    })),
    total,
    page: input.page,
    pageSize: input.pageSize,
    totalPages: total === 0 ? 0 : Math.ceil(total / input.pageSize),
    range,
  }
}

export interface TodayStageChangesInput {
  /** 20-session average turnover floor (P1), in yen or dollars. */
  minTurnover: number
  universeFilter?: UniverseFilterValue
  /** Only active ticker_universe rows (default true). The page reads only the latest day, so the
   *  point-in-time reason the US transition search passes false does not apply here. */
  requireActiveTicker?: boolean
  /** US: also drop test and malformed symbols, like the US 6-stage screen (lib/server/us-hex-serving.ts). */
  usInvestableOnly?: boolean
  /** Keep only changed stocks this allows, before the turnover floor (US stock-only filter, U-T2). */
  onlyTickers?: { allows(ticker: string): boolean }
}

type RawTodayStageChangeRow = {
  ticker: string
  name: string | null
  from_code: string
  to_code: string
  close: number | null
  previous_close: number | null
  shares_outstanding: number | null
  avg_turnover: number | null
}

const numberOrNull = (value: unknown) => (value == null ? null : Number(value))

/**
 * 「今日」①: every stock whose full six-digit code differs between the latest
 * snapshot date and the previous market date, plus the counts for the toolbar.
 * Reads only those two dates through the (ticker, date) and date indexes.
 */
export async function getTodayStageChanges(
  input: TodayStageChangesInput,
  executor: StageTransitionQueryExecutor = defaultExecutor,
): Promise<TodayStageChanges> {
  const { minTurnover } = input
  if (!Number.isFinite(minTurnover) || minTurnover < 0) {
    throw new StageTransitionInputError('invalid_numeric_filter', '売買代金の下限には0以上の数値を入力してください。')
  }
  const priceDate = await executor.get<{ date: string | null }>('SELECT MAX(date) AS date FROM ohlcv_daily')
  // 株価の日と、その前の日の行の数（書いている途中の日を「済み」と言わないため。date の索引で数える）
  const priceCounts = priceDate?.date
    ? await executor.get<{ latest_count: number | null; previous_count: number | null }>(
      `SELECT (SELECT COUNT(*) FROM ohlcv_daily WHERE date = ?) AS latest_count,
              (SELECT COUNT(*) FROM ohlcv_daily WHERE date = prev.date) AS previous_count
       FROM (SELECT MAX(date) AS date FROM ohlcv_daily WHERE date < ?) AS prev
       WHERE prev.date IS NOT NULL`,
      [priceDate.date, priceDate.date],
    )
    : undefined
  const result: TodayStageChanges = {
    status: 'no_snapshots',
    date: null,
    previousDate: null,
    priceDate: priceDate?.date ?? null,
    priceCount: priceCounts ? numberOrNull(priceCounts.latest_count) : null,
    previousPriceCount: priceCounts ? numberOrNull(priceCounts.previous_count) : null,
    computedAt: null,
    universeCount: null,
    previousUniverseCount: null,
    minTurnover,
    excludedByFilter: 0,
    summary: summarizeTodayStageChanges([], minTurnover),
  }
  let range: StageTransitionResolvedRange
  try {
    range = await resolveStageTransitionRange({ period: 'today', customFrom: null, customTo: null }, executor)
  } catch (error) {
    if (error instanceof StageTransitionInputError && error.code === 'stage_data_unavailable') return result
    throw error
  }

  const activeOnly = input.requireActiveTicker !== false
  const universe = universeSqlCondition('snap.ticker', input.universeFilter ?? null)
  const universeSql = `${universe.sql ? `AND ${universe.sql}` : ''} ${input.usInvestableOnly ? `AND ${usInvestableSymbolSql('snap.ticker')}` : ''}`
  const completeStats = (date: string) => executor.get<{ complete_count: number | null; computed_at: number | null }>(
    `SELECT COUNT(CASE WHEN ${stageCodeSql('snap')} IS NOT NULL ${activeOnly ? 'AND uni.active = 1' : ''} ${universeSql} THEN 1 END) AS complete_count,
            MAX(snap.computed_at) AS computed_at
     FROM daily_snapshots AS snap
     LEFT JOIN ticker_universe AS uni ON uni.ticker = snap.ticker
     WHERE snap.date = ?`,
    [...universe.params, date],
  )
  const stats = await completeStats(range.endDate)
  result.status = 'no_previous'
  result.date = range.endDate
  result.previousDate = range.previousMarketDate
  result.computedAt = numberOrNull(stats?.computed_at)
  const filter = input.onlyTickers
  // onlyTickers がある時は、帯の数も絞った後の数にする（⑤ U-T1、③ と 12/30 に決めた）。数える条件は completeStats の COUNT と同じで、
  // 変化の行と同じ allows を足す。onlyTickers が無い時（日本株と今の呼び方）は COUNT のまま。
  const allowedCount = async (date: string) => {
    if (!filter) return null
    const complete = await executor.all<{ ticker: string }>(
      `SELECT snap.ticker
       FROM daily_snapshots AS snap
       LEFT JOIN ticker_universe AS uni ON uni.ticker = snap.ticker
       WHERE snap.date = ? AND ${stageCodeSql('snap')} IS NOT NULL ${activeOnly ? 'AND uni.active = 1' : ''} ${universeSql}`,
      [date, ...universe.params],
    )
    return complete.filter((row) => filter.allows(row.ticker)).length
  }
  result.universeCount = (await allowedCount(range.endDate)) ?? Number(stats?.complete_count ?? 0)
  if (!range.previousMarketDate) return result
  // 前の営業日を同じ数え方で（書いている途中の日を「済み」と言わないため）
  result.previousUniverseCount = (await allowedCount(range.previousMarketDate))
    ?? Number((await completeStats(range.previousMarketDate))?.complete_count ?? 0)

  const rows = await executor.all<RawTodayStageChangeRow>(
    `WITH latest_codes AS MATERIALIZED (
      SELECT snap.ticker, ${stageCodeSql('snap')} AS to_code
      FROM daily_snapshots AS snap
      WHERE snap.date = ? ${universeSql}
    ),
    changed AS MATERIALIZED (
      SELECT latest_codes.ticker, ${stageCodeSql('prev_snap')} AS from_code, latest_codes.to_code
      FROM latest_codes
      JOIN daily_snapshots AS prev_snap
        ON prev_snap.ticker = latest_codes.ticker
       AND prev_snap.date = ?
      WHERE latest_codes.to_code IS NOT NULL
        AND ${stageCodeSql('prev_snap')} IS NOT NULL
        AND ${stageCodeSql('prev_snap')} <> latest_codes.to_code
    )
    SELECT changed.ticker,
           COALESCE(NULLIF(TRIM(uni.name), ''), changed.ticker) AS name,
           changed.from_code,
           changed.to_code,
           px.close,
           prev_px.close AS previous_close,
           uni.shares_outstanding,
           (
             SELECT AVG(recent.close * recent.volume)
             FROM (
               SELECT close, volume
               FROM ohlcv_daily
               WHERE ticker = changed.ticker
                 AND date <= ?
               ORDER BY date DESC
               LIMIT ${STAGE_TRANSITION_AVERAGE_SESSIONS}
             ) AS recent
           ) AS avg_turnover
    FROM changed
    LEFT JOIN ticker_universe AS uni ON uni.ticker = changed.ticker
    LEFT JOIN ohlcv_daily AS px ON px.ticker = changed.ticker AND px.date = ?
    LEFT JOIN ohlcv_daily AS prev_px ON prev_px.ticker = changed.ticker AND prev_px.date = ?
    ${activeOnly ? 'WHERE uni.active = 1' : ''}`,
    [range.endDate, ...universe.params, range.previousMarketDate, range.endDate, range.endDate, range.previousMarketDate],
  )
  const kept = filter ? rows.filter((row) => filter.allows(row.ticker)) : rows
  result.status = 'ok'
  result.excludedByFilter = rows.length - kept.length
  result.summary = summarizeTodayStageChanges(kept.map((row) => ({
    ticker: row.ticker,
    name: row.name ?? row.ticker,
    fromCode: row.from_code,
    toCode: row.to_code,
    close: numberOrNull(row.close),
    previousClose: numberOrNull(row.previous_close),
    sharesOutstanding: numberOrNull(row.shares_outstanding),
    averageTurnover20: numberOrNull(row.avg_turnover),
  })), minTurnover)
  return result
}
