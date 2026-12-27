// お金の流れ PR-B, B-1 (owner decision 2026-12-27): after the ingestion, check each stored document against the
// linkbases the ingestion kept beside its numbers, and store the result as a checkpoint
// (money_flow_statement_check, keyed by the document). Pages and APIs read only the checkpoint.
//
//   DETAIL_FIN_ARCHIVE_DIR       where the ingestion kept <doc>.xbrl.gz, <doc>.pre.xml.gz and <doc>.lab.xml.gz (required)
//   MONEY_FLOW_CHECK_RECHECK=1   check again the documents already checked by this check and parser version
//   MONEY_FLOW_CHECK_LIMIT       the most documents to check in one run (default: all)
//
// It writes no facts and changes no table: one checkpoint per document. A document is checked again when its last
// check did not complete (files missing) or was made by another check version or on rows of another parser version.
import { XbrlFactReader } from '@/lib/edinet-xbrl-facts'
import {
  checkMoneyFlowStatements, elementEnds, elementsWithValue, MONEY_FLOW_STATEMENT_CHECK_TYPE, MONEY_FLOW_STATEMENT_CHECK_VERSION,
  readCompanyLabels, readStatementLines,
} from '@/lib/money-flow-statement-check'
import {
  listDocumentsToCheck, loadDetailedFinancialFactsOfDocument, saveBackfillCheckpoint,
} from '@/lib/server/detailed-financial-foundation-store'
import { readLinkbaseArchive, readNumericXbrlArchive } from '@/lib/server/edinet-xbrl-archive'

export interface StatementCheckOptions {
  archiveDir: string
  recheck?: boolean
  limit?: number | null
}

export async function runMoneyFlowStatementCheck(options: StatementCheckOptions) {
  if (!options.archiveDir) throw new Error('DETAIL_FIN_ARCHIVE_DIR is required')
  const summary = { documents: 0, checked: 0, skipped: 0, missingFiles: 0, noRows: 0 }
  for (const document of await listDocumentsToCheck(MONEY_FLOW_STATEMENT_CHECK_TYPE)) {
    summary.documents += 1
    const last = document.check
    const current = last != null && last.status !== 'missing_files' && last.details.version === MONEY_FLOW_STATEMENT_CHECK_VERSION
      && (last.details.parserVersion ?? null) === document.parserVersion
    if (current && !options.recheck) {
      summary.skipped += 1
      continue
    }
    if (options.limit != null && summary.checked + summary.missingFiles + summary.noRows >= options.limit) break
    const base = { version: MONEY_FLOW_STATEMENT_CHECK_VERSION, parserVersion: document.parserVersion }
    const pre = readLinkbaseArchive(options.archiveDir, document.documentId, 'pre')
    const lab = readLinkbaseArchive(options.archiveDir, document.documentId, 'lab')
    const numbers = readNumericXbrlArchive(options.archiveDir, document.documentId)
    if (!pre.found || !lab.found || !numbers.found) {
      // Not checked: whatever needs the check (turnover days) is not given for this document.
      const missing = { pre: pre.found ? null : pre.rejected ?? 'absent', lab: lab.found ? null : lab.rejected ?? 'absent', numbers: numbers.found ? null : numbers.rejected ?? 'absent' }
      await saveBackfillCheckpoint({ type: MONEY_FLOW_STATEMENT_CHECK_TYPE, key: document.documentId, status: 'missing_files', sourceRows: 0, persistedRows: 0, details: { ...base, missing } })
      summary.missingFiles += 1
      continue
    }
    const facts = await loadDetailedFinancialFactsOfDocument(document.documentId)
    if (facts.length === 0) {
      await saveBackfillCheckpoint({ type: MONEY_FLOW_STATEMENT_CHECK_TYPE, key: document.documentId, status: 'no_rows', sourceRows: 0, persistedRows: 0, details: base })
      summary.noRows += 1
      continue
    }
    const numericFacts = new XbrlFactReader(numbers.xml).facts
    const result = checkMoneyFlowStatements({
      facts,
      statements: readStatementLines(pre.content.toString('utf8')),
      labels: readCompanyLabels(lab.content.toString('utf8')),
      ownElementsWithValue: elementsWithValue(numericFacts),
      ends: elementEnds(numericFacts),
    })
    await saveBackfillCheckpoint({ type: MONEY_FLOW_STATEMENT_CHECK_TYPE, key: document.documentId, status: 'completed', sourceRows: facts.length, persistedRows: 0, details: { ...result, parserVersion: document.parserVersion } })
    summary.checked += 1
  }
  console.log(`[money-flow-statement-check] ${JSON.stringify(summary)}`)
  return summary
}

if (require.main === module) {
  const limit = process.env.MONEY_FLOW_CHECK_LIMIT ? Number(process.env.MONEY_FLOW_CHECK_LIMIT) : null
  if (limit != null && (!Number.isInteger(limit) || limit < 1)) throw new Error('MONEY_FLOW_CHECK_LIMIT must be a positive integer')
  runMoneyFlowStatementCheck({
    archiveDir: process.env.DETAIL_FIN_ARCHIVE_DIR ?? '', recheck: process.env.MONEY_FLOW_CHECK_RECHECK === '1', limit,
  }).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
