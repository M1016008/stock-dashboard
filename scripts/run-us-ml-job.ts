// scripts/run-us-ml-job.ts
//
// US ML jobs must always run against the external US analytics DB.  This
// wrapper gives both daily and full-history jobs the same guarded environment,
// so a direct npm invocation cannot accidentally write US artifacts into the JP
// stockboard database.

import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { exactForwardExtremaRecomputeBars } from '@/lib/backtest/forward-extrema'
import { ML_PRIMARY_HORIZON_LIST } from '@/lib/backtest/ml-horizons'
import { waitForMemoryHeadroom, withMemoryGuardEnv, withPhysicsHeap } from '@/lib/system/memory-guard'
import { resolveConfiguredStoragePath } from '@/lib/storage-paths'
import { guardForDatabase, requiresExternalStorageGuard } from '@/lib/storage/external-storage-guard'
import { sqliteCliReadArgs } from '@/lib/storage/sqlite-cli-read'
import { deferPhysicsDateIndexes, rebuildPhysicsDateIndexes } from '@/lib/ml/physics-deferred-indexes'

const DEFAULT_US_ANALYTICS_DB = '/Volumes/OWC Express 1M2 80G/stockboard-data/us/stockboard-us.db'
const US_ML_LOCK_PATH = path.join(
  os.homedir(),
  'Library',
  'Application Support',
  'StockBoard',
  'us-ml-job.lock',
)

type Mode = 'daily' | 'weekly' | 'full' | 'after-pms'
type EnvOverrides = Record<string, string | undefined>

const CHUNK_CHECKPOINT_VERSION = 1

type ChunkCheckpoint = {
  version: number
  signature: string
  completed: string[]
  updatedAt: string
}

let usMlLockOwned = false

function pidExists(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function acquireUsMlProcessLock(mode: Mode): boolean {
  fs.mkdirSync(path.dirname(US_ML_LOCK_PATH), { recursive: true })
  try {
    const handle = fs.openSync(US_ML_LOCK_PATH, 'wx', 0o600)
    fs.writeFileSync(handle, `${JSON.stringify({ pid: process.pid, mode, startedAt: new Date().toISOString() })}\n`)
    fs.closeSync(handle)
    usMlLockOwned = true
    return true
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST') throw error
  }

  try {
    const value = JSON.parse(fs.readFileSync(US_ML_LOCK_PATH, 'utf8')) as { pid?: unknown; mode?: unknown }
    const pid = Number(value.pid)
    if (pidExists(pid)) {
      console.log(`US ML ${mode} skipped: another US ML job is active (pid=${pid}, mode=${String(value.mode ?? '-')})`)
      return false
    }
  } catch {
    // An unreadable lock is treated as stale and replaced atomically below.
  }

  fs.unlinkSync(US_ML_LOCK_PATH)
  return acquireUsMlProcessLock(mode)
}

function releaseUsMlProcessLock(): void {
  if (!usMlLockOwned) return
  try {
    const value = JSON.parse(fs.readFileSync(US_ML_LOCK_PATH, 'utf8')) as { pid?: unknown }
    if (Number(value.pid) === process.pid) fs.unlinkSync(US_ML_LOCK_PATH)
  } catch {
    // A missing stale lock is already released.
  }
  usMlLockOwned = false
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function numberEnv(name: string, fallback: number): number {
  const value = Number(process.env[name])
  return Number.isFinite(value) && value > 0 ? value : fallback
}

function modeFromArg(value: string | undefined): Mode {
  if (value === 'daily' || value === 'weekly' || value === 'full' || value === 'after-pms') return value
  throw new Error('Usage: tsx scripts/run-us-ml-job.ts <daily|weekly|full|after-pms>')
}

async function runNpmOnce(script: string, env: NodeJS.ProcessEnv, overrides: EnvOverrides = {}): Promise<void> {
  await waitForMemoryHeadroom({ label: `npm run ${script}` })
  return new Promise((resolve, reject) => {
    const child = spawn('npm', ['run', script], {
      cwd: process.cwd(),
      env: withMemoryGuardEnv({ ...env, ...overrides }),
      stdio: 'inherit',
    })
    child.on('error', reject)
    child.on('close', (code, signal) => {
      if (code === 0) resolve()
      else reject(new Error(`npm run ${script} failed: code=${code}, signal=${signal ?? 'none'}`))
    })
  })
}

// On failure, record the DB/-wal/-shm state and open handles before rethrowing, so an
// intermittent "unable to open database file" can be diagnosed from the log alone.
// A query-only connection, not `-readonly`: /usr/bin/sqlite3 cannot open a WAL DB read-only (such as
// the .building shadow between child jobs) while its -wal/-shm are absent (lib/storage/sqlite-cli-read.ts).
function sqliteReadonly(dbPath: string, sql: string): string {
  if (requiresExternalStorageGuard(dbPath)) guardForDatabase(dbPath, 'us-ml-readonly-cli').assertWritable()
  try {
    return execFileSync('sqlite3', [...sqliteCliReadArgs(dbPath), sql], { encoding: 'utf8' }).trim()
  } catch (error) {
    // Diagnostics must never replace the original sqlite3 error.
    const files = [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]
    console.error(`US ML sqlite read failed: ${dbPath}`)
    for (const file of files) {
      try {
        const stat = fs.statSync(file, { throwIfNoEntry: false })
        console.error(stat ? `  ${file}: size=${stat.size} mtime=${stat.mtime.toISOString()} ino=${stat.ino}` : `  ${file}: missing`)
      } catch (statError) {
        console.error(`  ${file}: stat failed: ${statError instanceof Error ? statError.message : String(statError)}`)
      }
    }
    // Same lsof contract as lib/storage/storage-recovery.ts: status 1 with no output means no open handles.
    const present = files.filter(fs.existsSync)
    if (present.length === 0) {
      console.error('  lsof: skipped (no files present)')
    } else {
      const lsof = spawnSync('/usr/sbin/lsof', ['-n', '--', ...present], { encoding: 'utf8', timeout: 10_000 })
      console.error(lsof.status === 1 && !lsof.stdout?.trim() && !lsof.stderr?.trim()
        ? '  lsof: no open handles'
        : `  lsof: status=${lsof.status} signal=${lsof.signal ?? '-'} error=${lsof.error?.message ?? '-'}\n${lsof.stdout ?? ''}${lsof.stderr ?? ''}`.trimEnd())
    }
    throw error
  }
}

function sqliteInt(dbPath: string, sql: string): number {
  const value = Number(sqliteReadonly(dbPath, sql))
  return Number.isFinite(value) ? value : 0
}

function sqliteText(dbPath: string, sql: string): string {
  return sqliteReadonly(dbPath, sql)
}

function checkpointDirectory(env: NodeJS.ProcessEnv): string {
  return env.STOCKBOARD_CHECKPOINT_DIR?.trim()
    || path.join(os.homedir(), 'Library', 'Application Support', 'StockBoard', 'checkpoints')
}

function checkpointScriptPath(script: 'batch:ml-features' | 'batch:ml-physics-features'): string {
  return script === 'batch:ml-features'
    ? path.join(process.cwd(), 'scripts', 'batch-ml-features.ts')
    : path.join(process.cwd(), 'scripts', 'batch-ml-physics-features.ts')
}

function chunkCheckpointSignature(
  script: 'batch:ml-features' | 'batch:ml-physics-features',
  env: NodeJS.ProcessEnv,
  overrides: EnvOverrides,
  tickers: string[],
  chunkSize: number,
): string {
  const dbPath = env.STOCKBOARD_DB_PATH
  if (!dbPath) throw new Error('STOCKBOARD_DB_PATH is required to checkpoint US ML feature jobs')
  const latestDate = sqliteText(dbPath, 'SELECT MAX(date) FROM ohlcv_daily')
  const implementation = createHash('sha256').update(fs.readFileSync(checkpointScriptPath(script)))
  // The physics job's sector-context loading lives in a helper (2026-12-05); a change there must also restart chunks.
  if (script === 'batch:ml-physics-features') {
    implementation.update(fs.readFileSync(path.join(process.cwd(), 'lib', 'ml', 'physics-sector-context.ts')))
  }
  const implementationHash = implementation.digest('hex').slice(0, 16)
  return createHash('sha256').update(JSON.stringify({
    version: CHUNK_CHECKPOINT_VERSION,
    script,
    database: path.resolve(dbPath),
    latestDate,
    implementationHash,
    chunkSize,
    tickers,
    overrides,
  })).digest('hex').slice(0, 24)
}

function chunkCheckpointPath(
  script: 'batch:ml-features' | 'batch:ml-physics-features',
  env: NodeJS.ProcessEnv,
  signature: string,
): string {
  const label = script.replaceAll(':', '-').replaceAll('/', '-')
  return path.join(checkpointDirectory(env), `us-${label}-${signature}.json`)
}

function readChunkCheckpoint(file: string, signature: string): Set<string> {
  try {
    const checkpoint = JSON.parse(fs.readFileSync(file, 'utf8')) as ChunkCheckpoint
    if (
      checkpoint.version !== CHUNK_CHECKPOINT_VERSION
      || checkpoint.signature !== signature
      || !Array.isArray(checkpoint.completed)
      || checkpoint.completed.some((value) => typeof value !== 'string')
    ) {
      console.warn(`Ignoring incompatible US ML chunk checkpoint: ${file}`)
      return new Set()
    }
    return new Set(checkpoint.completed)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn(`US ML chunk checkpoint read failed: ${errorMessage(error)}`)
    }
    return new Set()
  }
}

function writeChunkCheckpoint(file: string, signature: string, completed: Set<string>): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}.tmp`
  const checkpoint: ChunkCheckpoint = {
    version: CHUNK_CHECKPOINT_VERSION,
    signature,
    completed: [...completed].sort(),
    updatedAt: new Date().toISOString(),
  }
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(checkpoint)}\n`, { mode: 0o600 })
    fs.renameSync(temporary, file)
  } catch (error) {
    try {
      fs.rmSync(temporary, { force: true })
    } catch {
      // Preserve the original checkpoint write error.
    }
    throw error
  }
}

function pipelineTickers(env: NodeJS.ProcessEnv, includeInactive: boolean): string[] {
  const dbPath = env.STOCKBOARD_DB_PATH
  if (!dbPath) throw new Error('STOCKBOARD_DB_PATH is required to split US ML feature jobs')
  if (requiresExternalStorageGuard(dbPath)) guardForDatabase(dbPath, 'us-ml-readonly-cli').assertWritable()
  return execFileSync(
    'sqlite3',
    [
      ...sqliteCliReadArgs(dbPath),
      includeInactive
        ? `SELECT DISTINCT ticker FROM ohlcv_daily ORDER BY ticker`
        : `SELECT DISTINCT o.ticker
           FROM ohlcv_daily o
           JOIN ticker_universe u ON u.ticker = o.ticker AND COALESCE(u.active, 1) = 1
           ORDER BY o.ticker`,
    ],
    { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 },
  ).trim().split(/\r?\n/).filter(Boolean)
}

async function runFeatureJobInTickerChunks(
  script: 'batch:ml-features' | 'batch:ml-physics-features',
  env: NodeJS.ProcessEnv,
  overrides: EnvOverrides,
  options: {
    chunkSizeEnv: string
    defaultChunkSize: number
    startEnv: string
    endEnv: string
    targetStartEnv: string
    targetEndEnv: string
    includeInactive?: boolean
  },
): Promise<void> {
  const explicitStart = env[options.startEnv]?.trim()
  const explicitEnd = env[options.endEnv]?.trim()
  if (explicitStart || explicitEnd) {
    await runNpm(script, env, {
      ...overrides,
      [options.targetStartEnv]: explicitStart,
      [options.targetEndEnv]: explicitEnd,
    })
    return
  }

  const chunkSize = numberEnv(options.chunkSizeEnv, options.defaultChunkSize)
  const tickers = pipelineTickers(env, options.includeInactive === true)
  const totalChunks = Math.ceil(tickers.length / chunkSize)
  const signature = chunkCheckpointSignature(script, env, overrides, tickers, chunkSize)
  const checkpointFile = chunkCheckpointPath(script, env, signature)
  const completedChunks = readChunkCheckpoint(checkpointFile, signature)
  console.log(`${script}: splitting ${tickers.length} active tickers into ${totalChunks} process chunks of up to ${chunkSize}`)

  for (let offset = 0; offset < tickers.length; offset += chunkSize) {
    const chunk = tickers.slice(offset, offset + chunkSize)
    const chunkNumber = Math.floor(offset / chunkSize) + 1
    const start = chunk[0]
    const end = chunk.at(-1)
    if (!start || !end) continue
    const chunkKey = `${start}\u0000${end}`
    if (completedChunks.has(chunkKey)) {
      console.log(`${script} chunk ${chunkNumber}/${totalChunks}: ${start}..${end} (checkpoint complete, skipped)`)
      continue
    }
    console.log(`${script} chunk ${chunkNumber}/${totalChunks}: ${start}..${end}`)
    await runNpm(script, env, {
      ...overrides,
      [options.targetStartEnv]: start,
      [options.targetEndEnv]: end,
    })
    completedChunks.add(chunkKey)
    writeChunkCheckpoint(checkpointFile, signature, completedChunks)
  }
}

function physicsEvaluationWindow(env: NodeJS.ProcessEnv, recentDaysValue: string): {
  trainStartDate: string
  startYear: string
  endYear: string
} {
  const dbPath = env.STOCKBOARD_DB_PATH
  const latestDate = dbPath ? sqliteText(dbPath, 'SELECT MAX(date) FROM ohlcv_daily') : ''
  const latestYear = /^\d{4}-\d{2}-\d{2}$/.test(latestDate)
    ? Number(latestDate.slice(0, 4))
    : new Date().getUTCFullYear()
  const recentDays = Number(recentDaysValue)
  if (recentDays === 0 && dbPath) {
    const featureSet = sqlQuote(env.ML_PHYSICS_FEATURE_SET?.trim() || 'ma_physics_v4')
    const earliestDate = sqliteText(
      dbPath,
      `SELECT MIN(date) FROM ml_feature_vectors_v2 WHERE feature_set = '${featureSet}'`,
    )
    const earliestYear = /^\d{4}-\d{2}-\d{2}$/.test(earliestDate)
      ? Number(earliestDate.slice(0, 4))
      : latestYear - 1
    return {
      trainStartDate: env.US_ML_FULL_START_DATE ?? '1900-01-01',
      startYear: String(Math.min(latestYear, earliestYear + 1)),
      endYear: String(latestYear),
    }
  }
  const evaluationYears = Math.max(1, Math.ceil((Number.isFinite(recentDays) ? recentDays : 420) / 252))
  const startYear = latestYear - evaluationYears + 1

  return {
    trainStartDate: `${startYear - 1}-01-01`,
    startYear: String(startYear),
    endYear: String(latestYear),
  }
}

function sqlQuote(value: string): string {
  return value.replaceAll("'", "''")
}

function latestEligibleMissingFeatureCount(env: NodeJS.ProcessEnv, minHistoryDays: string): number {
  const dbPath = env.STOCKBOARD_DB_PATH
  if (!dbPath) return 0
  const minRows = Number(minHistoryDays) || 1
  return sqliteInt(
    dbPath,
    `
    SELECT COUNT(*)
    FROM (
      SELECT o.ticker
      FROM ohlcv_daily o
      WHERE o.date = (SELECT MAX(date) FROM ohlcv_daily)
        AND (SELECT COUNT(*) FROM ohlcv_daily h WHERE h.ticker = o.ticker) >= ${minRows}
        AND NOT EXISTS (
          SELECT 1
          FROM ml_feature_vectors f
          WHERE f.ticker = o.ticker AND f.date = o.date
        )
      GROUP BY o.ticker
      )
    `,
  )
}

function latestEligibleMissingPhysicsFeatureCount(env: NodeJS.ProcessEnv, minHistoryDays: string): number {
  const dbPath = env.STOCKBOARD_DB_PATH
  if (!dbPath) return 0
  const featureSet = env.ML_PHYSICS_FEATURE_SET?.trim() || 'ma_physics_v4'
  const minRows = Number(minHistoryDays) || 1
  return sqliteInt(
    dbPath,
    `
    SELECT COUNT(*)
    FROM (
      SELECT d.ticker
      FROM daily_snapshots d
      WHERE d.date = (SELECT MAX(date) FROM daily_snapshots)
        AND (SELECT COUNT(*) FROM ohlcv_daily h WHERE h.ticker = d.ticker) >= ${minRows}
        AND NOT EXISTS (
          SELECT 1
          FROM ml_feature_vectors_v2 f
          WHERE f.ticker = d.ticker
            AND f.date = d.date
            AND f.feature_set = '${sqlQuote(featureSet)}'
        )
      GROUP BY d.ticker
      )
    `,
  )
}

function earliestPhysicsTrainingDate(env: NodeJS.ProcessEnv): string | null {
  const dbPath = env.STOCKBOARD_DB_PATH
  if (!dbPath) return null
  const labelDate = sqliteText(dbPath, 'SELECT MIN(date) FROM ml_short_labels')
  const featureSet = sqlQuote(env.ML_PHYSICS_FEATURE_SET?.trim() || 'ma_physics_v4')
  const featureDate = sqliteText(
    dbPath,
    `SELECT MIN(date) FROM ml_feature_vectors_v2 WHERE feature_set = '${featureSet}'`,
  )
  const dates = [labelDate, featureDate].filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date))
  return dates.sort().at(-1) ?? null
}

async function runNpm(script: string, env: NodeJS.ProcessEnv, overrides: EnvOverrides = {}): Promise<void> {
  const attempts = numberEnv('US_ML_STEP_MAX_ATTEMPTS', 3)
  const retryDelaySeconds = numberEnv('US_ML_STEP_RETRY_DELAY_SECONDS', 300)
  let lastError: unknown = null

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      if (attempt > 1) console.log(`US ML retry ${attempt}/${attempts}: npm run ${script}`)
      await runNpmOnce(script, env, overrides)
      return
    } catch (error) {
      lastError = error
      console.error(`US ML step failed ${attempt}/${attempts}: npm run ${script}: ${errorMessage(error)}`)
      if (attempt >= attempts) break
      await sleep(retryDelaySeconds * 1000)
    }
  }

  throw lastError instanceof Error ? lastError : new Error(errorMessage(lastError))
}

async function runFullHistory(
  env: NodeJS.ProcessEnv,
  options: { skipPms?: boolean; baseline?: boolean } = {},
): Promise<void> {
  const startDate = env.US_ML_FULL_START_DATE ?? '1900-01-01'
  const horizons = ML_PRIMARY_HORIZON_LIST
  const baseline = options.baseline === true
  const weeklyRecentDays = baseline ? '0' : env.US_ML_WEEKLY_RECENT_DAYS ?? '420'
  const featureRecentDays = env.US_ML_FEATURE_RECENT_DAYS ?? weeklyRecentDays
  const physicsFeatureRecentDays = env.US_ML_PHYSICS_RECENT_DAYS ?? weeklyRecentDays
  const analysisRecentDays = baseline
    ? '0'
    : env.US_BACKTEST_RECENT_DAYS ?? weeklyRecentDays
  const exactExtremaRecomputeBars = String(
    exactForwardExtremaRecomputeBars(horizons.split(',').map(Number)),
  )
  const physicsEvalWindow = physicsEvaluationWindow(env, weeklyRecentDays)

  if (!options.skipPms) {
    await runNpm('batch:physical-momentum:us-full', env, {
      US_PMS_RECENT_DAYS:
        env.US_PMS_RECENT_DAYS ?? (baseline ? '0' : env.US_PMS_WEEKLY_RECENT_DAYS ?? weeklyRecentDays),
      US_PMS_TICKER_CHUNK: env.US_PMS_WEEKLY_TICKER_CHUNK ?? '250',
      US_PMS_DATE_CHUNK: env.US_PMS_DATE_CHUNK ?? env.US_PMS_WEEKLY_DATE_CHUNK ?? '250',
    })
  }
  if (env.US_ML_SKIP_FORWARD_RETURNS === '1') {
    console.log('US ML full-history: skipping forward_returns by US_ML_SKIP_FORWARD_RETURNS=1')
  } else {
    await runNpm('batch:forward-returns:ml', env, {
      FORWARD_RETURN_HORIZONS: env.US_ML_FORWARD_RETURN_HORIZONS ?? horizons,
      FORWARD_RETURNS_TICKER_CHUNK_SIZE: env.FORWARD_RETURNS_TICKER_CHUNK_SIZE ?? '250',
    })
  }
  if (env.US_ML_SKIP_FORWARD_EXTREMA === '1') {
    console.log('US ML full-history: skipping forward_extrema by US_ML_SKIP_FORWARD_EXTREMA=1')
  } else {
    const requestedExtremaRecalcDays = env.US_ML_WEEKLY_EXTREMA_RECALC_DAYS?.trim()
    const extremaScript = baseline && !requestedExtremaRecalcDays
      ? 'batch:forward-extrema:ml'
      : 'batch:forward-extrema:ml-recent'
    await runNpm(extremaScript, env, {
      ML_WEEKLY_EXTREMA_RECENT_DAYS:
        requestedExtremaRecalcDays ?? exactExtremaRecomputeBars,
      ML_FULL_START_DATE: startDate,
      FORWARD_EXTREMA_START_DATE: startDate,
      FORWARD_EXTREMA_HORIZONS: horizons,
      FORWARD_EXTREMA_WRITE_MODEL_LABELS: '0',
      FORWARD_EXTREMA_ACTIVE_ONLY: baseline && !requestedExtremaRecalcDays ? '0' : '1',
      FORWARD_EXTREMA_PROGRESS_EVERY: env.FORWARD_EXTREMA_PROGRESS_EVERY ?? '25',
      FORWARD_EXTREMA_RESUME: env.FORWARD_EXTREMA_RESUME ?? '1',
      // Opt-in (us-rebuild plist): build the secondary indexes once after the full rewrite. The child skips the
      // schema ensure so a resumed run does not first rebuild the indexes it is about to drop.
      ...(env.US_ML_FORWARD_EXTREMA_DEFER_INDEXES === '1'
        ? { FORWARD_EXTREMA_DEFER_SECONDARY_INDEXES: '1', SKIP_SCHEMA_ENSURE: '1' }
        : {}),
    })
  }
  if (env.US_ML_SKIP_ML_FEATURES === '1') {
    console.log('US ML full-history: skipping ml-features by US_ML_SKIP_ML_FEATURES=1')
  } else {
    await runFeatureJobInTickerChunks('batch:ml-features', env, {
      ML_RECENT_DAYS: featureRecentDays,
      ML_MIN_HISTORY_DAYS: env.US_ML_FEATURE_MIN_HISTORY_DAYS ?? '1',
      ML_START_DATE: startDate,
      ML_HORIZONS: horizons,
      ML_FEATURE_ACTIVE_ONLY: baseline && featureRecentDays === '0' ? '0' : '1',
    }, {
      chunkSizeEnv: 'US_ML_FEATURE_TICKER_CHUNK_SIZE',
      defaultChunkSize: 200,
      startEnv: 'US_ML_FEATURE_TICKER_START',
      endEnv: 'US_ML_FEATURE_TICKER_END',
      targetStartEnv: 'ML_TICKER_START',
      targetEndEnv: 'ML_TICKER_END',
      includeInactive: baseline && featureRecentDays === '0',
    })
  }
  if (env.US_ML_SKIP_ML_LABELS === '1') {
    console.log('US ML full-history: skipping ml-labels by US_ML_SKIP_ML_LABELS=1')
  } else {
    await runNpm('batch:ml-labels', env, {
      ML_LABEL_RECENT_DAYS: env.US_ML_LABEL_RECENT_DAYS ?? weeklyRecentDays,
      ML_LABEL_DATE_CHUNK_DAYS: env.US_ML_LABEL_DATE_CHUNK_DAYS ?? '365',
    })
  }
  if (env.US_ML_SKIP_ML_TRAIN === '1') {
    console.log('US ML full-history: skipping ml-train by US_ML_SKIP_ML_TRAIN=1')
  } else {
    await runNpm('batch:ml-train', env, {
      ML_HORIZONS: horizons,
      ML_TRAIN_START_DATE: startDate,
      ML_TRAIN_SAMPLE_MODE: env.US_ML_TRAIN_SAMPLE_MODE ?? (baseline ? 'all_paged' : 'yearly'),
      ML_TRAIN_LIMIT: env.US_ML_TRAIN_LIMIT ?? (baseline ? '0' : '240000'),
      ML_TRAIN_PER_YEAR_LIMIT: env.US_ML_TRAIN_PER_YEAR_LIMIT ?? '5000',
      ML_TRAIN_LABEL_SOURCE: 'extrema',
    })
  }
  await runNpm('batch:ml-candidates', env)
  await runNpm('batch:ml-predict', env)
  if (env.US_ML_SKIP_CONTEXT_FEATURES === '1') {
    console.log('US ML full-history: skipping ml-context-features by US_ML_SKIP_CONTEXT_FEATURES=1')
  } else {
    await runNpm('batch:ml-context-features', env, {
      ML_CONTEXT_RECENT_DAYS: env.US_ML_CONTEXT_RECENT_DAYS ?? weeklyRecentDays,
      ML_CONTEXT_START_DATE: startDate,
    })
  }
  if (env.US_ML_SKIP_PHYSICS_FEATURES === '1') {
    console.log('US ML full-history: skipping ml-physics-features by US_ML_SKIP_PHYSICS_FEATURES=1')
  } else {
    // Opt-in (us-rebuild plist): a full-history rewrite of the .building shadow writes the date-first indexes of
    // ml_feature_vectors_v2 at scattered pages; drop them for the chunks and build them once afterwards. The chunk
    // children skip the schema ensure (through env, not the overrides, so the chunk checkpoint signature is unchanged
    // and a restart continues from the completed chunks).
    const physicsDbPath = env.STOCKBOARD_DB_PATH?.trim() ?? ''
    const deferPhysicsIndexes = env.US_ML_PHYSICS_DEFER_DATE_INDEXES === '1'
      && baseline
      && physicsFeatureRecentDays === '0'
      && !env.US_ML_PHYSICS_TICKER_START?.trim()
      && !env.US_ML_PHYSICS_TICKER_END?.trim()
      && physicsDbPath.endsWith('.building')
      && path.resolve(env.US_ANALYTICS_DB_PATH?.trim() || physicsDbPath) === path.resolve(physicsDbPath)
    if (env.US_ML_PHYSICS_DEFER_DATE_INDEXES === '1' && !deferPhysicsIndexes) {
      console.log('US ML full-history: physics date-first indexes not deferred (only for a full baseline rewrite of a .building shadow DB)')
    }
    const deferredPhysicsIndexes = deferPhysicsIndexes ? deferPhysicsDateIndexes(physicsDbPath, checkpointDirectory(env)) : []
    // Opt-in (us-rebuild plist): a larger heap for the physics chunk children only, through env (not the overrides,
    // so the chunk checkpoint signature is unchanged); every other step keeps the memory guard's default.
    const physicsEnv = withPhysicsHeap(deferPhysicsIndexes ? { ...env, SKIP_SCHEMA_ENSURE: '1' } : env)
    await runFeatureJobInTickerChunks('batch:ml-physics-features', physicsEnv, {
      ML_PHYSICS_RECENT_DAYS: physicsFeatureRecentDays,
      ML_PHYSICS_MIN_HISTORY_DAYS: env.US_ML_PHYSICS_MIN_HISTORY_DAYS ?? '1',
      ML_PHYSICS_START_DATE: startDate,
      ML_PHYSICS_ACTIVE_ONLY: baseline && physicsFeatureRecentDays === '0' ? '0' : '1',
    }, {
      chunkSizeEnv: 'US_ML_PHYSICS_TICKER_CHUNK_SIZE',
      defaultChunkSize: 200,
      startEnv: 'US_ML_PHYSICS_TICKER_START',
      endEnv: 'US_ML_PHYSICS_TICKER_END',
      targetStartEnv: 'ML_PHYSICS_TICKER_START',
      targetEndEnv: 'ML_PHYSICS_TICKER_END',
      includeInactive: baseline && physicsFeatureRecentDays === '0',
    })
    if (deferPhysicsIndexes) rebuildPhysicsDateIndexes(physicsDbPath, checkpointDirectory(env), deferredPhysicsIndexes)
  }
  if (env.US_ML_SKIP_SHORT_LABELS === '1') {
    console.log('US ML full-history: skipping ml-short-labels by US_ML_SKIP_SHORT_LABELS=1')
  } else {
    // Physics training joins these labels. Generate them before training, while
    // RL states remain deferred until the refreshed candidates are available.
    await runNpm('batch:ml-short-labels', env, {
      ML_SHORT_HORIZONS: horizons,
      ML_SHORT_LABEL_RECENT_DAYS: env.US_ML_SHORT_LABEL_RECENT_DAYS ?? weeklyRecentDays,
      ML_SHORT_LABEL_START_DATE: startDate,
      ML_SHORT_WRITE_RL_STATES: '0',
      ML_SHORT_LABEL_DATE_CHUNK_DAYS: env.US_ML_SHORT_LABEL_DATE_CHUNK_DAYS ?? '365',
    })
  }
  if (env.US_ML_SKIP_PHYSICS_TRAIN === '1') {
    console.log('US ML full-history: skipping ml-physics-train by US_ML_SKIP_PHYSICS_TRAIN=1')
  } else {
    const physicsTrainStartDate = env.US_ML_PHYSICS_TRAIN_START_DATE
      ?? (baseline ? earliestPhysicsTrainingDate(env) : physicsEvalWindow.trainStartDate)
      ?? startDate
    await runNpm('batch:ml-physics-train', env, {
      ML_PHYSICS_HORIZONS: horizons,
      ML_PHYSICS_TRAIN_START_DATE: physicsTrainStartDate,
      ML_PHYSICS_TRAIN_SAMPLE_MODE:
        env.US_ML_PHYSICS_TRAIN_SAMPLE_MODE ?? 'yearly',
      ML_PHYSICS_TRAIN_LIMIT: env.US_ML_PHYSICS_TRAIN_LIMIT ?? (baseline ? '0' : '240000'),
      ML_PHYSICS_TRAIN_PER_YEAR_LIMIT: env.US_ML_PHYSICS_TRAIN_PER_YEAR_LIMIT ?? '5000',
      ML_PHYSICS_TRAIN_EPOCHS: env.US_ML_PHYSICS_TRAIN_EPOCHS ?? (baseline ? '8' : '6'),
      ML_PHYSICS_TRAIN_FAST_YEARLY_MODULO:
        env.US_ML_PHYSICS_TRAIN_FAST_YEARLY_MODULO ?? (baseline ? '2' : '10'),
    })
  }
  if (env.US_ML_SKIP_PHYSICS_CANDIDATES === '1') {
    console.log('US ML full-history: skipping ml-physics-candidates by US_ML_SKIP_PHYSICS_CANDIDATES=1')
  } else {
    await runNpm('batch:ml-physics-candidates', env, {
      ML_PHYSICS_HORIZONS: horizons,
      ML_PHYSICS_CANDIDATE_LIMIT: '120',
    })
  }
  if (env.US_ML_SKIP_INSIGHTS === '1') {
    console.log('US ML full-history: skipping ml-insights by US_ML_SKIP_INSIGHTS=1')
  } else {
    await runNpm('batch:ml-insights', env)
  }
  if (env.US_ML_SKIP_SHORT_LABELS === '1') {
    // The label-stage skip above also owns RL-state generation.
  } else {
    await runNpm('batch:ml-short-labels', env, {
      ML_SHORT_HORIZONS: horizons,
      ML_SHORT_LABEL_RECENT_DAYS: env.US_ML_SHORT_LABEL_RECENT_DAYS ?? weeklyRecentDays,
      ML_SHORT_LABEL_START_DATE: startDate,
      ML_SHORT_SKIP_LABEL_SYNC: '1',
      ML_SHORT_WRITE_RL_STATES: '1',
    })
  }
  if (env.US_ML_SKIP_SIMILARITY_EVAL === '1') {
    console.log('US ML full-history: skipping similarity evaluation by US_ML_SKIP_SIMILARITY_EVAL=1')
  } else {
    await runNpm('batch:ml-similarity-evaluate', env, {
      ML_SIMILARITY_EVAL_HORIZONS: horizons,
      ML_SIMILARITY_EVAL_STRICT: '1',
    })
  }
  // us-rebuild opt-in for the one-time baseline only (US only, so the JP stage of the same runner and later weekly
  // replays keep clock-dated evaluations and never replace the pinned rows).
  const evaluationDate = baseline && env.US_ML_EVALUATION_DATE?.trim()
    ? { ML_EVALUATION_DATE: env.US_ML_EVALUATION_DATE.trim() }
    : {}
  await runNpm('batch:ml-rl-policy', env, {
    ML_RL_HORIZONS: horizons,
    ML_RL_RECENT_DAYS: env.US_ML_RL_RECENT_DAYS ?? weeklyRecentDays,
    // us-rebuild fast7 opt-in (passed by ensure-us-adjusted-foundation only): a recent start instead of full history.
    ML_RL_START_DATE: env.US_ML_RL_START_DATE?.trim() || startDate,
    ML_RL_SQL_AGG: '1',
    ML_RL_PAGE_DATES: env.US_ML_RL_PAGE_DATES ?? '100',
    ...evaluationDate,
  })
  await runNpm('batch:ml-physics-status-evaluate', env, {
    ...evaluationDate,
    ML_PHYSICS_STATUS_HORIZONS: horizons,
    ML_PHYSICS_STATUS_RECENT_DAYS: env.US_ML_STATUS_RECENT_DAYS ?? weeklyRecentDays,
    ML_PHYSICS_STATUS_START_DATE: startDate,
    ML_PHYSICS_STATUS_SQL_AGG: env.US_ML_STATUS_SQL_AGG ?? '1',
  })
  await runNpm('batch:ml-physics-evaluate', env, {
    ML_PHYSICS_HORIZONS: horizons,
    ML_PHYSICS_EVAL_TRAIN_START_DATE:
      env.US_ML_PHYSICS_EVAL_TRAIN_START_DATE ?? physicsEvalWindow.trainStartDate,
    ML_PHYSICS_EVAL_START_YEAR:
      env.US_ML_PHYSICS_EVAL_START_YEAR ?? physicsEvalWindow.startYear,
    ML_PHYSICS_EVAL_END_YEAR:
      env.US_ML_PHYSICS_EVAL_END_YEAR ?? physicsEvalWindow.endYear,
  })
  if (env.US_ML_SKIP_ANALYSIS_FOUNDATION === '1') {
    console.log('US ML full-history: skipping analysis foundation by US_ML_SKIP_ANALYSIS_FOUNDATION=1')
  } else {
    await runNpm('batch:weekly-ohlcv', env, {
      BACKTEST_RECENT_DAYS: analysisRecentDays,
    })
    await runNpm('batch:technical-signals', env, {
      BACKTEST_RECENT_DAYS: analysisRecentDays,
    })
    await runNpm('batch:pattern-stats', env, {
      PATTERN_STAT_HORIZONS: env.US_PATTERN_STAT_HORIZONS ?? horizons,
    })
    await runNpm('batch:stage-transitions', env)
    await runNpm('batch:signal-stats', env, {
      BACKTEST_RECENT_DAYS: analysisRecentDays,
      SIGNAL_STATS_LIMIT_GROUPS: '0',
      SIGNAL_STATS_DATE_CHUNK: env.US_SIGNAL_STATS_DATE_CHUNK ?? '20',
      SIGNAL_STATS_NATIVE_PARALLEL: env.US_SIGNAL_STATS_NATIVE_PARALLEL ?? '3',
    })
    await runNpm('batch:signal-return-stats', env, {
      BACKTEST_RECENT_DAYS: analysisRecentDays,
      SIGNAL_RETURN_HORIZONS: env.US_SIGNAL_RETURN_HORIZONS ?? horizons,
      SIGNAL_RETURN_NATIVE_PARALLEL: env.US_SIGNAL_RETURN_NATIVE_PARALLEL ?? '1',
      SIGNAL_RETURN_MEDIAN_SAMPLE_MOD:
        env.US_SIGNAL_RETURN_MEDIAN_SAMPLE_MOD ?? (baseline ? '10' : '1'),
      SIGNAL_RETURN_TMPDIR:
        env.US_SIGNAL_RETURN_TMPDIR ?? '/tmp/stockboard-us-signal-return',
    })
    await runNpm('batch:serving-backtest:full', env, {
      SERVING_DATE_LIMIT: env.US_SERVING_DATE_LIMIT ?? '201',
      SERVING_EVIDENCE_DATE_LIMIT: env.US_SERVING_EVIDENCE_DATE_LIMIT ?? '10',
      SERVING_SUMMARY_DATE_CHUNK: env.US_SERVING_SUMMARY_DATE_CHUNK ?? '40',
    })
    await runNpm('batch:dashboard-cache', env)
  }
  await runNpm('batch:us-ml-health', env, {
    US_ML_HEALTH_WRITE: '1',
  })
  await runNpm('batch:ml-accuracy-health', env, {
    ML_ACCURACY_STRICT: '1',
  })
}

async function runDailyServing(env: NodeJS.ProcessEnv): Promise<void> {
  const startDate = env.US_ML_FULL_START_DATE ?? '1900-01-01'
  const horizons = ML_PRIMARY_HORIZON_LIST
  const dailyRecentDays = env.US_ML_DAILY_RECENT_DAYS ?? '2'
  const dailyMinHistoryDays = env.US_ML_DAILY_MIN_HISTORY_DAYS ?? '220'

  if (env.US_ML_SKIP_DAILY_PMS === '1') {
    console.log('US ML daily: skipping PMS by US_ML_SKIP_DAILY_PMS=1')
  } else {
    await runNpm('batch:physical-momentum:us-full', env, {
      US_PMS_RECENT_DAYS: env.US_PMS_DAILY_RECENT_DAYS ?? '30',
      US_PMS_TICKER_CHUNK: env.US_PMS_DAILY_TICKER_CHUNK ?? '250',
      US_PMS_DATE_CHUNK: env.US_PMS_DAILY_DATE_CHUNK ?? '50',
    })
  }
  const featureMissingOnlyDate = env.US_ML_DAILY_FEATURE_MISSING_ONLY_DATE ?? 'latest'
  const featureTickerLimit = env.US_ML_DAILY_FEATURE_TICKER_LIMIT ?? '750'
  const featureMaxPasses = numberEnv('US_ML_DAILY_FEATURE_MAX_PASSES', 80)
  if (featureMissingOnlyDate === 'latest') {
    for (let pass = 1; pass <= featureMaxPasses; pass += 1) {
      console.log(`US ML daily features pass ${pass}/${featureMaxPasses}: counting eligible_missing...`)
      const missing = latestEligibleMissingFeatureCount(env, dailyMinHistoryDays)
      console.log(`US ML daily features pass ${pass}/${featureMaxPasses}: eligible_missing=${missing}, ticker_limit=${featureTickerLimit}`)
      if (missing <= 0) break
      await runNpm('batch:ml-features', env, {
        ML_RECENT_DAYS: dailyRecentDays,
        ML_MIN_HISTORY_DAYS: dailyMinHistoryDays,
        ML_START_DATE: startDate,
        ML_HORIZONS: horizons,
        ML_MISSING_ONLY_DATE: featureMissingOnlyDate,
        ML_TICKER_LIMIT: featureTickerLimit,
      })
    }
  } else {
    await runNpm('batch:ml-features', env, {
      ML_RECENT_DAYS: dailyRecentDays,
      ML_MIN_HISTORY_DAYS: dailyMinHistoryDays,
      ML_START_DATE: startDate,
      ML_HORIZONS: horizons,
      ML_MISSING_ONLY_DATE: featureMissingOnlyDate,
      ML_TICKER_LIMIT: env.US_ML_DAILY_FEATURE_TICKER_LIMIT,
    })
  }
  if (env.US_ML_DAILY_REFRESH_LABELS === '1') {
    await runNpm('batch:ml-labels', env, {
      ML_LABEL_RECENT_DAYS: env.US_ML_DAILY_LABEL_RECENT_DAYS ?? '10',
      ML_LABEL_DATE_CHUNK_DAYS: env.US_ML_DAILY_LABEL_DATE_CHUNK_DAYS ?? '7',
    })
    await runNpm('batch:ml-outcomes', env)
  } else {
    console.log('US ML daily: skipping labels/outcomes; weekly full ML refresh owns training data')
  }
  await runNpm('batch:ml-candidates', env)
  await runNpm('batch:ml-predict', env)
  await runNpm('batch:ml-context-features', env, {
    ML_CONTEXT_RECENT_DAYS: env.US_ML_CONTEXT_DAILY_RECENT_DAYS ?? '2',
    ML_CONTEXT_START_DATE: startDate,
  })
  const physicsMissingOnlyDate = env.US_ML_DAILY_PHYSICS_MISSING_ONLY_DATE ?? 'latest'
  const physicsTickerLimit = env.US_ML_DAILY_PHYSICS_TICKER_LIMIT ?? '500'
  const physicsMaxPasses = numberEnv('US_ML_DAILY_PHYSICS_MAX_PASSES', 80)
  const physicsMinHistoryDays = env.US_ML_PHYSICS_DAILY_MIN_HISTORY_DAYS ?? '220'
  if (physicsMissingOnlyDate === 'latest') {
    for (let pass = 1; pass <= physicsMaxPasses; pass += 1) {
      console.log(`US ML daily physics features pass ${pass}/${physicsMaxPasses}: counting eligible_missing...`)
      const missing = latestEligibleMissingPhysicsFeatureCount(env, physicsMinHistoryDays)
      console.log(`US ML daily physics features pass ${pass}/${physicsMaxPasses}: eligible_missing=${missing}, ticker_limit=${physicsTickerLimit}`)
      if (missing <= 0) break
      await runNpm('batch:ml-physics-features', env, {
        ML_PHYSICS_RECENT_DAYS: env.US_ML_PHYSICS_DAILY_RECENT_DAYS ?? '2',
        ML_PHYSICS_MIN_HISTORY_DAYS: physicsMinHistoryDays,
        ML_PHYSICS_START_DATE: startDate,
        ML_PHYSICS_MISSING_ONLY_DATE: physicsMissingOnlyDate,
        ML_PHYSICS_TICKER_LIMIT: physicsTickerLimit,
      })
    }
  } else {
    await runNpm('batch:ml-physics-features', env, {
      ML_PHYSICS_RECENT_DAYS: env.US_ML_PHYSICS_DAILY_RECENT_DAYS ?? '2',
      ML_PHYSICS_MIN_HISTORY_DAYS: physicsMinHistoryDays,
      ML_PHYSICS_START_DATE: startDate,
      ML_PHYSICS_MISSING_ONLY_DATE: physicsMissingOnlyDate,
      ML_PHYSICS_TICKER_LIMIT: env.US_ML_DAILY_PHYSICS_TICKER_LIMIT,
    })
  }
  await runNpm('batch:ml-physics-candidates', env, {
    ML_PHYSICS_HORIZONS: horizons,
    ML_PHYSICS_CANDIDATE_LIMIT: '120',
  })
  await runNpm('batch:ml-insights', env)
  if (env.US_ML_DAILY_REFRESH_RL === '1') {
    await runNpm('batch:ml-short-labels', env, {
      ML_SHORT_HORIZONS: horizons,
      ML_SHORT_LABEL_RECENT_DAYS: env.US_ML_DAILY_RL_RECENT_DAYS ?? '60',
      ML_SHORT_LABEL_START_DATE: startDate,
      ML_SHORT_RL_DATE_CHUNK_DAYS: env.US_ML_DAILY_RL_DATE_CHUNK_DAYS ?? '7',
      ML_SHORT_WRITE_RL_STATES: '1',
    })
    await runNpm('batch:ml-rl-policy', env, {
      ML_RL_HORIZONS: horizons,
      ML_RL_RECENT_DAYS: env.US_ML_DAILY_RL_RECENT_DAYS ?? '60',
      ML_RL_START_DATE: startDate,
      ML_RL_SQL_AGG: '1',
      ML_RL_PAGE_DATES: env.US_ML_RL_PAGE_DATES ?? '100',
    })
  } else {
    console.log('US ML daily: skipping RL state/policy refresh; weekly full ML refresh owns RL updates')
  }
  if (env.US_ML_DAILY_REFRESH_STATUS === '1') {
    await runNpm('batch:ml-physics-status-evaluate', env, {
      ML_PHYSICS_STATUS_HORIZONS: horizons,
      ML_PHYSICS_STATUS_RECENT_DAYS: env.US_ML_DAILY_STATUS_RECENT_DAYS ?? '60',
      ML_PHYSICS_STATUS_START_DATE: startDate,
    })
  } else {
    console.log('US ML daily: skipping physics status evaluation; weekly full ML refresh owns status evaluation')
  }
  await runNpm('batch:dashboard-cache', env)
  await runNpm('batch:us-ml-health', env, {
    US_ML_HEALTH_WRITE: '1',
    US_ML_HEALTH_MIN_HISTORY_DAYS: physicsMinHistoryDays,
  })
  if (env.US_ML_DAILY_ACCURACY_HEALTH === '1') {
    await runNpm('batch:ml-accuracy-health', env, {
      ML_ACCURACY_STRICT: '1',
    })
  }
}

async function main(): Promise<void> {
  const mode = modeFromArg(process.argv[2])
  const usAnalyticsDbPath = resolveConfiguredStoragePath(path.resolve(
    process.env.US_ANALYTICS_DB_PATH?.trim() || DEFAULT_US_ANALYTICS_DB,
  ))

  if (!fs.existsSync(usAnalyticsDbPath)) {
    throw new Error(`US analytics DB not found: ${usAnalyticsDbPath}`)
  }
  if (!acquireUsMlProcessLock(mode)) return

  try {
    const configuredStockboardDbPath = process.env.STOCKBOARD_DB_PATH?.trim()
    const sourceDbPath = process.env.STOCKBOARD_SOURCE_DB_PATH?.trim()
      || (
        configuredStockboardDbPath
        && path.resolve(configuredStockboardDbPath) !== usAnalyticsDbPath
          ? configuredStockboardDbPath
          : undefined
      )
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      USE_LOCAL_DB: '1',
      STOCKBOARD_DB_ROLE: 'us-analytics',
      STOCKBOARD_SOURCE_DB_PATH: sourceDbPath,
      STOCKBOARD_DB_PATH: usAnalyticsDbPath,
      US_ANALYTICS_DB_PATH: usAnalyticsDbPath,
      SQLITE_BUSY_RETRIES: process.env.SQLITE_BUSY_RETRIES ?? '12',
      UPDATE_CHILD_TIMEOUT_MINUTES: process.env.UPDATE_CHILD_TIMEOUT_MINUTES ?? '2880',
      US_ML_FULL_START_DATE: process.env.US_ML_FULL_START_DATE ?? '1900-01-01',
      US_ML_STEP_MAX_ATTEMPTS: process.env.US_ML_STEP_MAX_ATTEMPTS ?? '3',
      US_ML_STEP_RETRY_DELAY_SECONDS: process.env.US_ML_STEP_RETRY_DELAY_SECONDS ?? '300',
    }

    console.log(`US ML ${mode} job: db=${usAnalyticsDbPath}`)
    if (mode === 'daily' || mode === 'weekly') {
      await runNpm('batch:ml-pipeline-state', env, {
        ML_PIPELINE_ACTION: 'verify-or-adopt',
        ML_PIPELINE_MARKET: 'US',
      })
    }

    if (mode === 'full') await runFullHistory(env, { baseline: true })
    else if (mode === 'after-pms') await runFullHistory(env, { skipPms: true, baseline: true })
    else if (mode === 'weekly') await runFullHistory(env)
    else await runDailyServing(env)

    await runNpm('batch:ml-pipeline-state', env, {
      ML_PIPELINE_ACTION: mode === 'full' || mode === 'after-pms' ? 'mark-baseline' : 'mark-delta',
      ML_PIPELINE_MARKET: 'US',
    })
  } finally {
    releaseUsMlProcessLock()
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
