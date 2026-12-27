// Money-flow items from EDINET (PR-A): which annual reports are read, the parser version, one transaction
// per document, resuming a stopped run, the new items on real filings of eight companies, and the backfill run
// (list order, period records, date lists used again, stop time). Runs on the isolated test database.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'

import { client } from '@/lib/db/client'
import { XbrlFactReader } from '@/lib/edinet-xbrl-facts'
import {
  analyzeDetailedConceptGaps,
  DETAILED_FINANCIAL_PARSER_VERSION,
  MONEY_FLOW_METRICS,
  parseEdinetDetailedFinancialFacts,
  selectAnnualReports,
  type AnnualReportIndexRow,
  type DetailedFinancialFact,
} from '@/lib/detailed-financial-foundation'
import {
  DETAILED_FACTS_OF_DOCUMENT,
  detailedFinancialDocumentAlreadyProcessed,
  saveBackfillCheckpoint,
  storeDetailedFinancialDocument,
} from '@/lib/server/detailed-financial-foundation-store'
import { pickEdinetPublicFiles, type EdinetDocumentIndexRow } from '@/lib/server/edinet-api'
import {
  buildNumericXbrlArchive,
  hasLinkbaseArchives,
  isArchivedFact,
  readLinkbaseArchive,
  readNumericXbrlArchive,
  removeStaleArchiveTemporaries,
  STALE_TEMPORARY_MS,
  writeLinkbaseArchive,
  writeNumericXbrlArchive,
} from '@/lib/server/edinet-xbrl-archive'
import {
  classifyScope,
  listOnlyExitCode,
  runDetailedFinancialBackfill,
  type BackfillDependencies,
  type UniverseTicker,
} from './backfill-detailed-financial-foundation'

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
  // A correction whose original was filed before the scanned dates.
  row('2222', 'B-ORPHAN-C', '130', null, '2026-05-01 10:00', 'B2019'),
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
const unresolved: string[] = []
selectAnnualReports(index, tickerOf, 5, (document) => unresolved.push(document.docID))
assert.deepEqual(unresolved, ['B-ORPHAN-C'], 'a correction whose period cannot be found is reported, not dropped silently')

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
  // So are facts whose disclosure_id is not the document id: the lookups by both ids would miss their rows.
  await assert.rejects(store('DOC-A', factsA.map((fact) => ({ ...fact, disclosureId: 'DISC-A' })), 'other disclosure'), /disclosure_id equal/)
  assert.equal(await checkpointOf('DOC-X'), null)
  assert.equal((await checkpointOf('DOC-A'))?.details.marker, 'second', 'nothing was written')

  // A document that now yields no facts keeps the stored rows. Its checkpoint says how many were kept and
  // carries no parser version, so the rows are not taken for this version's reading of the document.
  await store('DOC-A', [], 'empty')
  assert.equal((await rows('DOC-A')).length, factsA.length)
  const emptyCheckpoint = await checkpointOf('DOC-A')
  assert.equal(emptyCheckpoint?.status, 'no_data')
  assert.equal(emptyCheckpoint?.details.keptEarlierRows, factsA.length)
  assert.equal(emptyCheckpoint?.details.parserVersion, undefined)
  assert.equal(await detailedFinancialDocumentAlreadyProcessed('DOC-A'), true, 'without the option, as before')
  assert.equal(await detailedFinancialDocumentAlreadyProcessed('DOC-A', { reprocessOldVersions: true }), false,
    'rows kept from an earlier parse must still count as old')
  // A new document with no facts is simply read: nothing kept, this version recorded.
  await store('DOC-EMPTY', [], 'empty')
  assert.equal((await checkpointOf('DOC-EMPTY'))?.details.parserVersion, DETAILED_FINANCIAL_PARSER_VERSION)
  assert.equal(await detailedFinancialDocumentAlreadyProcessed('DOC-EMPTY', { reprocessOldVersions: true }), true)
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

  const real = await checkRealFilings()
  const backfill = await checkBackfillRuns()
  const archive = await checkArchive()
  const scope = checkScope()
  const added = checkAddedLines()

  // The three lookups of one document's rows search the disclosure index; none reads the whole table.
  // Checked after the last write: libsql leaves an EXPLAIN statement open, and a later commit would be refused.
  const plans: Record<string, string> = {}
  for (const [name, sql] of Object.entries(DETAILED_FACTS_OF_DOCUMENT)) {
    const plan = await client.execute({ sql: `EXPLAIN QUERY PLAN ${sql}`, args: ['DOC-A', 'DOC-A'] })
    const detail = plan.rows.map((step) => String(step.detail)).join(' | ')
    assert.match(detail, /SEARCH detailed_financial_facts USING (COVERING )?INDEX detailed_financial_facts_disclosure_idx \(disclosure_id=\?\)/, `${name}: ${detail}`)
    assert.doesNotMatch(detail, /SCAN detailed_financial_facts/, `${name}: ${detail}`)
    plans[name] = detail
  }
  // Every stored row has its disclosure_id equal to its document_id, which the lookups rely on.
  const differing = await client.execute(`SELECT COUNT(*) AS count FROM detailed_financial_facts WHERE disclosure_id IS NOT document_id`)
  assert.equal(Number(differing.rows[0].count), 0)


  console.log(JSON.stringify({
    ok: true,
    parserVersion: DETAILED_FINANCIAL_PARSER_VERSION,
    plans,
    archive,
    scope,
    added,
    selection: { default: ids(selectAnnualReports(index, tickerOf)), fivePeriods: ids(five) },
    factsPerDocument: factsA.length,
    realFilings: real,
    backfill,
  }, null, 2))
}

// --- 5. Real annual reports of eight companies ------------------------------------------------------
// Trimmed copies of EDINET filings (fixtures/edinet-money-flow/README.md). Japanese GAAP: Nissan (a loss),
// Keyence (no borrowings), Shin-Etsu (large treasury stock), Japan Display (liabilities above assets);
// IFRS: Sumitomo Chemical, HOYA (a correction), Hitachi; Kawasaki Heavy Industries in both (Japanese GAAP to
// March 2022, IFRS from March 2023).

const FLOW_METRICS = new Set<string>(MONEY_FLOW_METRICS)
assert.equal(FLOW_METRICS.size, 76)
const INVENTORY_PARTS_V6_NAMES = ['merchandise', 'finished_goods', 'raw_materials', 'supplies', 'costs_on_uncompleted_construction_contracts',
  'raw_materials_and_supplies_construction', 'real_estate_for_sale', 'real_estate_for_sale_in_process', 'real_estate_for_sale_construction',
  'other_inventories']
const NEGATIVE = ['treasury_stock', 'dividends_paid', 'purchase_of_treasury_stock', 'repayments_of_long_term_borrowings', 'redemption_of_bonds',
  'repayments_of_short_term_borrowings', 'purchase_of_noncurrent_assets']
const POSITIVE = ['non_operating_expenses', 'extraordinary_loss', 'finance_costs', 'other_expenses',
  'merchandise_and_finished_goods', 'work_in_process', 'raw_materials_and_supplies', 'proceeds_from_short_term_borrowings',
  'notes_receivable_trade', 'accounts_receivable_trade', 'contract_assets', 'electronically_recorded_monetary_claims',
  'notes_payable_trade', 'accounts_payable_trade', 'accounts_payable_for_construction_contracts', 'electronically_recorded_obligations',
  ...INVENTORY_PARTS_V6_NAMES, 'operating_revenue_other_than_sales']
// The inventory lines of version 6 (owner decision 2026-12-28): the other lines on the 149 kept balance sheets.
const INVENTORY_PARTS_V6 = INVENTORY_PARTS_V6_NAMES
// The inventory parts are Japanese GAAP lines: an IFRS company files them only in its standalone statements.
const INVENTORY_PARTS = ['merchandise_and_finished_goods', 'work_in_process', 'raw_materials_and_supplies', ...INVENTORY_PARTS_V6]
// Trade receivable and payable lines under Japanese GAAP names (contract assets has an IFRS name too).
const TRADE_PARTS_JGAAP = ['notes_receivable_trade', 'accounts_receivable_trade', 'electronically_recorded_monetary_claims',
  'notes_payable_trade', 'accounts_payable_trade', 'accounts_payable_for_construction_contracts', 'electronically_recorded_obligations']
// Statement items of version 5 that one standard does not have.
const IFRS_ONLY_V5 = ['other_income', 'other_expenses', 'equity_method_profit_loss', 'profit_from_discontinued_operations',
  'net_change_in_cash_before_fx', 'equity_attributable_to_owners']
const JGAAP_ONLY_V5 = ['filed_ordinary_income', 'other_changes_in_cash', 'subscription_rights_to_shares']
// The items version 5 added: the money-flow items read before it must read as they did.
const V5_METRICS = new Set<string>(['filed_revenue', 'filed_operating_income', 'filed_ordinary_income', 'filed_profit_attributable_to_owners',
  'filed_profit_attributable_to_non_controlling_interests', 'other_income', 'other_expenses', 'equity_method_profit_loss',
  'profit_from_discontinued_operations', 'operating_cash_flow', 'investing_cash_flow', 'financing_cash_flow', 'fx_effect_on_cash',
  'net_change_in_cash', 'net_change_in_cash_before_fx', 'other_changes_in_cash', 'cash_flow_statement_cash',
  'equity_attributable_to_owners', 'accumulated_other_comprehensive_income', 'subscription_rights_to_shares'])
assert.equal(V5_METRICS.size, 20)
// The items version 6 added (owner decision 2026-12-28): the money-flow items read before it must read as they did.
const V6_METRICS = new Set<string>([...INVENTORY_PARTS_V6, 'operating_revenue_other_than_sales'])
assert.equal(V6_METRICS.size, 11)
const JGAAP_ONLY = ['cash_and_deposits', 'investments_and_other_assets', 'deferred_assets', 'shareholders_equity',
  'non_operating_income', 'non_operating_expenses', 'extraordinary_income', 'extraordinary_loss']

interface RealFiling {
  docID: string
  ticker: string
  standard: string
  periodEnd: string
  documentType: '120' | '130'
  // Count and digest of the existing items as main (aad6b3a) reads the same fixture: they must not change.
  existing: [number, string]
  // Count and digest of the money-flow items read before version 5, as c22b544 reads its own copy of the fixture.
  earlierFlow: [number, string]
  // Count and digest of the money-flow items read before version 6, as c836635 (version 5) reads this fixture.
  beforeV6: [number, string]
  // Items this filing does not carry (or files empty): they must be missing, never 0.
  absent: string[]
  values: Record<string, number>
  // Cash-flow lines under the company's own element, which are not read, by period end (as filed).
  cashLinesNotRead?: Record<string, number>
  // The element a current consolidated value must come from, where a note files the same value under another.
  sources?: Record<string, string>
}
const REAL: RealFiling[] = [
  {
    docID: 'S100YH2B', ticker: '7201', standard: 'JGAAP', periodEnd: '2026-03-31', documentType: '120',
    existing: [71, '855d914a2baba3bf'], earlierFlow: [115, '03360650c2561beb'], beforeV6: [149, 'fa2ad28fc53cbba9'],
    absent: [...INVENTORY_PARTS_V6_NAMES, 'operating_revenue_other_than_sales', 'dividends_paid', 'finance_income', 'finance_costs', 'proceeds_from_short_term_borrowings', 'repayments_of_short_term_borrowings',
      ...TRADE_PARTS_JGAAP, 'contract_assets', ...IFRS_ONLY_V5, 'other_changes_in_cash', 'subscription_rights_to_shares'],
    values: { profit_loss: -526_666_000_000, deferred_assets: 9_944_000_000, cash_and_deposits: 1_575_442_000_000, purchase_of_treasury_stock: -1_000_000,
      merchandise_and_finished_goods: 976_935_000_000, work_in_process: 75_449_000_000, raw_materials_and_supplies: 576_860_000_000,
      purchase_of_noncurrent_assets: -494_907_000_000,
      filed_revenue: 12_007_888_000_000, filed_operating_income: 58_005_000_000, filed_ordinary_income: 1_081_000_000,
      filed_profit_attributable_to_owners: -533_095_000_000, filed_profit_attributable_to_non_controlling_interests: 6_429_000_000,
      operating_cash_flow: 794_674_000_000, fx_effect_on_cash: 135_012_000_000, net_change_in_cash: 67_288_000_000,
      cash_flow_statement_cash: 2_264_801_000_000, accumulated_other_comprehensive_income: 567_873_000_000 },
  },
  {
    docID: 'S100YAHE', ticker: '6861', standard: 'JGAAP', periodEnd: '2026-03-20', documentType: '120',
    existing: [55, '28fed07ec102f016'], earlierFlow: [92, 'cb3a5189defcca5e'], beforeV6: [123, 'bd8f68ed8715735e'],
    absent: [...INVENTORY_PARTS_V6_NAMES.filter((metric) => metric !== 'raw_materials'), 'operating_revenue_other_than_sales', 'extraordinary_income', 'extraordinary_loss', 'short_term_borrowings_net_change', 'proceeds_from_long_term_borrowings',
      'repayments_of_long_term_borrowings', 'proceeds_from_bonds', 'redemption_of_bonds', 'purchase_of_treasury_stock', 'deferred_assets',
      'raw_materials_and_supplies', 'purchase_of_noncurrent_assets', 'contract_assets', 'electronically_recorded_monetary_claims',
      'notes_payable_trade', 'accounts_payable_trade', 'accounts_payable_for_construction_contracts', 'electronically_recorded_obligations',
      // No non-controlling interests line on its statements.
      'filed_profit_attributable_to_non_controlling_interests', ...IFRS_ONLY_V5, 'other_changes_in_cash', 'subscription_rights_to_shares'],
    // The balance sheet has one line (受取手形及び売掛金, 379,590); a note gives its breakdown under the part names
    // in the same context. The parts are kept as filed: they are the whole's breakdown, not lines to add to it.
    values: { total_assets: 3_670_655_000_000, cash_and_deposits: 596_976_000_000, dividends_paid: -109_136_000_000,
      merchandise_and_finished_goods: 43_992_000_000, work_in_process: 10_671_000_000,
      // The balance sheet has one line, 棚卸資産 (85,273); a note breaks it down (商品及び製品 43,992, 仕掛品 10,671,
      // 原材料 30,609). The parts are read as filed; PR-B uses only the balance sheet's lines.
      raw_materials: 30_609_000_000,
      accounts_receivable: 379_590_000_000, notes_receivable_trade: 68_535_000_000, accounts_receivable_trade: 311_054_000_000,
      filed_revenue: 1_169_289_000_000, filed_operating_income: 595_759_000_000, filed_ordinary_income: 635_756_000_000,
      filed_profit_attributable_to_owners: 445_185_000_000, net_change_in_cash: -445_000_000, cash_flow_statement_cash: 451_269_000_000 },
  },
  {
    docID: 'S100YE9I', ticker: '4063', standard: 'JGAAP', periodEnd: '2026-03-31', documentType: '120',
    existing: [75, '2075816fd01903dd'], earlierFlow: [108, '03ac903a9637fb8f'], beforeV6: [145, '8a15c3ba5e5695a6'],
    absent: [...INVENTORY_PARTS_V6_NAMES, 'operating_revenue_other_than_sales', 'finance_income', 'finance_costs', 'proceeds_from_bonds', 'redemption_of_bonds', ...IFRS_ONLY_V5, 'other_changes_in_cash'],
    values: { treasury_stock: -612_696_000_000, purchase_of_treasury_stock: -500_006_000_000, cash_and_deposits: 1_660_060_000_000,
      filed_revenue: 2_573_969_000_000, filed_operating_income: 635_204_000_000, investing_cash_flow: -544_806_000_000,
      financing_cash_flow: -504_835_000_000, subscription_rights_to_shares: 7_596_000_000 },
  },
  {
    docID: 'S100YAUO', ticker: '4005', standard: 'IFRS', periodEnd: '2026-03-31', documentType: '120',
    existing: [71, 'cd905b6e51841af6'], earlierFlow: [93, '69b9b447d3f4b596'], beforeV6: [132, '036917942520a8b5'],
    // その他の営業収益・費用 are the statement lines; the note that breaks them down files the same values as その他の収益・費用.
    sources: { other_income: 'OtherOperatingIncomeIFRS', other_expenses: 'OtherOperatingExpensesIFRS' },
    absent: [...JGAAP_ONLY, ...INVENTORY_PARTS, ...TRADE_PARTS_JGAAP, 'contract_assets', 'proceeds_from_bonds', 'redemption_of_bonds', 'purchase_of_treasury_stock',
      ...JGAAP_ONLY_V5, 'profit_from_discontinued_operations', 'net_change_in_cash_before_fx'],
    // Cash moved to (-18,266) and back from (+22,224) assets held for sale, filed under the company's own element.
    cashLinesNotRead: { '2025-03-31': -18_266_000_000, '2026-03-31': 22_224_000_000 },
    // Other operating income and expenses and the equity-method line sit between SG&A and operating profit.
    values: { finance_costs: 63_776_000_000, dividends_paid: -19_680_000_000, capital_surplus: 1_966_000_000,
      filed_revenue: 2_328_515_000_000, filed_operating_income: 151_744_000_000, other_income: 127_776_000_000, other_expenses: 35_524_000_000,
      equity_method_profit_loss: -43_271_000_000, filed_profit_attributable_to_non_controlling_interests: 54_455_000_000,
      equity_attributable_to_owners: 1_008_644_000_000 },
  },
  {
    docID: 'S100YD7J', ticker: '7741', standard: 'IFRS', periodEnd: '2026-03-31', documentType: '130',
    // No operating profit line, and the net change in cash is shown before the exchange-rate effect.
    existing: [61, '832f1238ce40ebb9'], earlierFlow: [95, 'b65c83c7a99cbcdd'], beforeV6: [132, '4d429565f9c9e34b'], absent: [...JGAAP_ONLY, ...INVENTORY_PARTS, ...TRADE_PARTS_JGAAP, 'contract_assets',
      ...JGAAP_ONLY_V5, 'filed_operating_income', 'net_change_in_cash', 'profit_from_discontinued_operations'],
    values: { purchase_of_treasury_stock: -171_970_000_000, treasury_stock: -78_759_000_000, total_assets: 1_300_897_000_000,
      filed_revenue: 947_749_000_000, net_change_in_cash_before_fx: 9_601_000_000, fx_effect_on_cash: 30_524_000_000,
      filed_profit_attributable_to_non_controlling_interests: -1_633_000_000 },
  },
  {
    docID: 'S100YGBO', ticker: '6501', standard: 'IFRS', periodEnd: '2026-03-31', documentType: '120',
    // No operating profit line (its own EBIT line is not read).
    existing: [69, '1530008d66098b41'], earlierFlow: [82, '9138c2238d3e5f54'], beforeV6: [117, '80f0213a73dd0ee8'], absent: [...JGAAP_ONLY, ...INVENTORY_PARTS, ...TRADE_PARTS_JGAAP, 'contract_assets', 'capital_surplus', 'change_in_trade_receivables',
      ...JGAAP_ONLY_V5, 'filed_operating_income', 'net_change_in_cash_before_fx'],
    values: { profit_loss: 851_431_000_000, total_assets: 15_041_246_000_000,
      filed_revenue: 10_586_781_000_000, filed_profit_attributable_to_owners: 802_368_000_000, operating_cash_flow: 1_668_061_000_000,
      cash_flow_statement_cash: 1_323_480_000_000, equity_attributable_to_owners: 6_568_369_000_000 },
  },
  {
    // Equity below zero: the negative totals are stored as filed.
    docID: 'S100YH91', ticker: '6740', standard: 'JGAAP', periodEnd: '2026-03-31', documentType: '120',
    existing: [59, 'a5ceab8f85df16c0'], earlierFlow: [102, 'af037951dddffa1b'], beforeV6: [136, '6a0c74001818837d'],
    absent: [...INVENTORY_PARTS_V6_NAMES, 'operating_revenue_other_than_sales', 'deferred_assets', 'finance_income', 'finance_costs', 'proceeds_from_long_term_borrowings', 'repayments_of_long_term_borrowings',
      'proceeds_from_bonds', 'redemption_of_bonds', 'dividends_paid', 'purchase_of_treasury_stock',
      'filed_profit_attributable_to_non_controlling_interests', ...IFRS_ONLY_V5, 'other_changes_in_cash'],
    values: { filed_revenue: 132_328_000_000, filed_operating_income: -18_692_000_000, filed_ordinary_income: -30_462_000_000,
      operating_cash_flow: -23_286_000_000, subscription_rights_to_shares: 105_000_000, total_equity: -7_412_000_000, shareholders_equity: -23_169_000_000, retained_earnings: -164_475_000_000, total_assets: 124_248_000_000,
      merchandise_and_finished_goods: 7_233_000_000, work_in_process: 8_903_000_000, raw_materials_and_supplies: 11_330_000_000,
      purchase_of_noncurrent_assets: -1_194_000_000, accounts_receivable_trade: 17_902_000_000, accounts_payable_trade: 20_236_000_000,
      accounts_receivable: 17_902_000_000, accounts_payable: 20_236_000_000 },
  },
  {
    docID: 'S100O7VN', ticker: '7012', standard: 'JGAAP', periodEnd: '2022-03-31', documentType: '120',
    existing: [75, 'f9a82ccf2a710c52'], earlierFlow: [117, '57e70b6e712ac4ad'], beforeV6: [150, '220f3e07e4a8615a'],
    // Its receivables change is filed under the company's own element: missing here, not taken from another line.
    absent: [...INVENTORY_PARTS_V6_NAMES, 'operating_revenue_other_than_sales', 'deferred_assets', 'finance_income', 'finance_costs', 'change_in_trade_receivables', 'purchase_of_treasury_stock',
      ...IFRS_ONLY_V5, 'other_changes_in_cash', 'subscription_rights_to_shares'],
    values: { filed_revenue: 1_500_879_000_000, filed_operating_income: 45_805_000_000, filed_profit_attributable_to_owners: 21_801_000_000,
      cash_flow_statement_cash: 108_511_000_000, total_assets: 2_022_748_000_000, cash_and_deposits: 114_469_000_000, proceeds_from_bonds: 10_000_000_000, redemption_of_bonds: -30_000_000_000,
      merchandise_and_finished_goods: 78_616_000_000, work_in_process: 419_954_000_000, raw_materials_and_supplies: 160_113_000_000,
      // Payables: two balance-sheet lines (支払手形及び買掛金, 電子記録債務). Receivables: one line (受取手形、売掛金及び
      // 契約資産, 418,625) and a note's breakdown of it (22,334 + 321,159 + 75,131).
      accounts_payable: 239_976_000_000, electronically_recorded_obligations: 104_336_000_000,
      accounts_receivable: 418_625_000_000, notes_receivable_trade: 22_334_000_000, accounts_receivable_trade: 321_159_000_000,
      contract_assets: 75_131_000_000 },
  },
  {
    docID: 'S100R4RQ', ticker: '7012', standard: 'IFRS', periodEnd: '2023-03-31', documentType: '120',
    // Its business profit line is the company's own element: no operating profit is read.
    existing: [76, '98b4a15e774b6de8'], earlierFlow: [109, '389cbd926e90d81f'], beforeV6: [148, '88b07405f8acb187'], absent: [...JGAAP_ONLY, ...INVENTORY_PARTS, ...TRADE_PARTS_JGAAP, 'purchase_of_treasury_stock',
      ...JGAAP_ONLY_V5, 'filed_operating_income', 'net_change_in_cash_before_fx', 'profit_from_discontinued_operations'],
    values: { filed_revenue: 1_725_609_000_000, net_change_in_cash: 29_909_000_000, equity_attributable_to_owners: 576_201_000_000,
      accumulated_other_comprehensive_income: 36_852_000_000, accounts_receivable: 470_398_000_000, contract_assets: 159_422_000_000, total_assets: 2_457_725_000_000, change_in_trade_receivables: -59_334_000_000, change_in_trade_payables: 42_213_000_000, finance_costs: 14_297_000_000 },
  },
]

function readFixture(docID: string): XbrlFactReader {
  const file = path.join(process.cwd(), 'fixtures/edinet-money-flow', `${docID}.xbrl.gz`)
  return new XbrlFactReader(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8'))
}

function digest(facts: DetailedFinancialFact[], keep: (metric: string) => boolean, withStandard = false): [number, string] {
  const lines = facts.filter((fact) => keep(fact.metric))
    .map((fact) => `${fact.metric}|${fact.periodStart}|${fact.periodEnd}|${fact.consolidationScope}|${withStandard ? `${fact.accountingStandard}|` : ''}${fact.sourceConcept}|${fact.value}`)
    .sort()
  return [lines.length, createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 16)]
}
const existingDigest = (facts: DetailedFinancialFact[]) => digest(facts, (metric) => !FLOW_METRICS.has(metric))
const earlierFlowDigest = (facts: DetailedFinancialFact[]) => digest(facts, (metric) => FLOW_METRICS.has(metric) && !V5_METRICS.has(metric) && !V6_METRICS.has(metric), true)
const beforeV6Digest = (facts: DetailedFinancialFact[]) => digest(facts, (metric) => FLOW_METRICS.has(metric) && !V6_METRICS.has(metric), true)

async function checkRealFilings() {
  const summary: Record<string, { facts: number; flowItems: number }> = {}
  // Facts of concepts the new items read, filed per operating segment or per equity component.
  const filedOutsideTheTotal = { OperatingSegmentsAxis: 0, ComponentsOfEquityAxis: 0 }
  let replacedCashValues = 0
  let filedZeros = 0
  for (const filing of REAL) {
    const reader = readFixture(filing.docID)
    const facts = parseEdinetDetailedFinancialFacts(reader, {
      ticker: filing.ticker, documentId: filing.docID, publishedAt: '2026-06-30T15:00:00',
      periodEnd: filing.periodEnd, documentType: filing.documentType,
    })
    const label = `${filing.docID} (${filing.ticker})`
    // The filing's standard on everything, except the money-flow items of standalone statements (Japanese GAAP).
    for (const fact of facts) {
      const ownStandard = /IFRS$/.test(fact.sourceConcept) ? 'IFRS' : 'JGAAP'
      const expected = FLOW_METRICS.has(fact.metric) && fact.consolidationScope === 'standalone' ? ownStandard : filing.standard
      assert.equal(fact.accountingStandard, expected, `${label}: ${fact.metric} ${fact.contextRef} accounting standard`)
    }
    // The existing cash item falls back to cash and deposits when a statement has no cash equivalents line.
    // Such values are told apart by their source concept, and equal the cash-and-deposits item of the same context.
    const replaced = facts.filter((fact) => fact.metric === 'cash_and_cash_equivalents' && /:CashAndDeposits$/.test(fact.sourceConcept))
    for (const fact of replaced) {
      const deposits = facts.find((item) => item.metric === 'cash_and_deposits' && item.contextRef === fact.contextRef)
      assert.equal(deposits?.value, fact.value, `${label}: a replaced cash value must be the cash-and-deposits line of ${fact.contextRef}`)
    }
    replacedCashValues += replaced.length
    assert.ok(facts.filter((fact) => fact.metric === 'cash_and_cash_equivalents' && fact.consolidationScope === 'consolidated'
      && fact.periodEnd === filing.periodEnd).every((fact) => !replaced.includes(fact)), `${label}: the consolidated cash equivalents must be the filed line`)
    assert.deepEqual(existingDigest(facts), filing.existing, `${label}: the existing items must read as before`)
    assert.deepEqual(earlierFlowDigest(facts), filing.earlierFlow, `${label}: the money-flow items before version 5 must read as before`)
    assert.deepEqual(beforeV6Digest(facts), filing.beforeV6, `${label}: the money-flow items before version 6 must read as before`)
    for (const [metric, element] of Object.entries(filing.sources ?? {})) {
      const found = facts.find((fact) => fact.metric === metric && fact.consolidationScope === 'consolidated' && fact.periodEnd === filing.periodEnd)
      assert.ok(found?.sourceConcept.endsWith(`:${element}`), `${label}: ${metric} must come from ${element}, not ${found?.sourceConcept}`)
    }

    // Consolidated and standalone are kept apart, by the context the value was filed in.
    for (const fact of facts) {
      const standalone = /NonConsolidatedMember/.test(fact.contextRef)
      assert.equal(fact.consolidationScope, standalone ? 'standalone' : 'consolidated', `${label}: ${fact.metric} ${fact.contextRef}`)
    }
    // Segment and equity-component values stay out: only the consolidation axis is allowed.
    const otherAxes = (dimensions: Array<{ dimension: string }>) => dimensions.some((item) => !/ConsolidatedOrNonConsolidatedAxis$/.test(item.dimension))
    assert.ok(facts.every((fact) => !otherAxes(fact.dimensions)), `${label}: a segment value was read`)
    for (const fact of reader.facts) {
      if (!/^(Assets|AssetsIFRS|NetAssets|EquityIFRS|ProfitLoss|ProfitLossIFRS)$/.test(fact.localName) || fact.numericValue == null) continue
      for (const axis of Object.keys(filedOutsideTheTotal) as Array<keyof typeof filedOutsideTheTotal>) {
        if (fact.context?.dimensions.some((item) => item.dimension.replace(/IFRSAxis$/, 'Axis').endsWith(axis))) filedOutsideTheTotal[axis] += 1
      }
    }

    const current = (metric: string) => facts.filter((fact) => (
      fact.metric === metric && fact.consolidationScope === 'consolidated' && fact.periodEnd === filing.periodEnd
    ))
    const value = (metric: string): number | undefined => {
      const found = current(metric)
      assert.ok(found.length <= 1, `${label}: ${metric} read twice for one period`)
      return found[0]?.value
    }
    // Missing stays missing; nothing is filled with 0.
    for (const metric of filing.absent) assert.equal(value(metric), undefined, `${label}: ${metric} must be missing`)
    // A 0 is stored only where the filing itself carries 0 (Japan Display's treasury stock is filed as -0 million yen).
    for (const fact of facts.filter((item) => FLOW_METRICS.has(item.metric) && item.value === 0)) {
      const filed = reader.facts.find((item) => item.qname === fact.sourceConcept && item.contextRef === fact.contextRef)
      assert.ok(filed && !filed.isNil && filed.numericValue === 0, `${label}: ${fact.metric} ${fact.contextRef}: a 0 that was not filed`)
      filedZeros += 1
    }
    for (const [metric, expected] of Object.entries(filing.values)) assert.equal(value(metric), expected, `${label}: ${metric}`)
    // Signs as filed (a filed 0, checked above, has no sign).
    for (const metric of NEGATIVE) if (value(metric) != null) assert.ok(value(metric)! <= 0, `${label}: ${metric} must not be positive`)
    for (const metric of POSITIVE) if (value(metric) != null) assert.ok(value(metric)! >= 0, `${label}: ${metric} must not be negative`)

    // Balance-sheet identities. Each line is rounded to a million yen, so a sum may be off by one unit per line.
    const identity = (name: string, parts: Array<number | undefined>, total: number | undefined) => {
      assert.ok(total != null && parts.every((part) => part != null), `${label}: ${name} has a missing line`)
      const sum = (parts as number[]).reduce((left, right) => left + right, 0)
      assert.ok(Math.abs(sum - total!) <= 1_000_000 * parts.length, `${label}: ${name} ${sum} vs ${total}`)
    }
    const deferred = value('deferred_assets')
    identity('assets = liabilities + equity', [value('total_liabilities'), value('total_equity')], value('total_assets'))
    identity('current + non-current (+ deferred) assets = assets',
      [value('current_assets'), value('non_current_assets'), ...(deferred == null ? [] : [deferred])], value('total_assets'))
    identity('current + non-current liabilities = liabilities', [value('current_liabilities'), value('non_current_liabilities')], value('total_liabilities'))
    // Statement totals (version 5), for both years each filing shows. Lines are rounded to a million yen.
    const near = (name: string, parts: number[], total: number) => {
      const sum = parts.reduce((left, right) => left + right, 0)
      assert.ok(Math.abs(sum - total) <= 1_000_000 * (parts.length + 1), `${label}: ${name} ${sum} vs ${total}`)
    }
    const years = [...new Set(facts.filter((fact) => fact.metric === 'operating_cash_flow' && fact.consolidationScope === 'consolidated')
      .map((fact) => `${fact.periodStart}|${fact.periodEnd}`))]
    assert.equal(years.length, 2, `${label}: both years of the cash-flow statement`)
    for (const year of years) {
      const [start, end] = year.split('|')
      const inYear = (metric: string) => facts.find((fact) => fact.metric === metric && fact.consolidationScope === 'consolidated'
        && fact.periodStart === start && fact.periodEnd === end)?.value
      const cashAt = (date: string) => facts.find((fact) => fact.metric === 'cash_flow_statement_cash'
        && fact.consolidationScope === 'consolidated' && fact.periodEnd === date)?.value
      const dayBefore = new Date(`${start}T00:00:00Z`)
      dayBefore.setUTCDate(dayBefore.getUTCDate() - 1)
      const [begin, finish] = [cashAt(dayBefore.toISOString().slice(0, 10)), cashAt(end)]
      const [operating, investing, financing] = [inYear('operating_cash_flow'), inYear('investing_cash_flow'), inYear('financing_cash_flow')]
      const [fx, net, beforeFx] = [inYear('fx_effect_on_cash') ?? 0, inYear('net_change_in_cash'), inYear('net_change_in_cash_before_fx')]
      assert.ok(operating != null && investing != null && financing != null && begin != null && finish != null, `${label} ${end}: a cash line is missing`)
      assert.ok((net == null) !== (beforeFx == null), `${label} ${end}: exactly one net change line`)
      if (net != null) near(`${end} CFO + CFI + CFF + FX = net change`, [operating!, investing!, financing!, fx], net)
      else near(`${end} CFO + CFI + CFF = net change before FX`, [operating!, investing!, financing!], beforeFx!)
      near(`${end} beginning + change = end`, [begin!, net ?? beforeFx! + fx, inYear('other_changes_in_cash') ?? 0,
        filing.cashLinesNotRead?.[end] ?? 0], finish!)
      near(`${end} owners + non-controlling = profit`, [inYear('filed_profit_attributable_to_owners')!,
        inYear('filed_profit_attributable_to_non_controlling_interests') ?? 0], inYear('profit_loss')!)
      // Net sales - cost of sales - SG&A = operating income; on an IFRS statement the lines between them are added.
      const operatingIncome = inYear('filed_operating_income')
      if (operatingIncome == null) {
        assert.ok(filing.absent.includes('filed_operating_income'), `${label} ${end}: operating income missing`)
        continue
      }
      const between = filing.standard === 'IFRS'
        ? [inYear('other_income')!, -inYear('other_expenses')!, inYear('equity_method_profit_loss')!]
        : [inYear('operating_revenue_other_than_sales') ?? 0]
      near(`${end} sales - cost - SG&A = operating income`, [inYear('filed_revenue')!, -inYear('cost_of_sales')!,
        -inYear('selling_general_admin_expenses')!, ...between], operatingIncome)
    }

    // Cash and deposits is its own item; cash and cash equivalents still reads its own concept.
    if (filing.standard === 'JGAAP') {
      assert.equal(current('cash_and_cash_equivalents')[0]?.sourceConcept, 'jppfs_cor:CashAndCashEquivalents', `${label}: cash equivalents concept`)
      assert.notEqual(value('cash_and_deposits'), value('cash_and_cash_equivalents'), `${label}: the two cash items must not be the same line`)
    }

    // Stored in one write; a correction is kept apart from originals.
    await storeDetailedFinancialDocument({
      documentId: filing.docID, facts, documentType: filing.documentType, metadata: {},
      checkpoint: { status: 'completed', sourceRows: reader.facts.length, persistedRows: facts.length, details: { ticker: filing.ticker } },
    })
    const stored = (await client.execute({
      sql: `SELECT correction_status, COUNT(*) AS count FROM detailed_financial_facts WHERE document_id = ? GROUP BY correction_status`,
      args: [filing.docID],
    })).rows.map((item) => `${item.correction_status}:${item.count}`)
    assert.deepEqual(stored, [`${filing.documentType === '130' ? 'corrected' : 'original'}:${facts.length}`], `${label}: stored rows`)
    const disclosure = (await client.execute({ sql: `SELECT accounting_standard FROM financial_disclosures WHERE event_id = ?`, args: [`edinet:${filing.docID}`] })).rows[0]
    assert.equal(disclosure?.accounting_standard, filing.standard, `${label}: the filing's standard on the disclosure`)
    summary[filing.docID] = { facts: facts.length, flowItems: facts.filter((fact) => FLOW_METRICS.has(fact.metric)).length }
  }
  // Kawasaki Heavy Industries: the year to March 2022 is filed under Japanese GAAP (its own report) and again
  // under IFRS (the comparative year of the next report). Both are kept, each under its own standard and document.
  const march2022 = (await client.execute({
    sql: `SELECT document_id, accounting_standard, source_concept, value FROM detailed_financial_facts
          WHERE ticker = '7012' AND metric = 'total_assets' AND consolidation_scope = 'consolidated' AND period_end = '2022-03-31'
          ORDER BY document_id`,
    args: [],
  })).rows.map((item) => `${item.document_id}:${item.accounting_standard}:${item.source_concept}:${item.value}`)
  assert.deepEqual(march2022, [
    'S100O7VN:JGAAP:jppfs_cor:Assets:2022748000000',
    'S100R4RQ:IFRS:jpigp_cor:AssetsIFRS:2174630000000',
  ], 'the same year under two standards must be kept apart')
  const mixed = (await client.execute({
    sql: `SELECT document_id, accounting_standard, COUNT(*) AS count FROM detailed_financial_facts
          WHERE ticker = '7012' AND consolidation_scope = 'consolidated' GROUP BY document_id, accounting_standard ORDER BY document_id`,
    args: [],
  })).rows.map((item) => `${item.document_id}:${item.accounting_standard}`)
  assert.deepEqual(mixed, ['S100O7VN:JGAAP', 'S100R4RQ:IFRS'], 'each report carries one standard for its consolidated values')

  // Otherwise the segment check above would pass without meaning anything.
  assert.ok(filedOutsideTheTotal.OperatingSegmentsAxis > 0 && filedOutsideTheTotal.ComponentsOfEquityAxis > 0, JSON.stringify(filedOutsideTheTotal))
  assert.ok(replacedCashValues > 0, 'the fixtures must contain replaced cash values for that check to mean anything')
  assert.ok(filedZeros > 0, 'the fixtures must contain a filed 0 for that check to mean anything')
  return { ...summary, filedOutsideTheTotal, replacedCashValues, filedZeros }
}

// --- 6. The backfill run ------------------------------------------------------------------------------
// Index rows copied from EDINET's documents.json: Japan Display (6740) five reports; Kawasaki Heavy Industries
// (7012) five reports and a correction filed without a period; Keyence (6861) its last three reports and a
// correction, standing in for a company with only three years of reports. EDINET is not called: a download
// returns the trimmed fixture of the same company and standard (also for its older reports, whose own content is
// not needed here: these checks count documents and periods, not values).

const indexRow = (date: string, docID: string, secCode: string, docTypeCode: string, submitDateTime: string,
  periodStart: string | null, periodEnd: string | null, parentDocID: string | null = null): [string, EdinetDocumentIndexRow] => (
  [date, { docID, secCode, docTypeCode, parentDocID, submitDateTime, periodStart, periodEnd, withdrawalStatus: '0', xbrlFlag: '1' }]
)
const INDEX_ROWS = [
  indexRow('2022-06-24', 'S100O7VN', '70120', '120', '2022-06-24 15:38', '2021-04-01', '2022-03-31'),
  indexRow('2022-06-27', 'S100OHWL', '67400', '120', '2022-06-27 15:55', '2021-04-01', '2022-03-31'),
  indexRow('2023-06-26', 'S100R4XD', '67400', '120', '2023-06-26 16:00', '2022-04-01', '2023-03-31'),
  indexRow('2023-06-28', 'S100R4RQ', '70120', '120', '2023-06-28 15:10', '2022-04-01', '2023-03-31'),
  indexRow('2024-06-17', 'S100TM1W', '68610', '120', '2024-06-17 15:01', '2023-03-21', '2024-03-20'),
  indexRow('2024-06-24', 'S100TR16', '67400', '120', '2024-06-24 15:01', '2023-04-01', '2024-03-31'),
  indexRow('2024-06-26', 'S100TOSU', '70120', '120', '2024-06-26 15:51', '2023-04-01', '2024-03-31'),
  indexRow('2024-07-11', 'S100TZD7', '68610', '130', '2024-07-11 15:00', null, null, 'S100TM1W'),
  indexRow('2025-06-16', 'S100VWNU', '68610', '120', '2025-06-16 15:30', '2024-03-21', '2025-03-20'),
  indexRow('2025-06-20', 'S100W0PD', '67400', '120', '2025-06-20 12:05', '2024-04-01', '2025-03-31'),
  indexRow('2025-06-24', 'S100VWDC', '70120', '120', '2025-06-24 13:31', '2024-04-01', '2025-03-31'),
  indexRow('2026-06-15', 'S100YAHE', '68610', '120', '2026-06-15 15:00', '2025-03-21', '2026-03-20'),
  indexRow('2026-06-19', 'S100Y99Z', '70120', '120', '2026-06-19 13:21', '2025-04-01', '2026-03-31'),
  indexRow('2026-06-23', 'S100YH91', '67400', '120', '2026-06-23 15:51', '2025-04-01', '2026-03-31'),
  indexRow('2026-08-07', 'S100YU10', '70120', '130', '2026-08-07 15:33', null, null, 'S100Y99Z'),
]
// The last date is the run's own day (Japan time): its list may still grow, so it is asked again every run.
const TODAY = '2026-12-27'
const DATES = [...new Set([...INDEX_ROWS.map(([date]) => date), TODAY])].sort()
const FIXTURE_OF: Record<string, string> = { '67400': 'S100YH91', '68610': 'S100YAHE', '70120': 'S100R4RQ', S100O7VN: 'S100O7VN' }
const fixtureText = new Map<string, string>()
const allRows = () => [...INDEX_ROWS, ...fake.extraRows]
function fixtureFor(docID: string): string {
  const secCode = allRows().find(([, item]) => item.docID === docID)![1].secCode!
  const name = FIXTURE_OF[docID] ?? FIXTURE_OF[secCode]
  if (!fixtureText.has(name)) fixtureText.set(name, zlib.gunzipSync(fs.readFileSync(path.join(process.cwd(), 'fixtures/edinet-money-flow', `${name}.xbrl.gz`))).toString('utf8'))
  return fixtureText.get(name)!
}

// The presentation and Japanese label linkbases are kept as filed, as bytes. These are the first lines of
// JDI's 2026-03 filing (S100YH91, XBRL/PublicDoc/jpcrp030000-asr-001_E30481-000_2026-03-31_01_2026-06-23_lab.xml
// and _pre.xml), byte order mark and CRLF line ends included, cut short to one label and one line of the balance sheet; the fake
// download gives them for every document.
const JDI_LAB = '\uFEFF<?xml version="1.0" encoding="utf-8"?>\r\n<!-- XBRL Document Created with WizLabo Platform -->\r\n'
  + '<link:linkbase xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:link="http://www.xbrl.org/2003/linkbase">\r\n'
  + '  <link:labelLink xlink:type="extended" xlink:role="http://www.xbrl.org/2003/role/link">\r\n'
  + '    <link:label xml:lang="ja" xlink:type="resource" xlink:label="jpcrp030000-asr_E30481-000_AdvancesReceivedForSalesOfNonCurrentAssetsInvCF_label" xlink:role="http://www.xbrl.org/2003/role/label">固定資産売却に係る前受金の受領額</link:label>\r\n'
  + '  </link:labelLink>\r\n</link:linkbase>\r\n'
const JDI_PRE = '\uFEFF<?xml version="1.0" encoding="utf-8"?>\r\n<!-- XBRL Document Created with WizLabo Platform -->\r\n'
  + '<link:linkbase xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:link="http://www.xbrl.org/2003/linkbase">\r\n'
  + '  <link:presentationLink xlink:type="extended" xlink:role="http://disclosure.edinet-fsa.go.jp/role/jppfs/rol_ConsolidatedBalanceSheet">\r\n'
  + '    <link:loc xlink:type="locator" xlink:href="http://disclosure.edinet-fsa.go.jp/taxonomy/jppfs/2025-11-01/jppfs_cor_2025-11-01.xsd#jppfs_cor_AccountsPayableOther" xlink:label="jppfs_cor_AccountsPayableOther" />\r\n'
  + '  </link:presentationLink>\r\n</link:linkbase>\r\n'
const LINKBASE_BYTES = { pre: Buffer.from(JDI_PRE, 'utf8'), lab: Buffer.from(JDI_LAB, 'utf8') }

const START = Date.parse(`${TODAY}T10:00:00+09:00`)
const fake = {
  clock: START, dates: [] as string[], downloads: [] as string[], startedAt: [] as number[], logs: [] as string[],
  failing: new Set<string>(), failingDates: new Set<string>(), listCost: 0, extraRows: [] as Array<[string, EdinetDocumentIndexRow]>,
  // Documents whose zip has no Japanese label linkbase.
  withoutLab: new Set<string>(),
}
const deps: BackfillDependencies = {
  listDocuments: async (date) => {
    fake.dates.push(date)
    fake.clock += fake.listCost
    if (fake.failingDates.has(date)) throw new Error(`EDINET documents date=${date}: HTTP 500 request failed`)
    return allRows().filter(([day]) => day === date).map(([, item]) => item)
  },
  // Each download takes ten seconds on the fake clock.
  downloadXbrl: async (docID) => {
    fake.downloads.push(docID)
    fake.startedAt.push(fake.clock)
    fake.clock += 10_000
    if (fake.failing.has(docID)) throw new Error(`EDINET document ${docID}: HTTP 500 request failed`)
    return { xml: fixtureFor(docID), linkbases: { pre: LINKBASE_BYTES.pre, lab: fake.withoutLab.has(docID) ? null : LINKBASE_BYTES.lab } }
  },
  calculateMetrics: async () => ({ metrics: [] }),
  now: () => fake.clock,
}
const OPTION_KEYS = ['DETAIL_FIN_PERIODS', 'DETAIL_FIN_TICKERS', 'DETAIL_FIN_DOCUMENT_DATES', 'DETAIL_FIN_STOP_AT', 'DETAIL_FIN_WORKERS',
  'DETAIL_FIN_RATE_LIMIT_MS', 'DETAIL_FIN_FORCE', 'DETAIL_FIN_REPROCESS_OLD_VERSIONS', 'DETAIL_FIN_MAX_DOCUMENTS', 'DETAIL_FIN_FROM', 'DETAIL_FIN_TO',
  'DETAIL_FIN_INDEX_ONLY', 'DETAIL_FIN_ARCHIVE_DIR', 'DETAIL_FIN_SCOPE_ONLY', 'DETAIL_FIN_REFETCH_MISSING_LINKBASES']
async function backfillRun(options: Record<string, string>) {
  const saved = Object.fromEntries(OPTION_KEYS.map((key) => [key, process.env[key]]))
  const consoleSaved = { log: console.log, warn: console.warn, error: console.error }
  for (const key of OPTION_KEYS) delete process.env[key]
  Object.assign(process.env, { DETAIL_FIN_RATE_LIMIT_MS: '0', DETAIL_FIN_WORKERS: '1', DETAIL_FIN_DOCUMENT_DATES: DATES.join(','), ...options })
  fake.dates = []
  fake.downloads = []
  fake.startedAt = []
  console.log = console.warn = console.error = (...items: unknown[]) => { fake.logs.push(items.map(String).join(' ')) }
  try {
    return await runDetailedFinancialBackfill(deps) as Record<string, unknown>
  } finally {
    Object.assign(console, consoleSaved)
    for (const key of OPTION_KEYS) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
  }
}
async function checkpointRow(type: string, key: string) {
  const found = (await client.execute({
    sql: `SELECT status, details_json FROM financial_foundation_backfill_checkpoints WHERE checkpoint_type = ? AND checkpoint_key = ?`,
    args: [type, key],
  })).rows[0]
  return found ? { status: String(found.status), details: JSON.parse(String(found.details_json)) as Record<string, unknown> } : null
}
const tickerOfDownload = (docID: string) => allRows().find(([, item]) => item.docID === docID)![1].secCode!.slice(0, 4)
async function clearBackfillTables() {
  assert.equal(process.env.STOCKBOARD_RUNTIME_SCOPE, 'test', 'tables are cleared only in the isolated test runtime')
  for (const table of ['detailed_financial_facts', 'financial_disclosures', 'financial_foundation_backfill_checkpoints']) {
    await client.execute(`DELETE FROM ${table}`)
  }
}

async function checkBackfillRuns() {
  await clearBackfillTables()
  for (const [ticker, name, sector] of [
    ['6740', 'ジャパンディスプレイ', '電気機器'], ['7012', '川崎重工業', '輸送用機器'], ['6861', 'キーエンス', '電気機器'],
    ['7203', 'トヨタ自動車', '輸送用機器'], ['1306', 'ＮＥＸＴ　ＦＵＮＤＳ　ＴＯＰＩＸ連動型上場投信', '-'],
  ]) {
    await client.execute({
      sql: `INSERT INTO ticker_universe (ticker, name, active, market_segment, sector17_name, sector33_name) VALUES (?, ?, 1, 'プライム', ?, ?)`,
      args: [ticker, name, sector, sector],
    })
  }

  // Nothing given: as before. Tickers in code order, each one's latest report only (the correction filed without
  // a period is not taken), no period records, the date lists not kept, and every date asked again next time.
  const plain = await backfillRun({})
  assert.deepEqual(fake.downloads, ['S100YH91', 'S100YAHE', 'S100Y99Z'], 'default: latest reports in code order')
  assert.equal(plain.periodStatuses, undefined)
  const plainDate = await checkpointRow('detailed_financial_date', '2026-06-19')
  assert.deepEqual(Object.keys(plainDate!.details), ['matchedAnnualDocuments'], 'default: the date checkpoint is as before')
  assert.equal(Number((await client.execute(`SELECT COUNT(*) AS count FROM financial_foundation_backfill_checkpoints WHERE checkpoint_type = 'detailed_financial_periods'`)).rows[0].count), 0)
  await backfillRun({})
  assert.deepEqual(fake.dates, DATES, 'default: every date is asked again')
  assert.deepEqual(fake.downloads, [], 'default: stored documents are not read again')
  await clearBackfillTables()

  // A time with no offset is refused before anything runs.
  await assert.rejects(backfillRun({ DETAIL_FIN_STOP_AT: '2026-12-27T10:00:00' }), /offset/)

  // Five periods for a given list, stopped part-way: after three downloads the stop time has come; the document
  // being read is finished and no other is started.
  const LIST = '6740,7012,6861,7203,1306,9999'
  const first = await backfillRun({ DETAIL_FIN_PERIODS: '5', DETAIL_FIN_TICKERS: LIST, DETAIL_FIN_STOP_AT: new Date(fake.clock + 25_000).toISOString() })
  assert.equal(first.stopped, true)
  assert.deepEqual(fake.downloads, ['S100OHWL', 'S100R4XD', 'S100TR16'], 'the first ticker in the list, oldest report first')
  assert.deepEqual(fake.dates, DATES)
  const stoppedRecord = await checkpointRow('detailed_financial_periods', '6740')
  assert.equal(stoppedRecord?.status, 'partial')
  assert.equal(stoppedRecord?.details.reasonCode, 'stopped')
  assert.equal(stoppedRecord?.details.periodsStored, 3)
  assert.equal((await checkpointRow('detailed_financial_ticker', '6740'))?.status, 'partial')
  assert.equal((await checkpointRow('detailed_financial_ticker', '6740'))?.details.stopped, true)
  // Tickers the stopped run did not reach are recorded from what is listed now: unread documents make them partial.
  for (const ticker of ['7012', '6861']) {
    const notReached = await checkpointRow('detailed_financial_periods', ticker)
    assert.equal(notReached?.status, 'partial', `${ticker} was not reached`)
    assert.equal(notReached?.details.reasonCode, 'stopped')
    assert.equal(notReached?.details.periodsStored, 0)
  }
  assert.equal((await checkpointRow('detailed_financial_periods', '7203'))?.details.reasonCode, 'no_report')
  assert.equal((await checkpointRow('detailed_financial_periods', '1306'))?.details.reasonCode, 'excluded')
  assert.equal((await checkpointRow('detailed_financial_periods', '9999'))?.details.reasonCode, 'not_in_universe')
  const cachedDate = await checkpointRow('detailed_financial_date', '2026-08-07')
  assert.equal(cachedDate?.details.scannedOn, TODAY)
  assert.deepEqual((cachedDate?.details.annualDocuments as EdinetDocumentIndexRow[]).map((item) => item.docID), ['S100YU10'])

  // Resumed, with one Kawasaki download failing: the date lists are used again (only today's is asked), the stored
  // documents are not read again, and the tickers go in the list's order, one ticker's documents at a time.
  fake.failing = new Set(['S100TOSU'])
  const second = await backfillRun({ DETAIL_FIN_PERIODS: '5', DETAIL_FIN_TICKERS: LIST })
  assert.deepEqual(fake.dates, [TODAY], 'only the date that may still change is asked again')
  assert.equal(second.reusedDates, DATES.length - 1)
  assert.deepEqual(fake.downloads, [
    'S100W0PD', 'S100YH91',
    'S100O7VN', 'S100R4RQ', 'S100TOSU', 'S100VWDC', 'S100Y99Z', 'S100YU10',
    'S100TM1W', 'S100TZD7', 'S100VWNU', 'S100YAHE',
  ], 'the stopped ticker goes on, then the others in the list order (7012 before 6861)')
  assert.deepEqual([...new Set(fake.downloads.map(tickerOfDownload))], ['6740', '7012', '6861'])
  const complete = await checkpointRow('detailed_financial_periods', '6740')
  assert.equal(complete?.status, 'complete')
  assert.deepEqual(complete?.details.storedPeriodEnds, ['2022-03-31', '2023-03-31', '2024-03-31', '2025-03-31', '2026-03-31'])
  const failedRecord = await checkpointRow('detailed_financial_periods', '7012')
  assert.equal(failedRecord?.status, 'partial')
  assert.equal(failedRecord?.details.reasonCode, 'documents_left')
  assert.deepEqual(failedRecord?.details.documents, { current: 5, empty: 0, failed: 1, old: 0, notRead: 0 })
  const short = await checkpointRow('detailed_financial_periods', '6861')
  assert.equal(short?.status, 'unavailable')
  assert.equal(short?.details.reasonCode, 'fewer_periods')
  assert.equal(short?.details.periodsStored, 3)
  assert.equal((await checkpointRow('detailed_financial_periods', '7203'))?.details.reasonCode, 'no_report')

  // Once the failure is gone, only the failed document is read and Kawasaki is complete (the correction counts
  // for its original's year).
  fake.failing = new Set()
  await backfillRun({ DETAIL_FIN_PERIODS: '5', DETAIL_FIN_TICKERS: LIST })
  assert.deepEqual(fake.downloads, ['S100TOSU'])
  const kawasaki = await checkpointRow('detailed_financial_periods', '7012')
  assert.equal(kawasaki?.status, 'complete')
  assert.equal(kawasaki?.details.periodsStored, 5)

  // A document read by an older parser version keeps its ticker partial until it is read again with the option.
  await saveBackfillCheckpoint({ type: 'detailed_financial', key: 'S100YAHE', status: 'completed', sourceRows: 1, persistedRows: 1, details: { parserVersion: 'edinet-detailed-financial-v1' } })
  await saveBackfillCheckpoint({ type: 'detailed_financial', key: 'S100YH91', status: 'completed', sourceRows: 1, persistedRows: 1, details: { parserVersion: 'edinet-detailed-financial-v1' } })
  await backfillRun({ DETAIL_FIN_PERIODS: '5', DETAIL_FIN_TICKERS: '6740' })
  assert.deepEqual(fake.downloads, [], 'without the option an old reading is reused, as before')
  const old = await checkpointRow('detailed_financial_periods', '6740')
  assert.equal(old?.status, 'partial')
  assert.match(String(old?.details.reason), /DETAIL_FIN_REPROCESS_OLD_VERSIONS/)
  // The rows an older version stored lack the items version 6 added (version 5 read the rest the same, as the
  // digests above show). Read again, those items are added, and every earlier row stays, standard included.
  const stored = async () => (await client.execute({
    sql: `SELECT metric, period_start, period_end, consolidation_scope, accounting_standard, source_concept, value
          FROM detailed_financial_facts WHERE document_id = ? ORDER BY 1, 2, 3, 4, 5, 6`,
    args: ['S100YH91'],
  })).rows.map((item) => Object.values(item).join('|'))
  const v6Items = [...V6_METRICS].map(() => '?').join(',')
  await client.execute({ sql: `DELETE FROM detailed_financial_facts WHERE document_id = ? AND metric IN (${v6Items})`, args: ['S100YH91', ...V6_METRICS] })
  const olderRows = await stored()
  assert.ok(olderRows.length > 0 && olderRows.every((line) => !V6_METRICS.has(line.split('|')[0])))
  await backfillRun({ DETAIL_FIN_PERIODS: '5', DETAIL_FIN_TICKERS: '6740', DETAIL_FIN_REPROCESS_OLD_VERSIONS: '1' })
  assert.deepEqual(fake.downloads, ['S100YH91'])
  assert.equal((await checkpointRow('detailed_financial_periods', '6740'))?.status, 'complete')
  const reread = await stored()
  assert.deepEqual(reread.filter((line) => !V6_METRICS.has(line.split('|')[0])), olderRows, 'the earlier rows must stay as they were')
  assert.deepEqual(reread.filter((line) => V6_METRICS.has(line.split('|')[0])).map((line) => line.split('|').slice(0, 5).concat(line.split('|')[6]).join('|')), [
    'finished_goods||2025-03-31|standalone|JGAAP|2635000000', 'finished_goods||2026-03-31|standalone|JGAAP|1093000000',
  ], 'the items version 6 added must be stored')

  // A re-read that fails keeps the stored rows. Without N periods such a document is reused as before; with N
  // periods it is tried again, and only it.
  fake.failing = new Set(['S100Y99Z'])
  await backfillRun({ DETAIL_FIN_PERIODS: '5', DETAIL_FIN_TICKERS: '7012', DETAIL_FIN_FORCE: '1' })
  assert.equal(fake.downloads.length, 6)
  assert.ok((await rows('S100Y99Z')).length > 0, 'a failed re-read must keep the stored rows')
  assert.equal((await checkpointRow('detailed_financial_periods', '7012'))?.details.reasonCode, 'documents_left')
  fake.failing = new Set()
  await backfillRun({ DETAIL_FIN_TICKERS: '7012' })
  assert.deepEqual(fake.downloads, [], 'nothing given: a document with stored rows is reused, as before')
  await backfillRun({ DETAIL_FIN_PERIODS: '5', DETAIL_FIN_TICKERS: '7012' })
  assert.deepEqual(fake.downloads, ['S100Y99Z'], 'with N periods only the failed document is tried again')
  assert.equal((await checkpointRow('detailed_financial_periods', '7012'))?.status, 'complete')

  // A date list that could not be taken may hold a report or correction: no ticker is called complete, even with
  // all its periods stored. The next run asks only that date (and today) again.
  fake.failingDates = new Set(['2026-08-07'])
  await backfillRun({ DETAIL_FIN_PERIODS: '5', DETAIL_FIN_TICKERS: '7012', DETAIL_FIN_FORCE: '1' })
  const missingList = await checkpointRow('detailed_financial_periods', '7012')
  assert.equal(missingList?.status, 'partial')
  assert.equal(missingList?.details.reasonCode, 'date_index_errors')
  assert.equal(missingList?.details.periodsStored, 5)
  fake.failingDates = new Set()
  await backfillRun({ DETAIL_FIN_PERIODS: '5', DETAIL_FIN_TICKERS: '7012' })
  assert.deepEqual(fake.dates, ['2026-08-07', TODAY])
  assert.deepEqual(fake.downloads, [])
  assert.equal((await checkpointRow('detailed_financial_periods', '7012'))?.status, 'complete')

  // A stop before a ticker is reached: its record is worked out again from what is listed now. Japan Display has a
  // correction filed today (a row made up for this check), not read yet, so it is no longer complete; Kawasaki,
  // with everything read, stays complete.
  fake.extraRows = [[TODAY, { docID: 'NEW-6740-C', secCode: '67400', docTypeCode: '130', parentDocID: 'S100YH91', submitDateTime: `${TODAY} 15:00`, periodStart: null, periodEnd: null, withdrawalStatus: '0', xbrlFlag: '1' }]]
  fake.listCost = 1_000
  const notReached = await backfillRun({ DETAIL_FIN_PERIODS: '5', DETAIL_FIN_TICKERS: '7012,6740', DETAIL_FIN_STOP_AT: new Date(fake.clock + 500).toISOString() })
  fake.listCost = 0
  assert.equal(notReached.stopped, true)
  assert.deepEqual(fake.downloads, [])
  assert.equal((await checkpointRow('detailed_financial_periods', '7012'))?.status, 'complete')
  const pending = await checkpointRow('detailed_financial_periods', '6740')
  assert.equal(pending?.status, 'partial')
  assert.equal(pending?.details.reasonCode, 'stopped')
  // A ticker listed twice is worked once, at its first place.
  const again = await backfillRun({ DETAIL_FIN_PERIODS: '5', DETAIL_FIN_TICKERS: '6740,7012,6740' })
  assert.deepEqual(fake.downloads, ['NEW-6740-C'])
  assert.equal(again.unknownTickers, 0)
  assert.equal((await checkpointRow('detailed_financial_periods', '6740'))?.status, 'complete')

  // Two workers: a document waiting for its download slot when the stop time comes is not started.
  const twoStopAt = fake.clock + 5_000
  const two = await backfillRun({
    DETAIL_FIN_PERIODS: '5', DETAIL_FIN_TICKERS: '6740,7012', DETAIL_FIN_FORCE: '1', DETAIL_FIN_WORKERS: '2',
    DETAIL_FIN_RATE_LIMIT_MS: '300', DETAIL_FIN_STOP_AT: new Date(twoStopAt).toISOString(),
  })
  assert.equal(two.stopped, true)
  assert.equal(fake.downloads.length, 1, 'only the document started before the stop time')
  assert.ok(fake.startedAt.every((time) => time < twoStopAt), 'no download may start at or after the stop time')

  // FORCE asks every date again; a stop time already past ends the run before the first date is asked.
  const early = await backfillRun({ DETAIL_FIN_PERIODS: '5', DETAIL_FIN_TICKERS: LIST, DETAIL_FIN_FORCE: '1', DETAIL_FIN_STOP_AT: new Date(fake.clock - 1).toISOString() })
  assert.equal(early.stoppedDuring, 'date_index')
  assert.deepEqual(fake.dates, [])
  assert.deepEqual(fake.downloads, [])

  // With N periods, DETAIL_FIN_MAX_DOCUMENTS counts the documents a run starts: the next run goes on from where the
  // last one ended, instead of picking the same stored documents again.
  await clearBackfillTables()
  fake.extraRows = []
  const limited = await backfillRun({ DETAIL_FIN_PERIODS: '5', DETAIL_FIN_TICKERS: '6740,7012', DETAIL_FIN_MAX_DOCUMENTS: '3' })
  assert.deepEqual(fake.downloads, ['S100OHWL', 'S100R4XD', 'S100TR16'])
  assert.equal(limited.documentLimitReached, true)
  for (const ticker of ['6740', '7012']) {
    assert.equal((await checkpointRow('detailed_financial_periods', ticker))?.details.reasonCode, 'document_limit')
  }
  await backfillRun({ DETAIL_FIN_PERIODS: '5', DETAIL_FIN_TICKERS: '6740,7012', DETAIL_FIN_MAX_DOCUMENTS: '3' })
  assert.deepEqual(fake.downloads, ['S100W0PD', 'S100YH91', 'S100O7VN'])
  assert.equal((await checkpointRow('detailed_financial_periods', '6740'))?.status, 'complete')
  assert.equal((await checkpointRow('detailed_financial_periods', '7012'))?.details.reasonCode, 'document_limit')

  // List-only runs take the date lists and read no document. The next one asks again only the failed date (and
  // today); once none has failed, a reading run asks only today.
  await assert.rejects(backfillRun({ DETAIL_FIN_INDEX_ONLY: '1' }), /DETAIL_FIN_PERIODS/)
  // A scope-only run takes no list, so it cannot be a list-only run (it would end with 0 and look finished).
  await assert.rejects(backfillRun({ DETAIL_FIN_PERIODS: '5', DETAIL_FIN_INDEX_ONLY: '1', DETAIL_FIN_SCOPE_ONLY: '1' }), /cannot be used together/)
  await clearBackfillTables()
  fake.failingDates = new Set(['2026-08-07'])
  // With an ETF (excluded) and a ticker not in the universe in the list: still no ticker or period record.
  const listOnly = await backfillRun({ DETAIL_FIN_PERIODS: '5', DETAIL_FIN_TICKERS: '6740,7012,1306,9999', DETAIL_FIN_INDEX_ONLY: '1' })
  assert.deepEqual(fake.dates, DATES)
  assert.deepEqual(fake.downloads, [])
  assert.equal(listOnly.indexOnly, true)
  assert.equal(listOnly.dateScanErrors, 1)
  assert.deepEqual(listOnly.failedDates, ['2026-08-07'])
  assert.equal(listOnlyExitCode(listOnly), 2)
  const written = await client.execute(`SELECT checkpoint_type, COUNT(*) AS count FROM financial_foundation_backfill_checkpoints GROUP BY checkpoint_type`)
  assert.deepEqual(written.rows.map((item) => String(item.checkpoint_type)), ['detailed_financial_date'], 'a list-only run writes only the date lists')
  assert.equal((await client.execute(`SELECT COUNT(*) AS count FROM detailed_financial_facts`)).rows[0].count, 0)
  fake.failingDates = new Set()
  const listAgain = await backfillRun({ DETAIL_FIN_PERIODS: '5', DETAIL_FIN_TICKERS: '6740,7012', DETAIL_FIN_INDEX_ONLY: '1' })
  assert.deepEqual(fake.dates, ['2026-08-07', TODAY])
  assert.equal(listAgain.dateScanErrors, 0)
  assert.deepEqual(listAgain.failedDates, [])
  assert.equal(listOnlyExitCode(listAgain), 0)
  // A list-only run stopped by the stop time is not a finished one either.
  const listStopped = await backfillRun({
    DETAIL_FIN_PERIODS: '5', DETAIL_FIN_TICKERS: '6740,7012', DETAIL_FIN_INDEX_ONLY: '1', DETAIL_FIN_FORCE: '1',
    DETAIL_FIN_STOP_AT: new Date(fake.clock - 1).toISOString(),
  })
  assert.equal(listStopped.indexOnly, true)
  assert.equal(listStopped.stopped, true)
  assert.equal(listOnlyExitCode(listStopped), 2)
  assert.equal(listOnlyExitCode({ processed: 3 }), 0, 'a reading run is not judged here')
  await backfillRun({ DETAIL_FIN_PERIODS: '5', DETAIL_FIN_TICKERS: '6740,7012' })
  assert.deepEqual(fake.dates, [TODAY])
  assert.equal(fake.downloads.length, 11)
  for (const ticker of ['6740', '7012']) assert.equal((await checkpointRow('detailed_financial_periods', ticker))?.status, 'complete')
  // FORCE with a list-only run takes every list again and still reads no document.
  await backfillRun({ DETAIL_FIN_PERIODS: '5', DETAIL_FIN_TICKERS: '6740,7012', DETAIL_FIN_INDEX_ONLY: '1', DETAIL_FIN_FORCE: '1' })
  assert.deepEqual(fake.dates, DATES)
  assert.deepEqual(fake.downloads, [])
  return {
    defaultDownloads: 3,
    stoppedAfter: 3,
    periodStatuses: second.periodStatuses,
    reusedDates: second.reusedDates,
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error))
  process.exitCode = 1
})

// 7. The numbers kept per document (DETAIL_FIN_ARCHIVE_DIR): read again, they give what the filing gives.
const SYNTHETIC = `<?xml version="1.0" encoding="UTF-8"?>
<xbrli:xbrl xmlns:xbrli="http://www.xbrl.org/2003/instance" xmlns:xbrldi="http://xbrl.org/2006/xbrldi"
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:iso4217="http://www.xbrl.org/2003/iso4217"
  xmlns:jppfs_cor="http://disclosure.edinet-fsa.go.jp/taxonomy/jppfs/2025-11-01/jppfs_cor"
  xmlns:jpcrp_cor="http://disclosure.edinet-fsa.go.jp/taxonomy/jpcrp/2025-11-01/jpcrp_cor"
  xmlns:jpdei_cor="http://disclosure.edinet-fsa.go.jp/taxonomy/jpdei/2013-08-31/jpdei_cor"
  xmlns:jpcrp030000-asr_E00001-000="http://disclosure.edinet-fsa.go.jp/jpcrp030000/asr/001/E00001-000/2026-03-31/01/2026-06-25">
  <xbrli:context id="CurrentYearDuration"><xbrli:entity><xbrli:identifier scheme="http://disclosure.edinet-fsa.go.jp">E00001-000</xbrli:identifier></xbrli:entity>
    <xbrli:period><xbrli:startDate>2025-04-01</xbrli:startDate><xbrli:endDate>2026-03-31</xbrli:endDate></xbrli:period></xbrli:context>
  <xbrli:context id="CurrentYearInstant"><xbrli:entity><xbrli:identifier scheme="http://disclosure.edinet-fsa.go.jp">E00001-000</xbrli:identifier></xbrli:entity>
    <xbrli:period><xbrli:instant>2026-03-31</xbrli:instant></xbrli:period></xbrli:context>
  <xbrli:context id="CurrentYearDuration_NonConsolidatedMember"><xbrli:entity><xbrli:identifier scheme="http://disclosure.edinet-fsa.go.jp">E00001-000</xbrli:identifier>
    <xbrli:segment><xbrldi:explicitMember dimension="jppfs_cor:ConsolidatedOrNonConsolidatedAxis">jppfs_cor:NonConsolidatedMember</xbrldi:explicitMember></xbrli:segment></xbrli:entity>
    <xbrli:period><xbrli:startDate>2025-04-01</xbrli:startDate><xbrli:endDate>2026-03-31</xbrli:endDate></xbrli:period></xbrli:context>
  <xbrli:context id="CurrentYearDuration_A"><xbrli:entity><xbrli:identifier scheme="http://disclosure.edinet-fsa.go.jp">E00001-000</xbrli:identifier>
    <xbrli:segment><xbrldi:explicitMember dimension="jpcrp_cor:OperatingSegmentsAxis">jpcrp030000-asr_E00001-000:AReportableSegmentMember</xbrldi:explicitMember>
    <xbrldi:typedMember dimension="jpcrp030000-asr_E00001-000:BranchAxis"><jpcrp030000-asr_E00001-000:Code>  12 </jpcrp030000-asr_E00001-000:Code></xbrldi:typedMember></xbrli:segment></xbrli:entity>
    <xbrli:period><xbrli:startDate>2025-04-01</xbrli:startDate><xbrli:endDate>2026-03-31</xbrli:endDate></xbrli:period></xbrli:context>
  <xbrli:context id="TextOnly"><xbrli:entity><xbrli:identifier scheme="http://disclosure.edinet-fsa.go.jp">E00001-000</xbrli:identifier></xbrli:entity>
    <xbrli:period><xbrli:forever/></xbrli:period></xbrli:context>
  <xbrli:unit id="JPY"><xbrli:measure>iso4217:JPY</xbrli:measure></xbrli:unit>
  <xbrli:unit id="JPYPerShares"><xbrli:divide><xbrli:unitNumerator><xbrli:measure>iso4217:JPY</xbrli:measure></xbrli:unitNumerator>
    <xbrli:unitDenominator><xbrli:measure>xbrli:shares</xbrli:measure></xbrli:unitDenominator></xbrli:divide></xbrli:unit>
  <jpdei_cor:AccountingStandardsDEI contextRef="CurrentYearDuration">Japan GAAP</jpdei_cor:AccountingStandardsDEI>
  <jpdei_cor:WhetherConsolidatedFinancialStatementsArePreparedDEI contextRef="CurrentYearDuration">true</jpdei_cor:WhetherConsolidatedFinancialStatementsArePreparedDEI>
  <jpdei_cor:FilerNameInJapaneseDEI contextRef="CurrentYearDuration">A&amp;B &lt;株式会社&gt;</jpdei_cor:FilerNameInJapaneseDEI>
  <jpcrp_cor:BusinessResultsOfGroupTextBlock contextRef="TextOnly">&lt;p&gt;長い文章&lt;/p&gt;</jpcrp_cor:BusinessResultsOfGroupTextBlock>
  <jppfs_cor:NetSales contextRef="CurrentYearDuration" unitRef="JPY" decimals="-6">1000000000</jppfs_cor:NetSales>
  <jppfs_cor:NetSales contextRef="CurrentYearDuration_NonConsolidatedMember" unitRef="JPY" decimals="-6">400000000</jppfs_cor:NetSales>
  <jppfs_cor:NetSales contextRef="CurrentYearDuration_A" unitRef="JPY" decimals="-6">300000000</jppfs_cor:NetSales>
  <jpcrp_cor:DescriptionOfBusinessTextBlock contextRef="CurrentYearDuration"><![CDATA[<p>事業の内容</p>]]></jpcrp_cor:DescriptionOfBusinessTextBlock>
  <jppfs_cor:Assets contextRef="CurrentYearInstant" unitRef="JPY" decimals="-6">5000000000</jppfs_cor:Assets>
  <jppfs_cor:DeferredAssets contextRef="CurrentYearInstant" unitRef="JPY" xsi:nil="true"/>
  <jpcrp_cor:DividendPaidPerShareSummaryOfBusinessResults contextRef="CurrentYearDuration" unitRef="JPYPerShares" decimals="INF">12.5</jpcrp_cor:DividendPaidPerShareSummaryOfBusinessResults>
  <jpcrp030000-asr_E00001-000:CompanySpecificExpenses contextRef="CurrentYearDuration" unitRef="JPY" decimals="0">-123</jpcrp030000-asr_E00001-000:CompanySpecificExpenses>
</xbrli:xbrl>
`
const REBOUND = `<?xml version="1.0" encoding="UTF-8"?>
<xbrli:xbrl xmlns:xbrli="http://www.xbrl.org/2003/instance" xmlns:iso4217="http://www.xbrl.org/2003/iso4217" xmlns:a="urn:a1"
  xmlns:jpdei_cor="http://disclosure.edinet-fsa.go.jp/taxonomy/jpdei/2013-08-31/jpdei_cor">
  <xbrli:context id="CurrentYearDuration"><xbrli:entity><xbrli:identifier scheme="http://disclosure.edinet-fsa.go.jp">E00002-000</xbrli:identifier></xbrli:entity>
    <xbrli:period><xbrli:startDate>2025-04-01</xbrli:startDate><xbrli:endDate>2026-03-31</xbrli:endDate></xbrli:period></xbrli:context>
  <xbrli:unit id="JPY"><xbrli:measure>iso4217:JPY</xbrli:measure></xbrli:unit>
  <jpdei_cor:AccountingStandardsDEI contextRef="CurrentYearDuration">IFRS</jpdei_cor:AccountingStandardsDEI>
  <a:X contextRef="CurrentYearDuration" unitRef="JPY" decimals="0">1</a:X>
  <a:X xmlns:a="urn:a2" contextRef="CurrentYearDuration" unitRef="JPY" decimals="0">2</a:X>
  <Y xmlns="urn:d1" contextRef="CurrentYearDuration" unitRef="JPY" decimals="0">3</Y>
  <Y xmlns="urn:d2" contextRef="CurrentYearDuration" unitRef="JPY" decimals="0">4</Y>
</xbrli:xbrl>
`
const archiveDocument = (documentId: string) => ({
  ticker: '0000', documentId, disclosureId: documentId, publishedAt: '2026-06-30T00:00:00', periodEnd: '2026-03-31', documentType: '120',
})
function sameAsFiling(original: XbrlFactReader, documentId: string) {
  const again = new XbrlFactReader(buildNumericXbrlArchive(original, documentId))
  // Every namespace the filing's root declares is declared again (iso4217 and the prefixes used only in
  // dimensions included), with the same meaning.
  for (const [prefix, uri] of Object.entries(original.namespaces)) assert.equal(again.namespaces[prefix], uri, `${documentId}: xmlns:${prefix}`)
  assert.deepEqual(again.facts, original.facts.filter(isArchivedFact), `${documentId}: facts`)
  assert.deepEqual([...again.contexts], [...original.contexts], `${documentId}: contexts`)
  assert.deepEqual([...again.units], [...original.units], `${documentId}: units`)
  const parsed = parseEdinetDetailedFinancialFacts(original, archiveDocument(documentId))
  assert.deepEqual(parseEdinetDetailedFinancialFacts(again, archiveDocument(documentId)), parsed, `${documentId}: parsed`)
  assert.deepEqual(analyzeDetailedConceptGaps(again, parsed), analyzeDetailedConceptGaps(original, parsed), `${documentId}: gaps`)
  return again
}
async function factRows(ticker: string) {
  return (await client.execute({
    sql: `SELECT fact_id, metric, value, unit, period_end, consolidation_scope, accounting_standard, correction_status,
            source_concept, context_ref, dimensions_json, disclosure_id, document_id
          FROM detailed_financial_facts WHERE ticker = ? ORDER BY fact_id`,
    args: [ticker],
  })).rows.map((item) => ({ ...item }))
}

// --- Lines of the same meaning, and parts kept as filed ---------------------------------------------------
// Element names seen in the trial of about 100 companies (2026-12-27) for lines the earlier names missed:
// construction, shipping and IFRS payables, operating receivables, a net short-term loans line, IFRS dividends to
// owners of the parent. Each comes after the earlier names, so a filing that has both keeps the earlier value.
function checkAddedLines() {
  const document = (standard: string, facts: string) => new XbrlFactReader(`<?xml version="1.0" encoding="UTF-8"?>
<xbrli:xbrl xmlns:xbrli="http://www.xbrl.org/2003/instance" xmlns:iso4217="http://www.xbrl.org/2003/iso4217" xmlns:dei="urn:dei" xmlns:c="urn:c">
  <xbrli:context id="CurrentYearInstant"><xbrli:entity><xbrli:identifier scheme="x">E00002</xbrli:identifier></xbrli:entity><xbrli:period><xbrli:instant>2026-03-31</xbrli:instant></xbrli:period></xbrli:context>
  <xbrli:context id="CurrentYearDuration"><xbrli:entity><xbrli:identifier scheme="x">E00002</xbrli:identifier></xbrli:entity><xbrli:period><xbrli:startDate>2025-04-01</xbrli:startDate><xbrli:endDate>2026-03-31</xbrli:endDate></xbrli:period></xbrli:context>
  <xbrli:unit id="JPY"><xbrli:measure>iso4217:JPY</xbrli:measure></xbrli:unit>
  <dei:AccountingStandardsDEI contextRef="CurrentYearInstant">${standard}</dei:AccountingStandardsDEI>
${facts}
</xbrli:xbrl>`)
  const fact = (name: string, value: number, kind: 'Instant' | 'Duration') => `  <c:${name} contextRef="CurrentYear${kind}" unitRef="JPY" decimals="-6">${value}</c:${name}>`
  const read = (standard: string, facts: string[]) => {
    const values = new Map<string, number[]>()
    for (const item of parseEdinetDetailedFinancialFacts(document(standard, facts.join('\n')), {
      ticker: '2222', documentId: 'DOC-ADDED', publishedAt: '2026-06-19T15:00:00', periodEnd: '2026-03-31', documentType: '120',
    })) values.set(item.metric, [...(values.get(item.metric) ?? []), item.value])
    return (metric: string) => {
      const found = values.get(metric) ?? []
      assert.ok(found.length <= 1, `${metric} read twice`)
      return found[0]
    }
  }
  // Each added name alone is read as its line.
  const alone: Array<[string, string, 'Instant' | 'Duration', string]> = [
    ['Japan GAAP', 'NotesPayableAccountsPayableForConstructionContractsAndOtherCNS', 'Instant', 'accounts_payable'],
    ['Japan GAAP', 'AccountsPayableForConstructionContractsCNS', 'Instant', 'accounts_payable'],
    ['Japan GAAP', 'NotesAndOperatingAccountsPayableTrade', 'Instant', 'accounts_payable'],
    ['IFRS', 'TradePayablesCLIFRS', 'Instant', 'accounts_payable'],
    ['Japan GAAP', 'DecreaseIncreaseInOperatingReceivablesOpeCF', 'Duration', 'change_in_trade_receivables'],
    ['IFRS', 'DecreaseIncreaseInTradeReceivables2OpeCFIFRS', 'Duration', 'change_in_trade_receivables'],
    ['Japan GAAP', 'IncreaseDecreaseInShortTermLoansPayableFinCF', 'Duration', 'short_term_borrowings_net_change'],
    ['IFRS', 'DividendsPaidToOwnersOfParentFinCFIFRS', 'Duration', 'dividends_paid'],
    ['Japan GAAP', 'NotesReceivableAccountsReceivableFromCompletedConstructionContractsAndOtherCNS', 'Instant', 'accounts_receivable'],
    ['Japan GAAP', 'AccountsReceivableTradeAndContractAssets', 'Instant', 'accounts_receivable'],
    ['IFRS', 'TradeReceivablesCAIFRS', 'Instant', 'accounts_receivable'],
    ['IFRS', 'TradeReceivables2CAIFRS', 'Instant', 'accounts_receivable'],
    ['Japan GAAP', 'SellingGeneralAndAdministrativeExpensesGAS', 'Duration', 'selling_general_admin_expenses'],
  ]
  for (const [standard, name, kind, metric] of alone) {
    const value = metric === 'dividends_paid' ? -7_000_000 : 7_000_000
    assert.equal(read(standard, [fact(name, value, kind)])(metric), value, `${name} alone must be read as ${metric}`)
  }
  // With an earlier name in the same statement, the earlier one keeps its value.
  const both: Array<[string, string, string, 'Instant' | 'Duration', string]> = [
    ['Japan GAAP', 'NotesAndAccountsPayableTrade', 'NotesPayableAccountsPayableForConstructionContractsAndOtherCNS', 'Instant', 'accounts_payable'],
    ['Japan GAAP', 'AccountsPayableTrade', 'NotesAndOperatingAccountsPayableTrade', 'Instant', 'accounts_payable'],
    ['IFRS', 'TradeAndOtherPayablesCLIFRS', 'TradePayablesCLIFRS', 'Instant', 'accounts_payable'],
    ['Japan GAAP', 'DecreaseIncreaseInNotesAndAccountsReceivableTradeOpeCF', 'DecreaseIncreaseInOperatingReceivablesOpeCF', 'Duration', 'change_in_trade_receivables'],
    ['IFRS', 'DecreaseIncreaseInTradeReceivablesOpeCFIFRS', 'DecreaseIncreaseInTradeReceivables2OpeCFIFRS', 'Duration', 'change_in_trade_receivables'],
    ['Japan GAAP', 'NetIncreaseDecreaseInShortTermLoansPayableFinCF', 'IncreaseDecreaseInShortTermLoansPayableFinCF', 'Duration', 'short_term_borrowings_net_change'],
    ['IFRS', 'DividendsPaidFinCFIFRS', 'DividendsPaidToOwnersOfParentFinCFIFRS', 'Duration', 'dividends_paid'],
    ['Japan GAAP', 'AccountsReceivableTrade', 'NotesReceivableAccountsReceivableFromCompletedConstructionContractsAndOtherCNS', 'Instant', 'accounts_receivable'],
    ['Japan GAAP', 'AccountsReceivableTrade', 'AccountsReceivableTradeAndContractAssets', 'Instant', 'accounts_receivable'],
    ['IFRS', 'TradeAndOtherReceivablesCAIFRS', 'TradeReceivablesCAIFRS', 'Instant', 'accounts_receivable'],
    ['IFRS', 'TradeReceivables2AssetsIFRS', 'TradeReceivables2CAIFRS', 'Instant', 'accounts_receivable'],
    ['Japan GAAP', 'SellingGeneralAndAdministrativeExpenses', 'SellingGeneralAndAdministrativeExpensesGAS', 'Duration', 'selling_general_admin_expenses'],
  ]
  for (const [standard, earlier, added, kind, metric] of both) {
    const value = read(standard, [fact(added, -9_000_000, kind), fact(earlier, -1_000_000, kind)])(metric)
    assert.equal(value, -1_000_000, `${metric}: ${earlier} must win over ${added}`)
  }
  // Parts are their own items, as filed. No total is made from them, and the existing items are not built from them.
  const parts = read('Japan GAAP', [
    fact('MerchandiseAndFinishedGoods', 30_000_000, 'Instant'), fact('WorkInProcess', 20_000_000, 'Instant'),
    fact('RawMaterialsAndSupplies', 10_000_000, 'Instant'),
    fact('IncreaseInShortTermLoansPayableFinCF', 50_000_000, 'Duration'), fact('DecreaseInShortTermLoansPayableFinCF', -40_000_000, 'Duration'),
    fact('PurchaseOfNoncurrentAssetsInvCF', -25_000_000, 'Duration'),
  ])
  assert.equal(parts('merchandise_and_finished_goods'), 30_000_000)
  assert.equal(parts('work_in_process'), 20_000_000)
  assert.equal(parts('raw_materials_and_supplies'), 10_000_000)
  assert.equal(parts('proceeds_from_short_term_borrowings'), 50_000_000)
  assert.equal(parts('repayments_of_short_term_borrowings'), -40_000_000)
  assert.equal(parts('purchase_of_noncurrent_assets'), -25_000_000)
  for (const metric of ['inventories', 'short_term_borrowings_net_change', 'capex', 'capex_property_plant_equipment', 'capex_intangible_assets']) {
    assert.equal(parts(metric), undefined, `${metric} must not be made from parts`)
  }
  // Version 6: the other inventory lines of the 149 kept balance sheets, each its own part; the construction names
  // (CNS) are not merged into the general ones. Values of the filings named (consolidated, latest year end).
  const inventoryLines: Array<[string, string, number]> = [
    ['Merchandise', 'merchandise', 11_855_000], // 2656, S100YLWG
    ['FinishedGoods', 'finished_goods', 334_000_000], // 1848, S100YG4M
    ['RawMaterials', 'raw_materials', 1_573_000_000], // 6458, S100Y1I3
    ['Supplies', 'supplies', 323_000], // 3981, S100XUQE
    ['CostsOnUncompletedConstructionContractsCNS', 'costs_on_uncompleted_construction_contracts', 132_000_000], // 1848, S100YG4M
    ['RawMaterialsAndSuppliesCNS', 'raw_materials_and_supplies_construction', 280_000_000], // 1848, S100YG4M
    ['RealEstateForSale', 'real_estate_for_sale', 7_780_611_000], // 1420, S100YGLY
    ['RealEstateForSaleInProcess', 'real_estate_for_sale_in_process', 22_059_297_000], // 1420, S100YGLY
    ['RealEstateForSaleCNS', 'real_estate_for_sale_construction', 17_244_000_000], // 1720, S100YFDZ
    ['OtherInventories', 'other_inventories', 188_960_000], // 1420, S100YGLY
  ]
  const lines = read('Japan GAAP', [...inventoryLines.map(([name, , value]) => fact(name, value, 'Instant')),
    fact('RawMaterialsAndSupplies', 7_000_000, 'Instant'), fact('MerchandiseAndFinishedGoods', 8_000_000, 'Instant')])
  for (const [name, metric, value] of inventoryLines) assert.equal(lines(metric), value, `${name} as filed`)
  assert.equal(lines('raw_materials_and_supplies'), 7_000_000, 'the general line keeps its own value beside the construction one')
  assert.equal(lines('merchandise_and_finished_goods'), 8_000_000, 'the combined line keeps its own value beside its parts')
  // Without the separate lines, the combined lines are not read into them.
  const combined = read('Japan GAAP', [fact('MerchandiseAndFinishedGoods', 8_000_000, 'Instant'), fact('RawMaterialsAndSupplies', 7_000_000, 'Instant')])
  for (const [, metric] of inventoryLines) assert.equal(combined(metric), undefined, `${metric} must not be read from a combined line`)
  assert.equal(lines('inventories'), undefined, 'no total is made from the parts')

  // 営業収入 beside 売上高 (9846, S100Y4A4, consolidated 2026-02): its own item, never added to 売上高, and
  // 売上高 ＋ 営業収入 − 売上原価 − 販管費 ＝ 営業利益. 営業収益 (売上高 ＋ 営業収入, filed in its segment note) stays out.
  const revenue = read('Japan GAAP', [fact('NetSales', 56_016_467_000, 'Duration'), fact('OperatingRevenue2', 3_223_754_000, 'Duration'),
    fact('OperatingRevenue1', 59_240_222_000, 'Duration'), fact('CostOfSales', 40_249_102_000, 'Duration'),
    fact('SellingGeneralAndAdministrativeExpenses', 16_806_077_000, 'Duration'), fact('OperatingIncome', 2_185_042_000, 'Duration')])
  assert.equal(revenue('filed_revenue'), 56_016_467_000)
  assert.equal(revenue('operating_revenue_other_than_sales'), 3_223_754_000)
  assert.equal(revenue('filed_revenue')! + revenue('operating_revenue_other_than_sales')! - revenue('cost_of_sales')!
    - revenue('selling_general_admin_expenses')!, revenue('filed_operating_income'))
  // 9869 (S100ZNK3) files その他の営業収入 and その他の原価 under other names, and 営業収益 as their total with 売上高:
  // neither is read as 営業収入, so nothing is counted twice.
  const kato = read('Japan GAAP', [fact('NetSales', 1_208_582_000_000, 'Duration'), fact('OtherOperatingRevenue1RevOA', 36_419_000_000, 'Duration'),
    fact('OperatingRevenue1', 1_245_002_000_000, 'Duration')])
  assert.deepEqual([kato('filed_revenue'), kato('operating_revenue_other_than_sales')], [1_208_582_000_000, undefined])
  const ifrs = read('IFRS', [
    fact('ProceedsFromShortTermBorrowingsFinCFIFRS', 60_000_000, 'Duration'), fact('RepaymentsOfShortTermBorrowingsFinCFIFRS', -45_000_000, 'Duration'),
  ])
  assert.equal(ifrs('proceeds_from_short_term_borrowings'), 60_000_000)
  assert.equal(ifrs('repayments_of_short_term_borrowings'), -45_000_000)
  assert.equal(ifrs('short_term_borrowings_net_change'), undefined)
  // Trade receivables and payables over several lines: each line is its own part; the whole keeps its one line
  // (the earliest name filed) and is never their sum.
  const trade = read('Japan GAAP', [
    fact('NotesReceivableTrade', 1_000_000, 'Instant'), fact('AccountsReceivableTrade', 2_000_000, 'Instant'),
    fact('ContractAssets', 3_000_000, 'Instant'), fact('ElectronicallyRecordedMonetaryClaimsOperatingCA', 4_000_000, 'Instant'),
    fact('NotesPayableTrade', 5_000_000, 'Instant'), fact('AccountsPayableTrade', 6_000_000, 'Instant'),
    fact('AccountsPayableForConstructionContractsCNS', 7_000_000, 'Instant'), fact('ElectronicallyRecordedObligationsOperatingCL', 8_000_000, 'Instant'),
  ])
  const tradeParts: Array<[string, number]> = [['notes_receivable_trade', 1_000_000], ['accounts_receivable_trade', 2_000_000],
    ['contract_assets', 3_000_000], ['electronically_recorded_monetary_claims', 4_000_000], ['notes_payable_trade', 5_000_000],
    ['accounts_payable_trade', 6_000_000], ['accounts_payable_for_construction_contracts', 7_000_000], ['electronically_recorded_obligations', 8_000_000]]
  for (const [metric, value] of tradeParts) assert.equal(trade(metric), value, `${metric} as filed`)
  assert.equal(trade('accounts_receivable'), 2_000_000, 'the whole keeps its one line, not the sum of the parts')
  assert.equal(trade('accounts_payable'), 6_000_000, 'the whole keeps its one line, not the sum of the parts')
  const ifrsTrade = read('IFRS', [fact('TradeAndOtherReceivablesCAIFRS', 9_000_000, 'Instant'), fact('ContractAssetsCAIFRS', 3_000_000, 'Instant')])
  assert.equal(ifrsTrade('contract_assets'), 3_000_000)
  assert.equal(ifrsTrade('accounts_receivable'), 9_000_000)

  // Statement totals of version 5 that the nine excerpts do not carry, with the values of the filings named.
  // 売上高 is the top line where it is filed (9869, S100ZNK3, also files 営業収益 = 売上高 + other operating revenue);
  // 営業収益 only where there is no 売上高 (3003, S100XR5L).
  const salesFirst = read('Japan GAAP', [fact('NetSales', 1_208_582_000_000, 'Duration'), fact('OperatingRevenue1', 1_245_002_000_000, 'Duration')])
  assert.equal(salesFirst('filed_revenue'), 1_208_582_000_000)
  const topLines: Array<[string, string, number]> = [
    ['Japan GAAP', 'OperatingRevenue1', 727_447_000_000], // 3003, S100XR5L
    ['Japan GAAP', 'OperatingRevenueELE', 220_177_000_000], // 9511, S100YGEA
    ['Japan GAAP', 'ShippingBusinessRevenueAndOtherOperatingRevenueWAT', 229_784_000_000], // 9110, S100YCN8
    ['IFRS', 'NetSalesIFRS', 969_992_000_000], // 4911, S100XSCU
  ]
  for (const [standard, name, value] of topLines) assert.equal(read(standard, [fact(name, value, 'Duration')])('filed_revenue'), value, name)
  // HOYA's 収益合計 (Revenue2IFRS, 670,325) adds finance and other income to 売上収益 (661,466; S100O6IV): never the top line.
  assert.equal(read('IFRS', [fact('RevenueIFRS', 661_466_000_000, 'Duration'), fact('Revenue2IFRS', 670_325_000_000, 'Duration')])('filed_revenue'), 661_466_000_000)
  assert.equal(read('IFRS', [fact('Revenue2IFRS', 670_325_000_000, 'Duration')])('filed_revenue'), undefined)
  // Lines after the net change, summed (3003, S100XR5L: newly consolidated +52, excluded from consolidation -851).
  const scope = read('Japan GAAP', [fact('IncreaseInCashAndCashEquivalentsFromNewlyConsolidatedSubsidiaryCCE', 52_000_000, 'Duration'),
    fact('DecreaseInCashAndCashEquivalentsResultingFromExclusionOfSubsidiariesFromConsolidationCCE', -851_000_000, 'Duration')])
  assert.equal(scope('other_changes_in_cash'), -799_000_000)
  // The cash-flow statement's cash is never cash and deposits (7201, S100YH2B), unlike the existing cash item.
  const deposits = read('Japan GAAP', [fact('CashAndDeposits', 1_575_442_000_000, 'Instant')])
  assert.equal(deposits('cash_flow_statement_cash'), undefined)
  assert.equal(deposits('cash_and_cash_equivalents'), 1_575_442_000_000)
  // No consolidated statements, and an IFRS set beside the Japanese GAAP standalone ones (4494, S100Y6VZ, current
  // year): each value keeps the standard of its own element, so the two are never taken for one another.
  const standalone = parseEdinetDetailedFinancialFacts(new XbrlFactReader(`<?xml version="1.0" encoding="UTF-8"?>
<xbrli:xbrl xmlns:xbrli="http://www.xbrl.org/2003/instance" xmlns:xbrldi="http://xbrl.org/2006/xbrldi" xmlns:iso4217="http://www.xbrl.org/2003/iso4217"
  xmlns:jpdei_cor="urn:jpdei" xmlns:jppfs_cor="urn:jppfs" xmlns:jpigp_cor="urn:jpigp">
  <xbrli:context id="FilingDateInstant"><xbrli:entity><xbrli:identifier scheme="x">E00003</xbrli:identifier></xbrli:entity><xbrli:period><xbrli:instant>2026-06-26</xbrli:instant></xbrli:period></xbrli:context>
  <xbrli:context id="CurrentYearDuration_NonConsolidatedMember"><xbrli:entity><xbrli:identifier scheme="x">E00003</xbrli:identifier>
    <xbrli:segment><xbrldi:explicitMember dimension="jppfs_cor:ConsolidatedOrNonConsolidatedAxis">jppfs_cor:NonConsolidatedMember</xbrldi:explicitMember></xbrli:segment></xbrli:entity>
    <xbrli:period><xbrli:startDate>2025-04-01</xbrli:startDate><xbrli:endDate>2026-03-31</xbrli:endDate></xbrli:period></xbrli:context>
  <xbrli:unit id="JPY"><xbrli:measure>iso4217:JPY</xbrli:measure></xbrli:unit>
  <jpdei_cor:AccountingStandardsDEI contextRef="FilingDateInstant">IFRS</jpdei_cor:AccountingStandardsDEI>
  <jppfs_cor:OperatingIncome contextRef="CurrentYearDuration_NonConsolidatedMember" unitRef="JPY" decimals="-3">302276000</jppfs_cor:OperatingIncome>
  <jpigp_cor:OperatingProfitLossIFRS contextRef="CurrentYearDuration_NonConsolidatedMember" unitRef="JPY" decimals="-3">561509000</jpigp_cor:OperatingProfitLossIFRS>
</xbrli:xbrl>`), { ticker: '4494', documentId: 'DOC-STANDALONE', publishedAt: '2026-06-26T15:00:00', periodEnd: '2026-03-31', documentType: '120' })
    .filter((item) => item.metric === 'filed_operating_income')
    .map((item) => `${item.consolidationScope}:${item.accountingStandard}:${item.value}`).sort()
  assert.deepEqual(standalone, ['standalone:IFRS:561509000', 'standalone:JGAAP:302276000'])
  return { alone: alone.length, earlierWins: both.length, parts: 8 + inventoryLines.length + 1, tradeParts: tradeParts.length + 1, statementTotals: topLines.length + 6, operatingRevenue: 2 }
}

// --- Scope: REITs and the companies whose names only look like one ------------------------------------------
// Rows as ticker_universe holds them (J-Quants /equities/master: CoName, MktNm, S17Nm, S33Nm). Names: EDINET filer
// names without 「株式会社」 (document list; docIDs below). Markets and sectors: no record here (guessed); the
// rule is checked against the whole ticker_universe in production, read only.
function checkScope() {
  const row = (ticker: string, name: string, marketSegment: string, sector: string): UniverseTicker => ({
    ticker, name, marketSegment, sector17Name: sector, sector33Name: sector,
  })
  // Companies with 「リート」 in their names (コンクリート, フオームクリート, スパンクリート, アクリート) are read.
  const companies = [
    row('1730', '麻生フオームクリート', 'スタンダード', '建設業'), // S100OE2H
    row('4395', 'アクリート', 'グロース', '情報・通信業'), // S100NQL4
    row('5268', '旭コンクリート工業', 'スタンダード', 'ガラス・土石製品'), // S100OLSU
    row('5269', '日本コンクリート工業', 'プライム', 'ガラス・土石製品'), // S100OMES
    row('5277', 'スパンクリートコーポレーション', 'スタンダード', 'ガラス・土石製品'), // S100OF4K
  ]
  for (const company of companies) assert.equal(classifyScope(company).status, 'eligible', company.name)
  // Investment corporations (REITs and an infrastructure fund) are not, whatever their market or sector says,
  // and neither is a REIT name off the ordinary markets or in the sector 「その他」, or REIT as a market (constructed
  // rows 見本). Their securities codes are not in the EDINET list: the tickers are placeholders.
  const funds = [
    row('F1', 'ケネディクス商業リート投資法人', 'その他', 'その他'), // S100OCY9
    row('F2', 'ジャパンリアルエステイト投資法人', 'プライム', '不動産業'), // S100OFE3
    row('F3', '大和証券リビング投資法人', 'その他', 'その他'), // S100O9Z3 (「証券」 does not make it a financial company)
    row('F4', '東京インフラ・エネルギー投資法人', 'その他', 'その他'), // S100OATA
    row('F5', '見本リート', 'その他', 'その他'),
    row('F6', '見本ＲＥＩＴ', 'スタンダード', 'その他'),
    row('F7', '見本リート', '', ''),
    row('F8', '見本', 'REIT', 'その他'),
  ]
  for (const fund of funds) assert.equal(classifyScope(fund).status, 'reit', fund.name)
  return { companies: companies.length, funds: funds.length }
}

async function checkArchive() {
  // The real filings: what is kept reads back to the same numeric and DEI facts, contexts and units, and the
  // parser and the gap report give the same output.
  const fixtures = fs.readdirSync(path.join(process.cwd(), 'fixtures/edinet-money-flow'))
    .filter((name) => name.endsWith('.xbrl.gz')).map((name) => name.slice(0, -'.xbrl.gz'.length))
  for (const docID of fixtures) sameAsFiling(readFixture(docID), docID)

  // Text is left out; numbers are all kept: nil, company-specific, per segment, standalone, per share.
  const synthetic = new XbrlFactReader(SYNTHETIC)
  const kept = sameAsFiling(synthetic, 'S100TEST')
  assert.deepEqual(kept.facts.map((fact) => fact.localName), [
    'AccountingStandardsDEI', 'WhetherConsolidatedFinancialStatementsArePreparedDEI', 'FilerNameInJapaneseDEI',
    'NetSales', 'NetSales', 'NetSales', 'Assets', 'DeferredAssets', 'DividendPaidPerShareSummaryOfBusinessResults', 'CompanySpecificExpenses',
  ])
  assert.equal(kept.facts.find((fact) => fact.localName === 'FilerNameInJapaneseDEI')?.value, 'A&B <株式会社>')
  assert.equal(kept.facts.find((fact) => fact.localName === 'DeferredAssets')?.isNil, true)
  assert.equal(kept.contexts.get('CurrentYearDuration_A')?.dimensions[1]?.member, '12')
  assert.ok(kept.contexts.has('TextOnly'), 'a context used only by text is kept')
  // A prefix bound to another namespace lower down, and two default namespaces: each fact keeps its own name.
  const rebound = new XbrlFactReader(REBOUND)
  const keptRebound = sameAsFiling(rebound, 'S100NSPC')
  assert.deepEqual(keptRebound.facts.filter((fact) => fact.unitRef != null).map((fact) => `${fact.qname} ${fact.namespaceUri} ${fact.value}`), [
    'a:X urn:a1 1', 'a:X urn:a2 2', 'Y urn:d1 3', 'Y urn:d2 4',
  ])

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'xbrl-archive-'))
  try {
    // Written whole under its final name, nothing else left behind; read back as written.
    const xml = buildNumericXbrlArchive(synthetic, 'S100TEST')
    const written = writeNumericXbrlArchive(directory, 'S100TEST', xml)
    assert.deepEqual(fs.readdirSync(directory), ['S100TEST.xbrl.gz'])
    const read = readNumericXbrlArchive(directory, 'S100TEST')
    assert.ok(read.found)
    assert.equal(read.xml, xml)
    assert.equal(read.sha256, written.sha256)
    assert.equal(read.sourceFacts, synthetic.facts.length)
    // A file cut short, another document's file, a file without its end and a temporary file are never used.
    const whole = fs.readFileSync(path.join(directory, 'S100TEST.xbrl.gz'))
    fs.writeFileSync(path.join(directory, 'S100CUT1.xbrl.gz'), whole.subarray(0, Math.floor(whole.length / 2)))
    fs.writeFileSync(path.join(directory, 'S100OTHR.xbrl.gz'), whole)
    fs.writeFileSync(path.join(directory, 'S100NEND.xbrl.gz'), zlib.gzipSync(xml.replace('documentId=S100TEST', 'documentId=S100NEND').replace(/<\/xbrli:xbrl>\n$/, '')))
    fs.writeFileSync(path.join(directory, 'S100TEMP.xbrl.gz.1.a.tmp'), whole)
    const rejected = (documentId: string) => {
      const result = readNumericXbrlArchive(directory, documentId)
      assert.equal(result.found, false, documentId)
      return result.found ? null : result.rejected
    }
    assert.match(rejected('S100CUT1') ?? '', /^gzip/)
    assert.equal(rejected('S100OTHR'), 'header')
    assert.equal(rejected('S100NEND'), 'end')
    assert.equal(rejected('S100TEMP'), null)
    assert.throws(() => readNumericXbrlArchive(directory, '../S100TEST'), /not a document id/)
    // Its size is looked at before it is read: a file over the limit, or not a plain file, is not read.
    const tooLarge = readNumericXbrlArchive(directory, 'S100TEST', whole.length - 1)
    assert.ok(!tooLarge.found && /^size: /.test(tooLarge.rejected ?? ''), 'a file over the size limit is not read')
    assert.ok(readNumericXbrlArchive(directory, 'S100TEST', whole.length).found, 'a file at the limit is read')
    fs.mkdirSync(path.join(directory, 'S100DIRX.xbrl.gz'))
    assert.equal(rejected('S100DIRX'), 'not a file')
    // A link to a whole kept copy is not followed, and a pipe does not block the open.
    fs.writeFileSync(path.join(directory, 'outside.gz'), zlib.gzipSync(xml.replace('documentId=S100TEST', 'documentId=S100LINK')))
    fs.symlinkSync(path.join(directory, 'outside.gz'), path.join(directory, 'S100LINK.xbrl.gz'))
    assert.equal(rejected('S100LINK'), 'not a file')
    execFileSync('mkfifo', [path.join(directory, 'S100FIFO.xbrl.gz')])
    assert.equal(rejected('S100FIFO'), 'not a file')
    // Temporary files left by a stopped run are removed once an hour old: only this module's own names, only
    // plain files. A younger one may be in the middle of being written, so it stays.
    const temporaries = path.join(directory, 'temporaries')
    fs.mkdirSync(temporaries)
    const uuid = '0f8fad5b-d9cb-469f-a165-70867728950e'
    const now = Date.now()
    const aged = (name: string, ageMs: number, content: string | null = 'partial') => {
      const file = path.join(temporaries, name)
      if (content === null) fs.mkdirSync(file)
      else fs.writeFileSync(file, content)
      fs.utimesSync(file, new Date(now - ageMs), new Date(now - ageMs))
      return file
    }
    aged(`S100OLD1.xbrl.gz.123.${uuid}.tmp`, STALE_TEMPORARY_MS)
    aged(`S100NEW1.xbrl.gz.123.${uuid}.tmp`, STALE_TEMPORARY_MS - 60_000)
    aged('S100OLD2.xbrl.gz', 2 * STALE_TEMPORARY_MS, 'a kept copy')
    aged('S100OLD3.xbrl.gz.1.a.tmp', 2 * STALE_TEMPORARY_MS)
    aged('notes.tmp', 2 * STALE_TEMPORARY_MS)
    aged(`S100DIR1.xbrl.gz.123.${uuid}.tmp`, 2 * STALE_TEMPORARY_MS, null)
    const target = aged('target.txt', 2 * STALE_TEMPORARY_MS, 'not ours')
    fs.symlinkSync(target, path.join(temporaries, `S100LNK1.xbrl.gz.123.${uuid}.tmp`))
    assert.equal(removeStaleArchiveTemporaries(temporaries, now), 1)
    assert.deepEqual(fs.readdirSync(temporaries).sort(), [
      `S100DIR1.xbrl.gz.123.${uuid}.tmp`, `S100LNK1.xbrl.gz.123.${uuid}.tmp`, `S100NEW1.xbrl.gz.123.${uuid}.tmp`,
      'S100OLD2.xbrl.gz', 'S100OLD3.xbrl.gz.1.a.tmp', 'notes.tmp', 'target.txt',
    ])
    assert.equal(fs.readFileSync(target, 'utf8'), 'not ours', 'a link is not followed')
    assert.equal(removeStaleArchiveTemporaries(path.join(directory, 'absent'), now), 0, 'no folder yet: nothing to remove')

    // The two linkbases taken from the zip are those of the filing's XBRL (same name with _pre.xml or _lab.xml),
    // the Japanese labels only: not the English ones, not the auditor's. Names as in the zip of S100XGYG.
    const stem = 'XBRL/PublicDoc/jpcrp030000-asr-001_E38728-000_2025-10-31_01_2026-01-28'
    const audit = 'XBRL/AuditDoc/jpaud-aar-cc-001_E38728-000_2025-10-31_01_2026-01-28'
    const bytesOf = (value: string) => new Uint8Array(Buffer.from(value, 'utf8'))
    const picked = pickEdinetPublicFiles({
      [`${stem}.xbrl`]: bytesOf(SYNTHETIC), [`${stem}_pre.xml`]: LINKBASE_BYTES.pre, [`${stem}_lab.xml`]: LINKBASE_BYTES.lab,
      [`${stem}_lab-en.xml`]: bytesOf('english labels'), [`${stem}_cal.xml`]: bytesOf('calculation'),
      [`${audit}.xbrl`]: bytesOf(SYNTHETIC.repeat(2)), [`${audit}_pre.xml`]: bytesOf('auditor presentation'),
    })
    assert.equal(picked?.xbrlName, `${stem}.xbrl`, 'the auditor\'s XBRL is not the filing')
    assert.deepEqual(picked?.linkbases, LINKBASE_BYTES)
    const otherName = pickEdinetPublicFiles({ [`${stem}.xbrl`]: bytesOf(SYNTHETIC), 'XBRL/PublicDoc/other_pre.xml': LINKBASE_BYTES.pre })
    assert.deepEqual(otherName?.linkbases, { pre: null, lab: null }, 'a linkbase of another name is not the filing\'s')
    assert.equal(pickEdinetPublicFiles({ [`${stem}_pre.xml`]: LINKBASE_BYTES.pre }), null, 'no XBRL: nothing')

    // Kept as filed, byte for byte, and read with the same checks as the numbers.
    const linkbaseDirectory = path.join(directory, 'linkbases')
    const pre = writeLinkbaseArchive(linkbaseDirectory, 'S100TEST', 'pre', LINKBASE_BYTES.pre)
    assert.equal(hasLinkbaseArchives(linkbaseDirectory, 'S100TEST'), false, 'one of two is not both')
    writeLinkbaseArchive(linkbaseDirectory, 'S100TEST', 'lab', LINKBASE_BYTES.lab)
    assert.deepEqual(fs.readdirSync(linkbaseDirectory).sort(), ['S100TEST.lab.xml.gz', 'S100TEST.pre.xml.gz'])
    assert.equal(hasLinkbaseArchives(linkbaseDirectory, 'S100TEST'), true)
    for (const kind of ['pre', 'lab'] as const) {
      const keptLinkbase = readLinkbaseArchive(linkbaseDirectory, 'S100TEST', kind)
      assert.ok(keptLinkbase.found && keptLinkbase.content.equals(LINKBASE_BYTES[kind]), `${kind}: the bytes as filed`)
    }
    const preRead = readLinkbaseArchive(linkbaseDirectory, 'S100TEST', 'pre')
    assert.ok(preRead.found && preRead.sha256 === pre.sha256 && preRead.bytes === pre.bytes)
    assert.deepEqual(readLinkbaseArchive(linkbaseDirectory, 'S100NONE', 'pre'), { found: false, rejected: null })
    const preTooLarge = readLinkbaseArchive(linkbaseDirectory, 'S100TEST', 'pre', pre.bytes - 1)
    assert.ok(!preTooLarge.found && /^size: /.test(preTooLarge.rejected ?? ''))
    fs.symlinkSync(path.join(linkbaseDirectory, 'S100TEST.lab.xml.gz'), path.join(linkbaseDirectory, 'S100LINK.lab.xml.gz'))
    writeLinkbaseArchive(linkbaseDirectory, 'S100LINK', 'pre', LINKBASE_BYTES.pre)
    assert.deepEqual(readLinkbaseArchive(linkbaseDirectory, 'S100LINK', 'lab'), { found: false, rejected: 'not a file' })
    assert.equal(hasLinkbaseArchives(linkbaseDirectory, 'S100LINK'), false, 'a link is not taken for a kept linkbase')
    fs.writeFileSync(path.join(linkbaseDirectory, 'S100CUT2.pre.xml.gz'), fs.readFileSync(path.join(linkbaseDirectory, 'S100TEST.pre.xml.gz')).subarray(0, 20))
    assert.match((readLinkbaseArchive(linkbaseDirectory, 'S100CUT2', 'pre') as { rejected: string }).rejected, /^gzip/)
    assert.throws(() => writeLinkbaseArchive(linkbaseDirectory, '../S100TEST', 'pre', LINKBASE_BYTES.pre), /not a document id/)
    // Their temporary files are this module's own too: removed once an hour old.
    aged(`S100OLD4.pre.xml.gz.123.${uuid}.tmp`, STALE_TEMPORARY_MS)
    aged(`S100OLD5.lab.xml.gz.123.${uuid}.tmp`, STALE_TEMPORARY_MS)
    aged(`S100OLD6.lab-en.xml.gz.123.${uuid}.tmp`, STALE_TEMPORARY_MS)
    assert.equal(removeStaleArchiveTemporaries(temporaries, now), 2)
    assert.ok(fs.existsSync(path.join(temporaries, `S100OLD6.lab-en.xml.gz.123.${uuid}.tmp`)), 'not a name of this module')

    // The backfill keeps each document it downloads, and reads a kept one again without downloading it: the
    // stored rows are the same. A kept copy that does not read back whole is downloaded and kept again.
    const keptDirectory = path.join(directory, 'kept')
    // The counts of a run, the sizes left out (they depend on gzip).
    const counts = (result: Record<string, unknown>) => {
      const archive = result.archive as Record<string, unknown> & { linkbases: Record<string, number> }
      return { ...archive, bytesWritten: 0, linkbases: { ...archive.linkbases, bytesWritten: 0 } }
    }
    const noLinkbases = { written: 0, missing: 0, absent: 0, refetched: 0, bytesWritten: 0 }
    await clearBackfillTables()
    fake.extraRows = []
    const options = { DETAIL_FIN_PERIODS: '5', DETAIL_FIN_TICKERS: '6740', DETAIL_FIN_ARCHIVE_DIR: keptDirectory }
    const first = await backfillRun(options)
    const order = [...fake.downloads]
    assert.equal(fake.downloads.length, 5)
    assert.deepEqual(counts(first), { read: 0, written: 5, rejected: 0, errors: 0, bytesWritten: 0, temporariesRemoved: 0, linkbases: { ...noLinkbases, written: 10 } })
    for (const docID of order) assert.ok(hasLinkbaseArchives(keptDirectory, docID), `${docID}: both linkbases kept`)
    const firstLinkbases = (await checkpointRow('detailed_financial', order[0]))?.details.linkbases as Record<string, { sha256: string }>
    assert.equal(firstLinkbases.pre.sha256, createHash('sha256').update(fs.readFileSync(path.join(keptDirectory, `${order[0]}.pre.xml.gz`))).digest('hex'))
    const downloadedRows = await factRows('6740')
    const checkpoints = async () => (await client.execute(`SELECT checkpoint_key, status, source_rows, persisted_rows FROM financial_foundation_backfill_checkpoints
      WHERE checkpoint_type = 'detailed_financial' ORDER BY checkpoint_key`)).rows.map((item) => ({ ...item }))
    const downloadedCheckpoints = await checkpoints()
    assert.ok(downloadedRows.length > 0)
    // A run that reads documents first removes the temporary files a stopped run left (an hour old on its clock).
    const left = path.join(keptDirectory, `S100YH91.xbrl.gz.99.0f8fad5b-d9cb-469f-a165-70867728950e.tmp`)
    fs.writeFileSync(left, 'partial')
    fs.utimesSync(left, new Date(fake.clock - STALE_TEMPORARY_MS), new Date(fake.clock - STALE_TEMPORARY_MS))
    await clearBackfillTables()
    const second = await backfillRun(options)
    assert.equal((second.archive as Record<string, number>).temporariesRemoved, 1)
    assert.equal(fs.existsSync(left), false)
    assert.deepEqual(fake.downloads, [], 'read from the kept copies, not downloaded')
    assert.equal((second.archive as Record<string, number>).read, 5)
    assert.deepEqual(await factRows('6740'), downloadedRows)
    assert.deepEqual(await checkpoints(), downloadedCheckpoints)
    assert.equal((await checkpointRow('detailed_financial', 'S100YH91'))?.details.readFrom, 'archive')
    assert.equal((await checkpointRow('detailed_financial', 'S100YH91'))?.details.linkbases, 'kept')
    assert.deepEqual((second.archive as { linkbases: unknown }).linkbases, noLinkbases)
    assert.equal((await checkpointRow('detailed_financial_periods', '6740'))?.status, 'complete')
    const cut = path.join(keptDirectory, 'S100YH91.xbrl.gz')
    fs.writeFileSync(cut, fs.readFileSync(cut).subarray(0, 100))
    await clearBackfillTables()
    const third = await backfillRun(options)
    assert.deepEqual(fake.downloads, ['S100YH91'])
    assert.deepEqual(counts(third), { read: 4, written: 1, rejected: 1, errors: 0, bytesWritten: 0, temporariesRemoved: 0, linkbases: { ...noLinkbases, written: 2 } })
    assert.ok(readNumericXbrlArchive(keptDirectory, 'S100YH91').found)
    assert.deepEqual(await factRows('6740'), downloadedRows)
    assert.deepEqual(fs.readdirSync(keptDirectory).filter((name) => !/\.(xbrl|pre\.xml|lab\.xml)\.gz$/.test(name)), [], 'no temporary file is left')
    // A kept copy whose gzip, header and end are right but whose XML does not read is not used either: the
    // document is downloaded and kept again.
    const broken = path.join(keptDirectory, `${order[1]}.xbrl.gz`)
    fs.writeFileSync(broken, zlib.gzipSync(zlib.gunzipSync(fs.readFileSync(broken)).toString('utf8').replace('</xbrli:context>', '</xbrli:contex>')))
    await clearBackfillTables()
    const fourth = await backfillRun(options)
    assert.deepEqual(fake.downloads, [order[1]])
    assert.deepEqual(counts(fourth), { read: 4, written: 1, rejected: 1, errors: 0, bytesWritten: 0, temporariesRemoved: 0, linkbases: { ...noLinkbases, written: 2 } })
    const again = readNumericXbrlArchive(keptDirectory, order[1])
    assert.ok(again.found && new XbrlFactReader(again.xml).facts.length > 0)
    assert.deepEqual(await factRows('6740'), downloadedRows)
    // The stop time is checked before a kept copy is opened: the first document is downloaded (ten seconds on
    // the fake clock), the stop time passes, and the second one's kept copy (broken here) is not even opened.
    await client.execute(`DELETE FROM detailed_financial_facts`)
    await client.execute(`DELETE FROM financial_foundation_backfill_checkpoints WHERE checkpoint_type != 'detailed_financial_date'`)
    fs.rmSync(path.join(keptDirectory, `${order[0]}.xbrl.gz`))
    for (const docID of order.slice(1)) fs.writeFileSync(path.join(keptDirectory, `${docID}.xbrl.gz`), 'not a gzip file')
    const stoppedRun = await backfillRun({ ...options, DETAIL_FIN_STOP_AT: new Date(fake.clock + 5_000).toISOString() })
    assert.deepEqual(fake.downloads, [order[0]])
    assert.equal(stoppedRun.stopped, true)
    assert.equal((stoppedRun.archive as Record<string, number>).rejected, 0, 'the next kept copy was not opened after the stop time')
    await assert.rejects(backfillRun({ DETAIL_FIN_ARCHIVE_DIR: 'kept' }), /absolute/)

    // A zip without one of the two linkbases: recorded as missing, the document is read and its numbers kept.
    const linkedDirectory = path.join(directory, 'linked')
    const linked = { ...options, DETAIL_FIN_ARCHIVE_DIR: linkedDirectory }
    await clearBackfillTables()
    fake.withoutLab.add(order[2])
    const withMissing = await backfillRun(linked)
    fake.withoutLab.clear()
    assert.equal(fake.downloads.length, 5)
    assert.deepEqual(counts(withMissing), { read: 0, written: 5, rejected: 0, errors: 0, bytesWritten: 0, temporariesRemoved: 0, linkbases: { ...noLinkbases, written: 9, missing: 1 } })
    assert.equal((await checkpointRow('detailed_financial', order[2]))?.status, 'completed')
    assert.equal(((await checkpointRow('detailed_financial', order[2]))?.details.linkbases as Record<string, unknown>).lab, 'missing')
    assert.ok(readNumericXbrlArchive(linkedDirectory, order[2]).found && !hasLinkbaseArchives(linkedDirectory, order[2]))
    assert.deepEqual(await factRows('6740'), downloadedRows)
    // Read again as it is by default (counted as absent), or downloaded again when asked, so both are kept.
    await clearBackfillTables()
    const asItIs = await backfillRun(linked)
    assert.deepEqual(fake.downloads, [])
    assert.deepEqual((asItIs.archive as { linkbases: unknown }).linkbases, { ...noLinkbases, absent: 1 })
    assert.equal((await checkpointRow('detailed_financial', order[2]))?.details.linkbases, 'absent')
    await clearBackfillTables()
    const refetched = await backfillRun({ ...linked, DETAIL_FIN_REFETCH_MISSING_LINKBASES: '1' })
    assert.deepEqual(fake.downloads, [order[2]])
    assert.deepEqual(counts(refetched), { read: 4, written: 1, rejected: 0, errors: 0, bytesWritten: 0, temporariesRemoved: 0, linkbases: { ...noLinkbases, written: 2, refetched: 1 } })
    assert.ok(hasLinkbaseArchives(linkedDirectory, order[2]))
    assert.deepEqual(await factRows('6740'), downloadedRows)
    // A document already read by this version is skipped, unless asked: then one whose kept copy lacks a linkbase,
    // or keeps a broken one, is downloaded again.
    fs.rmSync(path.join(linkedDirectory, `${order[1]}.lab.xml.gz`))
    const labFile = path.join(linkedDirectory, `${order[3]}.lab.xml.gz`)
    fs.writeFileSync(labFile, fs.readFileSync(labFile).subarray(0, 10))
    assert.equal(hasLinkbaseArchives(linkedDirectory, order[3]), false, 'a cut file is not a kept linkbase')
    await backfillRun(linked)
    assert.deepEqual(fake.downloads, [], 'read already: skipped')
    const filled = await backfillRun({ ...linked, DETAIL_FIN_REFETCH_MISSING_LINKBASES: '1' })
    assert.deepEqual(fake.downloads, [order[1], order[3]])
    assert.equal((filled.archive as { linkbases: { refetched: number } }).linkbases.refetched, 2)
    assert.ok(hasLinkbaseArchives(linkedDirectory, order[1]) && hasLinkbaseArchives(linkedDirectory, order[3]))
    assert.deepEqual(await factRows('6740'), downloadedRows)
    // A new download replaces what an earlier one kept: a linkbase the new zip lacks does not stay behind.
    fs.rmSync(path.join(linkedDirectory, `${order[4]}.xbrl.gz`))
    fake.withoutLab.add(order[4])
    await clearBackfillTables()
    await backfillRun(linked)
    fake.withoutLab.clear()
    assert.deepEqual(fake.downloads, [order[4]])
    assert.equal(fs.existsSync(path.join(linkedDirectory, `${order[4]}.lab.xml.gz`)), false, 'the old label file is not kept as this zip\'s')
    assert.ok(readNumericXbrlArchive(linkedDirectory, order[4]).found)
    // The old copy of the numbers goes before the linkbases are written: a stop part-way leaves none, so the
    // next run downloads the document again rather than reading a copy with a part of its linkbases.
    fs.rmSync(path.join(linkedDirectory, `${order[0]}.lab.xml.gz`))
    fs.mkdirSync(path.join(linkedDirectory, `${order[0]}.lab.xml.gz`, 'in the way'), { recursive: true })
    await clearBackfillTables()
    const stuck = await backfillRun({ ...linked, DETAIL_FIN_REFETCH_MISSING_LINKBASES: '1' })
    assert.deepEqual(fake.downloads, [order[0], order[4]])
    assert.equal((stuck.archive as { errors: number }).errors, 1)
    assert.equal((await checkpointRow('detailed_financial', order[0]))?.details.errorCategory, 'archive_error')
    assert.equal(fs.existsSync(path.join(linkedDirectory, `${order[0]}.xbrl.gz`)), false, 'no copy of the numbers is left')
    // A linkbase that cannot be written fails the document before its numbers are kept, so the next run downloads it.
    const blockedDirectory = path.join(directory, 'blocked')
    fs.mkdirSync(path.join(blockedDirectory, `${order[0]}.pre.xml.gz`), { recursive: true })
    fs.writeFileSync(path.join(blockedDirectory, `${order[0]}.pre.xml.gz`, 'in the way'), '')
    await clearBackfillTables()
    const blocked = await backfillRun({ ...options, DETAIL_FIN_ARCHIVE_DIR: blockedDirectory })
    assert.equal((blocked.archive as { errors: number }).errors, 1)
    const blockedRow = await checkpointRow('detailed_financial', order[0])
    assert.equal(blockedRow?.status, 'failed')
    assert.equal(blockedRow?.details.errorCategory, 'archive_error')
    assert.equal(fs.existsSync(path.join(blockedDirectory, `${order[0]}.xbrl.gz`)), false, 'no copy of the numbers without its linkbases')
    await assert.rejects(backfillRun({ DETAIL_FIN_REFETCH_MISSING_LINKBASES: '1' }), /needs DETAIL_FIN_ARCHIVE_DIR/)
    return { fixtures: fixtures.length, keptFacts: kept.facts.length, droppedTextFacts: synthetic.facts.length - kept.facts.length }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
}
