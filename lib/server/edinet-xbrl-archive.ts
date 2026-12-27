import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

import type { XbrlFact, XbrlFactReader } from '@/lib/edinet-xbrl-facts'

/**
 * A kept copy of what one EDINET filing says in numbers, so that a document can be read again (after the
 * concept rules change) without downloading it: every numeric fact (those with a unit, nil ones included,
 * whatever their concept or dimensions), every context and unit, and the DEI facts (accounting standard,
 * whether consolidated statements are prepared). Text is left out. The copy is itself an XBRL instance, so
 * the same reader reads it and gives the same facts as the filing for everything it keeps.
 *
 * The root declares every namespace the filing's root declares (so the prefixes used only in units and
 * dimensions keep their meaning); a fact whose prefix, or default namespace, is bound otherwise than at the
 * root carries its own declaration, so that its name reads back as in the filing.
 *
 * Files are written under a temporary name and renamed when complete, so a run stopped part-way never leaves
 * a broken file under the final name (the next run removes the temporary file it left, once an hour old); a file
 * that is too large, or does not read back whole (gzip check, size, header, end), is not used.
 *
 * Beside it, the filing's presentation (`<document>.pre.xml.gz`, 表示の順) and Japanese label
 * (`<document>.lab.xml.gz`, 日本語の名前) linkbases are kept as filed, only compressed: nothing reads them
 * here. They are written the same way, and before the numbers, so a kept copy of the numbers means its
 * linkbases were written too, or were not in the filing.
 */
export const XBRL_NUMERIC_ARCHIVE_FORMAT = 'stockboard-xbrl-numeric-v1'

const STRUCTURE_NAMESPACES: Record<string, string> = {
  xbrli: 'http://www.xbrl.org/2003/instance',
  xbrldi: 'http://xbrl.org/2006/xbrldi',
  xsi: 'http://www.w3.org/2001/XMLSchema-instance',
}
const DOCUMENT_ID = /^[A-Za-z0-9_-]{1,40}$/
const END = '</xbrli:xbrl>\n'
// A kept copy is far smaller than this (a few MB at most); a file that unpacks to more is not used.
export const MAX_ARCHIVE_XML_BYTES = 256 * 1024 * 1024
// Compressed, a kept copy is a few tens of KB (27 KB at most in the 98-company trial); a larger file is not read.
export const MAX_ARCHIVE_GZ_BYTES = 32 * 1024 * 1024
// A temporary file (<document>.xbrl.gz.<pid>.<uuid>.tmp) older than this was left by a run that stopped part-way:
// one being written now is far younger.
const TEMPORARY_FILE = /^[A-Za-z0-9_-]{1,40}\.(xbrl|pre\.xml|lab\.xml)\.gz\.\d+\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/
export const STALE_TEMPORARY_MS = 60 * 60 * 1000

const text = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const attr = (value: string) => text(value).replace(/"/g, '&quot;')

export function isArchivedFact(fact: XbrlFact): boolean {
  return fact.unitRef != null || /\/jpdei\//.test(fact.namespaceUri)
}

export function buildNumericXbrlArchive(reader: XbrlFactReader, documentId: string): string {
  const facts = reader.facts.filter(isArchivedFact)
  // The structure's own prefixes keep their meaning; the filing's other root declarations come next, then
  // the prefixes of facts that the root left undeclared (bound only lower down in the filing).
  const namespaces = new Map(Object.entries(STRUCTURE_NAMESPACES))
  for (const [prefix, uri] of Object.entries(reader.namespaces)) if (!namespaces.has(prefix)) namespaces.set(prefix, uri)
  for (const fact of facts) if (!namespaces.has(fact.prefix)) namespaces.set(fact.prefix, fact.namespaceUri)
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<!-- ${XBRL_NUMERIC_ARCHIVE_FORMAT} documentId=${documentId} sourceFacts=${reader.facts.length} -->`,
    `<xbrli:xbrl${[...namespaces].map(([prefix, uri]) => ` ${prefix ? `xmlns:${prefix}` : 'xmlns'}="${attr(uri)}"`).join('')}>`,
  ]
  // Every context is kept: the reader works out consolidation from all of them.
  for (const context of reader.contexts.values()) {
    const identifier = context.entityIdentifier != null
      ? `<xbrli:identifier${context.entityScheme != null ? ` scheme="${attr(context.entityScheme)}"` : ''}>${text(context.entityIdentifier)}</xbrli:identifier>`
      : ''
    const members = context.dimensions.map((dimension) => {
      const tag = dimension.typed ? 'xbrldi:typedMember' : 'xbrldi:explicitMember'
      return `<${tag} dimension="${attr(dimension.dimension)}">${text(dimension.member)}</${tag}>`
    }).join('')
    const period = context.period.kind === 'instant'
      ? `<xbrli:instant>${text(context.period.instant)}</xbrli:instant>`
      : context.period.kind === 'duration'
        ? `<xbrli:startDate>${text(context.period.startDate)}</xbrli:startDate><xbrli:endDate>${text(context.period.endDate)}</xbrli:endDate>`
        : context.period.kind === 'forever' ? '<xbrli:forever/>' : ''
    lines.push(`<xbrli:context id="${attr(context.id)}"><xbrli:entity>${identifier}${
      members ? `<xbrli:segment>${members}</xbrli:segment>` : ''}</xbrli:entity><xbrli:period>${period}</xbrli:period></xbrli:context>`)
  }
  const measures = (items: string[]) => items.map((item) => `<xbrli:measure>${text(item)}</xbrli:measure>`).join('')
  for (const unit of reader.units.values()) {
    const divide = unit.numeratorMeasures.length > 0 || unit.denominatorMeasures.length > 0
      ? `<xbrli:divide><xbrli:unitNumerator>${measures(unit.numeratorMeasures)}</xbrli:unitNumerator><xbrli:unitDenominator>${
        measures(unit.denominatorMeasures)}</xbrli:unitDenominator></xbrli:divide>`
      : ''
    lines.push(`<xbrli:unit id="${attr(unit.id)}">${measures(unit.measures)}${divide}</xbrli:unit>`)
  }
  for (const fact of facts) {
    const name = fact.prefix ? `${fact.prefix}:${fact.localName}` : fact.localName
    const ownDeclaration = namespaces.get(fact.prefix) === fact.namespaceUri ? ''
      : ` ${fact.prefix ? `xmlns:${fact.prefix}` : 'xmlns'}="${attr(fact.namespaceUri)}"`
    const attributes = [
      ownDeclaration,
      ` contextRef="${attr(fact.contextRef)}"`,
      fact.unitRef != null ? ` unitRef="${attr(fact.unitRef)}"` : '',
      fact.decimals != null ? ` decimals="${fact.decimals}"` : '',
      fact.scale != null ? ` scale="${fact.scale}"` : '',
      fact.sign != null ? ` sign="${attr(fact.sign)}"` : '',
      fact.isNil ? ' xsi:nil="true"' : '',
    ].join('')
    lines.push(`<${name}${attributes}>${text(fact.value)}</${name}>`)
  }
  return `${lines.join('\n')}\n${END}`
}

export type LinkbaseKind = 'pre' | 'lab'
export const LINKBASE_KINDS: readonly LinkbaseKind[] = ['pre', 'lab']

function archivePath(directory: string, documentId: string, kind: 'xbrl' | LinkbaseKind = 'xbrl'): string {
  if (!DOCUMENT_ID.test(documentId)) throw new Error(`not a document id: ${documentId}`)
  return path.join(directory, kind === 'xbrl' ? `${documentId}.xbrl.gz` : `${documentId}.${kind}.xml.gz`)
}

export function writeNumericXbrlArchive(directory: string, documentId: string, xml: string): { bytes: number; sha256: string } {
  return writeKeptFile(archivePath(directory, documentId), documentId, Buffer.from(xml, 'utf8'))
}

/** Keeps a linkbase of the filing as filed, compressed; one that would unpack to more than the limit is refused. */
export function writeLinkbaseArchive(directory: string, documentId: string, kind: LinkbaseKind, content: Uint8Array): { bytes: number; sha256: string } {
  const target = archivePath(directory, documentId, kind)
  if (content.byteLength > MAX_ARCHIVE_XML_BYTES) throw new Error(`${documentId} ${kind}: ${content.byteLength} bytes, over ${MAX_ARCHIVE_XML_BYTES}`)
  return writeKeptFile(target, documentId, content)
}

/** Whether both linkbases of a document are kept and read back whole (a link, a cut or broken file is not). */
export function hasLinkbaseArchives(directory: string, documentId: string): boolean {
  return LINKBASE_KINDS.every((kind) => readKeptFile(archivePath(directory, documentId, kind), MAX_ARCHIVE_GZ_BYTES).found)
}

/**
 * Removes a document's kept files (its numbers and both linkbases) before they are written again from a new
 * download, so that a run stopped part-way leaves no copy of the numbers (the next run downloads the document
 * again) and no file the new zip did not have. Only plain files and links are removed (a link, not what it
 * points to); anything else under those names is left, and writing over it then fails.
 */
export function removeKeptFiles(directory: string, documentId: string): void {
  for (const kind of ['xbrl', ...LINKBASE_KINDS] as const) {
    const target = archivePath(directory, documentId, kind)
    const stat = fs.lstatSync(target, { throwIfNoEntry: false })
    if (stat && (stat.isFile() || stat.isSymbolicLink())) fs.unlinkSync(target)
  }
}

function writeKeptFile(target: string, documentId: string, content: Uint8Array): { bytes: number; sha256: string } {
  fs.mkdirSync(path.dirname(target), { recursive: true })
  const gz = zlib.gzipSync(content, { level: 9 })
  const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`
  try {
    const descriptor = fs.openSync(temporary, 'wx')
    try {
      fs.writeFileSync(descriptor, gz)
      fs.fsyncSync(descriptor)
      const written = fs.fstatSync(descriptor).size
      if (written !== gz.length) throw new Error(`${documentId}: wrote ${written} of ${gz.length} bytes`)
    } finally {
      fs.closeSync(descriptor)
    }
    fs.renameSync(temporary, target)
  } catch (error) {
    fs.rmSync(temporary, { force: true })
    throw error
  }
  return { bytes: gz.length, sha256: createHash('sha256').update(gz).digest('hex') }
}

/** Removes the temporary files that stopped runs left (only this module's own, only plain files); returns how many. */
export function removeStaleArchiveTemporaries(directory: string, now: number, olderThanMs = STALE_TEMPORARY_MS): number {
  let names: string[]
  try {
    names = fs.readdirSync(directory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0
    throw error
  }
  let removed = 0
  for (const name of names) {
    if (!TEMPORARY_FILE.test(name)) continue
    const file = path.join(directory, name)
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    if (!stat?.isFile() || now - stat.mtimeMs < olderThanMs) continue
    fs.rmSync(file, { force: true })
    removed += 1
  }
  return removed
}

export type ArchiveRead =
  | { found: true; xml: string; sourceFacts: number; bytes: number; sha256: string }
  | { found: false; rejected: string | null }

/** A kept file unpacked, or why it is not used (null: no file). Its size is looked at before it is read. */
function readKeptFile(target: string, maxBytes: number): { found: true; content: Buffer; bytes: number; sha256: string } | { found: false; rejected: string | null } {
  let descriptor: number
  try {
    // A link is not followed and a pipe does not block the open: either is then refused as not a plain file.
    descriptor = fs.openSync(target, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return { found: false, rejected: null }
    if (code === 'ELOOP') return { found: false, rejected: 'not a file' }
    throw error
  }
  let gz: Buffer
  try {
    const stat = fs.fstatSync(descriptor)
    if (!stat.isFile()) return { found: false, rejected: 'not a file' }
    if (stat.size > maxBytes) return { found: false, rejected: `size: ${stat.size} bytes, over ${maxBytes}` }
    gz = fs.readFileSync(descriptor)
  } finally {
    fs.closeSync(descriptor)
  }
  let content: Buffer
  try {
    content = zlib.gunzipSync(gz, { maxOutputLength: MAX_ARCHIVE_XML_BYTES })
  } catch (error) {
    return { found: false, rejected: `gzip: ${error instanceof Error ? error.message : String(error)}` }
  }
  return { found: true, content, bytes: gz.length, sha256: createHash('sha256').update(gz).digest('hex') }
}

/** The kept copy of a document, or why there is none to use (null: no file). Its size is looked at before it is read. */
export function readNumericXbrlArchive(directory: string, documentId: string, maxBytes = MAX_ARCHIVE_GZ_BYTES): ArchiveRead {
  const kept = readKeptFile(archivePath(directory, documentId), maxBytes)
  if (!kept.found) return kept
  const xml = kept.content.toString('utf8')
  const header = xml.split('\n', 2)[1] ?? ''
  const match = header.match(/^<!-- (\S+) documentId=(\S+) sourceFacts=(\d+) -->$/)
  if (!match || match[1] !== XBRL_NUMERIC_ARCHIVE_FORMAT || match[2] !== documentId) return { found: false, rejected: 'header' }
  if (!xml.endsWith(END)) return { found: false, rejected: 'end' }
  return { found: true, xml, sourceFacts: Number(match[3]), bytes: kept.bytes, sha256: kept.sha256 }
}

/** A kept linkbase as filed, or why there is none to use (null: no file); read with the same checks as the numbers. */
export function readLinkbaseArchive(directory: string, documentId: string, kind: LinkbaseKind, maxBytes = MAX_ARCHIVE_GZ_BYTES):
  { found: true; content: Buffer; bytes: number; sha256: string } | { found: false; rejected: string | null } {
  return readKeptFile(archivePath(directory, documentId, kind), maxBytes)
}
