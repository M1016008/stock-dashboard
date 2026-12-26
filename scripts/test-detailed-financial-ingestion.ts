// Ingestion of EDINET detailed financial facts: which annual reports are read, the parser version,
// one transaction per document, and resuming a stopped run. Runs on the isolated test database.
import assert from 'node:assert/strict'

import { client } from '@/lib/db/client'
import { XbrlFactReader } from '@/lib/edinet-xbrl-facts'
import {
  DETAILED_FINANCIAL_PARSER_VERSION,
  parseEdinetDetailedFinancialFacts,
  selectAnnualReports,
  type AnnualReportIndexRow,
  type DetailedFinancialFact,
} from '@/lib/detailed-financial-foundation'
import {
  detailedFinancialDocumentAlreadyProcessed,
  saveBackfillCheckpoint,
  storeDetailedFinancialDocument,
} from '@/lib/server/detailed-financial-foundation-store'

// --- 1. Which annual reports are read --------------------------------------------------------------

type Row = AnnualReportIndexRow & { ticker: string; docTypeCode: '120' | '130' }
const row = (ticker: string, docID: string, docTypeCode: '120' | '130', periodEnd: string | null, submitDateTime: string, parentDocID: string | null = null): Row => (
  { ticker, docID, docTypeCode, periodEnd, submitDateTime, parentDocID }
)
const index: Row[] = [
  row('1111', 'A2020', '120', '2020-03-31', '2020-06-26 15:00'),
  row('1111', 'A2021', '120', '2021-03-31', '2021-06-25 15:00'),
  row('1111', 'A2022', '120', '2022-03-31', '2022-06-24 15:00'),
  row('1111', 'A2023', '120', '2023-03-31', '2023-06-23 15:00'),
  row('1111', 'A2024', '120', '2024-03-31', '2024-06-21 15:00'),
  row('1111', 'A2025', '120', '2025-03-31', '2025-06-20 15:00'),
  row('1111', 'A2026', '120', '2026-03-31', '2026-06-19 15:00'),
  row('1111', 'A2025-C', '130', '2025-03-31', '2025-09-01 10:00', 'A2025'),
  row('1111', 'A2024-C', '130', null, '2026-02-02 10:00', 'A2024'),
  row('1111', 'A2020-C', '130', '2020-03-31', '2026-01-05 10:00', 'A2020'),
  row('2222', 'B2025', '120', '2025-12-31', '2026-03-27 15:00'),
  row('2222', 'B2025-C', '130', null, '2026-04-10 10:00', 'B2025'),
  row('2222', 'B2024', '120', '2024-12-31', '2025-03-28 15:00'),
  row('9999', 'NOTICKER', '120', '2026-03-31', '2026-06-19 15:00'),
]
const tickerOf = (document: Row) => (document.ticker === '9999' ? null : document.ticker)

// The selection the backfill used before this change, copied verbatim, to show the default is unchanged.
function previousLatestAnnualDocuments(documents: Row[]): Row[] {
  const grouped = new Map<string, Row[]>()
  for (const document of documents) {
    const ticker = tickerOf(document)
    if (!ticker) continue
    const group = grouped.get(ticker) ?? []
    group.push(document)
    grouped.set(ticker, group)
  }
  const selected: Row[] = []
  for (const group of grouped.values()) {
    const latestPeriod = group.map((document) => document.periodEnd ?? '').sort().at(-1) ?? ''
    selected.push(...group
      .filter((document) => (document.periodEnd ?? '') === latestPeriod)
      .sort((left, right) => (left.submitDateTime ?? '').localeCompare(right.submitDateTime ?? '')))
  }
  return selected.sort((left, right) => (
    (tickerOf(left) ?? '').localeCompare(tickerOf(right) ?? '')
    || (left.submitDateTime ?? '').localeCompare(right.submitDateTime ?? '')
  ))
}

const ids = (rows: Row[]) => rows.map((document) => document.docID)
assert.deepEqual(ids(selectAnnualReports(index, tickerOf)), ['A2026', 'B2025'], 'default must keep only the latest period')
assert.deepEqual(selectAnnualReports(index, tickerOf), previousLatestAnnualDocuments(index), 'default selection changed')
const shuffled = [...index].reverse()
assert.deepEqual(selectAnnualReports(shuffled, tickerOf), previousLatestAnnualDocuments(shuffled), 'default selection changed (other order)')

const five = selectAnnualReports(index, tickerOf, 5)
assert.deepEqual(ids(five), [
  'A2022', 'A2023', 'A2024', 'A2025', 'A2025-C', 'A2024-C', 'A2026',
  'B2024', 'B2025', 'B2025-C',
], 'five periods with their corrections, by ticker and filing time')
assert.equal(five.find((document) => document.docID === 'A2024-C')?.periodEnd, '2024-03-31', 'a correction without a period takes its original\'s')
assert.equal(five.find((document) => document.docID === 'B2025-C')?.periodEnd, '2025-12-31')
assert.ok(!ids(five).includes('A2020-C'), 'a correction of a period outside the five must stay out')
assert.equal(index.find((document) => document.docID === 'A2024-C')?.periodEnd, null, 'the input rows must not be changed')
assert.deepEqual(ids(selectAnnualReports(index, tickerOf, 1)), ['A2026', 'B2025', 'B2025-C'], 'one period keeps its corrections')

// --- 2. Storing a document --------------------------------------------------------------------------

const xbrl = `<?xml version="1.0" encoding="UTF-8"?>
<xbrli:xbrl xmlns:xbrli="http://www.xbrl.org/2003/instance" xmlns:iso4217="http://www.xbrl.org/2003/iso4217" xmlns:dei="urn:dei" xmlns:ifrs="urn:ifrs">
  <xbrli:context id="CurrentYearInstant"><xbrli:entity><xbrli:identifier scheme="x">E00001</xbrli:identifier></xbrli:entity><xbrli:period><xbrli:instant>2026-03-31</xbrli:instant></xbrli:period></xbrli:context>
  <xbrli:context id="CurrentYearDuration"><xbrli:entity><xbrli:identifier scheme="x">E00001</xbrli:identifier></xbrli:entity><xbrli:period><xbrli:startDate>2025-04-01</xbrli:startDate><xbrli:endDate>2026-03-31</xbrli:endDate></xbrli:period></xbrli:context>
  <xbrli:unit id="JPY"><xbrli:measure>iso4217:JPY</xbrli:measure></xbrli:unit>
  <dei:AccountingStandardsDEI contextRef="CurrentYearInstant">IFRS</dei:AccountingStandardsDEI>
  <ifrs:CashAndCashEquivalentsIFRS contextRef="CurrentYearInstant" unitRef="JPY" decimals="-6">100000000</ifrs:CashAndCashEquivalentsIFRS>
  <ifrs:GoodwillIFRS contextRef="CurrentYearInstant" unitRef="JPY" decimals="-6">5000000</ifrs:GoodwillIFRS>
  <ifrs:DepreciationAndAmortizationOpeCFIFRS contextRef="CurrentYearDuration" unitRef="JPY" decimals="-6">12000000</ifrs:DepreciationAndAmortizationOpeCFIFRS>
</xbrli:xbrl>`
const reader = new XbrlFactReader(xbrl)
const parse = (documentId: string, documentType = '120') => parseEdinetDetailedFinancialFacts(reader, {
  ticker: '1111', documentId, publishedAt: '2026-06-19T15:00:00', periodEnd: '2026-03-31', documentType,
})
const store = (documentId: string, facts: DetailedFinancialFact[], marker: string) => storeDetailedFinancialDocument({
  documentId,
  facts,
  documentType: '120',
  metadata: { marker },
  checkpoint: { status: facts.length > 0 ? 'completed' : 'no_data', sourceRows: 9, persistedRows: facts.length, details: { marker } },
})
async function rows(documentId: string) {
  return (await client.execute({
    sql: `SELECT metric, value FROM detailed_financial_facts WHERE document_id = ? ORDER BY metric`,
    args: [documentId],
  })).rows.map((value) => ({ metric: String(value.metric), value: Number(value.value) }))
}
async function checkpointOf(documentId: string) {
  const found = (await client.execute({
    sql: `SELECT status, details_json FROM financial_foundation_backfill_checkpoints WHERE checkpoint_type = 'detailed_financial' AND checkpoint_key = ?`,
    args: [documentId],
  })).rows[0]
  return found ? { status: String(found.status), details: JSON.parse(String(found.details_json)) as Record<string, unknown> } : null
}
// A fact the table refuses (period_end is NOT NULL): the batch fails on its last insert.
const broken = (facts: DetailedFinancialFact[]) => [...facts.slice(0, -1), { ...facts.at(-1)!, periodEnd: null as unknown as string }]
// More rows than the 100 statements the store used to write per batch.
const bulk = (facts: DetailedFinancialFact[], count: number) => Array.from({ length: count }, (_, position) => ({
  ...facts[position % facts.length], factId: `${facts[0].documentId}:bulk:${position}`, contextRef: `Bulk${position}`,
}))

async function main() {
  const factsA = parse('DOC-A')
  assert.ok(factsA.length >= 3)
  await store('DOC-A', factsA, 'first')
  const storedA = await rows('DOC-A')
  assert.equal(storedA.length, factsA.length)
  const checkpointA = await checkpointOf('DOC-A')
  assert.equal(checkpointA?.status, 'completed')
  assert.equal(checkpointA?.details.parserVersion, DETAILED_FINANCIAL_PARSER_VERSION, 'the parser version must be recorded')
  assert.equal(checkpointA?.details.marker, 'first')
  const disclosure = (await client.execute({ sql: `SELECT metadata_json FROM financial_disclosures WHERE event_id = 'edinet:DOC-A'`, args: [] })).rows[0]
  assert.equal(JSON.parse(String(disclosure?.metadata_json)).parserVersion, DETAILED_FINANCIAL_PARSER_VERSION)

  // A write that fails part-way leaves the earlier document and its checkpoint as they were.
  const changed = factsA.map((fact) => ({ ...fact, value: fact.value + 1 }))
  await assert.rejects(store('DOC-A', broken(changed), 'second'))
  assert.deepEqual(await rows('DOC-A'), storedA, 'a failed write must not delete or change the stored facts')
  assert.equal((await checkpointOf('DOC-A'))?.details.marker, 'first', 'a failed write must not move the checkpoint')

  // The same with more rows than one old batch: still all or nothing.
  await assert.rejects(store('DOC-A', broken(bulk(changed, 150)), 'bulk'))
  assert.deepEqual(await rows('DOC-A'), storedA, 'a failed long write must not leave part of the document')
  assert.equal((await checkpointOf('DOC-A'))?.details.marker, 'first')
  await assert.rejects(store('DOC-B', broken(bulk(parse('DOC-B'), 150)), 'bulk'))
  assert.deepEqual(await rows('DOC-B'), [], 'a failed long write of a new document must leave no rows')
  assert.equal(await checkpointOf('DOC-B'), null)
  assert.equal(await detailedFinancialDocumentAlreadyProcessed('DOC-B'), false)

  // Storing again replaces the document's facts; nothing is duplicated.
  await store('DOC-A', changed, 'second')
  assert.deepEqual((await rows('DOC-A')).map((fact) => fact.value), storedA.map((fact) => fact.value + 1))
  assert.equal((await checkpointOf('DOC-A'))?.details.marker, 'second')

  // Facts of another document are refused before anything is written.
  await assert.rejects(store('DOC-X', factsA, 'wrong'), /another document/)
  assert.equal(await checkpointOf('DOC-X'), null)

  // A document that now yields no facts keeps the stored rows; only its checkpoint says no_data.
  await store('DOC-A', [], 'empty')
  assert.equal((await rows('DOC-A')).length, factsA.length)
  assert.equal((await checkpointOf('DOC-A'))?.status, 'no_data')
  await store('DOC-A', changed, 'second')

  // A correction is stored apart from its original.
  const factsC = parse('DOC-A-C', '130')
  await store('DOC-A-C', factsC, 'correction')
  const statuses = (await client.execute({
    sql: `SELECT document_id, correction_status, COUNT(*) AS count FROM detailed_financial_facts WHERE ticker = '1111' GROUP BY document_id, correction_status ORDER BY document_id`,
    args: [],
  })).rows.map((value) => `${value.document_id}:${value.correction_status}:${value.count}`)
  assert.deepEqual(statuses, [`DOC-A:original:${factsA.length}`, `DOC-A-C:corrected:${factsC.length}`])

  // --- 3. Parser version: only documents read by another version are parsed again -----------------
  await store('DOC-OLD', parse('DOC-OLD'), 'old')
  await saveBackfillCheckpoint({ type: 'detailed_financial', key: 'DOC-OLD', status: 'completed', sourceRows: 9, persistedRows: 3, details: { ticker: '1111' } })
  await store('DOC-OTHER', parse('DOC-OTHER'), 'other')
  await saveBackfillCheckpoint({ type: 'detailed_financial', key: 'DOC-OTHER', status: 'completed', sourceRows: 9, persistedRows: 3, details: { parserVersion: 'edinet-detailed-financial-v1' } })
  for (const documentId of ['DOC-A', 'DOC-OLD', 'DOC-OTHER']) {
    assert.equal(await detailedFinancialDocumentAlreadyProcessed(documentId), true, `${documentId}: without the option, stored documents are reused as before`)
  }
  assert.equal(await detailedFinancialDocumentAlreadyProcessed('DOC-A', { reprocessOldVersions: true }), true, 'the current version is kept')
  assert.equal(await detailedFinancialDocumentAlreadyProcessed('DOC-OLD', { reprocessOldVersions: true }), false, 'no recorded version counts as old')
  assert.equal(await detailedFinancialDocumentAlreadyProcessed('DOC-OTHER', { reprocessOldVersions: true }), false, 'another version is parsed again')
  // Facts stored before checkpoints existed, with no checkpoint at all.
  await client.execute({ sql: `DELETE FROM financial_foundation_backfill_checkpoints WHERE checkpoint_key = 'DOC-OLD'`, args: [] })
  assert.equal(await detailedFinancialDocumentAlreadyProcessed('DOC-OLD'), true)
  assert.equal(await detailedFinancialDocumentAlreadyProcessed('DOC-OLD', { reprocessOldVersions: true }), false)

  // --- 4. A run that stops part-way resumes where it stopped --------------------------------------
  const run = ['RUN-1', 'RUN-2', 'RUN-3']
  await store('RUN-1', parse('RUN-1'), 'run')
  await assert.rejects(store('RUN-2', broken(parse('RUN-2')), 'run'))
  // (the run stops here; RUN-3 was never reached)
  assert.deepEqual(await rows('RUN-2'), [], 'the stopped document must leave no rows')
  assert.equal(await checkpointOf('RUN-2'), null, 'the stopped document must leave no checkpoint')
  const pending = []
  for (const documentId of run) if (!await detailedFinancialDocumentAlreadyProcessed(documentId)) pending.push(documentId)
  assert.deepEqual(pending, ['RUN-2', 'RUN-3'], 'the next run must pick up the stopped and the unreached documents only')
  for (const documentId of pending) await store(documentId, parse(documentId), 'run')
  for (const documentId of run) {
    assert.equal(await detailedFinancialDocumentAlreadyProcessed(documentId), true)
    assert.equal((await rows(documentId)).length, factsA.length)
  }

  console.log(JSON.stringify({
    ok: true,
    parserVersion: DETAILED_FINANCIAL_PARSER_VERSION,
    selection: { default: ids(selectAnnualReports(index, tickerOf)), fivePeriods: ids(five) },
    factsPerDocument: factsA.length,
  }, null, 2))
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error))
  process.exitCode = 1
})
