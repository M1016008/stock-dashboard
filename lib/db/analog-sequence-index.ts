import { type Client, type InValue } from '@libsql/client'
import { openOptionalGuardedReadOnlyClient } from '@/lib/storage/guarded-libsql-client'
import { isStorageIoError } from '@/lib/storage/external-storage-guard'
import fs from 'node:fs'
import path from 'node:path'
import { localDbPath } from '@/lib/db/client'
import { resolveUsAnalyticsDbPath } from '@/lib/db/us-analytics'
import {
  MA_SEQUENCE_BAND_COUNT,
  MA_SEQUENCE_VERSION,
  maSequenceBandNeighbors,
} from '@/lib/ml/ma-sequence'
import {
  analogDateToEpochDay,
  deduplicateAnalogPriceRows,
  decodeAnalogPriceChunk,
} from '@/lib/ml/analog-price-chunks'

export type AnalogSequenceMarket = 'JP' | 'US'

export type AnalogSequenceIndexRow = {
  ticker: string
  date: string
  stageCode: string | null
  embedding: Uint8Array
  coverageMask: number
  bandMatches: number
}

export type AnalogSequenceIndexMeta = {
  market: AnalogSequenceMarket
  version: number
  sourceDate: string | null
  coverageFrom: string | null
  coverageTo: string | null
  rowCount: number
  completed: boolean
  updatedAt: string | null
  featureSchema: string | null
  embeddingBytes: number | null
  priceSourceDate: string | null
  priceCompleted: boolean
  priceChunksSourceDate: string | null
  priceChunksCompleted: boolean
}

export type AnalogSequencePriceRange = {
  ticker: string
  fromDate: string
  toDate: string
}

export type AnalogSequencePriceRow = {
  ticker: string
  date: string
  close: number
}

type RawIndexRow = {
  ticker: string
  date: string
  stage_code: string | null
  embedding: ArrayBuffer | Uint8Array
  coverage_mask: number
}

type RawMetaRow = {
  key: string
  value: string
}

const globalForAnalogIndex = global as unknown as {
  analogSequenceClients?: Partial<Record<AnalogSequenceMarket, Client>>
  analogSequencePaths?: Partial<Record<AnalogSequenceMarket, string>>
  analogSequenceIdentities?: Partial<Record<AnalogSequenceMarket, string | null>>
  analogSequenceReady?: Partial<Record<AnalogSequenceMarket, { client: Client; ready: Promise<void> }>>
}

// The weekly swaps a new index in under the same name (fs.renameSync in ensure-us-adjusted-foundation.ts), so the path alone
// does not show a new file: compare dev:ino too, as lib/db/us-analytics.ts does (report-15 10-1-1).
function fileIdentity(dbPath: string): string | null {
  try {
    const stat = fs.statSync(dbPath)
    return `${stat.dev}:${stat.ino}`
  } catch {
    return null
  }
}

// The replaced client may still serve a request that started before the swap; close it later.
function retireClient(client: Client): void {
  const timer = setTimeout(() => {
    try { client.close() } catch { /* already detached from new requests */ }
  }, 120_000)
  timer.unref()
}

function positiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback
}

function realDirectory(filePath: string): string {
  try {
    return path.dirname(fs.realpathSync(filePath))
  } catch {
    return path.dirname(filePath)
  }
}

export function resolveAnalogSequenceIndexPath(market: AnalogSequenceMarket): string {
  if (market === 'US') {
    const configured = process.env.ANALOG_US_DB_PATH?.trim()
    return configured
      ? path.resolve(configured)
      : path.join(
          realDirectory(resolveUsAnalyticsDbPath()),
          `analog-sequence-us-v${MA_SEQUENCE_VERSION}.db`,
        )
  }
  const configured = process.env.ANALOG_JP_DB_PATH?.trim()
  return configured
    ? path.resolve(configured)
    : path.join(realDirectory(localDbPath), `analog-sequence-jp-v${MA_SEQUENCE_VERSION}.db`)
}

export function hasAnalogSequenceIndex(market: AnalogSequenceMarket): boolean {
  return fs.existsSync(resolveAnalogSequenceIndexPath(market))
}

function getClient(market: AnalogSequenceMarket): Client | null {
  const dbPath = resolveAnalogSequenceIndexPath(market)
  globalForAnalogIndex.analogSequenceClients ??= {}
  globalForAnalogIndex.analogSequencePaths ??= {}
  globalForAnalogIndex.analogSequenceIdentities ??= {}
  const identity = fileIdentity(dbPath)
  const current = globalForAnalogIndex.analogSequenceClients[market]
  if (
    !current
    || globalForAnalogIndex.analogSequencePaths[market] !== dbPath
    || globalForAnalogIndex.analogSequenceIdentities[market] !== identity
  ) {
    const client = openOptionalGuardedReadOnlyClient(dbPath, 'analog-sequence-read')
    if (!client) return null
    if (current) retireClient(current)
    globalForAnalogIndex.analogSequenceClients[market] = client
    globalForAnalogIndex.analogSequencePaths[market] = dbPath
    globalForAnalogIndex.analogSequenceIdentities[market] = identity
  }
  return globalForAnalogIndex.analogSequenceClients[market]!
}

// Codex 12/30 (#219): the settings are made on the client that runs the query, and kept with it. A swap between the wait and
// the query would otherwise run the first query on the new client without them, and an old client's failed setup would drop
// the new one's.
async function readyClient(market: AnalogSequenceMarket): Promise<Client> {
  const client = getClient(market)
  if (!client) throw new Error('analog_sequence_index_unavailable')
  globalForAnalogIndex.analogSequenceReady ??= {}
  let entry = globalForAnalogIndex.analogSequenceReady[market]
  if (entry?.client !== client) {
    const created: { client: Client; ready: Promise<void> } = { client, ready: Promise.resolve() }
    created.ready = Promise.resolve()
      .then(async () => {
        await client.execute(`PRAGMA busy_timeout=${positiveInteger(process.env.SQLITE_BUSY_TIMEOUT_MS, 60_000)}`)
        const mmapMb = Math.min(
          2_048,
          Math.max(64, positiveInteger(process.env.ANALOG_SEQUENCE_MMAP_MB, 512)),
        )
        const cacheMb = Math.min(
          256,
          Math.max(16, positiveInteger(process.env.ANALOG_SEQUENCE_CACHE_MB, 64)),
        )
        await client.execute(`PRAGMA mmap_size=${mmapMb * 1_024 * 1_024}`)
        await client.execute(`PRAGMA cache_size=-${cacheMb * 1_024}`)
        await client.execute('PRAGMA query_only=ON')
      })
      .catch((error) => {
        if (globalForAnalogIndex.analogSequenceReady?.[market] === created) {
          delete globalForAnalogIndex.analogSequenceReady[market]
        }
        throw error
      })
    entry = created
    globalForAnalogIndex.analogSequenceReady[market] = created
  }
  await entry.ready
  return client
}

async function execute<T>(
  market: AnalogSequenceMarket,
  sql: string,
  args: readonly InValue[] = [],
): Promise<T[]> {
  try {
    const client = await readyClient(market)
    const result = await client.execute({ sql, args: [...args] })
    return result.rows.map((row) => ({ ...row })) as unknown as T[]
  } catch (error) {
    throw error
  }
}

function decodeBlob(value: ArrayBuffer | Uint8Array): Uint8Array {
  if (value instanceof Uint8Array) return value
  return new Uint8Array(value)
}

function yearWindows(fromDate: string, toDate: string, spanYears = 5): Array<[string, string]> {
  const fromYear = Number(fromDate.slice(0, 4))
  const toYear = Number(toDate.slice(0, 4))
  if (!Number.isFinite(fromYear) || !Number.isFinite(toYear)) return [[fromDate, toDate]]
  const windows: Array<[string, string]> = []
  for (let year = fromYear; year <= toYear; year += spanYears) {
    const start = year === fromYear ? fromDate : `${year}-01-01`
    const endYear = Math.min(toYear + 1, year + spanYears)
    const end = endYear > toYear ? toDate : `${endYear}-01-01`
    if (start < end) windows.push([start, end])
  }
  return windows.length > 0 ? windows : [[fromDate, toDate]]
}

function searchWindowSpanYears(market: AnalogSequenceMarket): number {
  const configured = positiveInteger(
    market === 'US'
      ? process.env.ANALOG_SEQUENCE_US_WINDOW_YEARS
      : process.env.ANALOG_SEQUENCE_JP_WINDOW_YEARS,
    market === 'US' ? 15 : 10,
  )
  return Math.min(25, Math.max(5, configured))
}

export async function readAnalogSequenceIndexMeta(
  market: AnalogSequenceMarket,
): Promise<AnalogSequenceIndexMeta | null> {
  if (!hasAnalogSequenceIndex(market)) return null
  try {
    const rows = await execute<RawMetaRow>(
      market,
      `
      SELECT key, value
      FROM analog_sequence_meta
      WHERE key IN (
        'version',
        'source_date',
        'coverage_from',
        'coverage_to',
        'row_count',
        'completed',
        'updated_at',
        'feature_schema',
        'embedding_bytes',
        'price_source_date',
        'price_completed',
        'price_chunks_source_date',
        'price_chunks_completed'
      )
      `,
    )
    const values = new Map(rows.map((row) => [row.key, row.value]))
    return {
      market,
      version: Number(values.get('version') ?? 0),
      sourceDate: values.get('source_date') ?? null,
      coverageFrom: values.get('coverage_from') ?? null,
      coverageTo: values.get('coverage_to') ?? null,
      rowCount: Number(values.get('row_count') ?? 0),
      completed: values.get('completed') === '1',
      updatedAt: values.get('updated_at') ?? null,
      featureSchema: values.get('feature_schema') ?? null,
      embeddingBytes: values.has('embedding_bytes')
        ? Number(values.get('embedding_bytes'))
        : null,
      priceSourceDate: values.get('price_source_date') ?? null,
      priceCompleted: values.get('price_completed') === '1',
      priceChunksSourceDate: values.get('price_chunks_source_date') ?? null,
      priceChunksCompleted: values.get('price_chunks_completed') === '1',
    }
  } catch (error) {
    if (isStorageIoError(error)) throw error
    return null
  }
}

type RawPriceChunkRow = {
  ticker: string
  chunk_year: number
  points: ArrayBuffer | Uint8Array
}

export async function readAnalogSequencePriceChunks(
  market: AnalogSequenceMarket,
  ranges: AnalogSequencePriceRange[],
): Promise<AnalogSequencePriceRow[]> {
  if (ranges.length === 0) return []
  if (ranges.length > 80) throw new Error('Too many analog price ranges in one query.')
  const rows = await execute<RawPriceChunkRow>(
    market,
    `
    SELECT ticker, chunk_year, points
    FROM analog_sequence_price_chunks
    WHERE ${ranges.map(() => '(ticker = ? AND chunk_year >= ? AND chunk_year <= ?)').join(' OR ')}
    ORDER BY ticker, chunk_year
    `,
    ranges.flatMap((range) => [
      range.ticker,
      Number(range.fromDate.slice(0, 4)),
      Number(range.toDate.slice(0, 4)),
    ]),
  )
  const rangesByTicker = new Map<string, Array<AnalogSequencePriceRange & {
    fromEpochDay: number
    toEpochDay: number
  }>>()
  for (const range of ranges) {
    const tickerRanges = rangesByTicker.get(range.ticker) ?? []
    tickerRanges.push({
      ...range,
      fromEpochDay: analogDateToEpochDay(range.fromDate),
      toEpochDay: analogDateToEpochDay(range.toDate),
    })
    rangesByTicker.set(range.ticker, tickerRanges)
  }
  const output: AnalogSequencePriceRow[] = []
  for (const row of rows) {
    for (const range of rangesByTicker.get(row.ticker) ?? []) {
      if (Number(row.chunk_year) < Number(range.fromDate.slice(0, 4))) continue
      if (Number(row.chunk_year) > Number(range.toDate.slice(0, 4))) continue
      for (const point of decodeAnalogPriceChunk(row.points, range.fromEpochDay, range.toEpochDay)) {
        output.push({ ticker: row.ticker, ...point })
      }
    }
  }
  return deduplicateAnalogPriceRows(output)
}

export async function readAnalogSequencePrices(
  market: AnalogSequenceMarket,
  ranges: AnalogSequencePriceRange[],
): Promise<AnalogSequencePriceRow[]> {
  if (ranges.length === 0) return []
  if (ranges.length > 80) throw new Error('Too many analog price ranges in one query.')
  return execute<AnalogSequencePriceRow>(
    market,
    `
    SELECT ticker, date, close
    FROM analog_sequence_prices
    WHERE ${ranges.map(() => '(ticker = ? AND date >= ? AND date <= ?)').join(' OR ')}
    ORDER BY ticker, date
    `,
    ranges.flatMap((range) => [range.ticker, range.fromDate, range.toDate]),
  )
}

export async function searchAnalogSequenceIndex(args: {
  market: AnalogSequenceMarket
  bands: number[]
  beforeDate: string
  excludeTicker?: string | null
  excludeAfterDate?: string | null
  perBandLimit?: number
  maxBitDistance?: number
}): Promise<AnalogSequenceIndexRow[]> {
  if (args.bands.length !== MA_SEQUENCE_BAND_COUNT) return []
  const perBandLimit = Math.min(
    50_000,
    Math.max(1_000, args.perBandLimit ?? positiveInteger(process.env.ANALOG_SEQUENCE_PER_BAND_LIMIT, 15_000)),
  )
  const maxBitDistance = Math.min(1, Math.max(0, args.maxBitDistance ?? 0))
  const meta = await readAnalogSequenceIndexMeta(args.market)
  const windows = yearWindows(
    meta?.coverageFrom || '1980-01-01',
    args.beforeDate,
    searchWindowSpanYears(args.market),
  )
  const perWindowLimit = Math.max(500, Math.ceil(perBandLimit / windows.length))
  const byKey = new Map<string, AnalogSequenceIndexRow>()
  for (let bandIndex = 0; bandIndex < MA_SEQUENCE_BAND_COUNT; bandIndex += 1) {
    const neighbors = maSequenceBandNeighbors(args.bands[bandIndex], maxBitDistance)
    const placeholders = neighbors.map(() => '?').join(', ')
    for (const [fromDate, toDate] of windows) {
      const rows = await execute<RawIndexRow>(
        args.market,
        `
        SELECT ticker, date, stage_code, embedding, coverage_mask
        FROM analog_sequence_index INDEXED BY analog_sequence_band${bandIndex}_idx
        WHERE band${bandIndex} IN (${placeholders})
          AND date >= ?
          AND date < ?
          ${args.excludeTicker && args.excludeAfterDate ? 'AND NOT (ticker = ? AND date >= ?)' : ''}
        ORDER BY date DESC
        LIMIT ?
        `,
        [
          ...neighbors,
          fromDate,
          toDate,
          ...(args.excludeTicker && args.excludeAfterDate ? [args.excludeTicker, args.excludeAfterDate] : []),
          perWindowLimit,
        ],
      )
      for (const row of rows) {
        const key = `${row.ticker}\u0000${row.date}`
        const existing = byKey.get(key)
        if (existing) {
          existing.bandMatches += 1
          continue
        }
        byKey.set(key, {
          ticker: row.ticker,
          date: row.date,
          stageCode: row.stage_code,
          embedding: decodeBlob(row.embedding),
          coverageMask: Number(row.coverage_mask),
          bandMatches: 1,
        })
      }
    }
  }
  return [...byKey.values()]
}

export async function searchAnalogSequenceIndexByStage(args: {
  market: AnalogSequenceMarket
  stageCodes: string[]
  beforeDate: string
  excludeTicker?: string | null
  excludeAfterDate?: string | null
  limitPerWindow?: number
}): Promise<AnalogSequenceIndexRow[]> {
  const stageCodes = [...new Set(args.stageCodes.filter((code) => /^[1-6]{5,6}$/.test(code)))]
  if (stageCodes.length === 0) return []
  const meta = await readAnalogSequenceIndexMeta(args.market)
  const windows = yearWindows(
    meta?.coverageFrom || '1980-01-01',
    args.beforeDate,
    searchWindowSpanYears(args.market),
  )
  const limitPerWindow = Math.min(5_000, Math.max(250, args.limitPerWindow ?? 1_200))
  const placeholders = stageCodes.map(() => '?').join(', ')
  const byKey = new Map<string, AnalogSequenceIndexRow>()
  for (const [fromDate, toDate] of windows) {
    const rows = await execute<RawIndexRow>(
      args.market,
      `
      SELECT ticker, date, stage_code, embedding, coverage_mask
      FROM analog_sequence_index INDEXED BY analog_sequence_stage_idx
      WHERE stage_code IN (${placeholders})
        AND date >= ?
        AND date < ?
        ${args.excludeTicker && args.excludeAfterDate ? 'AND NOT (ticker = ? AND date >= ?)' : ''}
      ORDER BY date DESC
      LIMIT ?
      `,
      [
        ...stageCodes,
        fromDate,
        toDate,
        ...(args.excludeTicker && args.excludeAfterDate ? [args.excludeTicker, args.excludeAfterDate] : []),
        limitPerWindow,
      ],
    )
    for (const row of rows) {
      const key = `${row.ticker}\u0000${row.date}`
      if (byKey.has(key)) continue
      byKey.set(key, {
        ticker: row.ticker,
        date: row.date,
        stageCode: row.stage_code,
        embedding: decodeBlob(row.embedding),
        coverageMask: Number(row.coverage_mask),
        bandMatches: 0,
      })
    }
  }
  return [...byKey.values()]
}

export async function assertAnalogSequenceIndexReady(
  market: AnalogSequenceMarket,
): Promise<AnalogSequenceIndexMeta> {
  const meta = await readAnalogSequenceIndexMeta(market)
  if (!meta || meta.version !== MA_SEQUENCE_VERSION || !meta.completed) {
    throw new Error(`${market}の局面検索索引が未構築です。`)
  }
  return meta
}
