// The weekly's US step ends, a day or two after it starts, with batch:us-ml-health. Its universe gate
// (us_source_universe_activity) reads only inputs the weekly never changes: the source DB's US active flags and the record
// of the US daily's last universe sync. This precheck runs that gate in seconds right before the US step, with the cutoff
// the final check will choose at the expected end of the run (lib/us-universe-activity.ts), so a run that would fail it
// stops before hours of work (2026-12-28: the gate failed at 23:45, 47 hours after the weekly started).
import {
  US_UNIVERSE_LAST_REFRESH_SQL,
  usSourceUniverseActivitySql,
  usUniverseHealthCutoff,
  usUniverseLastRefreshArgs,
} from '@/lib/us-universe-activity'

/** The 12/27-28 full path took 47 hours, the JP step (52 minutes) included: a margin over the US step and the rest. */
export const US_WEEKLY_PRECHECK_HORIZON_HOURS = 72

export type PrecheckQuery = (sql: string, args: (string | number)[]) => Promise<Record<string, unknown> | undefined>

export async function runUsWeeklyInputPrecheck(options: {
  source: PrecheckQuery
  now: Date
  horizonHours?: number
}): Promise<{ ok: boolean, lines: string[] }> {
  const horizonHours = options.horizonHours ?? US_WEEKLY_PRECHECK_HORIZON_HOURS
  const expectedEnd = new Date(options.now.getTime() + horizonHours * 60 * 60 * 1000)
  const refresh = await options.source(US_UNIVERSE_LAST_REFRESH_SQL, usUniverseLastRefreshArgs(options.now))
  const atEnd = usUniverseHealthCutoff({ fromLastRefresh: true, refresh, reference: expectedEnd })
  const counted = await options.source(usSourceUniverseActivitySql(), [atEnd.cutoff, atEnd.cutoff])
  const violating = Number(counted?.violatingActiveCount ?? 0)
  const lines = [
    `us weekly precheck: universe activity at the expected end ${expectedEnd.toISOString()} (this check + ${horizonHours} h): `
      + `cutoff ${atEnd.cutoff} from ${atEnd.reason}`,
    `us weekly precheck: us_source_universe_activity=${violating === 0 ? 'ok' : 'invalid'}(${atEnd.cutoff} ${violating}); `
      + `active ${Number(counted?.activeCount ?? 0)}, stale ${Number(counted?.staleActiveCount ?? 0)}, `
      + `non-investable ${Number(counted?.nonInvestableActiveCount ?? 0)}`,
  ]
  return { ok: violating === 0, lines }
}
