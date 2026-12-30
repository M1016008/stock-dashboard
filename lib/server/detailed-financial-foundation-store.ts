import { client, ensureReady } from '@/lib/db/client'
import {
  DETAILED_FINANCIAL_PARSER_VERSION,
  type DetailedFinancialFact,
} from '@/lib/detailed-financial-foundation'

const READ_CHUNK = 300
// Documents whose recorded concept gaps name one of these are parsed again (the parser learned them later).
const REPROCESSABLE_GAP_CONCEPTS = new Set([
  'BorrowingsCLIFRS',
  'BorrowingsNCLIFRS',
  'DepreciationAndOtherAmortizationOpeCF',
  'PurchaseOfPropertyPlantAndEquipmentAndIntangibleAssetsInvCFIFRS',
])

type Statement = { sql: string; args: Array<string | number | null> }

export interface BackfillCheckpoint {
  type: string
  key: string
  status: string
  sourceRows: number
  persistedRows: number
  details: Record<string, unknown>
  errorMessage?: string | null
}

function checkpointStatement(checkpoint: BackfillCheckpoint): Statement {
  return {
    sql: `
      INSERT INTO financial_foundation_backfill_checkpoints (
        checkpoint_type, checkpoint_key, status, source_rows, persisted_rows,
        details_json, error_message, started_at, finished_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, unixepoch(), unixepoch(), unixepoch())
      ON CONFLICT(checkpoint_type, checkpoint_key) DO UPDATE SET
        status = excluded.status,
        source_rows = excluded.source_rows,
        persisted_rows = excluded.persisted_rows,
        details_json = excluded.details_json,
        error_message = excluded.error_message,
        finished_at = excluded.finished_at,
        updated_at = excluded.updated_at
    `,
    args: [
      checkpoint.type, checkpoint.key, checkpoint.status, checkpoint.sourceRows, checkpoint.persistedRows,
      JSON.stringify(checkpoint.details), checkpoint.errorMessage ?? null,
    ],
  }
}

export async function saveBackfillCheckpoint(checkpoint: BackfillCheckpoint): Promise<void> {
  await ensureReady()
  await client.execute(checkpointStatement(checkpoint))
}

function text(value: unknown): string {
  return String(value ?? '')
}

function nullableText(value: unknown): string | null {
  return value == null ? null : String(value)
}

function numberValue(value: unknown): number {
  return Number(value)
}

function rowToFact(row: Record<string, unknown>): DetailedFinancialFact {
  return {
    factId: text(row.fact_id),
    eventId: text(row.event_id),
    ticker: text(row.ticker),
    publishedAt: text(row.published_at),
    periodStart: nullableText(row.period_start),
    periodEnd: text(row.period_end),
    valueKind: text(row.value_kind) as DetailedFinancialFact['valueKind'],
    metric: text(row.metric) as DetailedFinancialFact['metric'],
    value: numberValue(row.value),
    unit: text(row.unit),
    currency: nullableText(row.currency),
    consolidationScope: text(row.consolidation_scope) as DetailedFinancialFact['consolidationScope'],
    accountingStandard: text(row.accounting_standard) as DetailedFinancialFact['accountingStandard'],
    correctionStatus: text(row.correction_status) as DetailedFinancialFact['correctionStatus'],
    source: text(row.source) as DetailedFinancialFact['source'],
    sourceConcept: text(row.source_concept),
    sourceNamespace: nullableText(row.source_namespace),
    contextRef: text(row.context_ref),
    dimensions: JSON.parse(text(row.dimensions_json) || '[]'),
    disclosureId: text(row.disclosure_id),
    documentId: nullableText(row.document_id),
    sourcePriority: numberValue(row.source_priority),
    derivationMethod: nullableText(row.derivation_method),
    inputFactIds: JSON.parse(text(row.input_fact_ids_json) || '[]'),
    definitionVersion: nullableText(row.definition_version),
  }
}

/**
 * Replaces one document's facts and records its checkpoint in a single transaction, so a run that stops
 * part-way leaves either the whole document (with its checkpoint) or none of it. A document that yields
 * no facts keeps the rows an earlier parse stored; its checkpoint then records how many rows were kept and
 * no parser version, so that DETAIL_FIN_REPROCESS_OLD_VERSIONS still treats it as not read by this version.
 * Otherwise the parser version is written to the checkpoint and the disclosure metadata.
 */
/**
 * The rows of one document. disclosure_id is given with document_id so that the existing index on
 * disclosure_id is used (document_id has none): every row is written with both set to the EDINET docID
 * (the backfill passes the docID for both, the parser falls back to documentId, and the store refuses
 * facts whose disclosure_id differs).
 */
export const DETAILED_FACTS_OF_DOCUMENT = {
  count: `SELECT COUNT(*) AS count FROM detailed_financial_facts WHERE disclosure_id = ? AND document_id = ?`,
  delete: `DELETE FROM detailed_financial_facts WHERE disclosure_id = ? AND document_id = ?`,
  exists: `SELECT 1 FROM detailed_financial_facts WHERE disclosure_id = ? AND document_id = ? LIMIT 1`,
} as const

export async function storeDetailedFinancialDocument(input: {
  documentId: string
  facts: DetailedFinancialFact[]
  documentType?: string | null
  metadata?: Record<string, unknown>
  checkpoint: Omit<BackfillCheckpoint, 'type' | 'key'>
}): Promise<void> {
  const { documentId, facts } = input
  if (facts.some((fact) => fact.documentId !== documentId)) {
    throw new Error(`detailed financial facts of another document were passed for ${documentId}`)
  }
  // The lookups above find a document's rows by both ids: a row with another disclosure_id would be left behind.
  if (facts.some((fact) => fact.disclosureId !== documentId)) {
    throw new Error(`detailed financial facts of ${documentId} must have disclosure_id equal to the document id`)
  }
  await ensureReady()
  const statements: Statement[] = []
  const first = facts[0]
  const keptEarlierRows = first ? 0 : Number((await client.execute({
    sql: DETAILED_FACTS_OF_DOCUMENT.count,
    args: [documentId, documentId],
  })).rows[0]?.count ?? 0)
  // The disclosure carries the filing's standard: that of a consolidated fact when there is one.
  const filingStandard = facts.find((fact) => fact.consolidationScope === 'consolidated')?.accountingStandard ?? first?.accountingStandard
  if (first) {
    statements.push({
      sql: DETAILED_FACTS_OF_DOCUMENT.delete,
      args: [documentId, documentId],
    }, {
      sql: `
        INSERT INTO financial_disclosures (
          event_id, ticker, published_at, source, disclosure_id, document_type,
          accounting_standard, correction_status, metadata_json, imported_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, unixepoch())
        ON CONFLICT(event_id) DO UPDATE SET
          published_at = excluded.published_at,
          document_type = excluded.document_type,
          accounting_standard = excluded.accounting_standard,
          correction_status = excluded.correction_status,
          metadata_json = excluded.metadata_json,
          imported_at = excluded.imported_at
      `,
      args: [
        first.eventId, first.ticker, first.publishedAt, first.source, first.disclosureId,
        input.documentType ?? null, filingStandard, first.correctionStatus,
        JSON.stringify({ ...input.metadata, parserVersion: DETAILED_FINANCIAL_PARSER_VERSION }),
      ],
    })
  }
  for (const fact of facts) {
    statements.push({
      sql: `
        INSERT INTO detailed_financial_facts (
          fact_id, event_id, ticker, published_at, period_start, period_end,
          value_kind, metric, value, unit, currency, consolidation_scope,
          accounting_standard, correction_status, source, source_concept,
          source_namespace, context_ref, dimensions_json, disclosure_id,
          document_id, source_priority, derivation_method, input_fact_ids_json,
          definition_version, imported_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, unixepoch())
        ON CONFLICT(fact_id) DO UPDATE SET
          value = excluded.value,
          unit = excluded.unit,
          currency = excluded.currency,
          source_priority = excluded.source_priority,
          derivation_method = excluded.derivation_method,
          input_fact_ids_json = excluded.input_fact_ids_json,
          definition_version = excluded.definition_version,
          imported_at = excluded.imported_at
      `,
      args: [
        fact.factId, fact.eventId, fact.ticker, fact.publishedAt, fact.periodStart, fact.periodEnd,
        fact.valueKind, fact.metric, fact.value, fact.unit, fact.currency, fact.consolidationScope,
        fact.accountingStandard, fact.correctionStatus, fact.source, fact.sourceConcept,
        fact.sourceNamespace, fact.contextRef, JSON.stringify(fact.dimensions), fact.disclosureId,
        fact.documentId, fact.sourcePriority, fact.derivationMethod, JSON.stringify(fact.inputFactIds),
        fact.definitionVersion,
      ],
    })
  }
  statements.push(checkpointStatement({
    ...input.checkpoint,
    type: 'detailed_financial',
    key: documentId,
    details: keptEarlierRows > 0
      ? { ...input.checkpoint.details, keptEarlierRows }
      : { ...input.checkpoint.details, parserVersion: DETAILED_FINANCIAL_PARSER_VERSION },
  }))
  // One batch is one transaction in libsql: any failing statement rolls back the delete as well.
  await client.batch(statements, 'write')
}

export async function loadDetailedFinancialFacts(
  ticker: string,
  asOf?: string,
): Promise<DetailedFinancialFact[]> {
  await ensureReady()
  const cutoff = asOf ? (asOf.length === 10 ? `${asOf}T23:59:59` : asOf) : null
  const result = await client.execute({
    sql: `
      SELECT * FROM detailed_financial_facts
      WHERE ticker = ? ${cutoff ? 'AND published_at <= ?' : ''}
      ORDER BY period_end, published_at, metric
    `,
    args: cutoff ? [ticker, cutoff] : [ticker],
  })
  return result.rows.map((row) => rowToFact({ ...row }))
}

export async function loadDetailedFinancialFactsForTickers(
  tickers: string[],
  options: { asOf?: string | null; metrics?: string[] } = {},
): Promise<DetailedFinancialFact[]> {
  await ensureReady()
  const unique = [...new Set(tickers)].filter(Boolean)
  if (unique.length === 0) return []
  const cutoff = options.asOf
    ? (options.asOf.length === 10 ? `${options.asOf}T23:59:59` : options.asOf)
    : null
  const output: DetailedFinancialFact[] = []
  for (let offset = 0; offset < unique.length; offset += READ_CHUNK) {
    const chunk = unique.slice(offset, offset + READ_CHUNK)
    const metricSql = options.metrics?.length ? `AND metric IN (${options.metrics.map(() => '?').join(',')})` : ''
    const cutoffSql = cutoff ? 'AND published_at <= ?' : ''
    const result = await client.execute({
      sql: `
        SELECT * FROM detailed_financial_facts
        WHERE ticker IN (${chunk.map(() => '?').join(',')})
          ${metricSql}
          ${cutoffSql}
        ORDER BY ticker, period_end, published_at, metric
      `,
      args: [
        ...chunk,
        ...(options.metrics ?? []),
        ...(cutoff ? [cutoff] : []),
      ],
    })
    for (const row of result.rows) output.push(rowToFact({ ...row }))
  }
  return output
}

async function detailedFinancialDocumentExists(documentId: string): Promise<boolean> {
  const result = await client.execute({
    sql: DETAILED_FACTS_OF_DOCUMENT.exists,
    args: [documentId, documentId],
  })
  return result.rows.length > 0
}

/**
 * True when the document needs no new parse. With reprocessOldVersions, a document whose checkpoint
 * records another parser version (or none) is parsed again, and one at the current version is kept.
 */
export async function detailedFinancialDocumentAlreadyProcessed(
  documentId: string,
  options: { reprocessOldVersions?: boolean; retryFailed?: boolean } = {},
): Promise<boolean> {
  await ensureReady()
  const result = await client.execute({
    sql: `
      SELECT status, details_json FROM financial_foundation_backfill_checkpoints
      WHERE checkpoint_type = 'detailed_financial' AND checkpoint_key = ?
      LIMIT 1
    `,
    args: [documentId],
  })
  const checkpointRow = result.rows[0]
  let details: { conceptGaps?: Record<string, string[]>; parserVersion?: unknown } = {}
  if (checkpointRow) {
    try {
      details = JSON.parse(String(checkpointRow.details_json ?? '{}'))
    } catch {
      // A malformed diagnostic must not invalidate an otherwise persisted document.
    }
    const needsReprocessing = Object.values(details.conceptGaps ?? {}).flat().some((concept) => (
      REPROCESSABLE_GAP_CONCEPTS.has(concept.split(':').at(-1) ?? '')
    ))
    if (needsReprocessing) return false
  }
  if (options.reprocessOldVersions && details.parserVersion !== DETAILED_FINANCIAL_PARSER_VERSION) return false
  if (options.retryFailed && String(checkpointRow?.status ?? '') === 'failed') return false
  if (await detailedFinancialDocumentExists(documentId)) return true
  return ['completed', 'no_data'].includes(String(checkpointRow?.status ?? ''))
}

/** The rows of one document, as stored (by both ids, so the disclosure_id index is used). */
export async function loadDetailedFinancialFactsOfDocument(documentId: string): Promise<DetailedFinancialFact[]> {
  await ensureReady()
  const result = await client.execute({
    sql: `SELECT * FROM detailed_financial_facts WHERE disclosure_id = ? AND document_id = ? ORDER BY period_end, metric`,
    args: [documentId, documentId],
  })
  return result.rows.map((row) => rowToFact({ ...row }))
}

/**
 * Which ingestion of a document stored its rows: the parser version, the time its checkpoint was written and the rows
 * it says it kept. The ingestion replaces a document's rows and writes this checkpoint in one transaction
 * (storeDetailedFinancialDocument), so rows replaced again give another value; a check of the rows keeps the value it
 * read them under, and is used only while the document's checkpoint still gives the same one. (The time is in
 * seconds: two ingestions of one document within one second would give one value.)
 */
export interface DocumentIngestion {
  parserVersion: string | null
  updatedAt: number
  rows: number
}

export function sameIngestion(a: DocumentIngestion | null | undefined, b: DocumentIngestion | null | undefined): boolean {
  return a != null && b != null && (a.parserVersion ?? null) === (b.parserVersion ?? null) && a.updatedAt === b.updatedAt && a.rows === b.rows
}

/** The columns that give a document's ingestion (the detailed_financial checkpoint row `document`). */
export const INGESTION_COLUMNS = `
  CASE WHEN json_valid(document.details_json) THEN json_extract(document.details_json, '$.parserVersion') END AS ingestion_parser_version,
  document.updated_at AS ingestion_updated_at, document.persisted_rows AS ingestion_rows`

export function ingestionOf(row: Record<string, unknown>): DocumentIngestion {
  const version = row.ingestion_parser_version
  return { parserVersion: typeof version === 'string' ? version : null, updatedAt: Number(row.ingestion_updated_at), rows: Number(row.ingestion_rows) }
}

export interface DocumentToCheck {
  documentId: string
  /** The parser version the document's rows were stored by (null: rows kept from an earlier parse). */
  parserVersion: string | null
  ingestion: DocumentIngestion
  /** The document's last check of the type, if any: its status, check version and the ingestion it read. */
  check: { status: string; version: string | null; ingestion: DocumentIngestion | null } | null
}

/**
 * Documents read by the detailed-financial ingestion (completed, or no_data that may keep rows of an earlier parse),
 * with their last check of the given type. Only the values compared are read out of the records (json_extract).
 */
export async function listDocumentsToCheck(checkType: string): Promise<DocumentToCheck[]> {
  await ensureReady()
  const field = (path: string) => `CASE WHEN json_valid(checked.details_json) THEN json_extract(checked.details_json, '${path}') END`
  const result = await client.execute({
    sql: `
      SELECT document.checkpoint_key AS document_id, ${INGESTION_COLUMNS},
        checked.status AS check_status, ${field('$.version')} AS check_version,
        ${field('$.ingestion.parserVersion')} AS check_parser_version, ${field('$.ingestion.updatedAt')} AS check_updated_at,
        ${field('$.ingestion.rows')} AS check_rows
      FROM financial_foundation_backfill_checkpoints AS document
      LEFT JOIN financial_foundation_backfill_checkpoints AS checked
        ON checked.checkpoint_type = ? AND checked.checkpoint_key = document.checkpoint_key
      WHERE document.checkpoint_type = 'detailed_financial' AND document.status IN ('completed', 'no_data')
      ORDER BY document.checkpoint_key
    `,
    args: [checkType],
  })
  return result.rows.map((row) => {
    const ingestion = ingestionOf(row)
    const [updatedAt, rows] = [row.check_updated_at, row.check_rows].map((value) => (value == null ? null : Number(value)))
    return {
      documentId: String(row.document_id),
      parserVersion: ingestion.parserVersion,
      ingestion,
      check: row.check_status == null ? null : {
        status: String(row.check_status),
        version: nullableText(row.check_version),
        ingestion: updatedAt == null || rows == null ? null : { parserVersion: nullableText(row.check_parser_version), updatedAt, rows },
      },
    }
  })
}
