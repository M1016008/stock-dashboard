import { XbrlFactReader } from '@/lib/edinet-xbrl-facts'
import {
  analyzeDetailedConceptGaps,
  DETAILED_FINANCIAL_PARSER_VERSION,
  parseEdinetDetailedFinancialFacts,
  selectAnnualReports,
  type DetailedConceptGapReport,
} from '@/lib/detailed-financial-foundation'
import { client, ensureReady } from '@/lib/db/client'
import {
  downloadEdinetPublicXbrlWithLinkbases,
  isAnnualSecuritiesReport,
  listEdinetDocuments,
  tickerFromEdinetSecurityCode,
  type EdinetDocumentIndexRow,
  type EdinetLinkbases,
} from '@/lib/server/edinet-api'
import {
  detailedFinancialDocumentAlreadyProcessed,
  saveBackfillCheckpoint,
  storeDetailedFinancialDocument,
} from '@/lib/server/detailed-financial-foundation-store'
import { calculateAndStoreAdvancedFinancialMetrics } from '@/lib/server/detailed-financial-metrics'
import {
  buildNumericXbrlArchive,
  hasLinkbaseArchives,
  LINKBASE_KINDS,
  readNumericXbrlArchive,
  removeKeptFiles,
  removeStaleArchiveTemporaries,
  writeLinkbaseArchive,
  writeNumericXbrlArchive,
  XBRL_NUMERIC_ARCHIVE_FORMAT,
} from '@/lib/server/edinet-xbrl-archive'

// The options, read from the environment when a run starts.
function readOptions() {
  // Unset: each ticker's latest fiscal period only (as before). N: the N latest periods and their corrections.
  const periods = process.env.DETAIL_FIN_PERIODS?.trim() ? Number(process.env.DETAIL_FIN_PERIODS) : undefined
  if (periods !== undefined && !(Number.isInteger(periods) && periods >= 1 && periods <= 10)) {
    throw new Error('DETAIL_FIN_PERIODS must be an integer from 1 to 10')
  }
  // From this time on no new document is started: the ones being read are finished and the run ends.
  const stopText = process.env.DETAIL_FIN_STOP_AT?.trim()
  const stopAt = stopText ? Date.parse(stopText) : undefined
  if (stopText && (!/(Z|[+-]\d\d:\d\d)$/.test(stopText) || !Number.isFinite(stopAt))) {
    throw new Error('DETAIL_FIN_STOP_AT must be a time with its offset, such as 2026-12-31T16:20:00+09:00')
  }
  // The numbers of every document read are kept here; a document kept there is read again from it, not downloaded.
  const archiveDirectory = process.env.DETAIL_FIN_ARCHIVE_DIR?.trim() || undefined
  if (archiveDirectory && !archiveDirectory.startsWith('/')) {
    throw new Error('DETAIL_FIN_ARCHIVE_DIR must be an absolute path')
  }
  // A kept copy whose presentation or label linkbase is not kept is downloaded again (not only read from the copy).
  const refetchMissingLinkbases = process.env.DETAIL_FIN_REFETCH_MISSING_LINKBASES === '1'
  if (refetchMissingLinkbases && !archiveDirectory) {
    throw new Error('DETAIL_FIN_REFETCH_MISSING_LINKBASES needs DETAIL_FIN_ARCHIVE_DIR')
  }
  // Only the lists of the dates are taken (and kept for the next run); no document is read.
  const indexOnly = process.env.DETAIL_FIN_INDEX_ONLY === '1'
  if (indexOnly && periods === undefined) {
    throw new Error('DETAIL_FIN_INDEX_ONLY needs DETAIL_FIN_PERIODS: the lists are kept for the dates of N periods')
  }
  // A scope-only run takes no list, so it could not say whether the lists are complete.
  if (indexOnly && process.env.DETAIL_FIN_SCOPE_ONLY === '1') {
    throw new Error('DETAIL_FIN_INDEX_ONLY and DETAIL_FIN_SCOPE_ONLY cannot be used together')
  }
  const tickers = process.env.DETAIL_FIN_TICKERS?.split(',')
    .map((ticker) => ticker.trim().replace(/\.T$/i, ''))
    .filter(Boolean)
  return {
    RATE_LIMIT_MS: Math.max(0, Number(process.env.DETAIL_FIN_RATE_LIMIT_MS ?? 650)),
    MAX_DOCUMENTS: Math.max(1, Number(process.env.DETAIL_FIN_MAX_DOCUMENTS ?? 10_000)),
    FORCE: process.env.DETAIL_FIN_FORCE === '1',
    PROGRESS_EVERY: Math.max(1, Number(process.env.DETAIL_FIN_PROGRESS_EVERY ?? 50)),
    WORKERS: Math.min(4, Math.max(1, Number(process.env.DETAIL_FIN_WORKERS ?? 3))),
    PERIODS: periods,
    // Parse again only the documents that an older parser version read.
    REPROCESS_OLD_VERSIONS: process.env.DETAIL_FIN_REPROCESS_OLD_VERSIONS === '1',
    STOP_AT: stopAt,
    TICKERS: tickers?.length ? tickers : undefined,
    INDEX_ONLY: indexOnly,
    ARCHIVE_DIR: archiveDirectory,
    REFETCH_MISSING_LINKBASES: refetchMissingLinkbases,
  }
}

export interface BackfillDependencies {
  listDocuments: (date: string) => Promise<EdinetDocumentIndexRow[]>
  downloadXbrl: (documentId: string) => Promise<{ xml: string; linkbases: EdinetLinkbases }>
  calculateMetrics: (ticker: string) => Promise<{ metrics: unknown[] }>
  now: () => number
}

const defaultDependencies: BackfillDependencies = {
  listDocuments: listEdinetDocuments,
  downloadXbrl: (documentId) => downloadEdinetPublicXbrlWithLinkbases(documentId),
  calculateMetrics: (ticker) => calculateAndStoreAdvancedFinancialMetrics(ticker),
  now: () => Date.now(),
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10)
}

function dateRange(from: string, to: string): string[] {
  const output: string[] = []
  const cursor = new Date(`${from}T00:00:00Z`)
  const end = new Date(`${to}T00:00:00Z`)
  while (cursor <= end) {
    output.push(isoDate(cursor))
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return output
}

function requestedDates(periods: number | undefined): string[] {
  const explicit = process.env.DETAIL_FIN_DOCUMENT_DATES?.split(',').map((value) => value.trim()).filter(Boolean)
  if (explicit?.length) return [...new Set(explicit)].sort()
  const end = process.env.DETAIL_FIN_TO?.trim() || isoDate(new Date())
  const defaultStart = new Date(`${end}T00:00:00Z`)
  defaultStart.setUTCDate(defaultStart.getUTCDate() - 450 - 366 * ((periods ?? 1) - 1))
  const start = process.env.DETAIL_FIN_FROM?.trim() || isoDate(defaultStart)
  return dateRange(start, end)
}

export type UniverseTicker = {
  ticker: string
  name: string
  marketSegment: string
  sector17Name: string
  sector33Name: string
}

type ScopeClassification = {
  status: 'eligible' | 'financial' | 'fund_etf' | 'reit' | 'preferred' | 'foreign' | 'other_security'
  eligibleForEdinet: boolean
  eligibleForAdvancedMetrics: boolean
  reason: string
}

// The markets of ordinary shares (J-Quants MktNm), and REIT as a word.
const ORDINARY_SHARE_MARKETS = new Set(['プライム', 'スタンダード', 'グロース'])
const REIT_WORD = /reit|ｒｅｉｔ|リート/i

/**
 * A REIT or an infrastructure fund: an investment corporation (投資法人) by name, REIT in the market or sector, or
 * REIT in the name of an issue outside the markets and sectors of ordinary companies. A company on an ordinary
 * market is not taken for one by its name alone (アクリート, コンクリート and the like).
 */
function isReitLike(row: UniverseTicker): boolean {
  if (row.name.includes('投資法人')) return true
  if (REIT_WORD.test(`${row.marketSegment} ${row.sector17Name} ${row.sector33Name}`)) return true
  const ordinaryCompany = ORDINARY_SHARE_MARKETS.has(row.marketSegment) && row.sector33Name !== '' && row.sector33Name !== 'その他'
  return !ordinaryCompany && REIT_WORD.test(row.name)
}

export function classifyScope(row: UniverseTicker): ScopeClassification {
  const text = `${row.name} ${row.marketSegment} ${row.sector17Name} ${row.sector33Name}`.toLowerCase()
  if (/etf|ｅｔｆ|etn|ｅｔｎ|上場投信|上場投資信託|投資信託|投信投資顧問|指数連動証券/i.test(text)) {
    return { status: 'fund_etf', eligibleForEdinet: false, eligibleForAdvancedMetrics: false, reason: 'ETF・ETN・ファンド' }
  }
  if (isReitLike(row)) {
    return { status: 'reit', eligibleForEdinet: false, eligibleForAdvancedMetrics: false, reason: 'REIT・投資法人' }
  }
  if (/優先株式|優先株/.test(text)) {
    return { status: 'preferred', eligibleForEdinet: false, eligibleForAdvancedMetrics: false, reason: '優先株式' }
  }
  if (/外国株|foreign stock/i.test(text)) {
    return { status: 'foreign', eligibleForEdinet: false, eligibleForAdvancedMetrics: false, reason: '外国株' }
  }
  if (row.marketSegment === 'その他') {
    return { status: 'other_security', eligibleForEdinet: false, eligibleForAdvancedMetrics: false, reason: '市場区分「その他」の非普通株商品' }
  }
  if (/銀行|保険|証券|金融/.test(`${row.sector17Name} ${row.sector33Name}`)) {
    return { status: 'financial', eligibleForEdinet: true, eligibleForAdvancedMetrics: false, reason: '金融業のため通常企業向け高度指標は対象外' }
  }
  return { status: 'eligible', eligibleForEdinet: true, eligibleForAdvancedMetrics: true, reason: '通常企業' }
}

async function targetUniverse(explicit: string[] | undefined): Promise<Map<string, UniverseTicker>> {
  const result = await client.execute({
    sql: `
    SELECT ticker, name, market_segment, sector17_name, sector33_name
    FROM ticker_universe
    WHERE active = 1 ${explicit?.length ? `AND ticker IN (${explicit.map(() => '?').join(',')})` : ''}
    ORDER BY ticker
  `,
    args: explicit ?? [],
  })
  const found = new Map(result.rows.map((row) => {
    const ticker = String(row.ticker).replace(/\.T$/i, '')
    return [ticker, {
      ticker,
      name: String(row.name ?? ''),
      marketSegment: String(row.market_segment ?? ''),
      sector17Name: String(row.sector17_name ?? ''),
      sector33Name: String(row.sector33_name ?? ''),
    }]
  }))
  if (!explicit) return found
  // A given list is worked through in its own order (the first time a ticker appears).
  return new Map(explicit.filter((ticker) => found.has(ticker)).map((ticker) => [ticker, found.get(ticker)!]))
}

// The date's annual reports, as kept in its checkpoint so that a later run need not ask EDINET again.
const DATE_INDEX_CACHE_VERSION = 1
const INDEX_FIELDS = ['docID', 'edinetCode', 'secCode', 'filerName', 'docTypeCode', 'parentDocID', 'submitDateTime',
  'periodStart', 'periodEnd', 'withdrawalStatus', 'xbrlFlag'] as const
const jstDate = (time: number) => new Date(time + 9 * 3_600_000).toISOString().slice(0, 10)

// Dates whose list was taken on a later day (Japan time), so it was complete when taken.
async function cachedDateIndexes(dates: string[]): Promise<Map<string, EdinetDocumentIndexRow[]>> {
  const cached = new Map<string, EdinetDocumentIndexRow[]>()
  if (dates.length === 0) return cached
  const result = await client.execute({
    sql: `
      SELECT checkpoint_key, details_json FROM financial_foundation_backfill_checkpoints
      WHERE checkpoint_type = 'detailed_financial_date' AND status = 'completed' AND checkpoint_key BETWEEN ? AND ?
    `,
    args: [dates[0], dates.at(-1)!],
  })
  const wanted = new Set(dates)
  for (const row of result.rows) {
    const date = String(row.checkpoint_key)
    if (!wanted.has(date)) continue
    try {
      const details = JSON.parse(String(row.details_json ?? '{}')) as { cacheVersion?: number; scannedOn?: string; annualDocuments?: EdinetDocumentIndexRow[] }
      if (details.cacheVersion === DATE_INDEX_CACHE_VERSION && Array.isArray(details.annualDocuments)
        && typeof details.scannedOn === 'string' && details.scannedOn > date) cached.set(date, details.annualDocuments)
    } catch {
      // A checkpoint that cannot be read is simply asked again.
    }
  }
  return cached
}

type DocumentState = 'current' | 'empty' | 'failed' | 'old' | 'not_read'

// How each document stands: read by this parser version (with or without facts), failed, read by an older
// version, or not read at all.
async function documentStates(documentIds: string[]): Promise<Map<string, DocumentState>> {
  const states = new Map<string, DocumentState>(documentIds.map((documentId) => [documentId, 'not_read']))
  if (documentIds.length === 0) return states
  const result = await client.execute({
    sql: `
      SELECT checkpoint_key, status, details_json FROM financial_foundation_backfill_checkpoints
      WHERE checkpoint_type = 'detailed_financial' AND checkpoint_key IN (${documentIds.map(() => '?').join(',')})
    `,
    args: documentIds,
  })
  for (const row of result.rows) {
    let version: unknown
    try { version = (JSON.parse(String(row.details_json ?? '{}')) as { parserVersion?: unknown }).parserVersion } catch { version = undefined }
    const status = String(row.status)
    states.set(String(row.checkpoint_key), status === 'failed' ? 'failed'
      : version !== DETAILED_FINANCIAL_PARSER_VERSION ? 'old'
        : status === 'completed' ? 'current' : status === 'no_data' ? 'empty' : 'old')
  }
  return states
}

async function checkpoint(
  checkpointType: string,
  key: string,
  status: string,
  sourceRows: number,
  persistedRows: number,
  details: Record<string, unknown>,
  errorMessage: string | null = null,
): Promise<void> {
  await saveBackfillCheckpoint({ type: checkpointType, key, status, sourceRows, persistedRows, details, errorMessage })
}

function mergeConceptGaps(target: DetailedConceptGapReport, source: DetailedConceptGapReport): void {
  for (const [category, concepts] of Object.entries(source)) {
    const current = target[category as keyof DetailedConceptGapReport] ?? []
    target[category as keyof DetailedConceptGapReport] = [...new Set([...current, ...(concepts ?? [])])].sort().slice(0, 40)
  }
}

export async function runDetailedFinancialBackfill(deps: BackfillDependencies = defaultDependencies) {
  const {
    RATE_LIMIT_MS, MAX_DOCUMENTS, FORCE, PROGRESS_EVERY, WORKERS, PERIODS, REPROCESS_OLD_VERSIONS, STOP_AT, TICKERS,
    INDEX_ONLY, ARCHIVE_DIR, REFETCH_MISSING_LINKBASES,
  } = readOptions()
  const startedAt = Date.now()
  const stopRequested = () => STOP_AT !== undefined && deps.now() >= STOP_AT
  let stopped = false
  await ensureReady()
  const universe = await targetUniverse(TICKERS)
  const scopes = new Map([...universe].map(([ticker, row]) => [ticker, classifyScope(row)]))
  const eligibleTickers = new Set([...scopes]
    .filter(([, scope]) => scope.eligibleForEdinet)
    .map(([ticker]) => ticker))

  // With N periods: per ticker, whether all N are stored ('complete'), work is left ('partial') or the periods
  // cannot be had ('unavailable'), with the reason. A screen shows only the complete ones.
  const recordUnavailable = (ticker: string, reasonCode: string, reason: string, scope: string | null) => checkpoint(
    'detailed_financial_periods', ticker, 'unavailable', 0, 0,
    { periodsRequested: PERIODS, periodsFound: 0, periodsStored: 0, storedPeriodEnds: [], reasonCode, reason, scope, parserVersion: DETAILED_FINANCIAL_PARSER_VERSION },
  )
  // A list-only run changes no ticker or period record: only the date lists.
  for (const [ticker, scope] of INDEX_ONLY ? [] : scopes) {
    if (scope.eligibleForEdinet) continue
    const row = universe.get(ticker)!
    await checkpoint('detailed_financial_ticker', ticker, 'excluded', 0, 0, {
      scope: scope.status,
      reason: scope.reason,
      marketSegment: row.marketSegment,
      sector17Name: row.sector17Name,
      sector33Name: row.sector33Name,
    })
    if (PERIODS !== undefined) await recordUnavailable(ticker, 'excluded', scope.reason, scope.status)
  }
  const unknownTickers = TICKERS ? [...new Set(TICKERS)].filter((ticker) => !universe.has(ticker)) : []
  if (unknownTickers.length > 0) {
    console.warn(`[detailed-financial] ${unknownTickers.length} listed tickers are not active in ticker_universe (${unknownTickers.slice(0, 10).join(', ')})`)
    if (PERIODS !== undefined && !INDEX_ONLY) {
      for (const ticker of unknownTickers) await recordUnavailable(ticker, 'not_in_universe', 'ticker_universe に有効な銘柄として無い', null)
    }
  }

  if (process.env.DETAIL_FIN_SCOPE_ONLY === '1') {
    console.log(JSON.stringify({
      requested: universe.size,
      eligible: eligibleTickers.size,
      excluded: universe.size - eligibleTickers.size,
      scopeOnly: true,
    }, null, 2))
    return
  }

  const dates = requestedDates(PERIODS)
  const documents: EdinetDocumentIndexRow[] = []
  let dateScanErrors = 0
  const failedDates: string[] = []
  const eligibleDocument = (document: EdinetDocumentIndexRow) => {
    const ticker = tickerFromEdinetSecurityCode(document.secCode)
    return isAnnualSecuritiesReport(document) && ticker != null && eligibleTickers.has(ticker)
  }
  // With N periods the lists of dates already taken are used again (FORCE asks EDINET again).
  const useDateCache = PERIODS !== undefined
  const cachedDates = useDateCache && !FORCE ? await cachedDateIndexes(dates) : new Map<string, EdinetDocumentIndexRow[]>()
  let reusedDates = 0
  let scannedDates = 0
  for (const [index, date] of dates.entries()) {
    const cached = cachedDates.get(date)
    if (cached) {
      documents.push(...cached.filter(eligibleDocument))
      reusedDates += 1
      continue
    }
    if (stopRequested()) {
      stopped = true
      break
    }
    scannedDates += 1
    try {
      const rows = await deps.listDocuments(date)
      documents.push(...rows.filter(eligibleDocument))
      const annual = rows.filter((document) => isAnnualSecuritiesReport(document))
      await checkpoint('detailed_financial_date', date, 'completed', rows.length, 0, {
        matchedAnnualDocuments: annual.length,
        ...(useDateCache ? {
          cacheVersion: DATE_INDEX_CACHE_VERSION,
          scannedOn: jstDate(deps.now()),
          annualDocuments: annual.map((document) => Object.fromEntries(INDEX_FIELDS.map((field) => [field, document[field] ?? null]))),
        } : {}),
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      await checkpoint('detailed_financial_date', date, 'failed', 0, 0, {}, message)
      console.error(`[detailed-financial:index] ${date}: ${message}`)
      dateScanErrors += 1
      failedDates.push(date)
    }
    if ((index + 1) % 100 === 0) {
      console.log(`[detailed-financial:index] ${index + 1}/${dates.length} dates, ${documents.length} candidate documents`)
    }
    if (RATE_LIMIT_MS > 0 && index < dates.length - 1) await sleep(RATE_LIMIT_MS)
  }
  if (stopped) {
    // The lists taken so far are kept; the next run goes on from the first date not taken.
    const summary = {
      stopped: true, stopAt: new Date(STOP_AT!).toISOString(), stoppedDuring: 'date_index', scannedDates, reusedDates, dateScanErrors,
      ...(INDEX_ONLY ? { indexOnly: true, failedDates } : {}),
    }
    console.log(JSON.stringify(summary, null, 2))
    return summary
  }
  if (INDEX_ONLY) {
    // The next run asks again only the failed dates (and today). Documents are read once no date has failed.
    const summary = { indexOnly: true, dates: dates.length, scannedDates, reusedDates, dateScanErrors, failedDates, candidateDocuments: documents.length }
    console.log(JSON.stringify(summary, null, 2))
    return summary
  }
  // Corrections whose period cannot be found (their original is outside the scanned dates) are reported.
  const unresolvedCorrections: string[] = []
  const allTargets = selectAnnualReports(
    documents,
    (document) => tickerFromEdinetSecurityCode(document.secCode),
    PERIODS,
    (document) => unresolvedCorrections.push(document.docID),
  )
  if (unresolvedCorrections.length > 0) {
    console.warn(`[detailed-financial:index] ${unresolvedCorrections.length} corrections left out: their original is outside the scanned dates (${unresolvedCorrections.slice(0, 10).join(', ')})`)
  }
  const eligibleEntries = [...universe].filter(([ticker]) => scopes.get(ticker)!.eligibleForEdinet)
  if (TICKERS) {
    // A given list decides which tickers come first, also when DETAIL_FIN_MAX_DOCUMENTS cuts the run.
    const position = new Map(eligibleEntries.map(([ticker], order) => [ticker, order]))
    allTargets.sort((left, right) => (
      position.get(tickerFromEdinetSecurityCode(left.secCode)!)! - position.get(tickerFromEdinetSecurityCode(right.secCode)!)!
    ))
  }
  // With N periods the limit counts the documents a run starts, so the next run goes on from where this one ended.
  // Without it, the first documents of the list are taken as before (stored ones included).
  const limitStartedDocuments = PERIODS !== undefined
  const targets = limitStartedDocuments ? allTargets : allTargets.slice(0, MAX_DOCUMENTS)
  const limitedRun = targets.length < allTargets.length
  const documentsByTicker = new Map<string, EdinetDocumentIndexRow[]>()
  for (const document of targets) {
    const ticker = tickerFromEdinetSecurityCode(document.secCode)!
    const group = documentsByTicker.get(ticker) ?? []
    group.push(document)
    documentsByTicker.set(ticker, group)
  }

  let processed = 0
  let skipped = 0
  let failed = 0
  let apiErrors = 0
  let xbrlErrors = 0
  let persistedFacts = 0
  let calculatedMetrics = 0
  let noReport = 0
  let completedTickers = 0
  let completedWork = 0
  let nextWorkIndex = 0
  // Temporary files that a run stopped part-way left in the archive are removed before documents are read.
  const archiveCounts = {
    read: 0, written: 0, rejected: 0, errors: 0, bytesWritten: 0,
    temporariesRemoved: ARCHIVE_DIR ? removeStaleArchiveTemporaries(ARCHIVE_DIR, deps.now()) : 0,
    // Linkbase files written; missing from the filing's zip; not kept beside a copy that was read; downloaded again for them.
    linkbases: { written: 0, missing: 0, absent: 0, refetched: 0, bytesWritten: 0 },
  }
  let startedDocuments = 0
  let documentLimitReached = false
  let nextDownloadAt = 0
  let downloadGate = Promise.resolve()
  const waitForDownloadSlot = () => {
    const slot = downloadGate.then(async () => {
      const delay = Math.max(0, nextDownloadAt - Date.now())
      if (delay > 0) await sleep(delay)
      nextDownloadAt = Date.now() + RATE_LIMIT_MS
    })
    downloadGate = slot.catch(() => {})
    return slot
  }
  const periodStatusCounts: Record<string, number> = {}
  // stoppedBefore: the run stopped before this ticker's documents were all tried (or before it was reached).
  const recordPeriods = async (ticker: string, scope: ScopeClassification, tickerDocuments: EdinetDocumentIndexRow[], stoppedBefore: boolean) => {
    const periods = PERIODS!
    const states = await documentStates(tickerDocuments.map((document) => document.docID))
    const count = (state: DocumentState) => tickerDocuments.filter((document) => states.get(document.docID) === state).length
    const documentCounts = { current: count('current'), empty: count('empty'), failed: count('failed'), old: count('old'), notRead: count('not_read') }
    const periodsFound = new Set(tickerDocuments.flatMap((document) => document.periodEnd ?? [])).size
    const storedPeriodEnds = [...new Set(tickerDocuments
      .filter((document) => states.get(document.docID) === 'current')
      .flatMap((document) => document.periodEnd ?? []))].sort()
    const leftOver = documentCounts.failed + documentCounts.old + documentCounts.notRead
    let status: 'complete' | 'partial' | 'unavailable'
    let reasonCode: string | null = null
    let reason: string | null = null
    if (stoppedBefore && leftOver > 0) {
      [status, reasonCode, reason] = stopped
        ? ['partial', 'stopped', '止める時刻で途中まで']
        : ['partial', 'document_limit', `DETAIL_FIN_MAX_DOCUMENTS（${MAX_DOCUMENTS} 通）まで読んで打ち切り。次の回で続きから`]
    } else if (dateScanErrors > 0) {
      // A missing date list may hold a report or a correction of this ticker: never call it complete.
      [status, reasonCode, reason] = ['partial', 'date_index_errors', '書類の一覧を取れなかった日がある']
    } else if (leftOver > 0) {
      [status, reasonCode, reason] = ['partial', 'documents_left', `読めていない書類: 失敗 ${documentCounts.failed}・古い版 ${documentCounts.old}・未読 ${documentCounts.notRead}`
        + (documentCounts.old > 0 && !REPROCESS_OLD_VERSIONS ? '（古い版は DETAIL_FIN_REPROCESS_OLD_VERSIONS=1 で読み直す）' : '')]
    } else if (storedPeriodEnds.length >= periods) {
      status = 'complete'
    } else if (periodsFound === 0) {
      [status, reasonCode, reason] = ['unavailable', 'no_report', '調べた日付の範囲に有報が無い']
    } else if (periodsFound < periods) {
      [status, reasonCode, reason] = ['unavailable', 'fewer_periods', `調べた日付の範囲の有報が ${periodsFound} 期分`]
    } else {
      [status, reasonCode, reason] = ['unavailable', 'no_facts', `科目が取れない期がある（${periodsFound - storedPeriodEnds.length} 期）`]
    }
    periodStatusCounts[status] = (periodStatusCounts[status] ?? 0) + 1
    await checkpoint('detailed_financial_periods', ticker, status, tickerDocuments.length, storedPeriodEnds.length, {
      periodsRequested: periods,
      periodsFound,
      periodsStored: storedPeriodEnds.length,
      storedPeriodEnds,
      documents: documentCounts,
      reasonCode,
      reason,
      scope: scope.status,
      parserVersion: DETAILED_FINANCIAL_PARSER_VERSION,
    })
  }

  const processTicker = async ([ticker, row]: [string, UniverseTicker]) => {
    const scope = scopes.get(ticker)!
    const tickerDocuments = documentsByTicker.get(ticker) ?? []
    if (tickerDocuments.length === 0) {
      if (!limitedRun && dateScanErrors === 0) {
        await checkpoint('detailed_financial_ticker', ticker, 'no_report', 0, 0, {
          scope: scope.status,
          reason: '指定期間内にEDINET有価証券報告書なし',
          marketSegment: row.marketSegment,
          sector17Name: row.sector17Name,
          sector33Name: row.sector33Name,
        })
        noReport += 1
      }
      if (PERIODS !== undefined) await recordPeriods(ticker, scope, [], false)
      return
    }
    const conceptGaps: DetailedConceptGapReport = {}
    let tickerFailures = 0
    let stoppedHere = false
    for (const document of tickerDocuments) {
      // When asked, a document already read whose kept copy lacks a linkbase is read again (downloaded below).
      const linkbasesToFetch = () => {
        if (!REFETCH_MISSING_LINKBASES || ARCHIVE_DIR === undefined) return false
        try {
          return readNumericXbrlArchive(ARCHIVE_DIR, document.docID).found && !hasLinkbaseArchives(ARCHIVE_DIR, document.docID)
        } catch {
          return false
        }
      }
      if (!FORCE && await detailedFinancialDocumentAlreadyProcessed(document.docID, {
        reprocessOldVersions: REPROCESS_OLD_VERSIONS,
        // With N periods a document whose last reading failed is tried again, even when older rows are kept.
        retryFailed: PERIODS !== undefined,
      }) && !linkbasesToFetch()) {
        skipped += 1
        continue
      }
      if (limitStartedDocuments && startedDocuments >= MAX_DOCUMENTS) {
        documentLimitReached = true
        stoppedHere = true
        break
      }
      // Checked before the kept copy is opened, and again after the wait for a download slot.
      if (stopRequested()) {
        stopped = true
        stoppedHere = true
        break
      }
      let kept: { reader: XbrlFactReader; sourceFacts: number; bytes: number; sha256: string; linkbases: boolean } | null = null
      if (ARCHIVE_DIR) {
        let rejected: string | null
        try {
          const found = readNumericXbrlArchive(ARCHIVE_DIR, document.docID)
          // A copy the reader cannot read is not used either: the document is downloaded and kept again.
          if (found.found) {
            kept = {
              reader: new XbrlFactReader(found.xml), sourceFacts: found.sourceFacts, bytes: found.bytes, sha256: found.sha256,
              linkbases: hasLinkbaseArchives(ARCHIVE_DIR, document.docID),
            }
          }
          rejected = found.found ? null : found.rejected
          // A copy kept without both linkbases (before they were kept, or the filing had one missing) is read as it is,
          // or, when asked, the document is downloaded again so they are kept too.
          if (kept && !kept.linkbases) {
            if (REFETCH_MISSING_LINKBASES) {
              kept = null
              archiveCounts.linkbases.refetched += 1
            } else {
              archiveCounts.linkbases.absent += 1
            }
          }
        } catch (error) {
          kept = null
          rejected = error instanceof Error ? error.message : String(error)
        }
        if (rejected) {
          archiveCounts.rejected += 1
          console.warn(`[detailed-financial:archive] ${document.docID}: kept copy not used (${rejected}); downloading it again`)
        }
      }
      // A document read from its kept copy does not wait: EDINET is not asked.
      if (!kept) await waitForDownloadSlot()
      // Checked after the wait for a download slot, so no document starts at or after the stop time.
      if (stopRequested()) {
        stopped = true
        stoppedHere = true
        break
      }
      startedDocuments += 1
      try {
        const documentStartedAt = Date.now()
        const downloaded = kept ? null : await deps.downloadXbrl(document.docID)
        const reader = kept ? kept.reader : new XbrlFactReader(downloaded!.xml)
        let archive = kept ? { bytes: kept.bytes, sha256: kept.sha256 } : null
        let linkbases: Record<string, unknown> | string | null = kept ? (kept.linkbases ? 'kept' : 'absent') : null
        if (ARCHIVE_DIR && downloaded) {
          try {
            // The linkbases are kept as filed, before the numbers: a kept copy of the numbers then means they were
            // written too (or were not in the zip, which is recorded and does not stop the document). What an
            // earlier download kept is removed first, so a stop part-way leaves no copy of the numbers.
            removeKeptFiles(ARCHIVE_DIR, document.docID)
            const written: Record<string, unknown> = {}
            for (const kind of LINKBASE_KINDS) {
              const content = downloaded.linkbases[kind]
              if (!content) {
                written[kind] = 'missing'
                archiveCounts.linkbases.missing += 1
                continue
              }
              const file = writeLinkbaseArchive(ARCHIVE_DIR, document.docID, kind, content)
              written[kind] = file
              archiveCounts.linkbases.written += 1
              archiveCounts.linkbases.bytesWritten += file.bytes
            }
            linkbases = written
            archive = writeNumericXbrlArchive(ARCHIVE_DIR, document.docID, buildNumericXbrlArchive(reader, document.docID))
          } catch (error) {
            archiveCounts.errors += 1
            throw new Error(`archive write: ${error instanceof Error ? error.message : String(error)}`)
          }
          archiveCounts.written += 1
          archiveCounts.bytesWritten += archive.bytes
        }
        if (kept) archiveCounts.read += 1
        const facts = parseEdinetDetailedFinancialFacts(reader, {
          ticker,
          documentId: document.docID,
          disclosureId: document.docID,
          publishedAt: document.submitDateTime ?? `${document.periodEnd ?? dates.at(-1)}T00:00:00`,
          periodEnd: document.periodEnd ?? '',
          documentType: document.docTypeCode ?? '120',
          correctionStatus: document.docTypeCode === '130' ? 'corrected' : 'original',
        })
        const gaps = analyzeDetailedConceptGaps(reader, facts)
        mergeConceptGaps(conceptGaps, gaps)
        await storeDetailedFinancialDocument({
          documentId: document.docID,
          facts,
          documentType: document.docTypeCode,
          metadata: {
            edinetCode: document.edinetCode ?? null,
            filerName: document.filerName ?? null,
            periodStart: document.periodStart ?? null,
            periodEnd: document.periodEnd ?? null,
            conceptGaps: gaps,
          },
          checkpoint: {
            status: facts.length > 0 ? 'completed' : 'no_data',
            sourceRows: kept ? kept.sourceFacts : reader.facts.length,
            persistedRows: facts.length,
            details: {
              ticker,
              publishedAt: document.submitDateTime ?? null,
              periodEnd: document.periodEnd ?? null,
              conceptGaps: gaps,
              elapsedMs: Date.now() - documentStartedAt,
              ...(archive ? { readFrom: kept ? 'archive' : 'edinet', archive: { format: XBRL_NUMERIC_ARCHIVE_FORMAT, ...archive }, linkbases } : {}),
            },
          },
        })
        processed += 1
        persistedFacts += facts.length
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        const errorCategory = message.startsWith('archive write:') ? 'archive_error'
          : /HTTP|request failed|timeout|fetch/i.test(message) ? 'api_error' : 'xbrl_parse_error'
        await checkpoint('detailed_financial', document.docID, 'failed', 0, 0, { ticker, errorCategory }, message)
        console.error(`[detailed-financial] ${ticker} ${document.docID}: ${message}`)
        failed += 1
        tickerFailures += 1
        if (errorCategory === 'api_error') apiErrors += 1
        else if (errorCategory === 'xbrl_parse_error') xbrlErrors += 1
      }
    }
    let metricCount = 0
    try {
      const result = await deps.calculateMetrics(ticker)
      metricCount = result.metrics.length
      calculatedMetrics += metricCount
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error(`[detailed-financial:metrics] ${ticker}: ${message}`)
      tickerFailures += 1
    }
    const factResult = await client.execute({
      sql: `SELECT COUNT(*) AS count FROM detailed_financial_facts WHERE ticker = ?`,
      args: [ticker],
    })
    const factCount = Number(factResult.rows[0]?.count ?? 0)
    const tickerStatus = tickerFailures > 0 || stoppedHere
      ? (tickerFailures === tickerDocuments.length ? 'failed' : 'partial')
      : factCount > 0 ? (scope.status === 'financial' ? 'financial_metrics_excluded' : 'completed') : 'no_data'
    await checkpoint('detailed_financial_ticker', ticker, tickerStatus, tickerDocuments.length, factCount, {
      scope: scope.status,
      reason: scope.reason,
      marketSegment: row.marketSegment,
      sector17Name: row.sector17Name,
      sector33Name: row.sector33Name,
      documentIds: tickerDocuments.map((document) => document.docID),
      latestPeriodEnd: tickerDocuments.map((document) => document.periodEnd ?? '').sort().at(-1) ?? null,
      metricCount,
      conceptGaps,
      ...(stoppedHere ? { stopped: true } : {}),
    })
    if (tickerStatus === 'completed' || tickerStatus === 'financial_metrics_excluded') completedTickers += 1
    if (PERIODS !== undefined) await recordPeriods(ticker, scope, tickerDocuments, stoppedHere)
  }

  // Each worker finishes one ticker's documents before it takes the next ticker in order.
  const worker = async () => {
    while (true) {
      if (stopRequested()) {
        stopped = true
        return
      }
      if (documentLimitReached) return
      const workIndex = nextWorkIndex
      nextWorkIndex += 1
      if (workIndex >= eligibleEntries.length) return
      await processTicker(eligibleEntries[workIndex])
      completedWork += 1
      if (completedWork % PROGRESS_EVERY === 0) {
        console.log(`[detailed-financial] ${completedWork}/${eligibleTickers.size} eligible tickers; documents ${processed} processed, ${skipped} reused, ${failed} failed`)
      }
    }
  }
  await Promise.all(Array.from({ length: WORKERS }, () => worker()))
  if ((stopped || documentLimitReached) && PERIODS !== undefined) {
    // Tickers the stopped run did not reach: their records are worked out again from the documents now listed,
    // so an earlier 'complete' does not stay when a new report or correction has not been read yet.
    for (const [ticker] of eligibleEntries.slice(nextWorkIndex)) {
      await recordPeriods(ticker, scopes.get(ticker)!, documentsByTicker.get(ticker) ?? [], true)
    }
  }
  const summary = {
    source: 'edinet_xbrl',
    sourcePolicy: 'J-Quants details primary when subscribed; EDINET current fallback; no source averaging',
    requestedTickers: universe.size,
    eligibleEdinetTickers: eligibleTickers.size,
    excludedTickers: universe.size - eligibleTickers.size,
    scannedDates: dates.length,
    dateScanErrors,
    unresolvedCorrections: unresolvedCorrections.length,
    matchedDocuments: targets.length,
    matchedTickers: documentsByTicker.size,
    completedTickers,
    noReport,
    processed,
    skipped,
    failed,
    apiErrors,
    xbrlErrors,
    persistedFacts,
    calculatedMetrics,
    elapsedSeconds: Math.round((Date.now() - startedAt) / 1000),
    ...(TICKERS ? { unknownTickers: unknownTickers.length } : {}),
    ...(PERIODS !== undefined ? { reusedDates, periodStatuses: periodStatusCounts, documentLimitReached } : {}),
    ...(STOP_AT !== undefined ? { stopAt: new Date(STOP_AT).toISOString(), stopped } : {}),
    ...(ARCHIVE_DIR ? { archive: archiveCounts } : {}),
  }
  console.log(JSON.stringify(summary, null, 2))
  return summary
}

// A list-only run that did not take every date (a date failed, or the stop time came) ends with 2, so a
// procedure starts reading documents only after a run that ends with 0.
export function listOnlyExitCode(summary: Record<string, unknown> | undefined): number {
  if (!summary || summary.indexOnly !== true) return 0
  return Number(summary.dateScanErrors ?? 0) > 0 || summary.stopped === true ? 2 : 0
}

if (require.main === module) {
  runDetailedFinancialBackfill().then((summary) => {
    const code = listOnlyExitCode(summary as Record<string, unknown> | undefined)
    if (code !== 0) process.exitCode = code
  }).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
