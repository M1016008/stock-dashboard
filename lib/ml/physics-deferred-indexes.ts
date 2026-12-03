// Defer the date-first indexes of ml_feature_vectors_v2 during a full-history physics feature rewrite of an isolated
// `.building` shadow DB, and build them once at the end (the same idea as the forward_extrema rewrite).
// A full rewrite inserts every ticker's whole history, so each date-first index is written at scattered pages and the
// writes slow down as the table grows. The ticker-first indexes are kept: the physics feature job reads by ticker.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export const PHYSICS_DATE_FIRST_INDEXES = [
  'ml_feature_vectors_v2_date_idx',
  'ml_feature_vectors_v2_date_only_idx',
] as const

type IndexDefinition = { name: string; sql: string }

const INDEX_SQL = /^CREATE INDEX (IF NOT EXISTS )?"?([A-Za-z0-9_]+)"? ON "?ml_feature_vectors_v2"? ?\(\s*(feature_set\s*,\s*)?date\s*\)$/i

function validIndex(value: unknown): value is IndexDefinition {
  const index = value as IndexDefinition
  const match = typeof index?.sql === 'string' ? INDEX_SQL.exec(index.sql.trim()) : null
  return typeof index?.name === 'string'
    && (PHYSICS_DATE_FIRST_INDEXES as readonly string[]).includes(index.name)
    && match != null
    && match[2] === index.name
}

function sqlite(dbPath: string, sql: string, json = false): string {
  if (!dbPath.startsWith('/')) throw new Error('physics_deferred_indexes_requires_absolute_path')
  return execFileSync('sqlite3', ['-batch', ...(json ? ['-json'] : []), '-cmd', '.timeout 600000', dbPath, sql], {
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
  }).trim()
}

function liveIndexes(dbPath: string): IndexDefinition[] {
  const names = PHYSICS_DATE_FIRST_INDEXES.map((name) => `'${name}'`).join(',')
  const output = sqlite(
    dbPath,
    `SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'ml_feature_vectors_v2' AND name IN (${names}) ORDER BY name`,
    true,
  )
  return output ? JSON.parse(output) as IndexDefinition[] : []
}

export function deferredPhysicsIndexFile(checkpointDirectory: string, dbPath: string): string {
  const key = createHash('sha256').update(path.resolve(dbPath)).digest('hex').slice(0, 16)
  return path.join(checkpointDirectory, `us-ml-physics-deferred-indexes-${key}.json`)
}

type Phase = 'deferred' | 'rebuilding'

// Only a real, single-linked `.building` file: a symlink or a hard link named `.building` could be another DB.
function assertShadowFile(dbPath: string): void {
  if (!dbPath.endsWith('.building')) throw new Error('physics date-first indexes are only deferred on a .building shadow DB')
  const stat = fs.lstatSync(dbPath)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1
    || fs.realpathSync(dbPath) !== path.join(fs.realpathSync(path.dirname(dbPath)), path.basename(dbPath))) {
    throw new Error(`physics date-first indexes are only deferred on a plain .building file: ${dbPath}`)
  }
}

function writeMarker(file: string, dbPath: string, indexes: IndexDefinition[], phase: Phase): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}.tmp`
  const handle = fs.openSync(temporary, 'w', 0o600)
  try {
    fs.writeFileSync(handle, `${JSON.stringify({ dbPath: path.resolve(dbPath), phase, indexes })}\n`, 'utf8')
    fs.fsyncSync(handle)
  } finally {
    fs.closeSync(handle)
  }
  fs.renameSync(temporary, file)
}

function readMarker(file: string, dbPath: string): { phase: Phase; indexes: IndexDefinition[] } | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { dbPath?: unknown; phase?: unknown; indexes?: unknown }
    if (
      parsed.dbPath !== path.resolve(dbPath)
      || (parsed.phase !== 'deferred' && parsed.phase !== 'rebuilding')
      || !Array.isArray(parsed.indexes)
      || !parsed.indexes.every(validIndex)
    ) {
      throw new Error(`physics deferred index file is not valid for this DB: ${file}`)
    }
    return { phase: parsed.phase, indexes: parsed.indexes }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

export function deferPhysicsDateIndexes(dbPath: string, checkpointDirectory: string): IndexDefinition[] {
  assertShadowFile(dbPath)
  const file = deferredPhysicsIndexFile(checkpointDirectory, dbPath)
  const marker = readMarker(file, dbPath)
  // A restart after every chunk was written (interrupted while rebuilding): keep the indexes already rebuilt.
  if (marker?.phase === 'rebuilding') {
    console.log(`ml_feature_vectors_v2 date-first indexes are being rebuilt; keeping the live ones (${marker.indexes.length} saved)`)
    return marker.indexes
  }
  const saved = marker?.indexes ?? []
  const live = liveIndexes(dbPath)
  if (!live.every(validIndex)) throw new Error('ml_feature_vectors_v2 has a date-first index this tool does not rebuild')
  const indexes = [...new Map([...saved, ...live].map((index) => [index.name, index])).values()]
  if (indexes.length === 0) throw new Error('ml_feature_vectors_v2 has no date-first index to defer and no saved definitions')
  // Save the definitions before dropping, so an interrupted run (or a restart) rebuilds exactly these indexes.
  writeMarker(file, dbPath, indexes, 'deferred')
  for (const index of live) sqlite(dbPath, `DROP INDEX IF EXISTS "${index.name}"`)
  console.log(`ml_feature_vectors_v2 deferred ${indexes.length} date-first indexes (dropped ${live.length} now)`)
  return indexes
}

export function rebuildPhysicsDateIndexes(dbPath: string, checkpointDirectory: string, indexes: IndexDefinition[]): void {
  assertShadowFile(dbPath)
  // From here on a restart must not drop what is already rebuilt (CREATE INDEX IF NOT EXISTS skips those).
  writeMarker(deferredPhysicsIndexFile(checkpointDirectory, dbPath), dbPath, indexes, 'rebuilding')
  for (const index of indexes) {
    const name = String((index as { name?: unknown }).name)
    if (!validIndex(index)) throw new Error(`refusing to rebuild an unexpected index definition: ${name}`)
    const startedAt = Date.now()
    sqlite(dbPath, index.sql.replace(/^CREATE INDEX (?!IF NOT EXISTS)/i, 'CREATE INDEX IF NOT EXISTS '))
    console.log(`ml_feature_vectors_v2 rebuilt index ${index.name} in ${((Date.now() - startedAt) / 60000).toFixed(1)}m`)
  }
  const normalize = (sql: string) => sql.replace(/IF NOT EXISTS /i, '').replace(/\s+/g, ' ').trim()
  const present = new Map(liveIndexes(dbPath).map((row) => [row.name, normalize(row.sql)]))
  const wrong = indexes.filter((index) => present.get(index.name) !== normalize(index.sql)).map((index) => index.name)
  if (wrong.length > 0) throw new Error(`ml_feature_vectors_v2 date-first indexes missing or different after rebuild: ${wrong.join(',')}`)
  fs.rmSync(deferredPhysicsIndexFile(checkpointDirectory, dbPath), { force: true })
}
