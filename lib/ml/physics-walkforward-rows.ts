// The queries the physics walk-forward batches read their rows with. The scripts run main() when imported, so the
// queries live here, where tests can run them against a small database (週次を速くする直し 3-2・3-1, owner decision
// 2026-12-28; design: weekly-speed-design-20261228.md §5).

import { sampleOrderSql } from '@/lib/ml/sample-order'
import { assertIsolatedRuntimeEnvironment } from '@/lib/runtime/isolation'

export type RowsQuery = { sql: string; args: Array<string | number> }
export type ReadRows = <T>(sql: string, args: Array<string | number>) => Promise<T[]>

export type WalkforwardLabeledRow = {
  date: string
  vector_json: string
  up_label: number
  down_label: number
  wait_label: number
  return_pct: number | null
  max_return_pct: number | null
  min_return_pct: number | null
}

/**
 * The rows of one walk-forward fold of scripts/batch-ml-physics-evaluate.ts: the same rows, in the same order, as the
 * single query it used before (labels of `horizon` joined to the feature rows of active tickers in [from, to), ordered by the
 * sample key of lib/ml/sample-order.ts, then date and ticker; (ticker, date) is unique here, so the order is total). With
 * `activeOnly: false` it reads every ticker (the yearly sample of scripts/batch-ml-physics-train.ts); a negative `limit`
 * reads every row.
 * That query carried every candidate's vector_json through the sort, so each fold read the table for every row before
 * `to` (5-day horizon, 2025: 9.5 minutes). Now step 1 chooses the keys from the indexes, and step 2 reads vector_json and
 * the labels of the chosen keys only, `chunk` keys at a time, and puts them back in step-1 order. A chosen key that is
 * missing or comes twice in step 2 (the data changed between the steps) throws instead of returning other rows.
 */
export async function loadWalkforwardRows(
  read: ReadRows,
  options: {
    featureSet: string
    horizon: number
    from: string
    to: string
    limit: number
    chunk?: number
    activeOnly?: boolean
    withoutIndexHint?: boolean
  },
): Promise<WalkforwardLabeledRow[]> {
  // withoutIndexHint: the database has no ml_feature_vectors_v2_feature_ticker_date_idx (INDEXED BY would fail). Slower; the
  // ORDER BY is total, so the rows are the same.
  const hint = options.withoutIndexHint ? '' : ' INDEXED BY ml_feature_vectors_v2_feature_ticker_date_idx'
  const keys = await read<{ ticker: string; date: string }>(
    `
    SELECT f.ticker, f.date
    FROM ml_feature_vectors_v2 f${hint}
    INNER JOIN ml_short_labels l ON l.ticker = f.ticker AND l.date = f.date
    ${options.activeOnly === false ? '' : 'INNER JOIN ticker_universe u ON u.ticker = f.ticker AND u.active = 1'}
    WHERE f.feature_set = ?
      AND l.horizon_days = ?
      AND f.date >= ?
      AND f.date < ?
    ${sampleOrderSql('f.ticker', 'f.date')}
    LIMIT ?
    `,
    [options.featureSet, options.horizon, options.from, options.to, options.limit],
  )
  const slots = new Map<string, number>()
  keys.forEach((key, index) => slots.set(`${key.ticker}\u0000${key.date}`, index))
  const rows: Array<WalkforwardLabeledRow | undefined> = new Array(keys.length).fill(undefined)
  const chunk = options.chunk ?? 5000
  for (let start = 0; start < keys.length; start += chunk) {
    const part = keys.slice(start, start + chunk)
    // CROSS JOIN keeps the chosen keys outermost: one primary-key lookup per key in each table.
    const found = await read<WalkforwardLabeledRow & { ticker: string }>(
      `
      WITH k AS (SELECT json_extract(value, '$[0]') AS ticker, json_extract(value, '$[1]') AS date FROM json_each(?))
      SELECT f.ticker, f.date, f.vector_json, l.up_label, l.down_label, l.wait_label,
             l.return_pct, l.max_return_pct, l.min_return_pct
      FROM k
      CROSS JOIN ml_feature_vectors_v2 f
      CROSS JOIN ml_short_labels l
      WHERE f.ticker = k.ticker AND f.date = k.date AND f.feature_set = ?
        AND l.ticker = k.ticker AND l.date = k.date AND l.horizon_days = ?
      `,
      [JSON.stringify(part.map((key) => [key.ticker, key.date])), options.featureSet, options.horizon],
    )
    for (const { ticker, ...row } of found) {
      const slot = slots.get(`${ticker}\u0000${row.date}`)
      if (slot === undefined || slot < start || slot >= start + part.length || rows[slot] !== undefined) {
        throw new Error(`walk-forward rows: ${ticker}@${row.date} was not chosen in this chunk or came twice (did the data change?)`)
      }
      rows[slot] = row
    }
  }
  const missing = rows.findIndex((row) => row === undefined)
  if (missing >= 0) {
    throw new Error(`walk-forward rows: ${keys[missing].ticker}@${keys[missing].date} was chosen but not found when read (did the data change?)`)
  }
  return rows as WalkforwardLabeledRow[]
}

/**
 * Where the training rows of a walk-forward fold that validates from `cut` on stop (exclusive), so that no training row
 * has its answer in the validation period (owner decision 2026-12-28; plan: report-11-purge-plan-and-notice-pr213).
 * A label looks `horizon` bars ahead (lib/backtest/forward-extrema.ts:155-167), so the rows of the last `horizon` label
 * dates before `cut` are left out. The calendar is the label dates of the horizon in this database (one market). A ticker
 * that missed trading days in that stretch still reaches past `cut` from a few rows; those rows stay. Null when there
 * are fewer than `horizon` label dates before `cut`. Used by both walk-forward evaluators (physics and classic), and kept
 * in this file so that a change to it is a change to a US rule file (lib/us-derived-generation.ts:27).
 */
export async function purgedTrainEnd(
  read: ReadRows,
  options: { labels: 'ml_short_labels' | 'ml_training_labels'; horizon: number; cut: string },
): Promise<string | null> {
  let end = options.cut
  for (let step = 0; step < options.horizon; step += 1) {
    const [row] = await read<{ date: string }>(
      `SELECT date FROM ${options.labels} WHERE horizon_days = ? AND date < ? ORDER BY date DESC LIMIT 1`,
      [options.horizon, end],
    )
    if (!row) return null
    end = row.date
  }
  return end
}

/** The rows and dates a fold trains on, and whether that is below the floor (a thin fold is not evaluated). */
/**
 * #214 Codex 4: the floors of a fold and the newest years where a thin fold stops the run (owner 2026-12-28) are fixed.
 * Only an isolated runtime (the tests) may set them, and only to a whole number: a typo would turn the guard off (NaN).
 */
export function walkforwardGuardSetting(name: string, fixed: number, env: Record<string, string | undefined> = process.env): number {
  const raw = env[name]?.trim()
  if (raw === undefined || raw === '') return fixed
  const value = Number(raw)
  if (!env.STOCKBOARD_RUNTIME_SCOPE || !Number.isInteger(value) || value < 0) {
    throw new Error(`${name}=${raw}: fixed at ${fixed}; only the isolated test runtime may set it, to a whole number of 0 or more`)
  }
  assertIsolatedRuntimeEnvironment(env as NodeJS.ProcessEnv)
  return value
}

export function trainSpan(rows: Array<{ date: string }>, floor: { rows: number; days: number }): { rows: number; days: number; thin: boolean } {
  const days = new Set(rows.map((row) => row.date)).size
  return { rows: rows.length, days, thin: rows.length < floor.rows || days < floor.days }
}

/**
 * Feature rows of one feature set whose physics status is not cached yet, in (ticker, date) order, limit at a time.
 * The next page starts after the cursor by the row value (ticker, date): both columns are NOT NULL, so this is the same
 * set of rows as `ticker > ? OR (ticker = ? AND date > ?)`, but the index is entered at the cursor instead of being read
 * again from its start on every page (the weekly run of 2026-12-27: 206 pages, up to 1.6 minutes each).
 */
export function missingStatusRowsQuery(options: {
  featureSet: string
  startDate: string | null
  endDate: string | null
  cursor: { ticker: string; date: string } | null
  limit: number
}): RowsQuery {
  const where = ['f.feature_set = ?']
  const args: Array<string | number> = [options.featureSet]
  if (options.startDate) {
    where.push('f.date >= ?')
    args.push(options.startDate)
  }
  if (options.endDate) {
    where.push('f.date <= ?')
    args.push(options.endDate)
  }
  if (options.cursor) {
    where.push('(f.ticker, f.date) > (?, ?)')
    args.push(options.cursor.ticker, options.cursor.date)
  }
  where.push(`
    NOT EXISTS (
      SELECT 1
      FROM ml_physics_feature_statuses s
      WHERE s.feature_set = f.feature_set
        AND s.ticker = f.ticker
        AND s.date = f.date
    )
  `)
  return {
    sql: `
    SELECT f.ticker, f.date, f.feature_json
    FROM ml_feature_vectors_v2 f INDEXED BY ml_feature_vectors_v2_feature_ticker_date_idx
    WHERE ${where.join(' AND ')}
    ORDER BY f.ticker ASC, f.date ASC
    LIMIT ?
    `,
    args: [...args, options.limit],
  }
}

/**
 * The latest label date of a horizon among active tickers: the value of MAX(l.date) over the join, read from the end of
 * a (horizon_days, date, …) index until the first active ticker, instead of over every label of the horizon.
 * No row (rather than a row of null) when the horizon has none. The (horizon_days, date, ticker) index answers from the
 * index alone, but only status-evaluate creates it (ensureTables); (horizon_days, date) is in lib/db/migrate.ts.
 */
export function latestLabelDateQuery(
  horizon: number,
  index: 'ml_short_labels_horizon_date_ticker_idx' | 'ml_short_labels_horizon_idx' | null = 'ml_short_labels_horizon_date_ticker_idx',
): RowsQuery {
  // null: no index hint, for a database without the index (slower, same value).
  return {
    sql: `SELECT l.date AS date
     FROM ml_short_labels l${index ? ` INDEXED BY ${index}` : ''}
     INNER JOIN ticker_universe u ON u.ticker = l.ticker AND u.active = 1
     WHERE l.horizon_days = ?
     ORDER BY l.date DESC
     LIMIT 1`,
    args: [horizon],
  }
}
