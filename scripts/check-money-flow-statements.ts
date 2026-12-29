// お金の流れ PR-B, B-1 (owner decision 2026-12-27): after the ingestion, check each stored document against the
// linkbases the ingestion kept beside its numbers, and store the result as a checkpoint
// (money_flow_statement_check, keyed by the document). Pages and APIs read only the checkpoint.
//
//   npm run check:money-flow-statements (reads .env.local, as backfill:detailed-financial does)
//   DETAIL_FIN_ARCHIVE_DIR       where the ingestion kept <doc>.xbrl.gz, <doc>.pre.xml.gz and <doc>.lab.xml.gz (required:
//                                an absolute path to a folder with files in it)
//   MONEY_FLOW_CHECK_RECHECK=1   check again the documents already checked by this check version on the same rows
//   MONEY_FLOW_CHECK_LIMIT       the most documents to check in one run (default: all)
//
// It writes no facts and changes no table: one checkpoint per document. Before the database is opened it says which
// database file it uses (one that exists: it never makes one) and the folder. A document is checked again when its
// last check did not complete (files missing, or it failed), or was made by another check version or on rows another
// ingestion has replaced since (the ingestion recorded with the check: parser version, time, rows). Those whose files
// were missing or that failed last time come after the others, so a limited run gets past them. A document that fails
// (a file not read, its XML) is recorded as failed and the run goes on; the database failing stops the run.
// A completed check of the same rows is never replaced by a run that finds the files missing or fails on them.
import fs from 'node:fs'
import path from 'node:path'

import { localDbPath } from '@/lib/db/client'
import { XbrlFactReader } from '@/lib/edinet-xbrl-facts'
import {
  checkMoneyFlowStatements, elementEnds, elementsWithValue, MONEY_FLOW_STATEMENT_CHECK_TYPE, MONEY_FLOW_STATEMENT_CHECK_VERSION,
  readCompanyLabels, readStatementLines, withSumParts,
} from '@/lib/money-flow-statement-check'
import {
  listDocumentsToCheck, loadDetailedFinancialFactsOfDocument, sameIngestion, saveBackfillCheckpoint, type DocumentToCheck,
} from '@/lib/server/detailed-financial-foundation-store'
import { readLinkbaseArchive, readNumericXbrlArchive } from '@/lib/server/edinet-xbrl-archive'

export interface StatementCheckOptions {
  archiveDir: string
  recheck?: boolean
  limit?: number | null
  /** The database file to use (by default the one lib/db/client opens). */
  dbPath?: string
}

/** Before the database is opened: the kept files' folder and the database file are where they should be. */
export function checkTargets(archiveDir: string, dbPath: string): void {
  if (!archiveDir) throw new Error('DETAIL_FIN_ARCHIVE_DIR is required')
  if (!path.isAbsolute(archiveDir)) throw new Error(`DETAIL_FIN_ARCHIVE_DIR must be an absolute path: ${archiveDir}`)
  if (!fs.statSync(archiveDir, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`DETAIL_FIN_ARCHIVE_DIR is not a folder: ${archiveDir}`)
  if (fs.readdirSync(archiveDir).length === 0) throw new Error(`DETAIL_FIN_ARCHIVE_DIR has no files: ${archiveDir}`)
  // lib/db/client makes ./data/stockboard.db when nothing else is given: a database that is not there is not made here.
  if (!fs.statSync(dbPath, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`the database ${dbPath} does not exist (set STOCKBOARD_DB_PATH in .env.local)`)
  }
}

/** The last check is a completed one of this version, made on the rows the document has now. */
const completedOnSameRows = (document: DocumentToCheck) => document.check?.status === 'completed'
  && document.check.version === MONEY_FLOW_STATEMENT_CHECK_VERSION && sameIngestion(document.check.ingestion, document.ingestion)

export async function runMoneyFlowStatementCheck(options: StatementCheckOptions) {
  const dbPath = options.dbPath ?? localDbPath
  checkTargets(options.archiveDir, dbPath)
  // The database named in .env.local, never the work folder's ./data/stockboard.db, nor Turso.
  if (!options.dbPath && !(process.env.STOCKBOARD_DB_PATH || process.env.LOCAL_DB_PATH)) {
    throw new Error('STOCKBOARD_DB_PATH is not set (.env.local): the work folder\'s ./data/stockboard.db is not used')
  }
  if (process.env.TURSO_DATABASE_URL && process.env.USE_LOCAL_DB !== '1') throw new Error('USE_LOCAL_DB=1 is required: the check reads the local database')
  console.log(`[money-flow-statement-check] database ${dbPath}; kept files ${options.archiveDir}`)
  const summary = { documents: 0, checked: 0, skipped: 0, missingFiles: 0, noRows: 0, failed: 0, kept: 0 }
  // Retried after the others: those whose files were missing or that failed (a stable sort keeps the id order).
  const retried = (document: DocumentToCheck) => Number(document.check?.status === 'missing_files' || document.check?.status === 'failed')
  const documents = (await listDocumentsToCheck(MONEY_FLOW_STATEMENT_CHECK_TYPE)).sort((a, b) => retried(a) - retried(b))
  console.log(`[money-flow-statement-check] ${documents.length === 0 ? 'no documents to look at (0 件)' : `${documents.length} documents to look at`}`)
  for (const document of documents) {
    summary.documents += 1
    const last = document.check
    const current = last != null && (last.status === 'completed' || last.status === 'no_rows')
      && last.version === MONEY_FLOW_STATEMENT_CHECK_VERSION && sameIngestion(last.ingestion, document.ingestion)
    if (current && !options.recheck) {
      summary.skipped += 1
      continue
    }
    if (options.limit != null && summary.checked + summary.missingFiles + summary.noRows + summary.failed + summary.kept >= options.limit) break
    const base = { version: MONEY_FLOW_STATEMENT_CHECK_VERSION, parserVersion: document.parserVersion, ingestion: document.ingestion }
    // Files missing or not read: a completed check of the same rows stays as it is.
    const notChecked = async (status: 'missing_files' | 'failed', details: Record<string, unknown>, errorMessage: string | null) => {
      if (completedOnSameRows(document)) {
        summary.kept += 1
        console.warn(`[money-flow-statement-check] ${document.documentId}: ${status}; its completed check is kept`)
        return
      }
      await saveBackfillCheckpoint({ type: MONEY_FLOW_STATEMENT_CHECK_TYPE, key: document.documentId, status, sourceRows: 0, persistedRows: 0, details, errorMessage })
      if (status === 'missing_files') summary.missingFiles += 1
      else summary.failed += 1
    }
    // The kept files (a failure to read them is the document's); the database calls stay outside, so they stop the run.
    let read: { pre: string; lab: string; xml: string } | { missing: Record<string, string | null> } | { error: string }
    try {
      const pre = readLinkbaseArchive(options.archiveDir, document.documentId, 'pre')
      const lab = readLinkbaseArchive(options.archiveDir, document.documentId, 'lab')
      const numbers = readNumericXbrlArchive(options.archiveDir, document.documentId)
      read = !pre.found || !lab.found || !numbers.found
        ? { missing: { pre: pre.found ? null : pre.rejected ?? 'absent', lab: lab.found ? null : lab.rejected ?? 'absent', numbers: numbers.found ? null : numbers.rejected ?? 'absent' } }
        : { pre: pre.content.toString('utf8'), lab: lab.content.toString('utf8'), xml: numbers.xml }
    } catch (error) {
      read = { error: error instanceof Error ? error.message : String(error) }
    }
    if ('missing' in read) {
      // Not checked: whatever needs the check (turnover days) is not given for this document.
      await notChecked('missing_files', { ...base, missing: read.missing }, null)
      continue
    }
    if ('error' in read) {
      console.error(`[money-flow-statement-check] ${document.documentId}: failed: ${read.error}`)
      await notChecked('failed', base, read.error)
      continue
    }
    // The database: a failure here stops the run.
    const facts = await loadDetailedFinancialFactsOfDocument(document.documentId)
    if (facts.length === 0) {
      await saveBackfillCheckpoint({ type: MONEY_FLOW_STATEMENT_CHECK_TYPE, key: document.documentId, status: 'no_rows', sourceRows: 0, persistedRows: 0, details: base })
      summary.noRows += 1
      continue
    }
    let result: ReturnType<typeof checkMoneyFlowStatements>
    try {
      const numericFacts = new XbrlFactReader(read.xml).facts
      result = checkMoneyFlowStatements({
        facts: withSumParts(facts, numericFacts),
        statements: readStatementLines(read.pre),
        labels: readCompanyLabels(read.lab),
        ownElementsWithValue: elementsWithValue(numericFacts),
        ends: elementEnds(numericFacts),
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error(`[money-flow-statement-check] ${document.documentId}: failed: ${message}`)
      await notChecked('failed', base, message)
      continue
    }
    await saveBackfillCheckpoint({ type: MONEY_FLOW_STATEMENT_CHECK_TYPE, key: document.documentId, status: 'completed', sourceRows: facts.length, persistedRows: 0, details: { ...result, parserVersion: document.parserVersion, ingestion: document.ingestion } })
    summary.checked += 1
  }
  console.log(`[money-flow-statement-check] ${JSON.stringify(summary)}`)
  return summary
}

if (require.main === module) {
  const limit = process.env.MONEY_FLOW_CHECK_LIMIT ? Number(process.env.MONEY_FLOW_CHECK_LIMIT) : null
  if (limit != null && (!Number.isInteger(limit) || limit < 1)) throw new Error('MONEY_FLOW_CHECK_LIMIT must be a positive integer')
  runMoneyFlowStatementCheck({
    archiveDir: process.env.DETAIL_FIN_ARCHIVE_DIR?.trim() ?? '', recheck: process.env.MONEY_FLOW_CHECK_RECHECK === '1', limit,
  }).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
