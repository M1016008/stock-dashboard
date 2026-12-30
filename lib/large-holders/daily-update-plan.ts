import { isLargeHolderDocument } from './filing'
import type { EdinetDocumentIndexRow } from '@/lib/server/edinet-api'
import { SOURCE_QUARANTINE_STATUS } from './source-quarantine'

export type StoredLargeHolderDocument = {
  parserVersion: string
  status: string
  submittedAt: string | null
  withdrawnAt: string | null
}

// pending: the documents an earlier day of the same reading will ingest (Codex 12/30, #197). A withdrawal of one of them
// changes its day too: the day's ingestion runs after theirs and records the withdrawal on the stored filing.
export function planLargeHolderIndexDay(rows: EdinetDocumentIndexRow[],
  stored: Map<string, StoredLargeHolderDocument>, parserVersion: string, pending: ReadonlySet<string> = new Set()) {
  const documents = rows.filter(isLargeHolderDocument)
  const missing: string[] = [], changed: string[] = [], withdrawals: string[] = []
  for (const row of rows) {
    const target = row.withdrawalStatus === '1' ? row.parentDocID
      : row.withdrawalStatus === '2' ? row.docID : null
    const timestamp = row.withdrawalStatus === '1' ? row.submitDateTime : row.opeDateTime
    if (target && timestamp && (stored.has(target) ? stored.get(target)!.withdrawnAt !== timestamp : pending.has(target))) {
      withdrawals.push(target)
    }
  }
  for (const row of documents) {
    const previous = stored.get(row.docID)
    if (!previous) missing.push(row.docID)
    else if (previous.status === 'failed' || previous.status === SOURCE_QUARANTINE_STATUS
      || previous.status === 'review_required_source_inconsistency'
      || previous.parserVersion !== parserVersion
      || previous.submittedAt !== row.submitDateTime) changed.push(row.docID)
  }
  return { missing, changed, withdrawals, largeHolderDocuments: documents.length,
    changedDay: Boolean(missing.length || changed.length || withdrawals.length) }
}

// One daily update reads the EDINET document lists of at most 14 days at once (the limit is unchanged).
export const DAILY_RANGE_MAX_DAYS = 14
const DAY_MS = 86_400_000

function shiftDate(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`)
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

const daysBetween = (from: string, to: string) => (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS

export type DailyIngestionEvent = { stage: string; status: string; detail?: Record<string, unknown> }

// Where an update starts when no start is given: the day before the end of the last recorded ingestion (read
// again, as filings may have come in after it was read), else the day before the latest stored filing.
// A catch-up (requireRecord) starts only from a recorded ingestion: the latest stored filing may be in a part that failed
// half-way, and starting from it would skip that part's earlier days (Codex 12/30, #197). The events are the whole record.
export function dailyUpdateStart(events: DailyIngestionEvent[], latestSubmittedAt: () => string | null | undefined,
  to: string, options: { requireRecord?: boolean } = {}): string {
  const latest = events.filter((item) => item.stage === 'ingestion'
    && ['PASS', 'SKIPPED'].includes(item.status) && typeof item.detail?.to === 'string').at(-1)
  if (!latest && options.requireRecord) throw new Error('catch_up_requires_recorded_ingestion')
  const anchor = typeof latest?.detail?.to === 'string' ? latest.detail.to : latestSubmittedAt()?.slice(0, 10)
  if (!anchor || !/^\d{4}-\d{2}-\d{2}$/.test(anchor)) throw new Error('daily_bootstrap_requires_bounded_backfill')
  return shiftDate(anchor > to ? to : anchor, -1)
}

// One update reads at most 14 days. Only an explicit catch-up (`update-daily --catch-up`, run by an operator)
// may take a longer range, and only the one found from the record; it is read in parts of at most 14 days
// (dailyUpdateRanges). The scheduled job never asks for it, so it keeps the 14-day limit.
export function checkDailyUpdateRange(from: string, to: string, today: string,
  options: { givenFrom: boolean; catchUp: boolean }): void {
  const parts = options.catchUp && !options.givenFrom
  if (from > to || to > today || (!parts && daysBetween(from, to) > DAILY_RANGE_MAX_DAYS - 1)) {
    throw new Error('daily_range_exceeds_14_days')
  }
}

// What update-daily was asked for, from its arguments (split at the first '=', as the script splits them). The
// catch-up always starts from the record: it is refused with --from, and a --from without a value (`--from=`, or
// `--from 2026-12-14`) is refused rather than read as "not given".
export function dailyUpdateRequest(argv: readonly string[]): { from: string | null; catchUp: boolean } {
  // Only the bare flag asks for it; any value (`--catch-up=false`, or `--catch-up=` from an empty variable) is
  // refused rather than read either way.
  if (argv.some((item) => item.startsWith('--catch-up='))) throw new Error('invalid_catch_up')
  const args = new Map(argv.map((item) => {
    const [key, ...rest] = item.split('=')
    return [key, rest.join('=')] as const
  }))
  const catchUp = args.has('--catch-up')
  if (!args.has('--from')) return { from: null, catchUp }
  if (catchUp) throw new Error('catch_up_uses_recorded_start')
  const from = args.get('--from') ?? ''
  if (!from) throw new Error('invalid_from')
  return { from, catchUp }
}

// The days from..to in parts of at most 14 days, oldest first.
export function dailyUpdateRanges(from: string, to: string): Array<{ from: string; to: string }> {
  const ranges: Array<{ from: string; to: string }> = []
  for (let start = from; start <= to; start = shiftDate(start, DAILY_RANGE_MAX_DAYS)) {
    const end = shiftDate(start, DAILY_RANGE_MAX_DAYS - 1)
    ranges.push({ from: start, to: end < to ? end : to })
  }
  return ranges
}

// Reads the parts in order. The first part that fails stops the run (no later part is tried).
export async function readDailyRanges<T>(ranges: Array<{ from: string; to: string }>,
  read: (range: { from: string; to: string }) => Promise<T>): Promise<T[]> {
  const results: T[] = []
  for (const range of ranges) results.push(await read(range))
  return results
}

export type DailyRangeSource = { requests: number; missing: string[]; changed: string[]; withdrawals: string[] }

// One update-daily run: each part's lists are read, then its changed days are ingested, and the part is recorded
// (ingestion STARTED, then PASS or SKIPPED) before the next part starts, so a run that stops resumes after the
// last recorded part. The lock is extended after the lists are read and after each part. The snapshot is made
// once, after every part has been read; a failed part stops the run before it.
export async function runDailyUpdateRanges<S extends DailyRangeSource, R>(ranges: Array<{ from: string; to: string }>,
  steps: {
    discover: (range: { from: string; to: string }) => Promise<S>
    ingest: (source: S) => Promise<{ processed: number }>
    event: (stage: 'ingestion', status: 'STARTED' | 'PASS' | 'SKIPPED',
      detail: Record<string, string | number | boolean | null>) => Promise<void>
    heartbeat: () => Promise<void>
    refresh: () => Promise<R>
  }): Promise<{ sources: S[]; snapshot: R }> {
  const sources = await readDailyRanges(ranges, async (range) => {
    const found = await steps.discover(range)
    await steps.heartbeat()
    await steps.event('ingestion', 'STARTED', { from: range.from, to: range.to, indexRequests: found.requests,
      newDocuments: found.missing.length, changedDocuments: found.changed.length,
      withdrawals: found.withdrawals.length })
    if (found.missing.length || found.changed.length || found.withdrawals.length) {
      const ingest = await steps.ingest(found)
      await steps.event('ingestion', 'PASS', { from: range.from, to: range.to, processed: ingest.processed,
        indexRequests: found.requests })
    } else await steps.event('ingestion', 'SKIPPED', { from: range.from, to: range.to,
      reason: 'no_new_source', indexRequests: found.requests })
    await steps.heartbeat()
    return found
  })
  return { sources, snapshot: await steps.refresh() }
}
