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
// US_ML_HEALTH_UNIVERSE_CUTOFF=last-refresh (the weekly only) the check uses that sync's cutoff while the sync is at
// most US_UNIVERSE_REFRESH_MAX_AGE_DAYS old; with no such sync it checks the wall-clock cutoff, as before.
export const US_UNIVERSE_REFRESH_MAX_AGE_DAYS = 7

export type UsUniverseHealthCutoff = {
  cutoff: string
  wallClockCutoff: string
  source: 'wall-clock' | 'last-refresh' | 'wall-clock-no-usable-refresh' | 'wall-clock-refresh-too-old'
  refreshStartedAt: string | null
}

/** The latest sync that set every US active flag: batch-us-universe records reconciled and its cutoff. */
export const US_UNIVERSE_LAST_REFRESH_SQL = `
  SELECT started_at AS startedAtSeconds, json_extract(payload_json, '$.activityCutoff') AS activityCutoff
  FROM market_data_runs
  WHERE market = 'US'
    AND job_type = 'tiingo_universe'
    AND status = 'success'
    AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.reconciled') END = 1
  ORDER BY started_at DESC, id DESC
  LIMIT 1
`

export function usUniverseHealthCutoff(options: {
  fromLastRefresh: boolean
  refresh: { startedAtSeconds?: unknown, activityCutoff?: unknown } | null | undefined
  reference: Date
  maxAgeDays?: number
}): UsUniverseHealthCutoff {
  const wallClockCutoff = usUniverseActivityCutoff(options.reference)
  const wallClock = (
    source: UsUniverseHealthCutoff['source'],
    refreshStartedAt: string | null = null,
  ): UsUniverseHealthCutoff => ({ cutoff: wallClockCutoff, wallClockCutoff, source, refreshStartedAt })
  if (!options.fromLastRefresh) return wallClock('wall-clock')

  const startedAtMs = Number(options.refresh?.startedAtSeconds) * 1000
  const cutoff = options.refresh?.activityCutoff
  const ageMs = options.reference.getTime() - startedAtMs
  if (
    !Number.isFinite(startedAtMs) || startedAtMs <= 0 || ageMs < 0
    || typeof cutoff !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(cutoff)
  ) {
    return wallClock('wall-clock-no-usable-refresh')
  }
  const refreshStartedAt = new Date(startedAtMs).toISOString()
  const maxAgeDays = options.maxAgeDays ?? US_UNIVERSE_REFRESH_MAX_AGE_DAYS
  if (ageMs > maxAgeDays * 24 * 60 * 60 * 1000) return wallClock('wall-clock-refresh-too-old', refreshStartedAt)
  return { cutoff, wallClockCutoff, source: 'last-refresh', refreshStartedAt }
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
