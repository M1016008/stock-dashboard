// lib/server/market-dates.ts
// 画面で「選べる日付」を返す読み方を 1 か所にまとめる。
// /api/market-dates（新しい 1 本）と、まだ残している古い 5 本の API が同じ関数を使う。

import { execAll } from '@/lib/db/client'
import { getDashboardAvailableDates } from '@/lib/queries/dashboard-cache'
import { getUsBacktestDates, isUsBacktestHorizon } from '@/lib/server/us-backtest'

export type MarketDatesMarket = 'JP' | 'US'
/** snapshot: 6 ステージなどの日次スナップショット / dashboard: 日本株ホーム / backtest: 過去検証の基準日 */
export type MarketDatesKind = 'snapshot' | 'dashboard' | 'backtest'
export type SnapshotDate = { date: string; tickers: number | null }

export const JP_BACKTEST_HORIZONS = [5, 20, 30, 40, 60, 90, 180, 200]

/** 日本株: serving_daily_snapshot_dates を読み、空なら daily_snapshots から数える。 */
export async function getJpSnapshotDates(limit: number): Promise<SnapshotDate[]> {
  const rows = await execAll<SnapshotDate>(
    `SELECT date, tickers
     FROM serving_daily_snapshot_dates
     ORDER BY date DESC
     LIMIT ?`,
    [limit],
  ).catch(() => [])
  if (rows.length > 0) return rows
  return execAll<SnapshotDate>(
    `SELECT date, COUNT(DISTINCT ticker) AS tickers
     FROM daily_snapshots
     GROUP BY date
     ORDER BY date DESC
     LIMIT ?`,
    [limit],
  )
}

type UsDateCacheValue = { expiresAt: number; dates: SnapshotDate[] }
const US_DATE_CACHE_TTL_MS = 15 * 60 * 1_000
const globalForUsHexDates = globalThis as typeof globalThis & {
  usHexDateCache?: Map<number, UsDateCacheValue>
}
const usDateCache = globalForUsHexDates.usHexDateCache ?? new Map<number, UsDateCacheValue>()
globalForUsHexDates.usHexDateCache = usDateCache

/** 米国株: market_daily_snapshots の日付を新しい順にたどる（GROUP BY をしない）。15 分覚えておく。 */
export async function getUsSnapshotDates(limit: number): Promise<{ dates: SnapshotDate[]; cache: 'hit' | 'miss' }> {
  const cached = usDateCache.get(limit)
  if (cached && cached.expiresAt > Date.now()) return { dates: cached.dates, cache: 'hit' }
  const countWindow = Math.min(limit, 500)
  const dates = await execAll<SnapshotDate>(
    `
    WITH RECURSIVE recent_dates(date, position) AS (
      SELECT MAX(date), 1
      FROM market_daily_snapshots
      WHERE market = 'US'

      UNION ALL

      SELECT (
        SELECT MAX(snapshot.date)
        FROM market_daily_snapshots snapshot
        WHERE snapshot.market = 'US'
          AND snapshot.date < recent_dates.date
      ), position + 1
      FROM recent_dates
      WHERE date IS NOT NULL
        AND position < ?
    )
    SELECT
      date,
      CASE WHEN position <= ? THEN (
        SELECT COUNT(*)
        FROM market_daily_snapshots snapshot
        WHERE snapshot.market = 'US'
          AND snapshot.date = recent_dates.date
      ) END AS tickers
    FROM recent_dates
    WHERE date IS NOT NULL
    `,
    [limit, countWindow],
  )
  usDateCache.set(limit, { expiresAt: Date.now() + US_DATE_CACHE_TTL_MS, dates })
  return { dates, cache: 'miss' }
}

type JpBacktestDate = { date: string; total_tickers: number; signal_tickers: number }

/** 日本株の過去検証: 集計と結果の両方がある日。無ければ model_features から数える。 */
export async function getJpBacktestDates(horizon: number): Promise<{ dates: JpBacktestDate[]; source: string; count: number; horizon: number }> {
  const serving = await execAll<JpBacktestDate>(
    `
    SELECT date, total_tickers, signal_tickers
    FROM serving_backtest_dates
    WHERE EXISTS (
      SELECT 1 FROM serving_backtest_summaries s
      WHERE s.date = serving_backtest_dates.date AND s.horizon_days = ?
    )
      AND EXISTS (
        SELECT 1 FROM serving_backtest_results r
        WHERE r.date = serving_backtest_dates.date AND r.horizon_days = ?
      )
    ORDER BY date DESC
    `,
    [horizon, horizon],
  )
  if (serving.length > 0) return { dates: serving, source: 'serving_backtest_dates', count: serving.length, horizon }
  const fallback = await execAll<JpBacktestDate>(
    `
    SELECT
      mf.date,
      COUNT(*) AS total_tickers,
      SUM(CASE WHEN mf.signal_codes IS NOT NULL AND mf.signal_codes <> '' THEN 1 ELSE 0 END) AS signal_tickers
    FROM model_features mf
    WHERE EXISTS (
      SELECT 1 FROM forward_extrema fe
      WHERE fe.ticker = mf.ticker AND fe.date = mf.date AND fe.horizon_days = ?
    )
    GROUP BY mf.date
    ORDER BY mf.date DESC
    `,
    [horizon],
  )
  return { dates: fallback, source: 'model_features', count: fallback.length, horizon }
}

export function jpBacktestHorizon(value: string | null): number {
  const requested = Number(value ?? 40)
  return JP_BACKTEST_HORIZONS.includes(requested) ? requested : 40
}

function clampLimit(value: string | null, fallback: number, max: number): number {
  const parsed = Number(value ?? fallback)
  return Number.isFinite(parsed) ? Math.min(Math.max(Math.floor(parsed), 1), max) : fallback
}

export type MarketDatesRequest = { market: MarketDatesMarket; kind: MarketDatesKind; limit: number; horizon: number }

export function parseMarketDatesRequest(params: URLSearchParams): MarketDatesRequest | { error: string } {
  const market = (params.get('market') ?? 'jp').toUpperCase()
  if (market !== 'JP' && market !== 'US') return { error: 'invalid_market' }
  const kind = params.get('kind') ?? 'snapshot'
  if (kind !== 'snapshot' && kind !== 'dashboard' && kind !== 'backtest') return { error: 'invalid_kind' }
  if (kind === 'dashboard' && market === 'US') return { error: 'invalid_kind' }
  let horizon = 40
  if (kind === 'backtest') {
    if (market === 'JP') horizon = jpBacktestHorizon(params.get('horizon'))
    else {
      horizon = Number(params.get('horizon') ?? 40)
      if (!isUsBacktestHorizon(horizon)) return { error: 'invalid_horizon' }
    }
  }
  const limit = market === 'US'
    ? clampLimit(params.get('limit'), 500, 5000)
    : clampLimit(params.get('limit'), kind === 'dashboard' ? 10000 : 5000, 10000)
  return { market, kind, limit, horizon }
}

/** /api/market-dates の中身。dates は新しい順。backtest の dates は古い API と同じ形のまま返す。 */
export async function loadMarketDates(request: MarketDatesRequest) {
  const base = { market: request.market, kind: request.kind }
  if (request.kind === 'backtest') {
    if (request.market === 'JP') {
      const result = await getJpBacktestDates(request.horizon)
      return { ...base, latest: result.dates[0]?.date ?? null, ...result }
    }
    const result = await getUsBacktestDates(request.horizon as Parameters<typeof getUsBacktestDates>[0])
    return { ...base, latest: result.dates[0]?.date ?? null, ...result, source: 'US_ANALYTICS_SERVING', pit: true }
  }
  if (request.market === 'US') {
    const { dates, cache } = await getUsSnapshotDates(request.limit)
    return { ...base, latest: dates[0]?.date ?? null, dates, cache }
  }
  const dates = request.kind === 'dashboard'
    ? await getDashboardAvailableDates(request.limit)
    : await getJpSnapshotDates(request.limit)
  return { ...base, latest: dates[0]?.date ?? null, dates }
}
