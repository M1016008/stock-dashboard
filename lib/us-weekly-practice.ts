// lib/us-weekly-practice.ts
//
// report-15 10-5・13-2・13-3: the places of the practice of the last part of the US full-history weekly (practice root, copies),
// and the validate's rule for an expected date given from outside (US_ANALYTICS_EXPECTED_DATE_SOURCE).
import fs from 'node:fs'
import path from 'node:path'

import {
  assertIsolatedRuntimeEnvironment, assertOwcDevelopmentVolume, OWC_DEVELOPMENT_ROOT, OWC_WORKTREE_ROOT, resolveThroughExistingAncestor,
} from '@/lib/runtime/isolation'
import { expectedLatestUsTradingDate, isUsMarketTradingDate } from '@/lib/server/us-data-freshness'
import { usFoundationPaths } from '@/lib/us-weekly-paths'

export const PRACTICE_ROOT_MARKER = '.stockboard-practice-root'
/** The only accepted US_ANALYTICS_EXPECTED_DATE_SOURCE for now; weekly-frozen comes with its checks (report-15 part 6, 13-3 4). */
export const PRACTICE_ENTRY_SOURCE = 'practice-entry'

export type PracticePlaces = {
  root: string; analytics: string; building: string; analog: string; analogBuilding: string; source: string; record: string
}

function inside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child)
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

export function assertUsTradingDate(date: string): void {
  const day = new Date(`${date}T00:00:00Z`)
  if (!isUsMarketTradingDate(date) || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== date) {
    throw new Error(`${date || '(empty)'} is not a US trading date (YYYY-MM-DD)`)
  }
}

/**
 * Production places, compared by real path and device:inode and never opened: the foundation's places with no settings, and
 * their folder (the backups .pre-* are beside the databases). In the test scope a test may add places
 * (STOCKBOARD_PRACTICE_TEST_PRODUCTION_PLACES, a JSON list): they can only add refusals.
 */
export function productionPlaces(env: NodeJS.ProcessEnv = process.env): string[] {
  const foundation = usFoundationPaths({})
  const places = [path.dirname(foundation.analytics), ...Object.values(foundation)]
  const extra = env.STOCKBOARD_RUNTIME_SCOPE === 'test' ? env.STOCKBOARD_PRACTICE_TEST_PRODUCTION_PLACES : undefined
  return extra ? [...places, ...JSON.parse(extra) as string[]] : places
}

/** Which production place `real` is, is inside, or (for a folder) holds; null for none. The test scope does not stat /Volumes. */
function productionHit(real: string, places: string[], env: NodeJS.ProcessEnv): string | null {
  if (/(^|\/)stockboard-release-/.test(real)) return 'a release folder'
  const realStat = fs.statSync(real, { throwIfNoEntry: false })
  for (const place of places) {
    const touch = env.STOCKBOARD_RUNTIME_SCOPE !== 'test' || !place.startsWith('/Volumes/')
    const realPlace = touch ? resolveThroughExistingAncestor(place) : path.resolve(place)
    const placeStat = touch ? fs.statSync(realPlace, { throwIfNoEntry: false }) : undefined
    if (real === realPlace || inside(realPlace, real) || inside(real, realPlace)
      || (realStat && placeStat && realStat.dev === placeStat.dev && realStat.ino === placeStat.ino)) return place
  }
  return null
}

/**
 * report-15 10-5 and F9: the 7 places (the 5 given files, the analog index's building copy beside it, and the root) are under the
 * marked practice root, inside the isolated runtime, and none is a production place. Checked before any database is opened.
 */
export function checkPracticePlaces(
  given: Omit<PracticePlaces, 'analogBuilding'>, env: NodeJS.ProcessEnv = process.env,
): PracticePlaces {
  const scope = assertIsolatedRuntimeEnvironment(env)
  if (scope !== 'development' && scope !== 'test') throw new Error(`the practice runs in the isolated development runtime (not ${scope})`)
  const root = fs.realpathSync(given.root)
  const markerFile = path.join(root, PRACTICE_ROOT_MARKER)
  if (!fs.existsSync(markerFile)) throw new Error(`${root} has no ${PRACTICE_ROOT_MARKER}: not a practice root`)
  const marker = JSON.parse(fs.readFileSync(markerFile, 'utf8')) as { root?: unknown }
  if (marker.root !== root) throw new Error(`${PRACTICE_ROOT_MARKER} names ${String(marker.root)}, not ${root} (a copied mark is refused)`)
  const isolationRoot = fs.realpathSync(env.STOCKBOARD_ISOLATION_ROOT ?? '')
  if (root !== isolationRoot && !inside(isolationRoot, root)) throw new Error(`the practice root ${root} is outside the isolated runtime root`)
  if (scope !== 'test') {
    assertOwcDevelopmentVolume()
    if (![OWC_DEVELOPMENT_ROOT, OWC_WORKTREE_ROOT].some((top) => inside(top, root))) throw new Error(`the practice root ${root} is not on the OWC development area`)
  }
  const production = productionPlaces(env)
  const files = { ...given, analogBuilding: usFoundationPaths({ ANALOG_US_DB_PATH: given.analog }).analogBuilding }
  const places = { root } as PracticePlaces
  for (const name of ['analytics', 'building', 'analog', 'analogBuilding', 'source', 'record'] as const) {
    if (fs.lstatSync(files[name], { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`${name} ${files[name]} is a link`)
    const real = resolveThroughExistingAncestor(files[name])
    if (!inside(root, real)) throw new Error(`${name} ${files[name]} is not under the practice root ${root}`)
    const hit = productionHit(real, production, env)
    if (hit) throw new Error(`${name} ${files[name]} is a production place (${hit}); nothing opened`)
    if (name !== 'analogBuilding' && name !== 'record' && !fs.statSync(real, { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`${name} ${files[name]} is not a file`)
    }
    const stat = fs.statSync(real, { throwIfNoEntry: false })
    const same = Object.entries(places).find(([, other]) => other === real
      || (stat && fs.statSync(other, { throwIfNoEntry: false })?.ino === stat.ino && fs.statSync(other).dev === stat.dev))
    if (same) throw new Error(`${name} ${files[name]} is the same file as ${same[0]}`)
    places[name] = real
  }
  const rootHit = productionHit(root, production, env)
  if (rootHit) throw new Error(`the practice root ${root} meets a production place (${rootHit})`)
  if (fs.existsSync(places.record)) throw new Error(`--record ${places.record} exists; a record is never overwritten`)
  return places
}

/**
 * report-15 13-2・13-3: the validate's expected date. A given date needs its source (practice-entry), is a US trading date, and
 * is used only inside the isolated runtime on a database that is no production place. A missing source stops the validate: it
 * never falls back to the wall clock quietly. Without both, the wall clock decides (the daily and the weekly, as before).
 */
export function usExpectedDate(dbPath: string, env: NodeJS.ProcessEnv = process.env, now = new Date()): { date: string; line: string } {
  const clock = expectedLatestUsTradingDate(now)
  const date = env.US_ANALYTICS_EXPECTED_DATE?.trim() ?? ''
  const source = env.US_ANALYTICS_EXPECTED_DATE_SOURCE?.trim() ?? ''
  if (!date && !source) return { date: clock, line: `expected date ${clock} from the wall clock` }
  if (!date || source !== PRACTICE_ENTRY_SOURCE) {
    throw new Error(`US_ANALYTICS_EXPECTED_DATE=${date || '(none)'} needs US_ANALYTICS_EXPECTED_DATE_SOURCE=${PRACTICE_ENTRY_SOURCE} `
      + `(given: ${source || 'none'}); not falling back to the wall clock`)
  }
  assertUsTradingDate(date)
  const scope = env.STOCKBOARD_RUNTIME_SCOPE ? assertIsolatedRuntimeEnvironment(env) : null
  if (scope !== 'development' && scope !== 'test') throw new Error(`${PRACTICE_ENTRY_SOURCE} is accepted inside the isolated runtime only`)
  const hit = productionHit(resolveThroughExistingAncestor(dbPath), productionPlaces(env), env)
  if (hit) throw new Error(`${PRACTICE_ENTRY_SOURCE} on a production place (${hit}): refused before opening ${dbPath}`)
  return { date, line: `expected date ${date} from the practice entry (--expected-date); wall clock ${clock}` }
}
