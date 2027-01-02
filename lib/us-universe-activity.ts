import { usInvestableSymbolSql } from '@/lib/us-symbol-quality'

export const US_UNIVERSE_ACTIVE_WINDOW_DAYS = 14

export function usUniverseActivityCutoff(reference = new Date()): string {
  const cutoff = new Date(reference.getTime() - US_UNIVERSE_ACTIVE_WINDOW_DAYS * 24 * 60 * 60 * 1000)
  if (
    cutoff.getUTCHours() !== 0
    || cutoff.getUTCMinutes() !== 0
    || cutoff.getUTCSeconds() !== 0
    || cutoff.getUTCMilliseconds() !== 0
  ) {
    cutoff.setUTCDate(cutoff.getUTCDate() + 1)
  }
  return cutoff.toISOString().slice(0, 10)
}

export function isUsUniverseActive(
  endDate: string | null | undefined,
  cutoff = usUniverseActivityCutoff(),
): boolean {
  return Boolean(endDate && /^\d{4}-\d{2}-\d{2}$/.test(endDate) && endDate >= cutoff)
}

/**
 * One row per ticker. Tiingo's list keeps a row for every company that ever used the symbol (PATH: NYSE 2021- and NASDAQ
 * 2010-2014) in an order that is not promised, and the last one written would win. Keeps the newest endDate, then the
 * newest startDate, then the earlier row of the list.
 */
export function newestUsUniverseRows<T extends { ticker: string; startDate?: string | null; endDate?: string | null }>(rows: readonly T[]): T[] {
  const kept = new Map<string, T>()
  for (const row of rows) {
    const old = kept.get(row.ticker)
    const newer = old && ((row.endDate ?? '').localeCompare(old.endDate ?? '') || (row.startDate ?? '').localeCompare(old.startDate ?? ''))
    if (!old || newer! > 0) kept.set(row.ticker, row)
  }
  return [...kept.values()]
}

export function shouldReconcileUsUniverse(options: {
  targeted: boolean
  limit: number
  failed: number
}): boolean {
  return !options.targeted && options.limit === 0 && options.failed === 0
}

// The universe sync (scripts/batch-us-universe.ts, run only by the US daily) sets every active flag with the cutoff of its
// own start. The weekly runs for a day or two after the last daily, so a wall-clock cutoff moves past tickers that sync
// rightly kept active (2026-12-28: 6 tickers, last traded 12/14, kept by the 12/26 sync). With
// US_ML_HEALTH_UNIVERSE_CUTOFF=last-refresh (the weekly only) the check uses the cutoff of the latest sync when that sync
// set every flag and is at most US_UNIVERSE_REFRESH_MAX_AGE_DAYS old. Otherwise (no sync, an older record without the
// cutoff, a sync that failed or stopped part way, one that updated only some tickers, or an old one) it checks the
// wall-clock cutoff, as before. A sync still running and younger than the grace is in progress and skipped.
export const US_UNIVERSE_REFRESH_MAX_AGE_DAYS = 7
export const US_UNIVERSE_REFRESH_RUNNING_GRACE_MINUTES = 60

const DAY_MS = 24 * 60 * 60 * 1000

export type UsUniverseRefreshRecord = {
  status?: unknown
  startedAtSeconds?: unknown
  reconciled?: unknown
  activityCutoff?: unknown
}

export type UsUniverseHealthCutoff = {
  cutoff: string
  wallClockCutoff: string
  source:
    | 'wall-clock'
    | 'last-refresh'
    | 'wall-clock-no-refresh-record'
    | 'wall-clock-refresh-not-finished'
    | 'wall-clock-refresh-partial'
    | 'wall-clock-refresh-old-format'
    | 'wall-clock-refresh-too-old'
  refreshStartedAt: string | null
  /** Which cutoff and why, for the log. */
  reason: string
}

/** The latest US universe sync, whatever its status; a running one that started after the arg (seconds) is skipped. */
export const US_UNIVERSE_LAST_REFRESH_SQL = `
  SELECT
    status,
    started_at AS startedAtSeconds,
    CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.reconciled') END AS reconciled,
    CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.activityCutoff') END AS activityCutoff
  FROM market_data_runs
  WHERE market = 'US'
    AND job_type = 'tiingo_universe'
    AND NOT (status = 'running' AND started_at > ?)
  ORDER BY started_at DESC, id DESC
  LIMIT 1
`

export function usUniverseLastRefreshArgs(reference: Date): number[] {
  return [Math.floor(reference.getTime() / 1000) - US_UNIVERSE_REFRESH_RUNNING_GRACE_MINUTES * 60]
}

export function usUniverseHealthCutoff(options: {
  fromLastRefresh: boolean
  refresh: UsUniverseRefreshRecord | null | undefined
  reference: Date
  maxAgeDays?: number
}): UsUniverseHealthCutoff {
  const wallClockCutoff = usUniverseActivityCutoff(options.reference)
  const wallClock = (
    source: UsUniverseHealthCutoff['source'],
    why: string,
    refreshStartedAt: string | null = null,
  ): UsUniverseHealthCutoff => ({
    cutoff: wallClockCutoff,
    wallClockCutoff,
    source,
    refreshStartedAt,
    reason: `the wall clock: ${why}`,
  })
  if (!options.fromLastRefresh) {
    return wallClock('wall-clock', 'last-refresh is not requested (the US daily syncs the list just before its check)')
  }
  const refresh = options.refresh
  if (!refresh) return wallClock('wall-clock-no-refresh-record', 'no US universe sync is recorded')

  const startedAtMs = Number(refresh.startedAtSeconds) * 1000
  const refreshStartedAt = Number.isFinite(startedAtMs) && startedAtMs > 0 ? new Date(startedAtMs).toISOString() : null
  const latest = `the latest US universe sync (started ${refreshStartedAt ?? 'at an unknown time'}, status ${String(refresh.status)})`
  if (refresh.status !== 'success') {
    return wallClock('wall-clock-refresh-not-finished', `${latest} did not finish cleanly`, refreshStartedAt)
  }
  if (refresh.reconciled === 0 || refresh.reconciled === false) {
    return wallClock('wall-clock-refresh-partial', `${latest} updated only part of the list`, refreshStartedAt)
  }
  const cutoff = refresh.activityCutoff
  if (
    (refresh.reconciled !== 1 && refresh.reconciled !== true)
    || typeof cutoff !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(cutoff) || refreshStartedAt == null
  ) {
    return wallClock('wall-clock-refresh-old-format', `${latest} does not record the cutoff it set every flag with`, refreshStartedAt)
  }
  const maxAgeDays = options.maxAgeDays ?? US_UNIVERSE_REFRESH_MAX_AGE_DAYS
  const ageMs = options.reference.getTime() - startedAtMs
  const ageDays = (ageMs / DAY_MS).toFixed(1)
  if (ageMs > maxAgeDays * DAY_MS) {
    return wallClock('wall-clock-refresh-too-old', `${latest} is ${ageDays} days old, more than ${maxAgeDays}`, refreshStartedAt)
  }
  return {
    cutoff,
    wallClockCutoff,
    source: 'last-refresh',
    refreshStartedAt,
    reason: `${latest} set every flag with it, ${ageDays} days before this check (at most ${maxAgeDays})`,
  }
}

/** Active US tickers that the cutoff says are not active (args: the cutoff twice), read from the source DB. */
export function usSourceUniverseActivitySql(): string {
  return `
        SELECT
          COUNT(*) AS activeCount,
          SUM(CASE WHEN u.end_date IS NULL OR u.end_date < ? THEN 1 ELSE 0 END) AS staleActiveCount,
          SUM(CASE WHEN NOT ${usInvestableSymbolSql('u.ticker')} THEN 1 ELSE 0 END) AS nonInvestableActiveCount,
          SUM(
            CASE
              WHEN u.end_date IS NULL
                OR u.end_date < ?
                OR NOT ${usInvestableSymbolSql('u.ticker')}
              THEN 1 ELSE 0
            END
          ) AS violatingActiveCount
        FROM market_universe u
        WHERE u.market = 'US'
          AND u.active = 1
      `
}
