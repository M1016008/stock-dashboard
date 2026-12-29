import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { checkDailyUpdateRange, dailyUpdateRanges, dailyUpdateRequest, dailyUpdateStart, planLargeHolderIndexDay, runDailyUpdateRanges,
  type DailyIngestionEvent, type StoredLargeHolderDocument } from '@/lib/large-holders/daily-update-plan'
import type { EdinetDocumentIndexRow } from '@/lib/server/edinet-api'

const parserVersion = '16a6-1'
const filing = (docID: string): EdinetDocumentIndexRow => ({ docID, docTypeCode: '350',
  xbrlFlag: '1', withdrawalStatus: '0', disclosureStatus: '0',
  submitDateTime: '2026-09-22 16:00:00' })
const stored = new Map<string, StoredLargeHolderDocument>([
  ['READY', { parserVersion, status: 'ready', submittedAt: filing('READY').submitDateTime!, withdrawnAt: null }],
  ['REVIEW', { parserVersion, status: 'review', submittedAt: filing('REVIEW').submitDateTime!, withdrawnAt: null }],
  ['OLD', { parserVersion: 'old', status: 'ready', submittedAt: filing('OLD').submitDateTime!, withdrawnAt: null }],
  ['FAILED', { parserVersion, status: 'failed', submittedAt: filing('FAILED').submitDateTime!, withdrawnAt: null }],
  ['QUARANTINED', { parserVersion, status: 'quarantined_source_inconsistency',
    submittedAt: filing('QUARANTINED').submitDateTime!, withdrawnAt: null }],
])
const unchanged = planLargeHolderIndexDay([filing('READY'), filing('REVIEW')], stored, parserVersion)
assert.equal(unchanged.changedDay, false)
assert.deepEqual(unchanged.changed, [])
const update = planLargeHolderIndexDay([filing('NEW'), filing('OLD'), filing('FAILED'), filing('QUARANTINED'),
  { docID: 'WITHDRAW', withdrawalStatus: '1', parentDocID: 'READY',
    submitDateTime: '2026-09-22 17:00:00' }], stored, parserVersion)
assert.deepEqual(update.missing, ['NEW'])
assert.deepEqual(update.changed, ['OLD', 'FAILED', 'QUARANTINED'])
assert.deepEqual(update.withdrawals, ['READY'])
assert.equal(update.largeHolderDocuments, 4)
assert.equal(update.changedDay, true)
const sameWithdrawal = new Map(stored)
sameWithdrawal.set('READY', { ...sameWithdrawal.get('READY')!, withdrawnAt: '2026-09-22 17:00:00' })
assert.deepEqual(planLargeHolderIndexDay([{ docID: 'WITHDRAW', withdrawalStatus: '1',
  parentDocID: 'READY', submitDateTime: '2026-09-22 17:00:00' }], sameWithdrawal, parserVersion).withdrawals, [])
// Codex 12/30 (#197): a filing read on an earlier day of the same reading (not stored yet) and withdrawn on a later day: the
// later day is changed too, so its ingestion (after the earlier day's) records the withdrawal. Before the fix it was not.
const withdrawnLater = { docID: 'WITHDRAW2', withdrawalStatus: '1', parentDocID: 'NEW', submitDateTime: '2026-09-24 10:00:00' }
const earlierDay = planLargeHolderIndexDay([filing('NEW')], stored, parserVersion)
assert.deepEqual(earlierDay.missing, ['NEW'])
const laterDay = planLargeHolderIndexDay([withdrawnLater], stored, parserVersion, new Set(earlierDay.missing))
assert.deepEqual([laterDay.withdrawals, laterDay.changedDay], [['NEW'], true])
assert.deepEqual(planLargeHolderIndexDay([withdrawnLater], stored, parserVersion).changedDay, false, 'without the earlier day it is no change')
// The reading of the operations script passes the documents of the earlier days on (scripts/run-large-holder-operations.ts).
const operations = fs.readFileSync(path.join(process.cwd(), 'scripts/run-large-holder-operations.ts'), 'utf8')
assert.match(operations, /planLargeHolderIndexDay\(documents, stored, LARGE_HOLDER_PARSER_VERSION, pending\)\n\s+for \(const id of \[\.\.\.plan\.missing, \.\.\.plan\.changed\]\) pending\.add\(id\)/)

// --- Catching up after a long stop -----------------------------------------------------------------------
// The record as it stands (site-check-20261225/README.md 13, read 12/27 by the operations conversation, values
// only): the last ingestion PASS ends 2026-09-18 (written 2026-09-26 01:20); from 2026-11-10 23:33 to 2026-11-27
// 23:34 update-daily failed 55 times with daily_range_exceeds_14_days. The event shape is the one
// scripts/run-large-holder-operations.ts writes.
const pass = (at: string, from: string, to: string): DailyIngestionEvent & { at: string } =>
  ({ at, stage: 'ingestion', status: 'PASS', detail: { from, to, processed: 1, indexRequests: 1 } })
const failedDaily = (at: string): DailyIngestionEvent & { at: string } =>
  ({ at, stage: 'update-daily', status: 'FAILED', detail: { reason: 'daily_range_exceeds_14_days' } })
const record: Array<DailyIngestionEvent & { at: string }> = [pass('2026-09-26T01:20:00Z', '2026-09-12', '2026-09-18'),
  ...Array.from({ length: 55 }, (_, index) => failedDaily(`2026-11-${String(10 + Math.floor(index / 4)).padStart(2, '0')}T14:33:00Z`))]
const noFiling = () => { throw new Error('the record has an ingestion end; the filings table must not be read') }
const tail = (events: DailyIngestionEvent[]) => events.slice(-100)
const days = (from: string, to: string) => {
  const list: string[] = []
  for (let day = from; day <= to; day = new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) list.push(day)
  return list
}
const span = (range: { from: string; to: string }) => days(range.from, range.to).length

async function catchUp() {
  // The start is the day before the last recorded end; about 100 days to 2026-12-27.
  const today = '2026-12-27'
  const from = dailyUpdateStart(tail(record), noFiling, today)
  assert.equal(from, '2026-09-17')
  // Codex 12/30 (#197): the start is read from the whole record. With more than 100 lines after the last recorded ingestion
  // (a part that failed half-way, then failed runs), the last 100 lines have none, and the latest stored filing (in the failed
  // part) would skip the part's earlier days: the catch-up refuses to start from it, and the script reads the whole record.
  const long = [...record, ...Array.from({ length: 120 }, (_, index) => failedDaily(`2026-12-${String(1 + Math.floor(index / 5)).padStart(2, '0')}T14:33:00Z`))]
  assert.equal(dailyUpdateStart(long, noFiling, today, { requireRecord: true }), '2026-09-17')
  assert.throws(() => dailyUpdateStart(tail(long), () => '2026-10-20 15:00:00', today, { requireRecord: true }), /catch_up_requires_recorded_ingestion/)
  assert.equal(dailyUpdateStart(tail(long), () => '2026-10-20 15:00:00', today), '2026-10-19', 'the scheduled job keeps its start')
  assert.match(operations, /async function defaultDailyFrom\(to: string, catchUp: boolean\)[^}]*await allEvents\(\)[^}]*requireRecord: catchUp/)
  assert.doesNotMatch(operations.slice(operations.indexOf('async function allEvents'), operations.indexOf('async function defaultDailyFrom')), /slice\(-100\)/)
  assert.equal(days(from, today).length, 102)
  // The scheduled job (no catch-up) keeps the 14-day limit: after a long stop it fails as before, and nothing
  // is read until an operator runs the catch-up. Only the catch-up takes the longer range found from the record.
  const scheduled = { givenFrom: false, catchUp: false }
  const catchUpRun = { givenFrom: false, catchUp: true }
  assert.throws(() => checkDailyUpdateRange(from, today, today, scheduled), /daily_range_exceeds_14_days/)
  checkDailyUpdateRange(from, today, today, catchUpRun)
  checkDailyUpdateRange('2026-12-14', today, today, scheduled)
  // A range the operator gives is held to 14 days, with or without the catch-up.
  for (const catchUp of [false, true]) {
    assert.throws(() => checkDailyUpdateRange(from, today, today, { givenFrom: true, catchUp }), /daily_range_exceeds_14_days/)
    checkDailyUpdateRange('2026-12-14', today, today, { givenFrom: true, catchUp })
    assert.throws(() => checkDailyUpdateRange('2026-12-13', today, today, { givenFrom: true, catchUp }), /daily_range_exceeds_14_days/)
  }
  assert.throws(() => checkDailyUpdateRange('2026-12-28', today, today, catchUpRun), /daily_range_exceeds_14_days/)
  assert.throws(() => checkDailyUpdateRange(from, '2026-12-28', today, catchUpRun), /daily_range_exceeds_14_days/)

  // The arguments, split as scripts/run-large-holder-operations.ts splits them (at the first '=').
  const request = (argv: string[]) => dailyUpdateRequest(new Map(argv.map((item) => {
    const [key, ...rest] = item.split('=')
    return [key, rest.join('=')] as [string, string]
  })))
  assert.deepEqual(request([]), { from: null, catchUp: false })
  assert.deepEqual(request(['--catch-up']), { from: null, catchUp: true })
  assert.deepEqual(request(['--dry-run', '--catch-up']), { from: null, catchUp: true })
  assert.deepEqual(request(['--from=2026-12-14']), { from: '2026-12-14', catchUp: false })
  assert.throws(() => request(['--catch-up', '--from=2026-12-14']), /catch_up_uses_recorded_start/)
  assert.throws(() => request(['--catch-up', '--from', '2026-12-14']), /catch_up_uses_recorded_start/)
  assert.throws(() => request(['--from', '2026-12-14']), /invalid_from/)
  assert.throws(() => request(['--from=']), /invalid_from/)
  for (const value of ['false', '0', '1']) assert.throws(() => request([`--catch-up=${value}`]), /invalid_catch_up/)
  // The scheduled job runs update-daily with no other argument: it never asks for the catch-up.
  const scheduledJob = fs.readFileSync(path.join(process.cwd(), 'scripts/run-large-holder-daily-current.ts'), 'utf8')
  assert.ok(!scheduledJob.includes('--catch-up') && scheduledJob.includes("['--import', 'tsx', script, command]"), 'the scheduled job passes no catch-up')

  // Parts of at most 14 days, oldest first, each day once.
  const ranges = dailyUpdateRanges(from, today)
  assert.equal(ranges.length, 8)
  assert.ok(ranges.every((range) => span(range) >= 1 && span(range) <= 14))
  assert.deepEqual(ranges.flatMap((range) => days(range.from, range.to)), days(from, today))
  assert.deepEqual(ranges.map((range) => range.from), [...ranges.map((range) => range.from)].sort())
  assert.deepEqual(dailyUpdateRanges('2026-12-14', today), [{ from: '2026-12-14', to: today }])

  // The steps of a run as scripts/run-large-holder-operations.ts wires them (runDailyUpdateRanges), with the EDINET
  // lists, the ingestion children, the lock and the snapshot faked. Weekdays have new filings; weekends none.
  const events = [...record]
  const calls: string[] = []
  const steps = (failAt?: string) => ({
    discover: async (range: { from: string; to: string }) => {
      calls.push(`discover ${range.from}:${range.to}`)
      const filed = days(range.from, range.to).filter((day) => ![0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay()))
      return { range, requests: span(range), missing: filed.map((day) => `S100${day}`), changed: [], withdrawals: [] }
    },
    ingest: async (source: { range: { from: string }; missing: string[] }) => {
      calls.push(`ingest ${source.range.from}`)
      if (source.range.from === failAt) throw new Error(`large_holder_ingestion_incomplete:${source.range.from}`)
      return { processed: source.missing.length }
    },
    event: async (stage: string, status: string, detail: Record<string, string | number | boolean | null>) => {
      calls.push(`${stage} ${status} ${detail.from}:${detail.to}`)
      events.push({ at: 'run', stage, status, detail })
    },
    heartbeat: async () => { calls.push('heartbeat') },
    refresh: async () => { calls.push('snapshot'); return 'snapshot' },
  })

  // Run 1 stops at the fourth part: the parts after it are not read, no snapshot is made, the three before it
  // are recorded, and the fourth has only its STARTED.
  await assert.rejects(runDailyUpdateRanges(ranges, steps(ranges[3].from)), /large_holder_ingestion_incomplete/)
  const part = (range: { from: string; to: string }, end: string) => [`discover ${range.from}:${range.to}`, 'heartbeat',
    `ingestion STARTED ${range.from}:${range.to}`, `ingest ${range.from}`, ...(end ? [end, 'heartbeat'] : [])]
  assert.deepEqual(calls, [...ranges.slice(0, 3).flatMap((range) => part(range, `ingestion PASS ${range.from}:${range.to}`)),
    ...part(ranges[3], '')])
  events.push(failedDaily('run'))

  // Run 2 (the next day) starts the day before the end of the third part, reads to the new day, and makes the
  // snapshot once, after its last part.
  const nextDay = '2026-12-28'
  const resumed = dailyUpdateStart(tail(events), noFiling, nextDay)
  assert.equal(resumed, new Date(Date.parse(`${ranges[2].to}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10))
  checkDailyUpdateRange(resumed, nextDay, nextDay, catchUpRun)
  assert.throws(() => checkDailyUpdateRange(resumed, nextDay, nextDay, scheduled), /daily_range_exceeds_14_days/)
  calls.length = 0
  const second = dailyUpdateRanges(resumed, nextDay)
  const run2 = await runDailyUpdateRanges(second, steps())
  assert.equal(run2.snapshot, 'snapshot')
  assert.equal(run2.sources.length, second.length)
  assert.deepEqual(calls.filter((call) => call === 'snapshot'), ['snapshot'])
  assert.equal(calls.at(-1), 'snapshot')
  assert.equal(calls.at(-2), 'heartbeat')
  assert.ok(second.every((range) => span(range) <= 14))
  // Every day from the first start to the new day was read in a part that was recorded; none was skipped.
  const recorded = new Set(events.filter((item) => item.stage === 'ingestion' && item.status === 'PASS')
    .flatMap((item) => days(String(item.detail!.from), String(item.detail!.to))))
  assert.deepEqual(days(from, nextDay).filter((day) => !recorded.has(day)), [])
  // The days of the failed part were read again in run 2.
  assert.ok(days(ranges[3].from, ranges[3].to).every((day) => second.some((range) => range.from <= day && day <= range.to)))

  // Run 3 on the same day starts the day before the new day: one part, a weekend with nothing new is SKIPPED
  // (and still recorded, so the next run starts after it), then the snapshot.
  const third = dailyUpdateRanges(dailyUpdateStart(tail(events), noFiling, nextDay), nextDay)
  assert.deepEqual(third, [{ from: '2026-12-27', to: nextDay }])
  calls.length = 0
  const weekend = [{ from: '2026-12-26', to: '2026-12-27' }]
  await runDailyUpdateRanges(weekend, steps())
  assert.deepEqual(calls, ['discover 2026-12-26:2026-12-27', 'heartbeat', 'ingestion STARTED 2026-12-26:2026-12-27',
    'ingestion SKIPPED 2026-12-26:2026-12-27', 'heartbeat', 'snapshot'])
  assert.equal(dailyUpdateStart(tail(events), noFiling, nextDay), '2026-12-26')

  // When the last ingestion is more than 100 lines back, the start comes from the latest stored filing.
  const crowded = [...record, ...Array.from({ length: 100 }, () => failedDaily('later'))]
  assert.equal(dailyUpdateStart(tail(crowded), () => '2026-09-18T15:00:00', today), '2026-09-17')
  assert.throws(() => dailyUpdateStart(tail(crowded), () => null, today), /daily_bootstrap_requires_bounded_backfill/)
  return { from, today, days: days(from, today).length, parts: ranges.length, resumedFrom: resumed, secondParts: second.length }
}

catchUp().then((summary) => {
  console.log('large-holder daily index plan: PASS', JSON.stringify(summary))
}).catch((error) => {
  console.error(error)
  process.exitCode = 1
})
