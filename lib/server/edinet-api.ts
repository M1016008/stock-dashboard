import { unzipSync } from 'fflate'

const API_BASE = 'https://api.edinet-fsa.go.jp/api/v2'
const DEFAULT_MAX_ATTEMPTS = Math.max(1, Number(process.env.EDINET_MAX_ATTEMPTS ?? 5))
const REQUEST_TIMEOUT_MS = Math.max(10_000, Number(process.env.EDINET_REQUEST_TIMEOUT_MS ?? 120_000))

export interface EdinetDocumentIndexRow {
  docID: string
  edinetCode?: string | null
  secCode?: string | null
  filerName?: string | null
  docDescription?: string | null
  docTypeCode?: string | null
  issuerEdinetCode?: string | null
  parentDocID?: string | null
  submitDateTime?: string | null
  periodStart?: string | null
  periodEnd?: string | null
  withdrawalStatus?: string | null
  disclosureStatus?: string | null
  opeDateTime?: string | null
  xbrlFlag?: string | null
}

function apiKey(): string {
  const value = process.env.EDINET_API_KEY?.trim()
  if (!value) throw new Error('EDINET_API_KEY is not configured')
  return value
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

class EdinetHttpError extends Error {
  constructor(message: string, readonly retryable: boolean) {
    super(message)
  }
}

async function edinetFetch(url: string, label: string): Promise<Response> {
  let lastError: unknown = null
  for (let attempt = 1; attempt <= DEFAULT_MAX_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
      if (response.ok) return response
      const retryable = response.status === 429 || response.status >= 500
      if (!retryable || attempt === DEFAULT_MAX_ATTEMPTS) {
        throw new EdinetHttpError(`${label}: HTTP ${response.status}`, retryable)
      }
      const retryAfter = Number(response.headers.get('retry-after') ?? 0)
      const delay = retryAfter > 0 ? retryAfter * 1000 : Math.min(30_000, 750 * (2 ** (attempt - 1)))
      await sleep(delay)
    } catch (error) {
      lastError = error
      if (error instanceof EdinetHttpError && !error.retryable) throw error
      if (attempt === DEFAULT_MAX_ATTEMPTS) break
      await sleep(Math.min(30_000, 750 * (2 ** (attempt - 1))))
    }
  }
  const detail = lastError instanceof Error ? lastError.message : String(lastError ?? 'unknown error')
  throw new Error(`${label}: request failed after ${DEFAULT_MAX_ATTEMPTS} attempts (${detail})`)
}

export async function listEdinetDocuments(date: string): Promise<EdinetDocumentIndexRow[]> {
  const params = new URLSearchParams({ date, type: '2', 'Subscription-Key': apiKey() })
  const response = await edinetFetch(
    `${API_BASE}/documents.json?${params}`,
    `EDINET documents date=${date}`,
  )
  const payload = await response.json() as { results?: EdinetDocumentIndexRow[] }
  return payload.results ?? []
}

/** The presentation (表示の順) and Japanese label (日本語の名前) linkbases of a filing, as filed; null when the zip has none. */
export interface EdinetLinkbases {
  pre: Uint8Array | null
  lab: Uint8Array | null
}

const PUBLIC_XBRL = /XBRL\/PublicDoc\/.*\.xbrl$/i
// Only the Japanese label file: `_lab-en.xml` does not end in `_lab.xml`.
const PUBLIC_LINKBASE = /XBRL\/PublicDoc\/.*_(pre|lab)\.xml$/i

/**
 * The filing's XBRL (the largest one in PublicDoc) and, when asked, the presentation and Japanese label linkbases
 * that belong to it: those whose name is the XBRL's name with `_pre.xml` or `_lab.xml` in place of `.xbrl`.
 */
export function pickEdinetPublicFiles(files: Record<string, Uint8Array>): { xbrlName: string; xbrl: Uint8Array; linkbases: EdinetLinkbases } | null {
  const xbrl = Object.entries(files).filter(([name]) => PUBLIC_XBRL.test(name))
    .sort((left, right) => right[1].byteLength - left[1].byteLength)[0]
  if (!xbrl) return null
  const stem = xbrl[0].slice(0, -'.xbrl'.length)
  return {
    xbrlName: xbrl[0],
    xbrl: xbrl[1],
    linkbases: { pre: files[`${stem}_pre.xml`] ?? null, lab: files[`${stem}_lab.xml`] ?? null },
  }
}

async function downloadEdinetPublicArchive(
  documentId: string,
  maxArchiveBytes = 80 * 1024 * 1024,
  withLinkbases = false,
): Promise<{ xml: string; coverHtml: string | null; archiveDateHint: string | null; linkbases: EdinetLinkbases }> {
  const params = new URLSearchParams({ type: '1', 'Subscription-Key': apiKey() })
  const response = await edinetFetch(
    `${API_BASE}/documents/${encodeURIComponent(documentId)}?${params}`,
    `EDINET document ${documentId}`,
  )
  const contentLength = Number(response.headers.get('content-length') ?? 0)
  if (contentLength > maxArchiveBytes) throw new Error(`EDINET archive too large: ${contentLength} bytes`)
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.byteLength > maxArchiveBytes) throw new Error(`EDINET archive too large: ${bytes.byteLength} bytes`)
  const files = unzipSync(bytes, {
    filter: (file) => PUBLIC_XBRL.test(file.name)
      || (withLinkbases && PUBLIC_LINKBASE.test(file.name))
      || /^PublicDoc\/0000000_header\.htm$/i.test(file.name),
  })
  const picked = pickEdinetPublicFiles(files)
  if (!picked) throw new Error(`EDINET document ${documentId}: PublicDoc XBRL not found`)
  const cover = files['PublicDoc/0000000_header.htm']
  return {
    xml: new TextDecoder('utf-8').decode(picked.xbrl),
    coverHtml: cover ? new TextDecoder('utf-8').decode(cover) : null,
    archiveDateHint: picked.xbrlName.match(/_(\d{4}-\d{2}-\d{2})\.xbrl$/i)?.[1] ?? null,
    linkbases: picked.linkbases,
  }
}

export async function downloadEdinetPublicXbrl(
  documentId: string,
  maxArchiveBytes = 80 * 1024 * 1024,
): Promise<string> {
  return (await downloadEdinetPublicArchive(documentId, maxArchiveBytes)).xml
}

/** The filing's XBRL with its presentation and Japanese label linkbases, as filed (for the kept copies). */
export async function downloadEdinetPublicXbrlWithLinkbases(
  documentId: string,
  maxArchiveBytes = 80 * 1024 * 1024,
): Promise<{ xml: string; linkbases: EdinetLinkbases }> {
  const { xml, linkbases } = await downloadEdinetPublicArchive(documentId, maxArchiveBytes, true)
  return { xml, linkbases }
}

export async function downloadEdinetPublicArchiveBytes(
  documentId: string,
  maxArchiveBytes = 80 * 1024 * 1024,
): Promise<Uint8Array> {
  const params = new URLSearchParams({ type: '1', 'Subscription-Key': apiKey() })
  const response = await edinetFetch(
    `${API_BASE}/documents/${encodeURIComponent(documentId)}?${params}`,
    `EDINET raw archive ${documentId}`,
  )
  const contentLength = Number(response.headers.get('content-length') ?? 0)
  if (contentLength > maxArchiveBytes) throw new Error(`EDINET archive too large: ${contentLength} bytes`)
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.byteLength > maxArchiveBytes) throw new Error(`EDINET archive too large: ${bytes.byteLength}`)
  return bytes
}

export async function downloadEdinetPublicXbrlWithCover(
  documentId: string,
  maxArchiveBytes = 80 * 1024 * 1024,
): Promise<{ xml: string; coverHtml: string | null; archiveDateHint: string | null }> {
  const { xml, coverHtml, archiveDateHint } = await downloadEdinetPublicArchive(documentId, maxArchiveBytes)
  return { xml, coverHtml, archiveDateHint }
}

export function tickerFromEdinetSecurityCode(secCode?: string | null): string | null {
  const value = secCode?.trim() ?? ''
  if (!/^[0-9A-Z]{5}$/.test(value)) return null
  return value.endsWith('0') ? value.slice(0, -1) : value
}

// withdrawalStatus (取下区分, EDINET API spec v2, 3-1 書類一覧API, item 32): '1' is a withdrawal notice (取下書), '2' a
// withdrawn filing, '0' any other. The spec's daily update also empties a withdrawn filing's codes, so '2' is a guard.
export function isAnnualSecuritiesReport(document: EdinetDocumentIndexRow): boolean {
  return ['120', '130'].includes(document.docTypeCode ?? '')
    && !['1', '2'].includes(document.withdrawalStatus ?? '')
    && document.xbrlFlag === '1'
    && tickerFromEdinetSecurityCode(document.secCode) != null
}
