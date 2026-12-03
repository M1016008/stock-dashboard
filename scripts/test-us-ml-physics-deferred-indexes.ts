// Deferred date-first indexes of ml_feature_vectors_v2 for the US full-history physics rewrite (throwaway DB only).
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  PHYSICS_DATE_FIRST_INDEXES,
  deferPhysicsDateIndexes,
  deferredPhysicsIndexFile,
  rebuildPhysicsDateIndexes,
} from '@/lib/ml/physics-deferred-indexes'

const SCHEMA = [
  `CREATE TABLE ml_feature_vectors_v2 (
    ticker TEXT NOT NULL, date TEXT NOT NULL, feature_set TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
    stage_code TEXT, feature_json TEXT NOT NULL, vector_json TEXT NOT NULL,
    computed_at INTEGER NOT NULL DEFAULT (unixepoch()), PRIMARY KEY (ticker, date, feature_set))`,
  'CREATE INDEX IF NOT EXISTS ml_feature_vectors_v2_date_idx ON ml_feature_vectors_v2(feature_set, date)',
  'CREATE INDEX IF NOT EXISTS ml_feature_vectors_v2_date_only_idx ON ml_feature_vectors_v2(date)',
  'CREATE INDEX IF NOT EXISTS ml_feature_vectors_v2_ticker_date_idx ON ml_feature_vectors_v2(ticker, date)',
  'CREATE INDEX IF NOT EXISTS ml_feature_vectors_v2_feature_ticker_date_idx ON ml_feature_vectors_v2(feature_set, ticker, date)',
  "INSERT INTO ml_feature_vectors_v2 (ticker, date, feature_set, feature_json, vector_json) VALUES ('AAA', '2020-01-02', 'ma_physics_v4', '{}', '[]'), ('BBB', '2020-01-03', 'ma_physics_v4', '{}', '[]')",
  'PRAGMA journal_mode=WAL',
]

function sqlite(dbPath: string, sql: string): string {
  return execFileSync('sqlite3', ['-batch', dbPath, sql], { encoding: 'utf8' }).trim()
}

function indexNames(dbPath: string): string[] {
  return sqlite(dbPath, "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'ml_feature_vectors_v2' AND sql IS NOT NULL ORDER BY name")
    .split('\n').filter(Boolean)
}

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stockboard-physics-defer-'))
try {
  const dbPath = path.join(directory, 'stockboard-us.db.tiingo_adj_ohlc_ratio_v1.building')
  const checkpoints = path.join(directory, 'checkpoints')
  for (const sql of SCHEMA) sqlite(dbPath, sql)
  const before = sqlite(dbPath, "SELECT name || '|' || sql FROM sqlite_master WHERE type = 'index' AND name IN ('ml_feature_vectors_v2_date_idx','ml_feature_vectors_v2_date_only_idx') ORDER BY name")

  // Only a .building shadow DB.
  const production = path.join(directory, 'stockboard-us.db')
  for (const sql of SCHEMA) sqlite(production, sql)
  assert.throws(() => deferPhysicsDateIndexes(production, checkpoints), /only deferred on a \.building shadow DB/)
  // A symlink or a hard link named .building could be the production DB: refused, nothing dropped.
  const symlinked = path.join(directory, 'alias.building')
  fs.symlinkSync(production, symlinked)
  assert.throws(() => deferPhysicsDateIndexes(symlinked, checkpoints), /plain \.building file/)
  const hardlinked = path.join(directory, 'hard.building')
  fs.linkSync(production, hardlinked)
  assert.throws(() => deferPhysicsDateIndexes(hardlinked, checkpoints), /plain \.building file/)
  assert.equal(indexNames(production).length, 4, 'the production-like DB keeps all its indexes')

  // Defer: the two date-first indexes are dropped, the ticker-first ones stay, the definitions are saved first.
  const deferred = deferPhysicsDateIndexes(dbPath, checkpoints)
  assert.deepEqual(deferred.map((index) => index.name).sort(), [...PHYSICS_DATE_FIRST_INDEXES].sort())
  assert.deepEqual(indexNames(dbPath), ['ml_feature_vectors_v2_feature_ticker_date_idx', 'ml_feature_vectors_v2_ticker_date_idx'])
  const file = deferredPhysicsIndexFile(checkpoints, dbPath)
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)

  // A restart while they are dropped: the saved definitions are reused, nothing else is dropped.
  const again = deferPhysicsDateIndexes(dbPath, checkpoints)
  assert.deepEqual(again.map((index) => index.name).sort(), [...PHYSICS_DATE_FIRST_INDEXES].sort())
  assert.deepEqual(indexNames(dbPath), ['ml_feature_vectors_v2_feature_ticker_date_idx', 'ml_feature_vectors_v2_ticker_date_idx'])

  // Interrupted while rebuilding (the first index already built): a restart keeps it instead of dropping it again.
  sqlite(dbPath, 'CREATE INDEX ml_feature_vectors_v2_date_idx ON ml_feature_vectors_v2(feature_set, date)')
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), phase: 'rebuilding' }))
  const resumed = deferPhysicsDateIndexes(dbPath, checkpoints)
  assert.equal(resumed.length, 2)
  assert.ok(indexNames(dbPath).includes('ml_feature_vectors_v2_date_idx'), 'an index rebuilt before the interruption is kept')

  // Rebuild: the same definitions come back and the saved file is removed.
  rebuildPhysicsDateIndexes(dbPath, checkpoints, resumed)
  const after = sqlite(dbPath, "SELECT name || '|' || sql FROM sqlite_master WHERE type = 'index' AND name IN ('ml_feature_vectors_v2_date_idx','ml_feature_vectors_v2_date_only_idx') ORDER BY name")
  assert.equal(after, before)
  assert.equal(fs.existsSync(file), false)
  assert.equal(sqlite(dbPath, 'PRAGMA integrity_check'), 'ok')

  // A saved file for another DB is refused instead of being trusted.
  fs.mkdirSync(checkpoints, { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ dbPath: '/elsewhere.building', indexes: [] }))
  assert.throws(() => deferPhysicsDateIndexes(dbPath, checkpoints), /not valid for this DB/)
  fs.rmSync(file)

  // The job passes SKIP_SCHEMA_ENSURE through env only, so the physics chunk checkpoint signature does not change.
  const job = fs.readFileSync(path.join(process.cwd(), 'scripts/run-us-ml-job.ts'), 'utf8')
  assert.ok(job.includes("deferPhysicsIndexes ? { ...env, SKIP_SCHEMA_ENSURE: '1' } : env"))
  const physicsOverrides = job.slice(job.indexOf("await runFeatureJobInTickerChunks('batch:ml-physics-features'"), job.indexOf('chunkSizeEnv: \'US_ML_PHYSICS_TICKER_CHUNK_SIZE\''))
  assert.ok(!physicsOverrides.includes('SKIP_SCHEMA_ENSURE: \'1\',\n'), 'SKIP_SCHEMA_ENSURE must not be part of the overrides')
  assert.ok(job.indexOf('rebuildPhysicsDateIndexes(') > job.indexOf("await runFeatureJobInTickerChunks('batch:ml-physics-features'"))

  console.log('us ml physics deferred indexes: ok')
} finally {
  fs.rmSync(directory, { recursive: true, force: true })
}
