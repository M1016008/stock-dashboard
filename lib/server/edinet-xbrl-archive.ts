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
 * Files are written under a temporary name and renamed when complete, so a run stopped part-way never leaves
 * a broken file under the final name; a file that does not read back whole (gzip check, header, end) is not used.
 */
export const XBRL_NUMERIC_ARCHIVE_FORMAT = 'stockboard-xbrl-numeric-v1'

const STRUCTURE_NAMESPACES: Record<string, string> = {
  xbrli: 'http://www.xbrl.org/2003/instance',
  xbrldi: 'http://xbrl.org/2006/xbrldi',
  xsi: 'http://www.w3.org/2001/XMLSchema-instance',
}
const DOCUMENT_ID = /^[A-Za-z0-9_-]{1,40}$/
const END = '</xbrli:xbrl>\n'

const text = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const attr = (value: string) => text(value).replace(/"/g, '&quot;')

export function isArchivedFact(fact: XbrlFact): boolean {
  return fact.unitRef != null || /\/jpdei\//.test(fact.namespaceUri)
}

export function buildNumericXbrlArchive(reader: XbrlFactReader, documentId: string): string {
  const facts = reader.facts.filter(isArchivedFact)
  const namespaces = new Map(Object.entries(STRUCTURE_NAMESPACES))
  let defaultNamespace: string | null = null
  for (const fact of facts) {
    if (!fact.prefix) {
      if (defaultNamespace != null && defaultNamespace !== fact.namespaceUri) throw new Error(`${documentId}: two default namespaces`)
      defaultNamespace = fact.namespaceUri
      continue
    }
    const bound = namespaces.get(fact.prefix)
    if (bound != null && bound !== fact.namespaceUri) throw new Error(`${documentId}: prefix ${fact.prefix} has two namespaces`)
    namespaces.set(fact.prefix, fact.namespaceUri)
  }
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<!-- ${XBRL_NUMERIC_ARCHIVE_FORMAT} documentId=${documentId} sourceFacts=${reader.facts.length} -->`,
    `<xbrli:xbrl${defaultNamespace != null ? ` xmlns="${attr(defaultNamespace)}"` : ''}${
      [...namespaces].map(([prefix, uri]) => ` xmlns:${prefix}="${attr(uri)}"`).join('')}>`,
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
    const attributes = [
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

function archivePath(directory: string, documentId: string): string {
  if (!DOCUMENT_ID.test(documentId)) throw new Error(`not a document id: ${documentId}`)
  return path.join(directory, `${documentId}.xbrl.gz`)
}

export function writeNumericXbrlArchive(directory: string, documentId: string, xml: string): { bytes: number; sha256: string } {
  const target = archivePath(directory, documentId)
  fs.mkdirSync(directory, { recursive: true })
  const gz = zlib.gzipSync(Buffer.from(xml, 'utf8'), { level: 9 })
  const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`
  try {
    const descriptor = fs.openSync(temporary, 'wx')
    try {
      fs.writeSync(descriptor, gz)
      fs.fsyncSync(descriptor)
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

export type ArchiveRead =
  | { found: true; xml: string; sourceFacts: number; bytes: number; sha256: string }
  | { found: false; rejected: string | null }

/** The kept copy of a document, or why there is none to use (null: no file). */
export function readNumericXbrlArchive(directory: string, documentId: string): ArchiveRead {
  const target = archivePath(directory, documentId)
  let gz: Buffer
  try {
    gz = fs.readFileSync(target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { found: false, rejected: null }
    throw error
  }
  let xml: string
  try {
    xml = zlib.gunzipSync(gz).toString('utf8')
  } catch (error) {
    return { found: false, rejected: `gzip: ${error instanceof Error ? error.message : String(error)}` }
  }
  const header = xml.split('\n', 2)[1] ?? ''
  const match = header.match(/^<!-- (\S+) documentId=(\S+) sourceFacts=(\d+) -->$/)
  if (!match || match[1] !== XBRL_NUMERIC_ARCHIVE_FORMAT || match[2] !== documentId) return { found: false, rejected: 'header' }
  if (!xml.endsWith(END)) return { found: false, rejected: 'end' }
  return { found: true, xml, sourceFacts: Number(match[3]), bytes: gz.length, sha256: createHash('sha256').update(gz).digest('hex') }
}
