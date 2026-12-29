import { client, execAll, execGet, localDatabaseMutationVersion } from '@/lib/db/client'
import { buildShortTermCheck } from '@/lib/short-term-check'
import { evaluateEvEbitda, METRIC_DEFINITION_REGISTRY } from '@/lib/financial-metrics'
import {
  SCREENING_METRIC_MAP,
  type IntegratedScreeningResponse,
  type IntegratedScreeningRow,
  type IntegratedScreeningSortKey,
  type ScreeningCondition,
  type ScreeningCoverage,
  type ScreeningMetricKey,
  type ScreeningOperator,
} from '@/lib/integrated-screener'
import type { IntegratedScreeningEvaluationSet } from '@/lib/screener-evaluation'
import { stableCacheKey } from '@/lib/api/serving-cache'
import { KeyedSingleflight } from '@/lib/server/keyed-singleflight'
import { ML_PROBABILITY_FAMILY } from '@/lib/ml/probability-record'
import { loadScreenerProbabilitiesSafely, withProbabilities } from '@/lib/server/screener/ml-probability'

export const SCREENING_SERVING_SOURCE_VERSION = 'integrated-screener-serving-v4'
const BUILD_WRITE_CHUNK = 80
const RESULT_CACHE_TTL_MS = 60_000
const SERVING_METADATA_CACHE_LIMIT = 64
const CERTIFIED_PIT_SOURCE_PREFIX = 'pit-v1:'
const SCREENING_METRIC_SQL = [
  'eps_growth', 'revenue_cagr_3y', 'revenue_cagr_5y', 'roe', 'roa', 'standard_fcf', 'fcf_yield', 'net_debt', 'roic',
  'per', 'forward_per', 'pbr', 'psr', 'ev_ebitda', 'dividend_yield', 'payout_ratio', 'revenue_growth',
].map((metric) => `'${metric}'`).join(',')
const responseCache = new Map<string, { expiresAt: number; value: IntegratedScreeningResponse }>()
const globalForIntegratedScreener = global as typeof globalThis & {
  integratedScreenerBuildSingleflight?: KeyedSingleflight
  integratedScreenerSourceStateSingleflight?: KeyedSingleflight
  integratedScreenerSourceStateCache?: Map<string, {
    dataVersion: number
    mutationVersion: number
    value: ScreeningSourceState
  }>
  integratedScreenerServingResultCache?: Map<string, {
    dataVersion: number
    mutationVersion: number
    value: Omit<ScreeningServingBuildResult, 'elapsedMs' | 'cacheHit' | 'latestSnapshotDate'>
  }>
}

type RawBaseRow = Record<string, unknown> & { ticker: string; name: string }
type MetricRow = { ticker: string; metric: string; value: number }
type FactRow = { ticker: string; metric: string; value: number; period_end: string; target_fiscal_year: number | null }
type ForecastRow = {
  ticker: string
  metric: string
  forecast_scope: string
  target_fiscal_year: number
  value: number
  previous_value: number | null
  published_at: string
}

export interface ScreeningServingBuildResult {
  asOf: string
  /** The latest snapshot date read by this call (null on an early cache hit for a requested date). Never cached. */
  latestSnapshotDate: string | null
  snapshotDate: string
  valuationDate: string | null
  sourceVersion: string
  calculatedAt: number
  rows: number
  elapsedMs: number
  cacheHit: boolean
}

type ScreeningSourceState = {
  asOf: string
  snapshotDate: string
  valuationDate: string
  sourceVersion: string
}

export interface IntegratedScreeningReasonData {
  serving: ScreeningServingBuildResult
  row: IntegratedScreeningRow
  sector33Peers: IntegratedScreeningRow[]
  majorCategoryPeers: IntegratedScreeningRow[]
  sectorCount: number
}

// 列の名前は servingFrom の中の SELECT の名前（終値は結んだ ohlcv_daily の ohlcv_close。保存の表の price は見ない）
const COLUMN_BY_METRIC: Record<ScreeningMetricKey, string> = {
  marketSegment: 'market_segment', sector17: 'sector17', sector33: 'sector33', majorCategory: 'major_category', subIndustry: 'sub_industry', marketCap: 'market_cap', price: 'ohlcv_close',
  revenue: 'revenue', revenueGrowth: 'revenue_growth', epsGrowth: 'eps_growth', revenueCagr3y: 'revenue_cagr_3y', revenueCagr5y: 'revenue_cagr_5y', operatingMargin: 'operating_margin',
  roe: 'roe', roa: 'roa', equityRatio: 'equity_ratio', standardFcf: 'standard_fcf', fcfYield: 'fcf_yield', netDebt: 'net_debt', roic: 'roic',
  per: 'per', forwardPer: 'forward_per', pbr: 'pbr', psr: 'psr', evEbitda: 'ev_ebitda', perPercentile5y: 'per_percentile_5y', pbrPercentile5y: 'pbr_percentile_5y', sectorValuationPercentile: 'sector_valuation_percentile',
  forecastDividendYield: 'forecast_dividend_yield', payoutRatio: 'payout_ratio', forecastDps: 'forecast_dps', dpsYoy: 'dps_yoy', consecutiveIncreaseYears: 'consecutive_increase_years', consecutiveNonDecreaseYears: 'consecutive_non_decrease_years', dpsCagr3y: 'dps_cagr_3y', dpsCagr5y: 'dps_cagr_5y',
  forecastRevenueGrowth: 'forecast_revenue_growth', forecastOperatingProfitGrowth: 'forecast_operating_profit_growth', forecastEpsGrowth: 'forecast_eps_growth', latestForecastRevisionRate: 'latest_forecast_revision_rate', latestForecastRevisionDirection: 'latest_forecast_revision_direction', hasCurrentForecast: 'has_current_forecast', hasNextForecast: 'has_next_forecast',
  dailyAStage: 'daily_a_stage', dailyBStage: 'daily_b_stage', weeklyAStage: 'weekly_a_stage', weeklyBStage: 'weekly_b_stage', monthlyAStage: 'monthly_a_stage', monthlyBStage: 'monthly_b_stage', stageCode: 'stage_code', sectorStructureScore: 'sector_structure_score', sectorRank: 'sector_rank', pms: 'pms', pfs: 'pfs', maStructure: 'ma_structure', shortTermCheck: 'short_term_check',
  creditRatio: 'credit_ratio', longMargin: 'long_margin', shortMargin: 'short_margin', longMarginChange: 'long_margin_change', shortMarginChange: 'short_margin_change',
}
// 並べ替えだけの列（③ T3b）。確率は並べ替える 1 列だけを prob_sort として結ぶ
const SORT_ONLY_COLUMN: Record<Exclude<IntegratedScreeningSortKey, ScreeningMetricKey>, string> = {
  change1d: 'change_1d', return20d: 'return_20d', volume: 'ohlcv_volume', turnover: 'turnover',
  probUp10: 'prob_sort', probDown10: 'prob_sort', probUp20: 'prob_sort', probDown20: 'prob_sort',
}
const PROBABILITY_SORT: Partial<Record<IntegratedScreeningSortKey, { horizon: 10 | 20; column: 'up_prob_pm' | 'down_prob_pm' }>> = {
  probUp10: { horizon: 10, column: 'up_prob_pm' }, probDown10: { horizon: 10, column: 'down_prob_pm' },
  probUp20: { horizon: 20, column: 'up_prob_pm' }, probDown20: { horizon: 20, column: 'down_prob_pm' },
}

const SELECT_COLUMNS = `
  ticker, as_of AS asOf, snapshot_date AS snapshotDate, valuation_date AS valuationDate, name,
  market_segment AS marketSegment, sector17, sector33, major_category AS majorCategory, sub_industry AS subIndustry,
  ohlcv_close AS price, change_1d AS change1d, return_20d AS return20d, ohlcv_volume AS volume, turnover,
  market_cap AS marketCap, revenue, revenue_growth AS revenueGrowth, eps_growth AS epsGrowth,
  revenue_cagr_3y AS revenueCagr3y, revenue_cagr_5y AS revenueCagr5y, operating_margin AS operatingMargin,
  roe, roa, equity_ratio AS equityRatio, standard_fcf AS standardFcf, fcf_yield AS fcfYield, net_debt AS netDebt, roic,
  per, forward_per AS forwardPer, pbr, psr, ev_ebitda AS evEbitda, per_percentile_5y AS perPercentile5y,
  pbr_percentile_5y AS pbrPercentile5y, sector_valuation_percentile AS sectorValuationPercentile,
  forecast_dividend_yield AS forecastDividendYield, payout_ratio AS payoutRatio, forecast_dps AS forecastDps,
  dps_yoy AS dpsYoy, consecutive_increase_years AS consecutiveIncreaseYears,
  consecutive_non_decrease_years AS consecutiveNonDecreaseYears, dps_cagr_3y AS dpsCagr3y, dps_cagr_5y AS dpsCagr5y,
  forecast_revenue_growth AS forecastRevenueGrowth, forecast_operating_profit_growth AS forecastOperatingProfitGrowth,
  forecast_eps_growth AS forecastEpsGrowth, latest_forecast_revision_rate AS latestForecastRevisionRate,
  latest_forecast_revision_direction AS latestForecastRevisionDirection,
  has_current_forecast AS hasCurrentForecast, has_next_forecast AS hasNextForecast,
  daily_a_stage AS dailyAStage, daily_b_stage AS dailyBStage, weekly_a_stage AS weeklyAStage,
  weekly_b_stage AS weeklyBStage, monthly_a_stage AS monthlyAStage, monthly_b_stage AS monthlyBStage,
  stage_code AS stageCode, sector_structure_score AS sectorStructureScore, sector_rank AS sectorRank,
  pms, pfs, ma_structure AS maStructure, short_term_check AS shortTermCheck,
  credit_ratio AS creditRatio, long_margin AS longMargin, short_margin AS shortMargin,
  long_margin_change AS longMarginChange, short_margin_change AS shortMarginChange
`

function asNumber(value: unknown): number | null {
  if (value == null) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function asString(value: unknown): string | null {
  return value == null || String(value).trim() === '' ? null : String(value)
}

function requestedDate(value: string | null | undefined): string | null {
  const clean = value?.trim().slice(0, 10)
  return clean && /^\d{4}-\d{2}-\d{2}$/.test(clean) ? clean : null
}

async function readLatestSnapshotDate(): Promise<string> {
  const latest = await execGet<{ date: string | null }>('SELECT MAX(date) AS date FROM daily_snapshots')
  const date = asString(latest?.date)
  if (!date) throw new Error('No daily snapshot is available.')
  return date
}

// One statement, so both dates come from the same state of the database.
async function readDefaultDates(): Promise<{ latest: string; built: string | null }> {
  const row = await execGet<{ latest: string | null; built: string | null }>(`
    SELECT
      (SELECT MAX(date) FROM daily_snapshots) AS latest,
      (SELECT MAX(as_of) FROM stock_screening_serving_dates
        WHERE status = 'completed' AND row_count > 0 AND source_version LIKE ? || '%'
          AND as_of <= (SELECT MAX(date) FROM daily_snapshots)) AS built
  `, [CERTIFIED_PIT_SOURCE_PREFIX])
  const latest = asString(row?.latest)
  if (!latest) throw new Error('No daily snapshot is available.')
  return { latest, built: asString(row?.built) }
}

async function readDataVersion(): Promise<number> {
  const row = await execGet<Record<string, unknown>>('PRAGMA data_version')
  const value = Number(row?.data_version ?? Object.values(row ?? {})[0])
  if (!Number.isInteger(value) || value < 0) throw new Error('SQLite data_version is unavailable for the integrated screener.')
  return value
}

type DatabaseVersion = { dataVersion: number; mutationVersion: number }

function setBoundedCache<K, V>(cache: Map<K, V>, key: K, value: V): void {
  cache.delete(key)
  cache.set(key, value)
  while (cache.size > SERVING_METADATA_CACHE_LIMIT) {
    const oldest = cache.keys().next()
    if (oldest.done) break
    cache.delete(oldest.value)
  }
}

async function readDatabaseVersion(): Promise<DatabaseVersion> {
  return {
    dataVersion: await readDataVersion(),
    mutationVersion: localDatabaseMutationVersion(),
  }
}

async function readScreeningSourceState(
  asOf: string,
  observed?: DatabaseVersion,
): Promise<ScreeningSourceState> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const version = attempt === 0 && observed ? observed : await readDatabaseVersion()
    const { dataVersion, mutationVersion } = version
    globalForIntegratedScreener.integratedScreenerSourceStateCache ??= new Map()
    const cached = globalForIntegratedScreener.integratedScreenerSourceStateCache.get(asOf)
    if (cached?.dataVersion === dataVersion && cached.mutationVersion === mutationVersion) return cached.value

    globalForIntegratedScreener.integratedScreenerSourceStateSingleflight ??= new KeyedSingleflight(1)
    try {
      return await globalForIntegratedScreener.integratedScreenerSourceStateSingleflight.run(
        `${asOf}:${dataVersion}:${mutationVersion}`,
        async () => {
          const joined = globalForIntegratedScreener.integratedScreenerSourceStateCache!.get(asOf)
          if (joined?.dataVersion === dataVersion && joined.mutationVersion === mutationVersion) return joined.value
          return readScreeningSourceStateUncached(asOf, dataVersion, mutationVersion)
        },
      )
    } catch (error) {
      if (attempt === 0 && error instanceof Error && /source generation changed/.test(error.message)) continue
      throw error
    }
  }
  throw new Error('Integrated screener source generation remained unstable after retry.')
}

function cachedServingResult(
  asOf: string,
  version: DatabaseVersion,
  startedAt: number,
): ScreeningServingBuildResult | null {
  const cache = globalForIntegratedScreener.integratedScreenerServingResultCache
  const cached = cache?.get(asOf)
  if (!cached) return null
  if (cached.dataVersion !== version.dataVersion || cached.mutationVersion !== version.mutationVersion) {
    cache!.delete(asOf)
    return null
  }
  return { ...cached.value, latestSnapshotDate: null, elapsedMs: Date.now() - startedAt, cacheHit: true }
}

async function rememberStableServingResult(
  result: ScreeningServingBuildResult,
  startingVersion: DatabaseVersion,
): Promise<ScreeningServingBuildResult> {
  const endingVersion = await readDatabaseVersion()
  if (endingVersion.dataVersion === startingVersion.dataVersion
    && endingVersion.mutationVersion === startingVersion.mutationVersion) {
    globalForIntegratedScreener.integratedScreenerServingResultCache ??= new Map()
    setBoundedCache(globalForIntegratedScreener.integratedScreenerServingResultCache, result.asOf, {
      ...endingVersion,
      value: {
        asOf: result.asOf,
        snapshotDate: result.snapshotDate,
        valuationDate: result.valuationDate,
        sourceVersion: result.sourceVersion,
        calculatedAt: result.calculatedAt,
        rows: result.rows,
      },
    })
  }
  return result
}

async function readScreeningSourceStateUncached(
  asOf: string,
  dataVersion: number,
  mutationVersion: number,
): Promise<ScreeningSourceState> {
  const cutoff = `${asOf}T23:59:59+09:00`
  // Each generation covers only the rows the build reads (the latest date, or each ticker's latest row), so the
  // check uses indexes instead of scanning whole histories. Facts and forecasts have no usable index; every import
  // of them also writes financial_disclosures with the same imported_at, and derived facts are rewritten together
  // with the metrics, so the disclosure and metric generations stand in for them.
  const row = await execGet<Record<string, unknown>>(`
    SELECT
      (SELECT MAX(date) FROM daily_snapshots WHERE date <= ?) AS snapshot_date,
      (SELECT MAX(valuation_date) FROM valuation_daily_serving WHERE valuation_date <= ?) AS valuation_date,
      (SELECT MAX(computed_at) FROM daily_snapshots
        WHERE date = (SELECT MAX(date) FROM daily_snapshots WHERE date <= ?)) AS snapshot_generation,
      (SELECT MAX(calculated_at) FROM valuation_daily_serving
        WHERE valuation_date = (SELECT MAX(valuation_date) FROM valuation_daily_serving WHERE valuation_date <= ?)) AS valuation_generation,
      (SELECT MAX(m.computed_at) FROM ticker_universe u
        JOIN calculated_financial_metrics m ON m.ticker = u.ticker AND m.metric IN (${SCREENING_METRIC_SQL})
          AND m.as_of = (SELECT MAX(m2.as_of) FROM calculated_financial_metrics m2
            WHERE m2.ticker = u.ticker AND m2.metric = m.metric AND m2.as_of <= ?)
        WHERE u.active = 1) AS metric_generation,
      (SELECT MAX(imported_at) FROM financial_disclosures WHERE published_at <= ?) AS disclosure_generation,
      (SELECT MAX(updated_at) FROM stock_classification) AS classification_generation,
      (SELECT MAX(COALESCE(shares_updated_at, added_at)) FROM ticker_universe) AS universe_generation,
      (SELECT MAX(updated_at) FROM physical_momentum_metrics
        WHERE market = 'JP' AND date = (SELECT MAX(date) FROM daily_snapshots WHERE date <= ?)) AS momentum_generation,
      (SELECT MAX(m.imported_at) FROM ticker_universe u
        JOIN weekly_margin_interest m ON m.ticker = u.ticker AND m.date = (
          SELECT MAX(m2.date) FROM weekly_margin_interest m2 WHERE m2.ticker = u.ticker AND m2.date <= ?)
        WHERE u.active = 1) AS margin_generation,
      (SELECT MAX(computed_at) FROM sector_structure_daily WHERE taxonomy = '33'
        AND date = (SELECT MAX(date) FROM sector_structure_daily WHERE taxonomy = '33' AND date <= ?)) AS sector_generation
  `, [asOf, asOf, asOf, asOf, asOf, cutoff, asOf, asOf, asOf])
  // batch-listed-info rewrites names, sectors and segments without touching shares_updated_at or added_at, so the
  // listing columns the build reads are compared by content (one small table, every row).
  const listing = await execAll<Record<string, unknown>>(`
    SELECT ticker, name, active, market_segment, sector17_name, sector33_name, shares_outstanding
    FROM ticker_universe ORDER BY ticker
  `)
  const snapshotDate = asString(row?.snapshot_date)
  const valuationDate = asString(row?.valuation_date)
  if (!snapshotDate) throw new Error(`No daily snapshot is available on or before ${asOf}`)
  if (!valuationDate) throw new Error(`No Valuation Serving is available on or before ${asOf}`)
  if (valuationDate !== snapshotDate) {
    throw new Error(`Valuation Serving is stale: quote/snapshot=${snapshotDate}, valuation=${valuationDate}`)
  }
  const token = stableCacheKey({
    snapshotDate,
    valuationDate,
    snapshotGeneration: row?.snapshot_generation ?? null,
    valuationGeneration: row?.valuation_generation ?? null,
    metricGeneration: row?.metric_generation ?? null,
    disclosureGeneration: row?.disclosure_generation ?? null,
    classificationGeneration: row?.classification_generation ?? null,
    universeGeneration: row?.universe_generation ?? null,
    listingGeneration: stableCacheKey(listing),
    momentumGeneration: row?.momentum_generation ?? null,
    marginGeneration: row?.margin_generation ?? null,
    sectorGeneration: row?.sector_generation ?? null,
  })
  const value = {
    asOf,
    snapshotDate,
    valuationDate,
    sourceVersion: `${CERTIFIED_PIT_SOURCE_PREFIX}${SCREENING_SERVING_SOURCE_VERSION}:${token.slice(0, 24)}`,
  }
  const endingDataVersion = await readDataVersion()
  const endingMutationVersion = localDatabaseMutationVersion()
  if (endingDataVersion !== dataVersion || endingMutationVersion !== mutationVersion) {
    throw new Error('Integrated screener source generation changed while reading its watermark.')
  }
  setBoundedCache(globalForIntegratedScreener.integratedScreenerSourceStateCache!, asOf, {
    dataVersion,
    mutationVersion,
    value,
  })
  return value
}

function retainSourceStateAfterServingWrite(
  source: ScreeningSourceState,
  mutationBefore: number,
  expectedOwnMutations: number,
): void {
  const cached = globalForIntegratedScreener.integratedScreenerSourceStateCache?.get(source.asOf)
  if (!cached || cached.value.sourceVersion !== source.sourceVersion) return
  const mutationAfter = localDatabaseMutationVersion()
  if (mutationAfter - mutationBefore === expectedOwnMutations) {
    cached.mutationVersion = mutationAfter
  } else {
    globalForIntegratedScreener.integratedScreenerSourceStateCache?.delete(source.asOf)
  }
}

function subtractYears(date: string, years: number): string {
  const value = new Date(`${date}T00:00:00Z`)
  value.setUTCFullYear(value.getUTCFullYear() - years)
  return value.toISOString().slice(0, 10)
}

function ratioGrowth(current: number | null, previous: number | null): number | null {
  if (current == null || previous == null || previous === 0) return null
  return ((current / previous) - 1) * 100
}

function cagr(current: number | null, previous: number | null, years: number): number | null {
  if (current == null || previous == null || current <= 0 || previous <= 0) return null
  return (Math.pow(current / previous, 1 / years) - 1) * 100
}

function maStructure(row: RawBaseRow): string | null {
  const values = [asNumber(row.ma_5), asNumber(row.ma_25), asNumber(row.ma_75)]
  if (values.some((value) => value == null)) return null
  const [short, medium, long] = values as number[]
  if (short > medium && medium > long) return 'bullish_aligned'
  if (short < medium && medium < long) return 'bearish_aligned'
  const average = (short + medium + long) / 3
  if (average > 0 && (Math.max(...values as number[]) - Math.min(...values as number[])) / average <= 0.03) return 'converging'
  return 'mixed'
}

function percentile(values: number[], target: number | null): number | null {
  if (target == null || values.length === 0) return null
  let lowerOrEqual = 0
  for (const value of values) if (value <= target) lowerOrEqual += 1
  return 100 * lowerOrEqual / values.length
}

function metricMap(rows: MetricRow[]): Map<string, Map<string, number>> {
  const output = new Map<string, Map<string, number>>()
  for (const row of rows) {
    const values = output.get(row.ticker) ?? new Map<string, number>()
    values.set(row.metric, Number(row.value))
    output.set(row.ticker, values)
  }
  return output
}

function latestFactMap(rows: FactRow[]): Map<string, Map<string, FactRow>> {
  const output = new Map<string, Map<string, FactRow>>()
  for (const row of rows) {
    const values = output.get(row.ticker) ?? new Map<string, FactRow>()
    values.set(row.metric, row)
    output.set(row.ticker, values)
  }
  return output
}

function dividendStats(rows: FactRow[]): Map<string, {
  latest: number | null; yoy: number | null; increase: number; nonDecrease: number; cagr3: number | null; cagr5: number | null
}> {
  const grouped = new Map<string, FactRow[]>()
  for (const row of rows) grouped.set(row.ticker, [...(grouped.get(row.ticker) ?? []), row])
  const output = new Map<string, { latest: number | null; yoy: number | null; increase: number; nonDecrease: number; cagr3: number | null; cagr5: number | null }>()
  for (const [ticker, values] of grouped) {
    values.sort((a, b) => (b.target_fiscal_year ?? 0) - (a.target_fiscal_year ?? 0))
    const dps = values.map((row) => Number(row.value)).filter(Number.isFinite)
    let increase = 0
    let nonDecrease = 0
    for (let index = 0; index + 1 < dps.length; index += 1) {
      if (dps[index] > dps[index + 1]) increase += 1
      else break
    }
    for (let index = 0; index + 1 < dps.length; index += 1) {
      if (dps[index] >= dps[index + 1]) nonDecrease += 1
      else break
    }
    output.set(ticker, {
      latest: dps[0] ?? null,
      yoy: ratioGrowth(dps[0] ?? null, dps[1] ?? null),
      increase,
      nonDecrease,
      cagr3: cagr(dps[0] ?? null, dps[3] ?? null, 3),
      cagr5: cagr(dps[0] ?? null, dps[5] ?? null, 5),
    })
  }
  return output
}

function forecastMap(rows: ForecastRow[]): Map<string, Map<string, ForecastRow>> {
  const output = new Map<string, Map<string, ForecastRow>>()
  for (const row of rows) {
    const map = output.get(row.ticker) ?? new Map<string, ForecastRow>()
    map.set(`${row.forecast_scope}:${row.metric}`, row)
    output.set(row.ticker, map)
  }
  return output
}

async function loadBaseRows(snapshotDate: string, valuationDate: string | null, asOf: string): Promise<RawBaseRow[]> {
  return execAll<RawBaseRow>(`
    SELECT
      u.ticker, COALESCE(u.name, u.ticker) AS name, u.market_segment, u.sector17_name, u.sector33_name,
      c.major_category, c.sub_industry,
      d.ma_5, d.ma_25, d.ma_75, d.daily_a_stage, d.daily_b_stage, d.weekly_a_stage, d.weekly_b_stage,
      d.monthly_a_stage, d.monthly_b_stage,
      o.close AS price,
      CASE WHEN o.close > 0 AND u.shares_outstanding > 0 THEN o.close * u.shares_outstanding END AS market_cap,
      v.per, v.forward_per, v.pbr, v.psr, v.fcf_yield, v.ev_ebitda, v.net_debt, v.dividend_yield,
      v.roe, v.revenue_growth, v.enterprise_value, v.ebitda,
      p.physical_momentum_score AS pms, p.physical_force_score AS pfs,
      m.long_margin, m.short_margin, m.long_change, m.short_change,
      CASE WHEN m.short_margin > 0 THEN m.long_margin / m.short_margin END AS credit_ratio
    FROM ticker_universe u
    LEFT JOIN daily_snapshots d ON d.ticker = u.ticker AND d.date = ?
    LEFT JOIN ohlcv_daily o ON o.ticker = u.ticker AND o.date = ?
    LEFT JOIN valuation_daily_serving v ON v.ticker = u.ticker AND v.valuation_date = ?
    LEFT JOIN stock_classification c ON c.ticker = u.ticker
    LEFT JOIN physical_momentum_metrics p ON p.market = 'JP' AND p.symbol = u.ticker AND p.date = ?
    LEFT JOIN weekly_margin_interest m ON m.ticker = u.ticker AND m.date = (
      SELECT MAX(m2.date) FROM weekly_margin_interest m2 WHERE m2.ticker = u.ticker AND m2.date <= ?
    )
    WHERE u.active = 1
    ORDER BY u.ticker
  `, [snapshotDate, snapshotDate, valuationDate ?? '', snapshotDate, asOf])
}

async function loadLatestMetrics(asOf: string): Promise<MetricRow[]> {
  return execAll<MetricRow>(`
    WITH ranked AS (
      SELECT ticker, metric, value,
             ROW_NUMBER() OVER (PARTITION BY ticker, metric ORDER BY as_of DESC, computed_at DESC, value_id DESC) AS rn
      FROM calculated_financial_metrics
      WHERE as_of <= ? AND (metric <> 'ev_ebitda' OR definition_version = ?) AND metric IN (${SCREENING_METRIC_SQL})
    )
    SELECT ticker, metric, value FROM ranked WHERE rn = 1
  `, [asOf, METRIC_DEFINITION_REGISTRY.ev_ebitda.version])
}

function tickerChunks(tickers: string[], size = 240): string[][] {
  const output: string[][] = []
  for (let index = 0; index < tickers.length; index += size) output.push(tickers.slice(index, index + size))
  return output
}

async function loadLatestLtmFacts(asOf: string, _tickers: string[]): Promise<FactRow[]> {
  const cutoff = `${asOf}T23:59:59+09:00`
  const rows = await execAll<Record<string, unknown>>(`
    SELECT u.ticker,
      (SELECT value FROM normalized_financial_facts f WHERE f.ticker=u.ticker AND f.metric='revenue' AND f.accumulation_kind='LTM' AND f.published_at<=? ORDER BY f.period_end DESC, f.published_at DESC, f.fact_id DESC LIMIT 1) AS revenue,
      (SELECT value FROM normalized_financial_facts f WHERE f.ticker=u.ticker AND f.metric='operating_profit' AND f.accumulation_kind='LTM' AND f.published_at<=? ORDER BY f.period_end DESC, f.published_at DESC, f.fact_id DESC LIMIT 1) AS operating_profit,
      (SELECT value FROM normalized_financial_facts f WHERE f.ticker=u.ticker AND f.metric='total_assets' AND f.accumulation_kind='INSTANT' AND f.published_at<=? ORDER BY f.period_end DESC, f.published_at DESC, f.fact_id DESC LIMIT 1) AS total_assets,
      (SELECT value FROM normalized_financial_facts f WHERE f.ticker=u.ticker AND f.metric='equity_attributable' AND f.accumulation_kind='INSTANT' AND f.published_at<=? ORDER BY f.period_end DESC, f.published_at DESC, f.fact_id DESC LIMIT 1) AS equity_attributable
    FROM ticker_universe u WHERE u.active=1 ORDER BY u.ticker
  `, [cutoff, cutoff, cutoff, cutoff])
  const output: FactRow[] = []
  for (const row of rows) {
    for (const metric of ['revenue', 'operating_profit', 'total_assets', 'equity_attributable']) {
      const value = asNumber(row[metric])
      if (value != null) output.push({ ticker: String(row.ticker), metric, value, period_end: asOf, target_fiscal_year: null })
    }
  }
  return output
}

async function loadLatestFyFacts(asOf: string, _tickers: string[]): Promise<{ latest: FactRow[]; dividends: FactRow[] }> {
  const cutoff = `${asOf}T23:59:59+09:00`
  const rows = await execAll<Record<string, unknown>>(`
    SELECT u.ticker,
      (SELECT value FROM normalized_financial_facts f WHERE f.ticker=u.ticker AND f.metric='revenue' AND f.period_kind='FY' AND f.accumulation_kind='FY' AND f.published_at<=? ORDER BY f.period_end DESC, f.published_at DESC, f.fact_id DESC LIMIT 1) AS revenue,
      (SELECT value FROM normalized_financial_facts f WHERE f.ticker=u.ticker AND f.metric='operating_profit' AND f.period_kind='FY' AND f.accumulation_kind='FY' AND f.published_at<=? ORDER BY f.period_end DESC, f.published_at DESC, f.fact_id DESC LIMIT 1) AS operating_profit,
      (SELECT value FROM normalized_financial_facts f WHERE f.ticker=u.ticker AND f.metric='eps_basic' AND f.period_kind='FY' AND f.accumulation_kind='FY' AND f.published_at<=? ORDER BY f.period_end DESC, f.published_at DESC, f.fact_id DESC LIMIT 1) AS eps_basic
    FROM ticker_universe u WHERE u.active=1 ORDER BY u.ticker
  `, [cutoff, cutoff, cutoff])
  const latest: FactRow[] = []
  for (const row of rows) {
    for (const metric of ['revenue', 'operating_profit', 'eps_basic']) {
      const value = asNumber(row[metric])
      if (value != null) latest.push({ ticker: String(row.ticker), metric, value, period_end: asOf, target_fiscal_year: null })
    }
  }
  const dividendRows = await execAll<FactRow & { published_at: string }>(`
    SELECT f.ticker, f.metric, f.value, f.period_end, f.target_fiscal_year, f.published_at
    FROM ticker_universe u JOIN normalized_financial_facts f ON f.ticker=u.ticker AND f.metric='dividend_per_share_annual'
    WHERE u.active=1 AND f.published_at<=? AND f.period_kind='FY' AND f.accumulation_kind='FY'
    ORDER BY f.ticker, f.target_fiscal_year DESC, f.period_end DESC, f.published_at DESC, f.fact_id DESC
  `, [cutoff])
  const dividends: FactRow[] = []
  const seenYear = new Set<string>()
  const counts = new Map<string, number>()
  for (const row of dividendRows) {
    const yearKey = `${row.ticker}\u001f${row.target_fiscal_year ?? row.period_end.slice(0, 4)}`
    if (seenYear.has(yearKey)) continue
    seenYear.add(yearKey)
    const count = counts.get(row.ticker) ?? 0
    if (count >= 10) continue
    counts.set(row.ticker, count + 1)
    dividends.push(row)
  }
  return {
    latest,
    dividends,
  }
}

async function loadLatestForecasts(asOf: string, tickers: string[]): Promise<ForecastRow[]> {
  const output: ForecastRow[] = []
  for (const chunk of tickerChunks(tickers)) {
    const rows = await execAll<Omit<ForecastRow, 'previous_value'>>(`
      SELECT ticker, metric, forecast_scope, target_fiscal_year, value, published_at
      FROM financial_forecast_snapshots
      WHERE ticker IN (${chunk.map(() => '?').join(',')}) AND published_at <= ? AND forecast_period = 'FY'
        AND forecast_scope IN ('current_fy','next_fy')
        AND metric IN ('revenue','operating_profit','eps_basic','dividend_per_share_annual')
      ORDER BY ticker, metric, forecast_scope, published_at DESC, target_fiscal_year DESC, snapshot_id DESC
    `, [...chunk, `${asOf}T23:59:59+09:00`])
    const selected = new Map<string, ForecastRow>()
    for (const row of rows) {
      const key = `${row.ticker}\u001f${row.metric}\u001f${row.forecast_scope}`
      const current = selected.get(key)
      if (!current) {
        selected.set(key, { ...row, previous_value: null })
      } else if (current.previous_value == null && current.target_fiscal_year === row.target_fiscal_year) {
        current.previous_value = Number(row.value)
      }
    }
    output.push(...selected.values())
  }
  return output
}

async function loadValuationPercentiles(asOf: string, valuationDate: string | null): Promise<Map<string, { per: number | null; pbr: number | null }>> {
  if (!valuationDate) return new Map()
  const rows = await execAll<{ ticker: string; per_percentile: number | null; pbr_percentile: number | null }>(`
    WITH current_values AS (
      SELECT ticker, per, pbr FROM valuation_daily_serving WHERE valuation_date = ?
    )
    SELECT c.ticker,
      CASE WHEN c.per IS NOT NULL AND COUNT(h.per) > 0
        THEN 100.0 * SUM(CASE WHEN h.per <= c.per THEN 1 ELSE 0 END) / COUNT(h.per) END AS per_percentile,
      CASE WHEN c.pbr IS NOT NULL AND COUNT(h.pbr) > 0
        THEN 100.0 * SUM(CASE WHEN h.pbr <= c.pbr THEN 1 ELSE 0 END) / COUNT(h.pbr) END AS pbr_percentile
    FROM current_values c
    LEFT JOIN valuation_daily_serving h ON h.ticker = c.ticker
      AND h.valuation_date BETWEEN ? AND ?
    GROUP BY c.ticker
  `, [valuationDate, subtractYears(asOf, 5), valuationDate])
  return new Map(rows.map((row) => [row.ticker, { per: asNumber(row.per_percentile), pbr: asNumber(row.pbr_percentile) }]))
}

async function loadSectorStructures(asOf: string): Promise<Map<string, { score: number | null; rank: number }>> {
  const date = await execGet<{ date: string | null }>(`
    SELECT MAX(date) AS date FROM sector_structure_daily WHERE taxonomy = '33' AND date <= ?
  `, [asOf])
  if (!date?.date) return new Map()
  const rows = await execAll<{ group_name: string; strength_score: number | null }>(`
    SELECT group_name, strength_score FROM sector_structure_daily
    WHERE taxonomy = '33' AND date = ? ORDER BY strength_score DESC, group_name
  `, [date.date])
  return new Map(rows.map((row, index) => [row.group_name, { score: asNumber(row.strength_score), rank: index + 1 }]))
}

function revisionDirection(rate: number | null): string | null {
  if (rate == null) return null
  if (rate > 0.01) return 'up'
  if (rate < -0.01) return 'down'
  return 'unchanged'
}

function mapServingRow(
  base: RawBaseRow,
  asOf: string,
  snapshotDate: string,
  valuationDate: string | null,
  sourceVersion: string,
  metrics: Map<string, number>,
  ltmFacts: Map<string, FactRow>,
  fyFacts: Map<string, FactRow>,
  forecasts: Map<string, ForecastRow>,
  dividends: ReturnType<typeof dividendStats> extends Map<string, infer V> ? V | undefined : never,
  valuationPercentiles: { per: number | null; pbr: number | null } | undefined,
  sectorStructure: { score: number | null; rank: number } | undefined,
): Record<string, unknown> {
  const get = (metric: string) => metrics.get(metric) ?? null
  const ltmRevenue = ltmFacts.get('revenue')?.value ?? null
  const ltmOperatingProfit = ltmFacts.get('operating_profit')?.value ?? null
  const latestFyRevenue = fyFacts.get('revenue')?.value ?? null
  const latestFyOperatingProfit = fyFacts.get('operating_profit')?.value ?? null
  const latestFyEps = fyFacts.get('eps_basic')?.value ?? null
  const currentRevenue = forecasts.get('current_fy:revenue')?.value ?? null
  const currentOperatingProfit = forecasts.get('current_fy:operating_profit')?.value ?? null
  const currentEps = forecasts.get('current_fy:eps_basic')?.value ?? null
  const forecastDps = forecasts.get('current_fy:dividend_per_share_annual')?.value ?? null
  const revisionSource = forecasts.get('current_fy:operating_profit') ?? forecasts.get('current_fy:eps_basic') ?? forecasts.get('current_fy:revenue')
  const revisionRate = ratioGrowth(revisionSource?.value ?? null, revisionSource?.previous_value ?? null)
  const stages = [base.daily_a_stage, base.daily_b_stage, base.weekly_a_stage, base.weekly_b_stage, base.monthly_a_stage, base.monthly_b_stage]
    .map(asNumber)
  const stageCode = stages.every((value) => value != null) ? stages.join('') : null
  const shortTerm = buildShortTermCheck({
    stages: {
      dailyA: stages[0], dailyB: stages[1], weeklyA: stages[2], weeklyB: stages[3], monthlyA: stages[4], monthlyB: stages[5],
    },
    physicalMomentumScore: asNumber(base.pms),
    physicalForceScore: asNumber(base.pfs),
  })
  const equity = ltmFacts.get('equity_attributable')?.value ?? null
  const assets = ltmFacts.get('total_assets')?.value ?? null
  const evEbitda = evaluateEvEbitda(asNumber(base.enterprise_value), asNumber(base.ebitda))
  return {
    ticker: base.ticker, as_of: asOf, snapshot_date: snapshotDate, valuation_date: valuationDate,
    name: base.name, market_segment: asString(base.market_segment), sector17: asString(base.sector17_name),
    sector33: asString(base.sector33_name), major_category: asString(base.major_category), sub_industry: asString(base.sub_industry),
    price: asNumber(base.price), market_cap: asNumber(base.market_cap), revenue: ltmRevenue,
    revenue_growth: get('revenue_growth') ?? asNumber(base.revenue_growth), eps_growth: get('eps_growth'),
    revenue_cagr_3y: get('revenue_cagr_3y'), revenue_cagr_5y: get('revenue_cagr_5y'),
    operating_margin: ltmRevenue && ltmOperatingProfit != null ? 100 * ltmOperatingProfit / ltmRevenue : null,
    roe: get('roe') ?? asNumber(base.roe), roa: get('roa'), equity_ratio: assets && equity != null ? 100 * equity / assets : null,
    standard_fcf: get('standard_fcf'), fcf_yield: get('fcf_yield') ?? asNumber(base.fcf_yield), net_debt: get('net_debt') ?? asNumber(base.net_debt), roic: get('roic'),
    per: get('per') ?? asNumber(base.per), forward_per: get('forward_per') ?? asNumber(base.forward_per), pbr: get('pbr') ?? asNumber(base.pbr),
    psr: get('psr') ?? asNumber(base.psr), ev_ebitda: evEbitda.value,
    per_percentile_5y: valuationPercentiles?.per ?? null, pbr_percentile_5y: valuationPercentiles?.pbr ?? null,
    sector_valuation_percentile: null,
    forecast_dividend_yield: get('dividend_yield') ?? asNumber(base.dividend_yield), payout_ratio: get('payout_ratio'), forecast_dps: forecastDps,
    dps_yoy: dividends?.yoy ?? null, consecutive_increase_years: dividends?.increase ?? null,
    consecutive_non_decrease_years: dividends?.nonDecrease ?? null, dps_cagr_3y: dividends?.cagr3 ?? null, dps_cagr_5y: dividends?.cagr5 ?? null,
    forecast_revenue_growth: ratioGrowth(currentRevenue, latestFyRevenue),
    forecast_operating_profit_growth: ratioGrowth(currentOperatingProfit, latestFyOperatingProfit),
    forecast_eps_growth: ratioGrowth(currentEps, latestFyEps),
    latest_forecast_revision_rate: revisionRate, latest_forecast_revision_direction: revisionDirection(revisionRate),
    has_current_forecast: [...forecasts.keys()].some((key) => key.startsWith('current_fy:')) ? 1 : 0,
    has_next_forecast: [...forecasts.keys()].some((key) => key.startsWith('next_fy:')) ? 1 : 0,
    daily_a_stage: stages[0], daily_b_stage: stages[1], weekly_a_stage: stages[2], weekly_b_stage: stages[3],
    monthly_a_stage: stages[4], monthly_b_stage: stages[5], stage_code: stageCode,
    sector_structure_score: sectorStructure?.score ?? null, sector_rank: sectorStructure?.rank ?? null,
    pms: asNumber(base.pms), pfs: asNumber(base.pfs), ma_structure: maStructure(base),
    short_term_check: shortTerm.label, short_term_score: shortTerm.score,
    credit_ratio: asNumber(base.credit_ratio), long_margin: asNumber(base.long_margin), short_margin: asNumber(base.short_margin),
    long_margin_change: asNumber(base.long_change), short_margin_change: asNumber(base.short_change),
    source_version: sourceVersion, calculated_at: Math.floor(Date.now() / 1000),
  }
}

function applySectorPercentiles(rows: Record<string, unknown>[]): void {
  const sectors = new Map<string, Record<string, unknown>[]>()
  for (const row of rows) {
    const key = asString(row.sector33)
    if (!key) continue
    sectors.set(key, [...(sectors.get(key) ?? []), row])
  }
  for (const sectorRows of sectors.values()) {
    const values = sectorRows.map((row) => asNumber(row.forward_per)).filter((value): value is number => value != null && value > 0)
    for (const row of sectorRows) row.sector_valuation_percentile = percentile(values, asNumber(row.forward_per))
  }
}

async function replaceServingGeneration(input: {
  rows: Record<string, unknown>[]
  asOf: string
  snapshotDate: string
  valuationDate: string | null
  sourceVersion: string
  calculatedAt: number
}): Promise<{ mutationBefore: number; expectedOwnMutations: number }> {
  if (input.rows.length === 0) throw new Error('Integrated screener generation cannot publish zero rows.')
  const rows = input.rows
  const columns = Object.keys(rows[0])
  const placeholders = columns.map(() => '?').join(',')
  const mutationBefore = localDatabaseMutationVersion()
  const expectedOwnMutations = 2 + Math.ceil(rows.length / BUILD_WRITE_CHUNK)
  const transaction = await client.transaction('write')
  try {
    await transaction.execute({ sql: 'DELETE FROM stock_screening_serving WHERE as_of=?', args: [input.asOf] })
    for (let index = 0; index < rows.length; index += BUILD_WRITE_CHUNK) {
      const chunk = rows.slice(index, index + BUILD_WRITE_CHUNK)
      await transaction.batch(chunk.map((row) => ({
        sql: `INSERT INTO stock_screening_serving (${columns.join(',')}) VALUES (${placeholders})`,
        args: columns.map((column) => row[column] == null ? null : row[column] as string | number),
      })))
    }
    await transaction.execute({
      sql: `INSERT INTO stock_screening_serving_dates(
          as_of, snapshot_date, valuation_date, row_count, source_version, status, error_message, calculated_at
        ) VALUES (?, ?, ?, ?, ?, 'completed', NULL, ?)
        ON CONFLICT(as_of) DO UPDATE SET
          snapshot_date=excluded.snapshot_date, valuation_date=excluded.valuation_date,
          row_count=excluded.row_count, source_version=excluded.source_version,
          status='completed', error_message=NULL, calculated_at=excluded.calculated_at`,
      args: [input.asOf, input.snapshotDate, input.valuationDate, rows.length, input.sourceVersion, input.calculatedAt],
    })
    await transaction.commit()
    return { mutationBefore, expectedOwnMutations }
  } catch (error) {
    await transaction.rollback().catch(() => undefined)
    throw error
  }
}

/** A past date whose screen was not certified while it was current: it cannot be rebuilt from point-in-time inputs. */
export class HistoricalScreeningUnavailableError extends Error {
  constructor(readonly asOf: string) {
    super(`Historical integrated screener data for ${asOf} is not backed by a certified point-in-time generation.`)
    this.name = 'HistoricalScreeningUnavailableError'
  }
}

export async function buildScreeningServingDate(requestedAsOf?: string | null, force = false): Promise<ScreeningServingBuildResult> {
  const startedAt = Date.now()
  // Without a requested date the screen is keyed by the data's own date, not the calendar day. Readers take the latest
  // trading day whose screen is built, so weekends, mornings, and the daily update (which publishes a new snapshot
  // date before its screen) reuse a built generation instead of rebuilding it in the web process. The daily update
  // (force) builds the latest trading day itself. The same read gives the latest date that decides what is history,
  // and it comes before the version read, so a write in between makes the cache check miss rather than return stale.
  const requested = requestedDate(requestedAsOf)
  const defaults = requested ? null : await readDefaultDates()
  const startingVersion = await readDatabaseVersion()
  let latestSnapshotDate = defaults?.latest ?? null
  const asOf = requested ?? (force ? defaults!.latest : defaults!.built ?? defaults!.latest)
  if (!force) {
    const cached = cachedServingResult(asOf, startingVersion, startedAt)
    if (cached) return { ...cached, latestSnapshotDate }
  }
  type ExistingServing = {
    status: string
    row_count: number
    snapshot_date: string
    valuation_date: string | null
    source_version: string
    calculated_at: number
  }
  const readExisting = () => execGet<ExistingServing>(`
    SELECT status, row_count, snapshot_date, valuation_date, source_version, calculated_at
    FROM stock_screening_serving_dates WHERE as_of = ?
  `, [asOf])
  const asBuildResult = (existing: ExistingServing): ScreeningServingBuildResult => ({
    asOf,
    latestSnapshotDate,
    snapshotDate: existing.snapshot_date,
    valuationDate: existing.valuation_date,
    sourceVersion: existing.source_version,
    calculatedAt: Number(existing.calculated_at),
    rows: Number(existing.row_count),
    elapsedMs: Date.now() - startedAt,
    cacheHit: true,
  })
  latestSnapshotDate ??= await readLatestSnapshotDate()
  const existing = await readExisting()
  const immutableHistorical = asOf < latestSnapshotDate
  if (immutableHistorical) {
    const certified = !force
      && existing?.status === 'completed'
      && Number(existing.row_count) > 0
      && existing.source_version.startsWith(CERTIFIED_PIT_SOURCE_PREFIX)
    if (certified) return rememberStableServingResult(asBuildResult(existing), startingVersion)
    throw new HistoricalScreeningUnavailableError(asOf)
  }

  const source = await readScreeningSourceState(asOf, startingVersion)
  const isFresh = (candidate: ExistingServing | undefined) => !force
    && candidate?.status === 'completed'
    && candidate.source_version === source.sourceVersion
    && candidate.snapshot_date === source.snapshotDate
    && candidate.valuation_date === source.valuationDate
    && Number(candidate.row_count) > 0

  if (isFresh(existing)) return rememberStableServingResult(asBuildResult(existing!), startingVersion)

  globalForIntegratedScreener.integratedScreenerBuildSingleflight ??= new KeyedSingleflight(1)
  const result = await globalForIntegratedScreener.integratedScreenerBuildSingleflight.run(
    `${asOf}:${source.sourceVersion}`,
    async (): Promise<ScreeningServingBuildResult> => {
      const joinedExisting = await readExisting()
      if (isFresh(joinedExisting)) return asBuildResult(joinedExisting!)
      const currentSource = await readScreeningSourceState(asOf)
      if (currentSource.sourceVersion !== source.sourceVersion) {
        throw new Error('Integrated screener source generation changed before the build started.')
      }
      try {
        const baseRows = await loadBaseRows(source.snapshotDate, source.valuationDate, asOf)
        const tickers = baseRows.map((row) => row.ticker)
        const metricRows = await loadLatestMetrics(asOf)
        const ltmRows = await loadLatestLtmFacts(asOf, tickers)
        const fyData = await loadLatestFyFacts(asOf, tickers)
        const forecastRows = await loadLatestForecasts(asOf, tickers)
        const valuationPercentiles = await loadValuationPercentiles(asOf, source.valuationDate)
        const sectorStructures = await loadSectorStructures(asOf)
        const metrics = metricMap(metricRows)
        const ltmFacts = latestFactMap(ltmRows)
        const latestFyFacts = latestFactMap(fyData.latest)
        const forecasts = forecastMap(forecastRows)
        const dividends = dividendStats(fyData.dividends)
        const rows = baseRows.map((base) => mapServingRow(
          base, asOf, source.snapshotDate, source.valuationDate, source.sourceVersion,
          metrics.get(base.ticker) ?? new Map(), ltmFacts.get(base.ticker) ?? new Map(), latestFyFacts.get(base.ticker) ?? new Map(),
          forecasts.get(base.ticker) ?? new Map(), dividends.get(base.ticker), valuationPercentiles.get(base.ticker),
          sectorStructures.get(asString(base.sector33_name) ?? ''),
        ))
        applySectorPercentiles(rows)
        const completedSource = await readScreeningSourceState(asOf)
        if (completedSource.sourceVersion !== source.sourceVersion) {
          throw new Error('Integrated screener source generation changed during the build.')
        }
        const calculatedAt = Math.floor(Date.now() / 1000)
        const published = await replaceServingGeneration({
          rows,
          asOf,
          snapshotDate: source.snapshotDate,
          valuationDate: source.valuationDate,
          sourceVersion: source.sourceVersion,
          calculatedAt,
        })
        retainSourceStateAfterServingWrite(source, published.mutationBefore, published.expectedOwnMutations)
        for (const key of responseCache.keys()) {
          if (key.includes(`"asOf":"${asOf}"`)) responseCache.delete(key)
        }
        return {
          asOf,
          latestSnapshotDate,
          snapshotDate: source.snapshotDate,
          valuationDate: source.valuationDate,
          sourceVersion: source.sourceVersion,
          calculatedAt,
          rows: rows.length,
          elapsedMs: Date.now() - startedAt,
          cacheHit: false,
        }
      } catch (error) {
        throw error
      }
    },
  )
  const completed = { ...result, latestSnapshotDate, elapsedMs: Date.now() - startedAt }
  if (!result.cacheHit) return completed
  return rememberStableServingResult(completed, startingVersion)
}

type PriceDates = { d1: string | null; d20: string | null }

// 前の営業日と 20 営業日前の日。/api/screener の pd.d1（その日より前の最後の日）・pd.d20_full（その日以前で 21 番目に新しい日。
// 日が 21 本に満たないときは NULL）と同じ決め方で、1 回の読み込みにつき 1 度だけ求める。
// 「LIMIT 1 OFFSET 20」の値 1 つの副問い合わせは、SQLite 3.45 が日付の索引で一番古い日を返したので使わない（T4）
async function readPriceDates(snapshotDate: string): Promise<PriceDates> {
  const row = await execGet<{ d1: string | null; d20: string | null }>(`
    SELECT (SELECT MAX(date) FROM ohlcv_daily WHERE date < ?) AS d1,
      (SELECT CASE WHEN COUNT(*) = 21 THEN MIN(date) END
        FROM (SELECT DISTINCT date FROM ohlcv_daily WHERE date <= ? ORDER BY date DESC LIMIT 21)) AS d20
  `, [snapshotDate, snapshotDate])
  return { d1: asString(row?.d1), d20: asString(row?.d20) }
}

// 案 C（③ T3b、12/28 オーナー）: 一覧・保存した条件・理由・列ごとの数は、全部この中の SELECT から読む。保存の表に、その日・前の営業日・
// 20 営業日前の ohlcv_daily を主キーで結び、終値・前日比・20日騰落・出来高・売買代金（終値×出来高）を同じ行から出す（式は /api/screener と同じ）。
// 保存の表の price（作った時の終値。株式分割の後に補正された ohlcv_daily とは食い違う）は使わない。時価総額は保存の表のまま（その日の値）。
// 確率で並べ替える時だけ、その列を ml_probability_daily から結ぶ（記録の表が無い・読めない時は NULL。値は loadScreenerProbabilities と同じ行）
// prices（12/28 オーナーの決定 7 章の「使う時だけ結ぶ」）: none = 結ばない（株価の列は NULL）、close = その日だけ（終値・出来高・売買代金）、
// full = 3 つとも。主キーで 1 行だけ結ぶので、どれでも行の数と並びは変わらない。画面に出す値は、いつも full で読む
type PriceJoin = 'none' | 'close' | 'full'
function servingFrom(
  serving: ScreeningServingBuildResult,
  dates: PriceDates,
  probability: { horizon: 10 | 20; column: 'up_prob_pm' | 'down_prob_pm'; readable: boolean } | null = null,
  prices: PriceJoin = 'full',
): { sql: string; args: Array<string | number | null> } {
  const joined = probability?.readable === true
  const cur = prices !== 'none'
  const past = prices === 'full'
  return {
    sql: `(
      SELECT s.*, ${cur ? 'cur.close' : 'NULL'} AS ohlcv_close, ${cur ? 'cur.volume' : 'NULL'} AS ohlcv_volume,
        ${past ? 'CASE WHEN d1.close > 0 THEN 100.0 * (cur.close - d1.close) / d1.close END' : 'NULL'} AS change_1d,
        ${past ? 'CASE WHEN d20.close > 0 AND cur.close > 0 THEN 100.0 * (cur.close - d20.close) / d20.close END' : 'NULL'} AS return_20d,
        ${cur ? 'cur.close * cur.volume' : 'NULL'} AS turnover${probability ? `, ${joined ? `p.${probability.column} / 10.0` : 'NULL'} AS prob_sort` : ''}
      FROM stock_screening_serving s
      ${cur ? 'LEFT JOIN ohlcv_daily cur ON cur.ticker = s.ticker AND cur.date = s.snapshot_date' : ''}
      ${past ? 'LEFT JOIN ohlcv_daily d1 ON d1.ticker = s.ticker AND d1.date = ? LEFT JOIN ohlcv_daily d20 ON d20.ticker = s.ticker AND d20.date = ?' : ''}
      ${joined ? 'LEFT JOIN ml_probability_daily p ON p.as_of_date = s.snapshot_date AND p.model_family = ? AND p.horizon_days = ? AND p.ticker = s.ticker' : ''}
      WHERE s.as_of = ? AND s.source_version = ?
    ) s`,
    args: [...(past ? [dates.d1, dates.d20] : []), ...(joined ? [ML_PROBABILITY_FAMILY.classic, probability!.horizon] : []), serving.asOf, serving.sourceVersion],
  }
}

const PRICE_SORT_JOIN: Partial<Record<IntegratedScreeningSortKey, PriceJoin>> = { price: 'close', volume: 'close', turnover: 'close', change1d: 'full', return20d: 'full' }
const usesPrice = (conditions: ScreeningCondition[]) => conditions.some((condition) => COLUMN_BY_METRIC[condition.metric] === 'ohlcv_close')

function whereClause(conditions: ScreeningCondition[], args: Array<string | number | null>): string {
  const where: string[] = []
  for (const condition of conditions.slice(0, 40)) {
    const sql = conditionSql(condition, args)
    if (sql) where.push(sql)
  }
  return where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''
}

function conditionSql(condition: ScreeningCondition, args: Array<string | number | null>): string | null {
  const column = COLUMN_BY_METRIC[condition.metric]
  const definition = SCREENING_METRIC_MAP.get(condition.metric)
  if (!column || !definition || !definition.operators.includes(condition.operator)) return null
  if (condition.operator === 'has_data') return `${column} IS NOT NULL`
  if (condition.operator === 'between') {
    const first = asNumber(condition.value)
    const second = asNumber(condition.valueTo)
    if (first == null || second == null) return null
    args.push(first, second)
    return `${column} BETWEEN ? AND ?`
  }
  if (condition.operator === 'in') {
    const values = Array.isArray(condition.value) ? condition.value : [condition.value]
    const clean = values.filter((value): value is string | number => typeof value === 'string' || typeof value === 'number')
    if (clean.length === 0) return null
    args.push(...clean)
    return `${column} IN (${clean.map(() => '?').join(',')})`
  }
  const value = typeof condition.value === 'boolean' ? (condition.value ? 1 : 0) : condition.value
  if (typeof value !== 'string' && typeof value !== 'number') return null
  if (typeof value === 'string' && value.trim() === '') return null
  args.push(value)
  const operatorMap: Record<Exclude<ScreeningOperator, 'between' | 'in' | 'has_data'>, string> = { gte: '>=', gt: '>', lte: '<=', lt: '<', eq: '=' }
  return `${column} ${operatorMap[condition.operator as keyof typeof operatorMap]} ?`
}

function sortSql(key: IntegratedScreeningSortKey | null | undefined, direction: 'asc' | 'desc'): string {
  const column = key ? COLUMN_BY_METRIC[key as ScreeningMetricKey] ?? SORT_ONLY_COLUMN[key as keyof typeof SORT_ONLY_COLUMN] : null
  return column ? `${column} IS NULL ASC, ${column} ${direction.toUpperCase()}, ticker ASC` : 'market_cap IS NULL ASC, market_cap DESC, ticker ASC'
}

function rowFromDb(row: Record<string, unknown>): IntegratedScreeningRow {
  const numericKeys = new Set<ScreeningMetricKey>([...SCREENING_METRIC_MAP.values()].filter((value) => !['text', 'boolean'].includes(value.valueType)).map((value) => value.key))
  const output = { ...row } as unknown as IntegratedScreeningRow
  for (const key of numericKeys) (output as unknown as Record<string, unknown>)[key] = asNumber(row[key])
  for (const key of ['price', 'change1d', 'return20d', 'volume', 'turnover'] as const) output[key] = asNumber(row[key])
  output.hasCurrentForecast = row.hasCurrentForecast == null ? null : Boolean(row.hasCurrentForecast)
  output.hasNextForecast = row.hasNextForecast == null ? null : Boolean(row.hasNextForecast)
  return output
}

async function servingGenerationMatches(serving: ScreeningServingBuildResult): Promise<boolean> {
  const published = await execGet<{ source_version: string; calculated_at: number; row_count: number }>(`
    SELECT source_version, calculated_at, row_count
    FROM stock_screening_serving_dates
    WHERE as_of = ? AND status = 'completed'
  `, [serving.asOf])
  return published?.source_version === serving.sourceVersion
    && Number(published?.calculated_at) === serving.calculatedAt
    && Number(published?.row_count) === serving.rows
}

export async function evaluateIntegratedScreeningSet(input: {
  asOf?: string | null
  conditions: ScreeningCondition[]
}, generationRetry = 0): Promise<IntegratedScreeningEvaluationSet> {
  const startedAt = Date.now()
  const serving = await buildScreeningServingDate(input.asOf)
  const from = servingFrom(serving, await readPriceDates(serving.snapshotDate))
  const args = [...from.args]
  const whereSql = whereClause(input.conditions, args)
  const rows = await execAll<Record<string, unknown>>(`
    SELECT ${SELECT_COLUMNS} FROM ${from.sql}
    ${whereSql} ORDER BY s.ticker
  `, args)
  if (!(await servingGenerationMatches(serving))) {
    if (generationRetry >= 1) throw new Error('Integrated screener generation changed while evaluating the saved condition set.')
    return evaluateIntegratedScreeningSet(input, generationRetry + 1)
  }
  return {
    asOf: serving.asOf,
    snapshotDate: serving.snapshotDate,
    rows: rows.map(rowFromDb),
    elapsedMs: Date.now() - startedAt,
  }
}

export async function getIntegratedScreeningRowsAtDate(
  asOf: string,
  tickers: string[],
  generationRetry = 0,
): Promise<Map<string, IntegratedScreeningRow>> {
  const output = new Map<string, IntegratedScreeningRow>()
  const unique = [...new Set(tickers.map((ticker) => ticker.trim()).filter(Boolean))]
  if (unique.length === 0) return output
  const serving = await buildScreeningServingDate(asOf)
  const from = servingFrom(serving, await readPriceDates(serving.snapshotDate))
  for (let index = 0; index < unique.length; index += 400) {
    const chunk = unique.slice(index, index + 400)
    const rows = await execAll<Record<string, unknown>>(`
      SELECT ${SELECT_COLUMNS} FROM ${from.sql}
      WHERE s.ticker IN (${chunk.map(() => '?').join(',')})
    `, [...from.args, ...chunk])
    for (const row of rows.map(rowFromDb)) output.set(row.ticker, row)
  }
  if (!(await servingGenerationMatches(serving))) {
    if (generationRetry >= 1) throw new Error('Integrated screener generation changed while loading evaluation rows.')
    return getIntegratedScreeningRowsAtDate(asOf, tickers, generationRetry + 1)
  }
  return output
}

export async function getIntegratedScreeningReasonData(
  ticker: string,
  requestedAsOf?: string | null,
  generationRetry = 0,
): Promise<IntegratedScreeningReasonData | null> {
  const serving = await buildScreeningServingDate(requestedAsOf)
  const from = servingFrom(serving, await readPriceDates(serving.snapshotDate))
  const rowRecord = await execGet<Record<string, unknown>>(`
    SELECT ${SELECT_COLUMNS} FROM ${from.sql}
    WHERE s.ticker = ?
    LIMIT 1
  `, [...from.args, ticker])
  if (!rowRecord) {
    if (!(await servingGenerationMatches(serving))) {
      if (generationRetry >= 1) throw new Error('Integrated screener generation changed while loading reason data.')
      return getIntegratedScreeningReasonData(ticker, requestedAsOf, generationRetry + 1)
    }
    return null
  }
  const row = rowFromDb(rowRecord)
  const [peerRecords, sectorCountRow] = await Promise.all([
    execAll<Record<string, unknown>>(`
      SELECT ${SELECT_COLUMNS} FROM ${from.sql}
      WHERE (
          (? IS NOT NULL AND s.sector33 = ?)
          OR (? IS NOT NULL AND s.major_category = ?)
        )
      ORDER BY s.ticker
    `, [...from.args, row.sector33, row.sector33, row.majorCategory, row.majorCategory]),
    execGet<{ count: number }>(`
      SELECT COUNT(DISTINCT sector33) AS count FROM stock_screening_serving
      WHERE as_of = ? AND source_version = ? AND sector33 IS NOT NULL AND sector33 <> ''
    `, [serving.asOf, serving.sourceVersion]),
  ])
  if (!(await servingGenerationMatches(serving))) {
    if (generationRetry >= 1) throw new Error('Integrated screener generation changed while loading reason data.')
    return getIntegratedScreeningReasonData(ticker, requestedAsOf, generationRetry + 1)
  }
  const peers = peerRecords.map(rowFromDb)
  return {
    serving,
    row,
    sector33Peers: row.sector33 ? peers.filter((peer) => peer.sector33 === row.sector33) : [],
    majorCategoryPeers: row.majorCategory ? peers.filter((peer) => peer.majorCategory === row.majorCategory) : [],
    sectorCount: Number(sectorCountRow?.count ?? 0),
  }
}

// 列の名前をそのまま別名に使うので、終値も一覧と同じ中の SELECT（結んだ ohlcv_daily の終値）から数える（12/28 オーナーの注意）
async function loadCoverage(from: ReturnType<typeof servingFrom>, universe: number): Promise<ScreeningCoverage[]> {
  const metrics = [...SCREENING_METRIC_MAP.keys()]
  const expressions = metrics.map((metric) => `COUNT(${COLUMN_BY_METRIC[metric]}) AS ${COLUMN_BY_METRIC[metric]}`).join(',')
  const row = await execGet<Record<string, unknown>>(`SELECT ${expressions} FROM ${from.sql}`, from.args)
  return metrics.map((metric) => {
    const available = Number(row?.[COLUMN_BY_METRIC[metric]] ?? 0)
    return { metric, available, universe, percent: universe > 0 ? 100 * available / universe : 0 }
  })
}

async function loadOptions(asOf: string, sourceVersion: string): Promise<IntegratedScreeningResponse['options']> {
  const keys: ScreeningMetricKey[] = ['marketSegment', 'sector17', 'sector33', 'majorCategory', 'subIndustry', 'maStructure', 'shortTermCheck']
  const output: IntegratedScreeningResponse['options'] = {}
  for (const key of keys) {
    const column = COLUMN_BY_METRIC[key]
    const rows = await execAll<{ value: string; count: number }>(`
      SELECT ${column} AS value, COUNT(*) AS count FROM stock_screening_serving
      WHERE as_of = ? AND source_version = ? AND ${column} IS NOT NULL AND ${column} <> '' GROUP BY ${column} ORDER BY count DESC, value LIMIT 600
    `, [asOf, sourceVersion])
    output[key] = rows.map((row) => ({ value: row.value, count: Number(row.count) }))
  }
  return output
}

export async function queryIntegratedScreener(input: {
  asOf?: string | null
  conditions?: ScreeningCondition[]
  sort?: IntegratedScreeningSortKey | null
  direction?: 'asc' | 'desc'
  limit?: number
  offset?: number
}, generationRetry = 0): Promise<IntegratedScreeningResponse> {
  const startedAt = Date.now()
  const serving = await buildScreeningServingDate(input.asOf)
  // Only the latest date read with the shown date in the same statement (the default path) decides the notice.
  const latestPendingDate = requestedDate(input.asOf) == null && serving.latestSnapshotDate != null
    && serving.asOf < serving.latestSnapshotDate
    ? serving.latestSnapshotDate
    : null
  const limit = Math.max(1, Math.min(500, Math.floor(input.limit ?? 100)))
  const offset = Math.max(0, Math.floor(input.offset ?? 0))
  const direction = input.direction === 'asc' ? 'asc' : 'desc'
  const conditions = (input.conditions ?? []).slice(0, 40)
  const cacheKey = JSON.stringify({
    asOf: serving.asOf,
    latestPendingDate,
    snapshotDate: serving.snapshotDate,
    valuationDate: serving.valuationDate,
    sourceVersion: serving.sourceVersion,
    calculatedAt: serving.calculatedAt,
    conditions,
    sort: input.sort ?? null,
    direction,
    limit,
    offset,
  })
  const cached = responseCache.get(cacheKey)
  if (cached && cached.expiresAt > Date.now()) return { ...cached.value, elapsedMs: Date.now() - startedAt, cacheHit: true }
  // 確率は参考の列なので、表が無い・読めない日も一覧は出す（T5b と同じ読み方。並べ替えの列も同じ記録から結ぶ）。
  // 確率で並べ替える時だけ先に全部読んで状態を確かめ、ほかの時は出す行の銘柄だけ読む（4,000 銘柄で 30 ms ほど違う）
  const probabilitySort = input.sort ? PROBABILITY_SORT[input.sort] : undefined
  const [dates, sortProbabilities] = await Promise.all([
    readPriceDates(serving.snapshotDate),
    probabilitySort ? loadScreenerProbabilitiesSafely(serving.snapshotDate) : null,
  ])
  // 株価は、絞り込み・並べ替えで使う時だけ結ぶ（7 章）。出す行の値は、あとで同じ servingFrom（full）から読み直す
  const filterJoin: PriceJoin = usesPrice(conditions) ? 'close' : 'none'
  const pageJoin: PriceJoin = (input.sort ? PRICE_SORT_JOIN[input.sort] : undefined) ?? filterJoin
  const counted = servingFrom(serving, dates, null, filterJoin)
  const sorted = servingFrom(serving, dates, probabilitySort
    ? { ...probabilitySort, readable: !['no_table', 'error'].includes(sortProbabilities!.day.status) }
    : null, pageJoin)
  const conditionArgs: Array<string | number | null> = []
  const whereSql = whereClause(conditions, conditionArgs)
  const count = await execGet<{ total: number }>(`
    SELECT COUNT(*) AS total FROM ${counted.sql} ${whereSql}
  `, [...counted.args, ...conditionArgs])
  const page = (await execAll<Record<string, unknown>>(`
    SELECT ${SELECT_COLUMNS} FROM ${sorted.sql}
    ${whereSql} ORDER BY ${sortSql(input.sort, direction)} LIMIT ? OFFSET ?
  `, [...sorted.args, ...conditionArgs, limit, offset])).map(rowFromDb)
  const tickers = page.map((row) => row.ticker)
  const full = pageJoin === 'full' || tickers.length === 0 ? null : servingFrom(serving, dates)
  const [filled, probabilities] = await Promise.all([
    full
      ? execAll<Record<string, unknown>>(`SELECT ${SELECT_COLUMNS} FROM ${full.sql} WHERE s.ticker IN (${tickers.map(() => '?').join(',')})`, [...full.args, ...tickers])
      : [],
    sortProbabilities ?? loadScreenerProbabilitiesSafely(serving.snapshotDate, tickers),
  ])
  const byTicker = new Map(filled.map((record) => [String(record.ticker), rowFromDb(record)]))
  const rows = page.map((row) => byTicker.get(row.ticker) ?? row)
  const universe = serving.rows
  const [coverage, options] = await Promise.all([
    // 列ごとの数で結ぶ株価の列は終値だけなので、その日だけ結ぶ（数える値は full と同じ）
    loadCoverage(servingFrom(serving, dates, null, 'close'), universe),
    loadOptions(serving.asOf, serving.sourceVersion),
  ])
  if (!(await servingGenerationMatches(serving))) {
    if (generationRetry >= 1) throw new Error('Integrated screener generation changed while reading the result.')
    return queryIntegratedScreener(input, generationRetry + 1)
  }
  const response: IntegratedScreeningResponse = {
    contractVersion: 'integrated-screener-v1', asOf: serving.asOf, latestPendingDate, snapshotDate: serving.snapshotDate,
    servingBuiltAt: serving.calculatedAt, total: Number(count?.total ?? 0), universe,
    rows: withProbabilities(rows, probabilities.byTicker), mlProbability: probabilities.day,
    coverage, options, limit, offset, elapsedMs: Date.now() - startedAt, cacheHit: false,
  }
  responseCache.set(cacheKey, { expiresAt: Date.now() + RESULT_CACHE_TTL_MS, value: response })
  return response
}
