// lib/us-weekly-practice.ts
//
// report-15 10-5・13-2・13-3: the places of the practice of the last part of the US full-history weekly (practice root, copies),
// and the validate's rule for an expected date given from outside (US_ANALYTICS_EXPECTED_DATE_SOURCE).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  assertIsolatedRuntimeEnvironment, assertOwcDevelopmentVolume, OWC_DEVELOPMENT_ROOT, OWC_WORKTREE_ROOT, resolveThroughExistingAncestor,
} from '@/lib/runtime/isolation'
import { expectedLatestUsTradingDate, isUsMarketTradingDate } from '@/lib/server/us-data-freshness'
import { usFoundationPaths } from '@/lib/us-weekly-paths'

export const PRACTICE_ROOT_MARKER = '.stockboard-practice-root'
/** The two accepted US_ANALYTICS_EXPECTED_DATE_SOURCE values: the practice entry's, and the weekly's (report-15 5-1, 13-3 4). */
export const PRACTICE_ENTRY_SOURCE = 'practice-entry'
export const WEEKLY_FROZEN_SOURCE = 'weekly-frozen'
/** The US expected date the weekly froze: the JST week (its Sunday), the date and when. */
export type FrozenUsDate = { week: string; date: string; frozenAt: string }
const FROZEN_MAX_DAYS = 7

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

/** The launcher's own entries in a root (scripts/run-isolated-runtime.ts makes these folders and writes the owner mark). */
const LAUNCHER_ENTRIES = ['data', 'fixtures', 'artifacts', 'storage-incidents', 'home', 'tmp', 'cache', '.runtime-owner.json']

/** A symbolic link, or a file with another name (a hard link: the same data under a second name); null when absent. */
function linkKind(file: string): string | null {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  if (stat?.isSymbolicLink()) return 'a symbolic link'
  return stat?.isFile() && stat.nlink > 1 ? 'a hard link (the file has another name)' : null
}

/**
 * Codex 12/30 (#219): the root, checked before the isolated launcher makes its folders and owner mark in it (the package.json
 * line runs scripts/check-practice-root.ts first) and again inside. Reads names, the mark and stats only; opens no database.
 */
export function checkPracticeRoot(givenRoot: string, env: NodeJS.ProcessEnv = process.env, production = true): string {
  if (!givenRoot.trim()) throw new Error('no practice root given')
  const root = fs.realpathSync(givenRoot)
  // Codex 12/30 (#219, round 2): a test scope is believed only with the whole isolated test runtime, and only for a root inside
  // its temporary root (stockboard-test-*). A test scope that is not believed is refused, not taken as development: unset it
  // to practise (the development rules, the OWC development area, apply without it).
  let testRoot = false
  if (env.STOCKBOARD_RUNTIME_SCOPE === 'test') {
    const isolationRoot = assertIsolatedRuntimeEnvironment(env) === 'test' ? fs.realpathSync(env.STOCKBOARD_ISOLATION_ROOT ?? '') : ''
    if (!path.basename(isolationRoot).startsWith('stockboard-test-') || !inside(isolationRoot, root)) {
      throw new Error(`the practice root ${root} is outside the isolated test root: a test scope is not believed for it`)
    }
    testRoot = true
  }
  // The mark is read only as a small regular file of its own (no link, no other name, no pipe), never through a link.
  const markerFile = path.join(root, PRACTICE_ROOT_MARKER)
  const markerStat = fs.lstatSync(markerFile, { throwIfNoEntry: false })
  if (!markerStat) throw new Error(`${root} has no ${PRACTICE_ROOT_MARKER}: not a practice root`)
  if (!markerStat.isFile() || markerStat.nlink > 1 || markerStat.size > 4_096) {
    throw new Error(`${markerFile} is not a small regular file of its own: not read`)
  }
  // Opened without waiting (a pipe put in its place after the check does not block) and checked again on the open file: the
  // same file as checked, still small and of its own; read up to the limit only (Codex 12/30, #219 fix check).
  const markerHandle = fs.openSync(markerFile, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
  let markerText: string
  try {
    const opened = fs.fstatSync(markerHandle)
    if (!opened.isFile() || opened.nlink > 1 || opened.dev !== markerStat.dev || opened.ino !== markerStat.ino) {
      throw new Error(`${markerFile} changed while it was checked: not read`)
    }
    const buffer = Buffer.alloc(4_097)
    const length = fs.readSync(markerHandle, buffer, 0, buffer.length, 0)
    if (length > 4_096) throw new Error(`${markerFile} grew past 4 KiB while it was read: not used`)
    markerText = buffer.subarray(0, length).toString('utf8')
  } finally {
    fs.closeSync(markerHandle)
  }
  const marker = JSON.parse(markerText) as { root?: unknown }
  if (marker.root !== root) throw new Error(`${PRACTICE_ROOT_MARKER} names ${String(marker.root)}, not ${root} (a copied mark is refused)`)
  if (!testRoot) {
    assertOwcDevelopmentVolume()
    if (![OWC_DEVELOPMENT_ROOT, OWC_WORKTREE_ROOT].some((top) => inside(top, root))) throw new Error(`the practice root ${root} is not on the OWC development area`)
  }
  // Inside, the places are checked first, each with its own words, and the root after them.
  const rootHit = production ? productionHit(root, productionPlaces(env), env) : null
  if (rootHit) throw new Error(`the practice root ${root} meets a production place (${rootHit})`)
  for (const entry of LAUNCHER_ENTRIES) {
    const kind = linkKind(path.join(root, entry))
    if (kind) throw new Error(`the practice root's ${entry} is ${kind}: the launcher would write through it`)
  }
  return root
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
  const root = checkPracticeRoot(given.root, env, false)
  const isolationRoot = fs.realpathSync(env.STOCKBOARD_ISOLATION_ROOT ?? '')
  if (root !== isolationRoot && !inside(isolationRoot, root)) throw new Error(`the practice root ${root} is outside the isolated runtime root`)
  const production = productionPlaces(env)
  const files = { ...given, analogBuilding: usFoundationPaths({ ANALOG_US_DB_PATH: given.analog }).analogBuilding }
  const places = { root } as PracticePlaces
  for (const name of ['analytics', 'building', 'analog', 'analogBuilding', 'source', 'record'] as const) {
    if (fs.lstatSync(files[name], { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`${name} ${files[name]} is a link`)
    const real = resolveThroughExistingAncestor(files[name])
    if (!inside(root, real)) throw new Error(`${name} ${files[name]} is not under the practice root ${root}`)
    const hit = productionHit(real, production, env)
    if (hit) throw new Error(`${name} ${files[name]} is a production place (${hit}); nothing opened`)
    // Codex 12/30 (#219): a hard link to a production file that is not listed (the source, a .pre-* backup) is inside the
    // root by its path and is no listed inode: a copy is required. The database's companions too.
    for (const file of name === 'record' ? [real] : [real, `${real}-wal`, `${real}-shm`, `${real}-journal`]) {
      const kind = linkKind(file)
      if (kind) throw new Error(`${name} ${file} is ${kind}; a copy is needed, nothing opened`)
    }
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

/** The weekly's state file (scripts/run-weekly-optimization.ts), where it keeps the date it froze. */
export function weeklyStatePath(): string {
  return path.join(os.homedir(), 'Library', 'Application Support', 'StockBoard', 'weekly-optimization-state.json')
}

/** The JST week of `now`, as the date of its Sunday (the weekly's run key and its frozen date use it). */
export function currentJstWeek(now = new Date()): string {
  const formatted = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
  const date = new Date(`${formatted}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() - date.getUTCDay())
  return date.toISOString().slice(0, 10)
}

/**
 * Why a frozen date may not be used (null: it may): it must be a US trading date 0 to 7 days before `clock`, the latest US
 * trading date by the wall clock (expectedLatestUsTradingDate). The week is checked by freezeUsExpectedDate, not here.
 */
function frozenProblem(date: string, clock: string): string | null {
  if (!isUsMarketTradingDate(date)) return `${date} is not a US trading date`
  const days = (Date.parse(`${clock}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86_400_000
  return days >= 0 && days <= FROZEN_MAX_DAYS ? null : `${date} is ${days} days before the wall clock's ${clock} (0 to ${FROZEN_MAX_DAYS})`
}

/**
 * report-15 5-1 and Codex 5: the date the weekly's US validates compare with. Frozen at the week's first start; a start again
 * in the same JST week keeps it whatever its run key, while it is within 7 days of the latest US trading date by the wall clock.
 * Otherwise that date.
 */
export function freezeUsExpectedDate(previous: FrozenUsDate | undefined, now = new Date()): FrozenUsDate & { line: string } {
  const clock = expectedLatestUsTradingDate(now)
  const week = currentJstWeek(now)
  const problem = !previous ? 'none frozen' : previous.week !== week ? `frozen in the week of ${previous.week}` : frozenProblem(previous.date, clock)
  if (previous && !problem) {
    return { ...previous, line: `US expected date ${previous.date} frozen at ${previous.frozenAt} (this week's first start); wall clock ${clock}` }
  }
  return { week, date: clock, frozenAt: now.toISOString(), line: `US expected date ${clock} frozen now from the wall clock (${problem})` }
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
  if (!date || (source !== PRACTICE_ENTRY_SOURCE && source !== WEEKLY_FROZEN_SOURCE)) {
    throw new Error(`US_ANALYTICS_EXPECTED_DATE=${date || '(none)'} needs US_ANALYTICS_EXPECTED_DATE_SOURCE=${PRACTICE_ENTRY_SOURCE} or `
      + `${WEEKLY_FROZEN_SOURCE} (given: ${source || 'none'}); not falling back to the wall clock`)
  }
  assertUsTradingDate(date)
  if (source === WEEKLY_FROZEN_SOURCE) {
    // 13-3 4: only the date the weekly wrote in its state at the week's first start, within 7 days of the latest US trading date
    // by the wall clock.
    let frozen: FrozenUsDate | undefined
    try { frozen = (JSON.parse(fs.readFileSync(weeklyStatePath(), 'utf8')) as { usExpectedDate?: FrozenUsDate }).usExpectedDate } catch { frozen = undefined }
    const problem = frozen?.date !== date ? `the weekly's state holds ${frozen?.date ?? 'no frozen date'}` : frozenProblem(date, clock)
    if (problem) throw new Error(`${WEEKLY_FROZEN_SOURCE} ${date} refused (${problem}); not falling back to the wall clock`)
    return { date, line: `expected date ${date} frozen by the weekly at ${frozen!.frozenAt}; wall clock ${clock}` }
  }
  const scope = env.STOCKBOARD_RUNTIME_SCOPE ? assertIsolatedRuntimeEnvironment(env) : null
  if (scope !== 'development' && scope !== 'test') throw new Error(`${PRACTICE_ENTRY_SOURCE} is accepted inside the isolated runtime only`)
  const hit = productionHit(resolveThroughExistingAncestor(dbPath), productionPlaces(env), env)
  if (hit) throw new Error(`${PRACTICE_ENTRY_SOURCE} on a production place (${hit}): refused before opening ${dbPath}`)
  return { date, line: `expected date ${date} from the practice entry (--expected-date); wall clock ${clock}` }
}
