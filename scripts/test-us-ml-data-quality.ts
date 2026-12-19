import assert from 'node:assert/strict'
import { spawnSync, type SpawnSyncReturns } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createClient, type Client } from '@libsql/client'
import {
  computeRecentForwardExtremaRows,
  recentForwardExtremaLoadBars,
  type ForwardExtremaBar,
} from '@/lib/backtest/forward-extrema'
import {
  isUsUniverseActive,
  shouldReconcileUsUniverse,
  usUniverseActivityCutoff,
} from '@/lib/us-universe-activity'

const root = process.cwd()
const tsx = path.join(root, 'node_modules', '.bin', 'tsx')
const temporaryDirectory = mkdtempSync(path.join(os.tmpdir(), 'stockboard-us-ml-quality-'))

assert.equal(usUniverseActivityCutoff(new Date('2026-10-14T00:00:00Z')), '2026-09-30')
assert.equal(usUniverseActivityCutoff(new Date('2026-10-14T23:59:00Z')), '2026-10-01')
assert.equal(isUsUniverseActive('2026-10-01', '2026-10-01'), true)
assert.equal(isUsUniverseActive('2026-09-30', '2026-10-01'), false)
assert.equal(isUsUniverseActive(null, '2026-10-01'), false)
assert.equal(shouldReconcileUsUniverse({ targeted: false, limit: 0, failed: 0 }), true)
assert.equal(shouldReconcileUsUniverse({ targeted: true, limit: 0, failed: 0 }), false)
assert.equal(shouldReconcileUsUniverse({ targeted: false, limit: 10, failed: 0 }), false)
assert.equal(shouldReconcileUsUniverse({ targeted: false, limit: 0, failed: 1 }), false)

function runScript(
  script: string,
  databasePath: string,
  extraEnv: Record<string, string> = {},
  scriptArgs: string[] = [],
): SpawnSyncReturns<string> {
  return spawnSync(tsx, [script, ...scriptArgs], {
    cwd: root,
    env: {
      ...process.env,
      TURSO_DATABASE_URL: '',
      TURSO_AUTH_TOKEN: '',
      USE_LOCAL_DB: '1',
      EXTERNAL_STORAGE_REQUIRED: 'false',
      STOCKBOARD_DB_ROLE: '',
      STOCKBOARD_DB_PATH: databasePath,
      SKIP_SCHEMA_ENSURE: '1',
      ...extraEnv,
    },
    encoding: 'utf8',
    timeout: 120_000,
    maxBuffer: 10 * 1024 * 1024,
  })
}

async function testContinuityRepairRunner(): Promise<void> {
  const databasePath = path.join(temporaryDirectory, 'continuity-repair.db')
  const client = createClient({ url: `file:${databasePath}` })
  await executeAll(client, [
    `CREATE TABLE ohlcv_daily (
      ticker TEXT NOT NULL,
      date TEXT NOT NULL,
      close REAL NOT NULL,
      PRIMARY KEY (ticker, date)
    )`,
    `CREATE TABLE forward_extrema (
      ticker TEXT NOT NULL,
      date TEXT NOT NULL,
      horizon_days INTEGER NOT NULL,
      end_date TEXT,
      PRIMARY KEY (ticker, date, horizon_days)
    )`,
    `CREATE TABLE forward_returns (
      ticker TEXT NOT NULL,
      date TEXT NOT NULL,
      horizon_days INTEGER NOT NULL,
      end_date TEXT NOT NULL,
      PRIMARY KEY (ticker, date, horizon_days)
    )`,
    `CREATE TABLE ml_short_labels (
      ticker TEXT NOT NULL,
      date TEXT NOT NULL,
      horizon_days INTEGER NOT NULL,
      PRIMARY KEY (ticker, date, horizon_days)
    )`,
    `CREATE TABLE rl_training_states_v2 (
      ticker TEXT NOT NULL,
      date TEXT NOT NULL,
      horizon_days INTEGER NOT NULL,
      action TEXT NOT NULL,
      PRIMARY KEY (ticker, date, horizon_days, action)
    )`,
    `CREATE TABLE ml_prediction_outcomes (
      as_of_date TEXT NOT NULL,
      horizon_days INTEGER NOT NULL,
      direction TEXT NOT NULL,
      ticker TEXT NOT NULL,
      PRIMARY KEY (as_of_date, horizon_days, direction, ticker)
    )`,
  ])
  await client.batch([
    { sql: "INSERT INTO ohlcv_daily VALUES ('REUSED', '2019-03-01', 0.000001)", args: [] },
    { sql: "INSERT INTO ohlcv_daily VALUES ('REUSED', '2019-03-02', 0.0000011)", args: [] },
    { sql: "INSERT INTO ohlcv_daily VALUES ('REUSED', '2026-06-01', 90)", args: [] },
    { sql: "INSERT INTO ohlcv_daily VALUES ('REUSED', '2026-06-02', 91)", args: [] },
    { sql: "INSERT INTO forward_extrema VALUES ('REUSED', '2019-03-01', 5, '2026-06-01')", args: [] },
    { sql: "INSERT INTO forward_extrema VALUES ('REUSED', '2026-06-01', 1, '2026-06-02')", args: [] },
    { sql: "INSERT INTO forward_returns VALUES ('REUSED', '2019-03-01', 5, '2026-06-01')", args: [] },
    { sql: "INSERT INTO forward_returns VALUES ('REUSED', '2026-06-01', 1, '2026-06-02')", args: [] },
    { sql: "INSERT INTO ml_short_labels VALUES ('REUSED', '2019-03-01', 5)", args: [] },
    { sql: "INSERT INTO rl_training_states_v2 VALUES ('REUSED', '2019-03-01', 5, 'wait')", args: [] },
    { sql: "INSERT INTO ml_prediction_outcomes VALUES ('2019-03-01', 5, 'long', 'REUSED')", args: [] },
  ], 'write')
  client.close()

  const repairEnv = {
    STOCKBOARD_DB_ROLE: 'us-analytics',
    US_ANALYTICS_DB_PATH: databasePath,
  }
  const dryRun = runScript('scripts/repair-us-ml-continuity.ts', databasePath, repairEnv)
  assert.equal(dryRun.status, 0, commandOutput(dryRun))
  assert.match(commandOutput(dryRun), /"mode": "DRY_RUN"/)
  assert.match(commandOutput(dryRun), /"invalidExtrema": 1/)
  assert.match(commandOutput(dryRun), /"invalidReturns": 1/)

  const beforeApply = createClient({ url: `file:${databasePath}` })
  assert.equal(await countRows(beforeApply, 'SELECT COUNT(*) AS count FROM forward_extrema'), 2)
  beforeApply.close()

  const apply = runScript('scripts/repair-us-ml-continuity.ts', databasePath, repairEnv, ['--apply'])
  assert.equal(apply.status, 0, commandOutput(apply))
  assert.match(commandOutput(apply), /"mode": "APPLY"/)

  const verify = createClient({ url: `file:${databasePath}` })
  assert.equal(await countRows(verify, 'SELECT COUNT(*) AS count FROM forward_extrema'), 1)
  assert.equal(await countRows(verify, 'SELECT COUNT(*) AS count FROM forward_returns'), 1)
  assert.equal(await countRows(verify, 'SELECT COUNT(*) AS count FROM ml_short_labels'), 0)
  assert.equal(await countRows(verify, 'SELECT COUNT(*) AS count FROM rl_training_states_v2'), 0)
  assert.equal(await countRows(verify, 'SELECT COUNT(*) AS count FROM ml_prediction_outcomes'), 0)
  verify.close()
}

function commandOutput(result: SpawnSyncReturns<string>): string {
  return `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim()
}

async function executeAll(client: Client, statements: string[]): Promise<void> {
  await client.batch(statements.map((sql) => ({ sql, args: [] })), 'write')
}

async function countRows(client: Client, sql: string, args: Array<string | number> = []): Promise<number> {
  const result = await client.execute({ sql, args })
  return Number(result.rows[0]?.count ?? 0)
}

async function testForwardReturnContinuity(): Promise<void> {
  const databasePath = path.join(temporaryDirectory, 'forward-returns.db')
  const client = createClient({ url: `file:${databasePath}` })
  await executeAll(client, [
    `CREATE TABLE batch_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_type TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      finished_at INTEGER,
      status TEXT NOT NULL,
      total_tickers INTEGER,
      succeeded INTEGER DEFAULT 0,
      failed INTEGER DEFAULT 0,
      rows_inserted INTEGER DEFAULT 0,
      error_summary TEXT
    )`,
    `CREATE TABLE ohlcv_daily (
      ticker TEXT NOT NULL,
      date TEXT NOT NULL,
      close REAL NOT NULL,
      PRIMARY KEY (ticker, date)
    )`,
    `CREATE TABLE forward_returns (
      ticker TEXT NOT NULL,
      date TEXT NOT NULL,
      horizon_days INTEGER NOT NULL,
      return_pct REAL NOT NULL,
      return_category TEXT NOT NULL,
      end_date TEXT NOT NULL,
      PRIMARY KEY (ticker, date, horizon_days)
    )`,
  ])
  const dates = [
    ...Array.from({ length: 6 }, (_, index) => `2019-03-${String(index + 1).padStart(2, '0')}`),
    ...Array.from({ length: 6 }, (_, index) => `2026-06-${String(index + 1).padStart(2, '0')}`),
  ]
  await client.batch(dates.map((date, index) => ({
    sql: 'INSERT INTO ohlcv_daily (ticker, date, close) VALUES (?, ?, ?)',
    args: ['REUSED', date, index < 6 ? 0.000001 + index * 0.00000001 : 90 + index],
  })), 'write')
  await client.execute({
    sql: `INSERT INTO forward_returns
      (ticker, date, horizon_days, return_pct, return_category, end_date)
      VALUES ('REUSED', '2019-03-02', 5, 999999999, 'very_up', '2026-06-01')`,
    args: [],
  })
  client.close()

  const result = runScript('scripts/batch-forward-returns.ts', databasePath, {
    TICKERS: 'REUSED',
    FORWARD_RETURN_HORIZONS: '5',
  })
  assert.equal(result.status, 0, commandOutput(result))

  const verify = createClient({ url: `file:${databasePath}` })
  const rows = await verify.execute(
    'SELECT date, end_date FROM forward_returns ORDER BY date',
  )
  assert.deepEqual(rows.rows.map((row) => [String(row.date), String(row.end_date)]), [
    ['2019-03-01', '2019-03-06'],
    ['2026-06-01', '2026-06-06'],
  ], commandOutput(result))
  verify.close()
}

const EXTREMA_SCHEMA = [
  `CREATE TABLE ohlcv_daily (
    ticker TEXT NOT NULL,
    date TEXT NOT NULL,
    high REAL NOT NULL,
    low REAL NOT NULL,
    close REAL NOT NULL,
    PRIMARY KEY (ticker, date)
  )`,
  `CREATE TABLE forward_extrema (
    ticker TEXT NOT NULL,
    date TEXT NOT NULL,
    horizon_days INTEGER NOT NULL,
    return_pct REAL,
    end_date TEXT,
    max_return_pct REAL,
    max_return_date TEXT,
    days_to_max INTEGER,
    min_return_pct REAL,
    min_return_date TEXT,
    days_to_min INTEGER,
    hit_10 INTEGER NOT NULL DEFAULT 0,
    hit_20 INTEGER NOT NULL DEFAULT 0,
    hit_40 INTEGER NOT NULL DEFAULT 0,
    days_to_10 INTEGER,
    days_to_20 INTEGER,
    days_to_40 INTEGER,
    computed_at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY (ticker, date, horizon_days)
  )`,
  'CREATE INDEX fext_horizon_date_idx ON forward_extrema(horizon_days, date)',
  `CREATE TABLE forward_extrema_date_coverage (
    horizon_days INTEGER NOT NULL,
    date TEXT NOT NULL,
    updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY (horizon_days, date)
  )`,
  `CREATE TABLE model_labels (
    ticker TEXT NOT NULL,
    date TEXT NOT NULL,
    horizon_days INTEGER NOT NULL,
    return_pct REAL,
    max_return_pct REAL,
    min_return_pct REAL,
    days_to_max INTEGER,
    hit_10 INTEGER NOT NULL DEFAULT 0,
    hit_20 INTEGER NOT NULL DEFAULT 0,
    hit_40 INTEGER NOT NULL DEFAULT 0,
    reward_score REAL,
    label_json TEXT,
    computed_at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY (ticker, date, horizon_days)
  )`,
]

async function testRecentExtremaWindowAndCoverage(): Promise<void> {
  // The recent run must use each ticker's latest loadBars bars, and the date
  // ledger must equal the distinct (horizon, date) pairs of forward_extrema,
  // whatever the ledger held before.
  const databasePath = path.join(temporaryDirectory, 'forward-extrema-recent.db')
  const client = createClient({ url: `file:${databasePath}` })
  await executeAll(client, EXTREMA_SCHEMA)
  const bars = new Map<string, ForwardExtremaBar[]>()
  for (const [ticker, count] of [['LONG', 300], ['SHORT', 12]] as const) {
    bars.set(ticker, Array.from({ length: count }, (_, index) => {
      const close = 100 + 10 * Math.sin(index / 3) + index / 10
      return { date: new Date(Date.UTC(2025, 0, 1 + index)).toISOString().slice(0, 10), high: close + 1, low: close - 1, close }
    }))
  }
  await client.batch([
    ...[...bars].flatMap(([ticker, list]) => list.map((bar) => ({
      sql: 'INSERT INTO ohlcv_daily (ticker, date, high, low, close) VALUES (?, ?, ?, ?, ?)',
      args: [ticker, bar.date, bar.high, bar.low, bar.close],
    }))),
    { sql: "INSERT INTO forward_extrema (ticker, date, horizon_days) VALUES ('GONE', '2019-06-01', 10)", args: [] },
    { sql: "INSERT INTO forward_extrema_date_coverage (horizon_days, date) VALUES (5, '2018-01-01'), (7, '2020-01-01')", args: [] },
  ], 'write')
  client.close()

  const result = runScript('scripts/batch-forward-extrema.ts', databasePath, {
    BACKTEST_RECENT_DAYS: '20',
    FORWARD_EXTREMA_HORIZONS: '5,10',
    FORWARD_EXTREMA_START_DATE: '1900-01-01',
    FORWARD_EXTREMA_WRITE_MODEL_LABELS: '0',
    FORWARD_EXTREMA_INCREMENTAL_UPSERT: '0',
  })
  assert.equal(result.status, 0, commandOutput(result))

  const loadBars = recentForwardExtremaLoadBars(20, [5, 10])
  const expected = [...bars].flatMap(([ticker, list]) => computeRecentForwardExtremaRows({
    ticker, bars: list.slice(-loadBars), horizons: [5, 10], recentDays: 20, startDate: '1900-01-01',
  })).map((row) => [row.ticker, row.date, row.horizon_days, row.max_return_pct, row.min_return_pct])
  const verify = createClient({ url: `file:${databasePath}` })
  const written = await verify.execute(
    `SELECT ticker, date, horizon_days, max_return_pct, min_return_pct FROM forward_extrema
     WHERE ticker <> 'GONE' ORDER BY ticker, date, horizon_days`,
  )
  const sortKey = (row: unknown[]) => `${row[0]}|${row[1]}|${String(row[2]).padStart(3, '0')}`
  assert.deepEqual(
    written.rows.map((row) => Array.from(row)),
    expected.sort((a, b) => sortKey(a).localeCompare(sortKey(b))),
  )
  const ledger = await verify.execute(
    'SELECT horizon_days, date FROM forward_extrema_date_coverage WHERE horizon_days IN (5, 10) ORDER BY horizon_days, date',
  )
  const pairs = await verify.execute(
    `SELECT horizon_days, date FROM forward_extrema WHERE horizon_days IN (5, 10)
     GROUP BY horizon_days, date ORDER BY horizon_days, date`,
  )
  assert.ok(pairs.rows.some((row) => row.date === '2019-06-01'))
  assert.deepEqual(
    ledger.rows.map((row) => Array.from(row)),
    pairs.rows.map((row) => Array.from(row)),
  )
  assert.equal(await countRows(verify, 'SELECT COUNT(*) AS count FROM forward_extrema_date_coverage WHERE horizon_days = 7'), 1)
  verify.close()
}

async function testEmptyExtremaCleanup(): Promise<void> {
  const databasePath = path.join(temporaryDirectory, 'forward-extrema.db')
  const client = createClient({ url: `file:${databasePath}` })
  await executeAll(client, EXTREMA_SCHEMA)
  await client.batch([
    ...['2026-01-01', '2026-01-02', '2026-01-03'].map((date, index) => ({
      sql: 'INSERT INTO ohlcv_daily (ticker, date, high, low, close) VALUES (?, ?, ?, ?, ?)',
      args: ['SHORT', date, 101 + index, 99 + index, 100 + index],
    })),
    {
      sql: `INSERT INTO forward_extrema
        (ticker, date, horizon_days, return_pct, end_date, max_return_pct, max_return_date, days_to_max,
         min_return_pct, min_return_date, days_to_min)
        VALUES ('SHORT', '2026-01-01', 5, 10, '2026-02-01', 10, '2026-02-01', 5, -1, '2026-01-02', 1)`,
      args: [],
    },
    {
      sql: `INSERT INTO model_labels
        (ticker, date, horizon_days, return_pct, max_return_pct, min_return_pct, days_to_max, label_json)
        VALUES ('SHORT', '2026-01-01', 5, 10, 10, -1, 5, '{}')`,
      args: [],
    },
    {
      sql: "INSERT INTO forward_extrema_date_coverage (horizon_days, date) VALUES (5, '2026-01-01')",
      args: [],
    },
  ], 'write')
  client.close()

  const result = runScript('scripts/batch-forward-extrema.ts', databasePath, {
    TICKERS: 'SHORT',
    BACKTEST_RECENT_DAYS: '0',
    FORWARD_EXTREMA_HORIZONS: '5',
    FORWARD_EXTREMA_WRITE_MODEL_LABELS: '1',
    FORWARD_EXTREMA_INCREMENTAL_UPSERT: '0',
  })
  assert.equal(result.status, 0, commandOutput(result))

  const verify = createClient({ url: `file:${databasePath}` })
  assert.equal(await countRows(verify, 'SELECT COUNT(*) AS count FROM forward_extrema'), 0)
  assert.equal(await countRows(verify, 'SELECT COUNT(*) AS count FROM model_labels'), 0)
  assert.equal(await countRows(verify, 'SELECT COUNT(*) AS count FROM forward_extrema_date_coverage'), 0)
  verify.close()
}

async function testOrphanCleanup(): Promise<void> {
  const databasePath = path.join(temporaryDirectory, 'short-labels.db')
  const client = createClient({ url: `file:${databasePath}` })
  await executeAll(client, [
    `CREATE TABLE forward_extrema (
      ticker TEXT NOT NULL,
      date TEXT NOT NULL,
      horizon_days INTEGER NOT NULL,
      return_pct REAL,
      max_return_pct REAL,
      min_return_pct REAL,
      max_return_date TEXT,
      min_return_date TEXT,
      days_to_max INTEGER,
      days_to_min INTEGER,
      PRIMARY KEY (ticker, date, horizon_days)
    )`,
    'CREATE INDEX fext_date_horizon_idx ON forward_extrema(date, horizon_days)',
    `CREATE TABLE ml_short_labels (
      ticker TEXT NOT NULL,
      date TEXT NOT NULL,
      horizon_days INTEGER NOT NULL,
      return_pct REAL,
      max_return_pct REAL,
      min_return_pct REAL,
      up_label INTEGER NOT NULL DEFAULT 0,
      down_label INTEGER NOT NULL DEFAULT 0,
      wait_label INTEGER NOT NULL DEFAULT 0,
      reward_long REAL,
      reward_short REAL,
      reward_wait REAL,
      label_json TEXT NOT NULL,
      computed_at INTEGER NOT NULL DEFAULT (unixepoch()),
      PRIMARY KEY (ticker, date, horizon_days)
    )`,
    `CREATE TABLE ml_feature_vectors_v2 (
      ticker TEXT NOT NULL,
      date TEXT NOT NULL,
      feature_set TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      feature_json TEXT NOT NULL,
      vector_json TEXT NOT NULL,
      PRIMARY KEY (ticker, date, feature_set)
    )`,
    `CREATE TABLE rl_training_states_v2 (
      ticker TEXT NOT NULL,
      date TEXT NOT NULL,
      horizon_days INTEGER NOT NULL,
      action TEXT NOT NULL,
      state_json TEXT NOT NULL,
      reward REAL,
      next_state_json TEXT,
      computed_at INTEGER NOT NULL DEFAULT (unixepoch()),
      PRIMARY KEY (ticker, date, horizon_days, action)
    )`,
  ])
  await client.batch([
    {
      sql: `INSERT INTO forward_extrema
        (ticker, date, horizon_days, return_pct, max_return_pct, min_return_pct,
         max_return_date, min_return_date, days_to_max, days_to_min)
        VALUES ('VALID', '2026-01-02', 5, 4, 6, -2, '2026-01-06', '2026-01-03', 4, 1)`,
      args: [],
    },
    {
      sql: `INSERT INTO ml_feature_vectors_v2
        (ticker, date, feature_set, version, feature_json, vector_json)
        VALUES ('VALID', '2026-01-02', 'ma_physics_v4', 4, '{}', '[]')`,
      args: [],
    },
    {
      sql: `INSERT INTO ml_short_labels
        (ticker, date, horizon_days, label_json)
        VALUES ('ORPHAN', '2019-01-01', 5, '{}')`,
      args: [],
    },
    {
      sql: `INSERT INTO rl_training_states_v2
        (ticker, date, horizon_days, action, state_json)
        VALUES ('ORPHAN', '2019-01-01', 5, 'wait', '{}')`,
      args: [],
    },
    {
      sql: `INSERT INTO ml_short_labels
        (ticker, date, horizon_days, label_json)
        VALUES ('UNRELATED', '2018-01-01', 5, '{}')`,
      args: [],
    },
    {
      sql: `INSERT INTO rl_training_states_v2
        (ticker, date, horizon_days, action, state_json)
        VALUES ('UNRELATED', '2018-01-01', 5, 'wait', '{}')`,
      args: [],
    },
  ], 'write')
  client.close()

  const result = runScript('scripts/batch-ml-short-labels.ts', databasePath, {
    TICKERS: 'VALID,ORPHAN',
    ML_SHORT_HORIZONS: '5',
    ML_SHORT_LABEL_RECENT_DAYS: '0',
    ML_SHORT_LABEL_AUTO_CHUNK_DAYS: '30',
  })
  assert.equal(result.status, 0, commandOutput(result))

  const verify = createClient({ url: `file:${databasePath}` })
  assert.equal(await countRows(verify, "SELECT COUNT(*) AS count FROM ml_short_labels WHERE ticker = 'ORPHAN'"), 0)
  // RL の状態の表は 2026-12 にやめた。ラベルの処理はこの表を書きも消しもしない。
  assert.equal(await countRows(verify, "SELECT COUNT(*) AS count FROM rl_training_states_v2 WHERE ticker = 'ORPHAN'"), 1)
  assert.equal(await countRows(verify, "SELECT COUNT(*) AS count FROM ml_short_labels WHERE ticker = 'VALID'"), 1)
  assert.equal(await countRows(verify, "SELECT COUNT(*) AS count FROM rl_training_states_v2 WHERE ticker = 'VALID'"), 0)
  assert.equal(await countRows(verify, "SELECT COUNT(*) AS count FROM ml_short_labels WHERE ticker = 'UNRELATED'"), 1)
  assert.equal(await countRows(verify, "SELECT COUNT(*) AS count FROM rl_training_states_v2 WHERE ticker = 'UNRELATED'"), 1)
  verify.close()
}

async function testSimilarityStrictGate(): Promise<void> {
  const databasePath = path.join(temporaryDirectory, 'similarity.db')
  const client = createClient({ url: `file:${databasePath}` })
  await executeAll(client, [
    'CREATE TABLE ohlcv_daily (ticker TEXT NOT NULL, date TEXT NOT NULL, close REAL NOT NULL)',
    `CREATE TABLE ticker_universe (
      ticker TEXT PRIMARY KEY,
      active INTEGER NOT NULL
    )`,
    `CREATE TABLE ml_short_labels (
      ticker TEXT NOT NULL,
      date TEXT NOT NULL,
      horizon_days INTEGER NOT NULL,
      return_pct REAL,
      max_return_pct REAL,
      min_return_pct REAL,
      up_label INTEGER NOT NULL DEFAULT 0,
      down_label INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (ticker, date, horizon_days)
    )`,
    `CREATE TABLE serving_current_similars (
      as_of_date TEXT NOT NULL,
      base_ticker TEXT NOT NULL,
      rank INTEGER NOT NULL,
      similar_ticker TEXT NOT NULL,
      similarity_score REAL NOT NULL,
      PRIMARY KEY (as_of_date, base_ticker, rank)
    )`,
    `CREATE TABLE ml_similarity_evaluations (
      as_of_date TEXT NOT NULL,
      horizon_days INTEGER NOT NULL,
      source TEXT NOT NULL,
      base_count INTEGER NOT NULL DEFAULT 0,
      pair_count INTEGER NOT NULL DEFAULT 0,
      up_rate REAL,
      down_rate REAL,
      median_return_pct REAL,
      avg_return_pct REAL,
      max_drawdown_pct REAL,
      payload_json TEXT NOT NULL,
      computed_at INTEGER NOT NULL DEFAULT (unixepoch()),
      PRIMARY KEY (as_of_date, horizon_days, source)
    )`,
  ])
  await client.batch([
    { sql: "INSERT INTO ticker_universe VALUES ('BASE', 1)", args: [] },
    { sql: "INSERT INTO ticker_universe VALUES ('SIM', 1)", args: [] },
    { sql: "INSERT INTO ticker_universe VALUES ('INACTIVE', 0)", args: [] },
    ...Array.from({ length: 7 }, (_, index) => ({
      sql: 'INSERT INTO ohlcv_daily (ticker, date, close) VALUES (?, ?, ?)',
      args: ['BASE', `2026-01-${String(index + 1).padStart(2, '0')}`, 100 + index],
    })),
    {
      sql: `INSERT INTO serving_current_similars
        (as_of_date, base_ticker, rank, similar_ticker, similarity_score)
        VALUES ('2026-01-02', 'BASE', 1, 'SIM', 0.95)`,
      args: [],
    },
    {
      sql: `INSERT INTO serving_current_similars
        (as_of_date, base_ticker, rank, similar_ticker, similarity_score)
        VALUES ('2026-01-02', 'BASE', 2, 'INACTIVE', 0.94)`,
      args: [],
    },
    {
      sql: `INSERT INTO ml_short_labels
        (ticker, date, horizon_days, return_pct, max_return_pct, min_return_pct, up_label, down_label)
        VALUES ('SIM', '2026-01-01', 5, 3, 5, -1, 1, 0)`,
      args: [],
    },
    {
      sql: `INSERT INTO ml_short_labels
        (ticker, date, horizon_days, return_pct, max_return_pct, min_return_pct, up_label, down_label)
        VALUES ('INACTIVE', '2026-01-02', 5, 9999999, 9999999, -9999999, 1, 0)`,
      args: [],
    },
  ], 'write')
  client.close()

  const strictEnv = {
    ML_SIMILARITY_EVAL_HORIZONS: '5',
    ML_SIMILARITY_EVAL_STRICT: '1',
    ML_SIMILARITY_EVAL_TOP_RANK: '5',
  }
  const stale = runScript('scripts/batch-ml-similarity-evaluate.ts', databasePath, strictEnv)
  assert.notEqual(stale.status, 0, 'stale similarity labels must fail closed')
  assert.match(commandOutput(stale), /similarity labels stale/)

  const update = createClient({ url: `file:${databasePath}` })
  await update.execute({
    sql: `INSERT INTO ml_short_labels
      (ticker, date, horizon_days, return_pct, max_return_pct, min_return_pct, up_label, down_label)
      VALUES ('SIM', '2026-01-02', 5, 4, 7, -2, 1, 0)`,
    args: [],
  })
  update.close()

  const current = runScript('scripts/batch-ml-similarity-evaluate.ts', databasePath, strictEnv)
  assert.equal(current.status, 0, commandOutput(current))
  const verify = createClient({ url: `file:${databasePath}` })
  assert.equal(await countRows(verify, 'SELECT COUNT(*) AS count FROM ml_similarity_evaluations'), 1)
  assert.equal(await countRows(verify, 'SELECT pair_count AS count FROM ml_similarity_evaluations'), 1)
  const evaluation = await verify.execute('SELECT avg_return_pct, payload_json FROM ml_similarity_evaluations')
  assert.equal(Number(evaluation.rows[0]?.avg_return_pct), 4)
  assert.equal(JSON.parse(String(evaluation.rows[0]?.payload_json)).universeScope, 'current_active')
  verify.close()
}

// FORWARD_RETURNS_RECENT_DAYS recomputes only the recent price dates: rows before the window are left as they are,
// rows inside it equal a full recomputation, and rows whose future bars arrived since the last run are filled in.
async function testForwardReturnsRecentWindow(): Promise<void> {
  const dateAt = (index: number) => new Date(Date.UTC(2026, 0, 5 + index)).toISOString().slice(0, 10)
  const open = async (name: string) => {
    const client = createClient({ url: `file:${path.join(temporaryDirectory, name)}` })
    await executeAll(client, [
      `CREATE TABLE batch_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, job_type TEXT NOT NULL, started_at INTEGER NOT NULL, finished_at INTEGER,
        status TEXT NOT NULL, total_tickers INTEGER, succeeded INTEGER DEFAULT 0, failed INTEGER DEFAULT 0,
        rows_inserted INTEGER DEFAULT 0, error_summary TEXT
      )`,
      'CREATE TABLE ohlcv_daily (ticker TEXT NOT NULL, date TEXT NOT NULL, close REAL NOT NULL, PRIMARY KEY (ticker, date))',
      `CREATE TABLE forward_returns (
        ticker TEXT NOT NULL, date TEXT NOT NULL, horizon_days INTEGER NOT NULL, return_pct REAL NOT NULL,
        return_category TEXT NOT NULL, end_date TEXT NOT NULL, PRIMARY KEY (ticker, date, horizon_days)
      )`,
    ])
    return client
  }
  const insertBars = async (client: Client, from: number, to: number) => client.batch(
    Array.from({ length: to - from }, (_, offset) => from + offset).flatMap((index) => ['AAA', 'BBB'].map((ticker) => ({
      sql: 'INSERT INTO ohlcv_daily (ticker, date, close) VALUES (?, ?, ?)',
      args: [ticker, dateAt(index), 100 + index + (ticker === 'BBB' ? Math.sin(index) * 3 : 0)],
    }))),
    'write',
  )
  const run = (name: string, extra: Record<string, string> = {}) => {
    const result = runScript('scripts/batch-forward-returns.ts', path.join(temporaryDirectory, name), {
      TICKERS: 'AAA,BBB', FORWARD_RETURN_HORIZONS: '3,5', FORWARD_RETURNS_RECENT_DAYS: '', FORWARD_RETURNS_TICKER_CHUNK_SIZE: '', ...extra,
    })
    assert.equal(result.status, 0, commandOutput(result))
    return result.stdout
  }
  const rows = async (client: Client) => (await client.execute(
    'SELECT ticker, date, horizon_days, return_pct, end_date FROM forward_returns ORDER BY ticker, date, horizon_days',
  )).rows.map((row) => JSON.stringify(row))
  const isMarker = (row: string) => row.includes('"AAA"') && row.includes(`"date":"${dateAt(2)}"`) && row.includes('"horizon_days":3,')

  const recent = await open('forward-returns-recent.db')
  await insertBars(recent, 0, 30)
  run('forward-returns-recent.db')
  // A marker on an old row: the recent run must not touch rows before its window.
  await recent.execute({
    sql: `UPDATE forward_returns SET return_pct = 12345 WHERE ticker = 'AAA' AND date = ? AND horizon_days = 3`,
    args: [dateAt(2)],
  })
  await insertBars(recent, 30, 34)
  // Ticker chunks (one ticker per chunk) take the same windowed path.
  assert.match(
    run('forward-returns-recent.db', { FORWARD_RETURNS_RECENT_DAYS: '10', FORWARD_RETURNS_TICKER_CHUNK_SIZE: '1' }),
    new RegExp(`recent=10 \\(from ${dateAt(24)}\\)`),
  )
  const got = await rows(recent)
  recent.close()

  const full = await open('forward-returns-full.db')
  await insertBars(full, 0, 34)
  run('forward-returns-full.db')
  const expected = await rows(full)
  full.close()

  assert.ok(got.find(isMarker)?.includes('12345'), 'rows before the recent window are left as they are')
  assert.deepEqual(got.filter((row) => !isMarker(row)), expected.filter((row) => !isMarker(row)))
  // Rows whose future bars arrived after the first run are now present (the last bars have none yet).
  assert.ok(got.some((row) => row.includes(`"date":"${dateAt(30)}"`) && row.includes('"horizon_days":3,')))
  assert.ok(!got.some((row) => row.includes(`"date":"${dateAt(31)}"`) && row.includes('"horizon_days":3,')))

  // A window longer than the price history recomputes the whole history (the marker is overwritten).
  assert.match(run('forward-returns-full.db', { FORWARD_RETURNS_RECENT_DAYS: '1000' }), /recent=all/)
  const again = createClient({ url: `file:${path.join(temporaryDirectory, 'forward-returns-full.db')}` })
  assert.deepEqual(await rows(again), expected)
  again.close()
}

async function main(): Promise<void> {
  try {
    await testForwardReturnContinuity()
    await testForwardReturnsRecentWindow()
    await testEmptyExtremaCleanup()
    await testRecentExtremaWindowAndCoverage()
    await testOrphanCleanup()
    await testSimilarityStrictGate()
    await testContinuityRepairRunner()
    console.log('US ML data-quality regression passed')
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
