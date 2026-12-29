// A small database for the tests of the physics walk-forward batches (週次を速くする直し 3-2・3-1).
// The table shapes are copies of lib/db/migrate.ts (ticker_universe :125, ml_feature_vectors_v2 :2427, ml_short_labels :2457,
// ml_model_evaluations :2536) and of ensureTables in scripts/batch-ml-physics-status-evaluate.ts. The values are made up: the
// queries under test read keys and copy values, so the values only need to vary (statuses, labels) and to include the awkward
// cases: tickers that share a prefix or cast to the same number, inactive and unlisted tickers, another feature set, gaps,
// a leap day, broken and short vectors, broken and very large feature_json.
import fs from 'node:fs'
import path from 'node:path'
import type { InValue } from '@libsql/client'
import { ML_PHYSICS_FEATURE_NAMES } from '@/lib/backtest/ml-physics'
import { assertIsolatedRuntimeEnvironment } from '@/lib/runtime/isolation'
import { openGuardedWritableTargetClient } from '@/lib/storage/guarded-libsql-client'

export const FIXTURE_FEATURE_SET = 'ma_physics_v4'
export const FIXTURE_OTHER_SET = 'ma_physics_v3'
export const FIXTURE_TICKERS = ['1301', '130A', '7203', '7203.T', '72030', 'AAPL', 'BRK-B', 'BRK.B', 'aapl']
// 72030 is listed but inactive; BRK-B is not listed.
const ACTIVE: Record<string, number> = { '1301': 1, '130A': 1, '7203': 1, '7203.T': 1, '72030': 0, AAPL: 1, 'BRK.B': 1, aapl: 1 }

export function weekdays(from: string, to: string): string[] {
  const days: string[] = []
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) {
    const day = new Date(t)
    if (day.getUTCDay() !== 0 && day.getUTCDay() !== 6) days.push(day.toISOString().slice(0, 10))
  }
  return days
}

function profileJson(seed: number): string {
  if (seed === 17) return '{broken'
  if (seed === 23) return '{}'
  const r = (k: number) => ((seed * 9301 + k * 49297) % 233280) / 233280
  const s = (k: number, span: number) => Number(((r(k) - 0.5) * span).toFixed(3))
  return JSON.stringify({
    maOrder: r(1) > 0.5 ? '5日>25日>75日>200日' : '200日>75日>25日>5日',
    velocities: { sma5: { d5: s(2, 5) }, sma25: { d5: s(3, 2) }, sma75: { d10: s(4, 2) }, sma200: { d10: s(5, 1) } },
    accelerations: { sma5: { d5: s(6, 1) }, sma25: { d5: s(7, 0.5) } },
    gaps: { sma5To25Pct: s(8, 30), sma25To75Pct: s(9, 20), sma75To200Pct: s(10, 20) },
    gapVelocity: { sma5To25D5: s(11, 2), sma25To75D5: s(12, 2) },
    pricePosition: { sma5: s(13, 8), sma25: s(14, 16) },
    distanceToRecentHighPct: s(15, 20),
    ...(seed === 31 ? { note: 'x'.repeat(200_000) } : {}),
  })
}

function vectorJson(seed: number): string {
  if (seed === 19) return '[0.1, 0.2'
  if (seed === 29) return '[0.1, 0.2]'
  return JSON.stringify(Array.from({ length: ML_PHYSICS_FEATURE_NAMES.length }, (_, k) => Number(((((seed * 31 + k * 17) % 101) / 50) - 1).toFixed(4))))
}

/**
 * Builds the database in `file` (replacing it). Each ticker has a gap every 11th day; every third day also has a row of
 * another feature set (and its cached status). Statuses: 1301 all cached, AAPL all but the last day, the others every
 * second day. Labels for horizons 5 and 10 stop `horizon` days before the end, except one horizon-5 label on the last day
 * for 72030 (inactive) and BRK-B (not listed).
 */
/**
 * A fixture deletes the file it builds: only inside the temporary root of the isolated test runtime
 * (scripts/run-isolated-runtime.ts). Real paths, so that a symbolic link inside the root cannot lead the deletion outside it.
 */
export function isolatedFixtureTarget(file: string, who = 'physics fixture'): string {
  const refuse = () => new Error(`${who} refuses ${file}: run the test through npm run (the isolated test runtime)`)
  const rootSetting = process.env.STOCKBOARD_ISOLATION_ROOT?.trim()
  if (assertIsolatedRuntimeEnvironment() !== 'test' || !rootSetting || !path.basename(rootSetting).startsWith('stockboard-test-')) throw refuse()
  const root = fs.realpathSync(rootSetting)
  const parent = fs.realpathSync(path.dirname(path.resolve(file)))
  if (parent !== root && !parent.startsWith(root + path.sep)) throw refuse()
  return path.join(parent, path.basename(file))
}

export async function buildPhysicsFixture(file: string, days: string[]): Promise<void> {
  const target = isolatedFixtureTarget(file)
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(target + suffix, { force: true })
  // Through the guarded opener (scripts/test-storage-writer-inventory.ts: no raw local client outside the tests).
  const client = openGuardedWritableTargetClient(target, 'physics-walkforward-fixture')
  const statements: Array<string | { sql: string; args: InValue[] }> = [
    `CREATE TABLE ticker_universe (ticker TEXT PRIMARY KEY, name TEXT, active INTEGER NOT NULL DEFAULT 1, added_at INTEGER NOT NULL DEFAULT (unixepoch()))`,
    `CREATE TABLE ml_feature_vectors_v2 (ticker TEXT NOT NULL, date TEXT NOT NULL, feature_set TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, stage_code TEXT,
      feature_json TEXT NOT NULL, vector_json TEXT NOT NULL, computed_at INTEGER NOT NULL DEFAULT (unixepoch()), PRIMARY KEY (ticker, date, feature_set))`,
    `CREATE INDEX ml_feature_vectors_v2_date_idx ON ml_feature_vectors_v2(feature_set, date)`,
    `CREATE INDEX ml_feature_vectors_v2_date_only_idx ON ml_feature_vectors_v2(date)`,
    `CREATE INDEX ml_feature_vectors_v2_ticker_date_idx ON ml_feature_vectors_v2(ticker, date)`,
    `CREATE INDEX ml_feature_vectors_v2_feature_ticker_date_idx ON ml_feature_vectors_v2(feature_set, ticker, date)`,
    `CREATE TABLE ml_short_labels (ticker TEXT NOT NULL, date TEXT NOT NULL, horizon_days INTEGER NOT NULL, return_pct REAL, max_return_pct REAL, min_return_pct REAL,
      up_label INTEGER NOT NULL DEFAULT 0, down_label INTEGER NOT NULL DEFAULT 0, wait_label INTEGER NOT NULL DEFAULT 0, reward_long REAL, reward_short REAL, reward_wait REAL,
      label_json TEXT NOT NULL, computed_at INTEGER NOT NULL DEFAULT (unixepoch()), PRIMARY KEY (ticker, date, horizon_days))`,
    `CREATE INDEX ml_short_labels_date_idx ON ml_short_labels(date, horizon_days)`,
    `CREATE INDEX ml_short_labels_horizon_idx ON ml_short_labels(horizon_days, date)`,
    `CREATE INDEX ml_short_labels_horizon_date_ticker_idx ON ml_short_labels(horizon_days, date, ticker)`,
    `CREATE TABLE ml_physics_feature_statuses (feature_set TEXT NOT NULL, ticker TEXT NOT NULL, date TEXT NOT NULL, status_label TEXT NOT NULL,
      target_direction TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT (unixepoch()), PRIMARY KEY (feature_set, ticker, date))`,
    `CREATE TABLE ml_model_evaluations (evaluation_id TEXT PRIMARY KEY, model_name TEXT, model_type TEXT NOT NULL, direction TEXT NOT NULL, horizon_days INTEGER NOT NULL,
      evaluation_date TEXT NOT NULL, train_start_date TEXT, train_end_date TEXT, validation_start_date TEXT, validation_end_date TEXT, sample_count INTEGER NOT NULL DEFAULT 0,
      precision_at_20 REAL, precision_at_50 REAL, precision_at_80 REAL, hit_rate REAL, median_return_pct REAL, avg_return_pct REAL, max_drawdown_pct REAL,
      metrics_json TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT (unixepoch()))`,
    `CREATE INDEX ml_model_evaluations_latest_idx ON ml_model_evaluations(evaluation_date, direction, horizon_days)`,
  ]
  for (const [ticker, active] of Object.entries(ACTIVE)) statements.push({ sql: `INSERT INTO ticker_universe (ticker, active) VALUES (?, ?)`, args: [ticker, active] })
  const insertFeature = `INSERT INTO ml_feature_vectors_v2 (ticker, date, feature_set, feature_json, vector_json) VALUES (?, ?, ?, ?, ?)`
  let seed = 0
  // Inserted in reverse ticker order, so rows that tie on an order's leading values come back from a scan in the wrong
  // order unless the order itself breaks the tie.
  ;[...FIXTURE_TICKERS].reverse().forEach((ticker) => {
    const ti = FIXTURE_TICKERS.indexOf(ticker)
    days.forEach((date, di) => {
      if ((ti * 7 + di) % 11 === 0) return
      seed += 1
      const json = profileJson(seed)
      statements.push({ sql: insertFeature, args: [ticker, date, FIXTURE_FEATURE_SET, json, vectorJson(seed)] })
      if (di % 3 === 0) {
        statements.push({ sql: insertFeature, args: [ticker, date, FIXTURE_OTHER_SET, json, vectorJson(seed + 1)] })
        statements.push({ sql: `INSERT INTO ml_physics_feature_statuses VALUES (?, ?, ?, '見送り', 'wait', 0)`, args: [FIXTURE_OTHER_SET, ticker, date] })
      }
      const cached = ticker === '1301' || (ticker === 'AAPL' ? di !== days.length - 1 : (ti + di) % 2 !== 0)
      if (cached) statements.push({ sql: `INSERT INTO ml_physics_feature_statuses VALUES (?, ?, ?, '見送り', 'wait', 0)`, args: [FIXTURE_FEATURE_SET, ticker, date] })
      for (const horizon of [5, 10]) {
        if (di >= days.length - horizon && !(horizon === 5 && di === days.length - 1 && (ticker === '72030' || ticker === 'BRK-B'))) continue
        const r = ((seed * 7919 + horizon * 104729) % 1000) / 100 - 5
        statements.push({
          sql: `INSERT INTO ml_short_labels (ticker, date, horizon_days, return_pct, max_return_pct, min_return_pct, up_label, down_label, wait_label, reward_long, reward_short, reward_wait, label_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}')`,
          args: [ticker, date, horizon, r, Math.abs(r) + 1, -Math.abs(r) - 1, r > 1 ? 1 : 0, r < -1 ? 1 : 0, Math.abs(r) <= 1 ? 1 : 0, r, -r, 0],
        })
      }
    })
  })
  await client.batch(statements, 'write')
  client.close()
}
