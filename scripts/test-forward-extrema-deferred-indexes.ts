// Deferred secondary indexes for a full forward_extrema rewrite (us-rebuild 2026-11-29).
// Runs scripts/batch-forward-extrema.ts against throwaway SQLite files only (never a real DB).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createClient } from '@libsql/client'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fext-deferred-'))
const tsx = path.join(process.cwd(), 'node_modules', '.bin', 'tsx')

function run(dbPath: string, checkpointDir: string, extra: Record<string, string>, expectFailure = false): string {
  const result = spawnSync(tsx, ['scripts/batch-forward-extrema.ts'], {
    cwd: process.cwd(),
    encoding: 'utf8',
    env: {
      NODE_ENV: 'test',
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? '',
      TMPDIR: root,
      USE_LOCAL_DB: '1',
      STOCKBOARD_DB_PATH: dbPath,
      STOCKBOARD_CHECKPOINT_DIR: checkpointDir,
      STOCKBOARD_MEMORY_MIN_FREE_PERCENT: '0',
      BACKTEST_RECENT_DAYS: '0',
      FORWARD_EXTREMA_START_DATE: '1900-01-01',
      FORWARD_EXTREMA_HORIZONS: '5,10',
      FORWARD_EXTREMA_WRITE_MODEL_LABELS: '0',
      FORWARD_EXTREMA_WRITE_BATCH_TICKERS: '2',
      FORWARD_EXTREMA_PROGRESS_EVERY: '1',
      FORWARD_EXTREMA_RESUME: '1',
      ...extra,
    },
  })
  if (expectFailure) assert.notEqual(result.status, 0, 'expected the failpoint to stop the run')
  else assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  return result.stdout
}

async function seed(dbPath: string): Promise<void> {
  // Let the script create the schema (ensureSchema), then add prices and stale forward_extrema rows.
  const empty = path.join(root, 'empty-checkpoints')
  run(dbPath, empty, {})
  const db = createClient({ url: `file:${dbPath}` })
  const tickers = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE']
  for (const [t, ticker] of tickers.entries()) {
    for (let day = 0; day < 40; day += 1) {
      const date = new Date(Date.UTC(2024, 0, 1 + day)).toISOString().slice(0, 10)
      const close = 100 + t * 10 + Math.sin(day / 3) * 5 + day * 0.2
      await db.execute({
        sql: 'INSERT INTO ohlcv_daily (ticker, date, open, high, low, close, volume) VALUES (?, ?, ?, ?, ?, ?, ?)',
        args: [ticker, date, close, close + 1, close - 1, close, 1000],
      })
    }
    // A stale row the full rewrite must delete.
    await db.execute({
      sql: `INSERT INTO forward_extrema (ticker, date, horizon_days, return_pct, hit_10, hit_20, hit_40) VALUES (?, '2023-01-01', 5, 99, 0, 0, 0)`,
      args: [ticker],
    })
  }
  db.close()
}

async function snapshot(dbPath: string): Promise<{ rows: string; indexes: string[] }> {
  const db = createClient({ url: `file:${dbPath}` })
  const rows = await db.execute(
    `SELECT ticker, date, horizon_days, return_pct, max_return_pct, min_return_pct, hit_10, days_to_max FROM forward_extrema ORDER BY ticker, date, horizon_days`,
  )
  const indexes = await db.execute(
    `SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'forward_extrema' AND sql IS NOT NULL ORDER BY name`,
  )
  db.close()
  return { rows: JSON.stringify(rows.rows), indexes: indexes.rows.map((row) => String(row.name)) }
}

async function main() {
  const plain = path.join(root, 'plain.db.building')
  const deferred = path.join(root, 'deferred.db.building')
  const resumed = path.join(root, 'resumed.db.building')
  const notShadow = path.join(root, 'live.db')
  for (const file of [plain, deferred, resumed, notShadow]) await seed(file)

  // 1. The deferred rewrite writes the same rows and ends with the same indexes.
  run(plain, path.join(root, 'cp-plain'), {})
  const out = run(deferred, path.join(root, 'cp-deferred'), { FORWARD_EXTREMA_DEFER_SECONDARY_INDEXES: '1' })
  assert.match(out, /forward_extrema deferred 5 secondary indexes \(dropped 5 now\)/)
  assert.match(out, /forward_extrema rebuilt index fext_horizon_date_idx/)
  const a = await snapshot(plain)
  const b = await snapshot(deferred)
  assert.equal(b.rows, a.rows)
  assert.deepEqual(b.indexes, a.indexes)
  assert.equal(a.indexes.length, 5)
  assert.ok(!a.rows.includes('2023-01-01'), 'stale rows were rewritten')
  assert.equal(fs.readdirSync(path.join(root, 'cp-deferred')).length, 0, 'sidecar and checkpoint removed')

  // 2. A run interrupted after the first write batch (indexes dropped, checkpoint and definitions kept) resumes
  //    from the same checkpoint and rebuilds the same indexes with the same rows.
  const cp = path.join(root, 'cp-resumed')
  run(resumed, cp, { FORWARD_EXTREMA_DEFER_SECONDARY_INDEXES: '1', FORWARD_EXTREMA_TEST_FAIL_AFTER_BATCHES: '1' }, true)
  assert.deepEqual((await snapshot(resumed)).indexes, [], 'indexes stay dropped after the interruption')
  const kept = fs.readdirSync(cp).sort()
  assert.ok(kept.some((name) => name.startsWith('forward-extrema-deferred-indexes-')), 'definitions kept')
  assert.ok(kept.some((name) => /^forward-extrema-[0-9a-f]+\.json$/.test(name)), 'checkpoint kept')
  const out2 = run(resumed, cp, { FORWARD_EXTREMA_DEFER_SECONDARY_INDEXES: '1', SKIP_SCHEMA_ENSURE: '1' })
  assert.match(out2, /forward_extrema resumed at /)
  assert.match(out2, /forward_extrema deferred 5 secondary indexes \(dropped 0 now\)/)
  const c = await snapshot(resumed)
  assert.deepEqual(c.indexes, a.indexes)
  assert.equal(c.rows, a.rows)
  assert.equal(fs.readdirSync(cp).length, 0, 'definitions and checkpoint removed after the rebuild')

  // 2b. Definitions written for another DB are refused (no index is dropped, nothing is rebuilt from them).
  const other = path.join(root, 'other.db.building')
  await seed(other)
  const cpOther = path.join(root, 'cp-other')
  fs.mkdirSync(cpOther, { recursive: true })
  const key = (await import('node:crypto')).createHash('sha256').update(path.resolve(other)).digest('hex').slice(0, 16)
  fs.writeFileSync(path.join(cpOther, `forward-extrema-deferred-indexes-${key}.json`),
    `${JSON.stringify({ dbPath: '/elsewhere.db.building', indexes: [] })}\n`)
  const bad = spawnSync(tsx, ['scripts/batch-forward-extrema.ts'], { cwd: process.cwd(), encoding: 'utf8', env: {
    NODE_ENV: 'test', PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', TMPDIR: root, USE_LOCAL_DB: '1',
    STOCKBOARD_DB_PATH: other, STOCKBOARD_CHECKPOINT_DIR: cpOther, STOCKBOARD_MEMORY_MIN_FREE_PERCENT: '0',
    BACKTEST_RECENT_DAYS: '0', FORWARD_EXTREMA_START_DATE: '1900-01-01', FORWARD_EXTREMA_HORIZONS: '5,10',
    FORWARD_EXTREMA_WRITE_MODEL_LABELS: '0', FORWARD_EXTREMA_DEFER_SECONDARY_INDEXES: '1' } })
  assert.notEqual(bad.status, 0)
  assert.match(`${bad.stdout}${bad.stderr}`, /deferred index file is not valid/)
  assert.equal((await snapshot(other)).indexes.length, 5, 'no index dropped when the definitions file is not valid')

  // 3. Not a .building shadow: the flag is ignored and no index is dropped.
  const out3 = run(notShadow, path.join(root, 'cp-live'), { FORWARD_EXTREMA_DEFER_SECONDARY_INDEXES: '1' })
  assert.match(out3, /deferred indexes not applied/)
  assert.doesNotMatch(out3, /dropped/)
  assert.deepEqual((await snapshot(notShadow)).indexes, a.indexes)

  fs.rmSync(root, { recursive: true, force: true })
  console.log('forward_extrema deferred index tests passed')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
