import { isLargeHolderDocument } from './filing'
import type { EdinetDocumentIndexRow } from '@/lib/server/edinet-api'
import { SOURCE_QUARANTINE_STATUS } from './source-quarantine'

export type StoredLargeHolderDocument = {
  parserVersion: string
  status: string
  submittedAt: string | null
  withdrawnAt: string | null
}

export function planLargeHolderIndexDay(rows: EdinetDocumentIndexRow[],
  stored: Map<string, StoredLargeHolderDocument>, parserVersion: string) {
  const documents = rows.filter(isLargeHolderDocument)
  const missing: string[] = [], changed: string[] = [], withdrawals: string[] = []
  for (const row of rows) {
    const target = row.withdrawalStatus === '1' ? row.parentDocID
      : row.withdrawalStatus === '2' ? row.docID : null
    const timestamp = row.withdrawalStatus === '1' ? row.submitDateTime : row.opeDateTime
    if (target && timestamp && stored.has(target)
      && stored.get(target)!.withdrawnAt !== timestamp) withdrawals.push(target)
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
export function dailyUpdateStart(events: DailyIngestionEvent[], latestSubmittedAt: () => string | null | undefined,
  to: string): string {
  const latest = events.filter((item) => item.stage === 'ingestion'
    && ['PASS', 'SKIPPED'].includes(item.status) && typeof item.detail?.to === 'string').at(-1)
  const anchor = typeof latest?.detail?.to === 'string' ? latest.detail.to : latestSubmittedAt()?.slice(0, 10)
  if (!anchor || !/^\d{4}-\d{2}-\d{2}$/.test(anchor)) throw new Error('daily_bootstrap_requires_bounded_backfill')
  return shiftDate(anchor > to ? to : anchor, -1)
}

// A range given by the operator is held to 14 days. A range found from the record (after a long stop) may be
// longer: it is read in parts of at most 14 days (dailyUpdateRanges).
export function checkDailyUpdateRange(from: string, to: string, today: string, givenFrom: boolean): void {
  if (from > to || to > today || (givenFrom && daysBetween(from, to) > DAILY_RANGE_MAX_DAYS - 1)) {
    throw new Error('daily_range_exceeds_14_days')
  }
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

// Reads the parts in order. Each part records its ingestion before the next starts; the first part that fails
// stops the run (no later part is tried), and the next run starts again after the last recorded part.
export async function readDailyRanges<T>(ranges: Array<{ from: string; to: string }>,
  read: (range: { from: string; to: string }) => Promise<T>): Promise<T[]> {
  const results: T[] = []
  for (const range of ranges) results.push(await read(range))
  return results
}
