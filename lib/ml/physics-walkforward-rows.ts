// The queries the physics walk-forward batches read their rows with. The scripts run main() when imported, so the
// queries live here, where tests can run them against a small database (週次を速くする直し 3-2, owner decision
// 2026-12-28; design: weekly-speed-design-20261228.md §5).

export type RowsQuery = { sql: string; args: Array<string | number> }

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
 * the (horizon_days, date, ticker) index until the first active ticker, instead of over every label of the horizon.
 * No row (rather than a row of null) when the horizon has none.
 */
export function latestLabelDateQuery(horizon: number): RowsQuery {
  return {
    sql: `SELECT l.date AS date
     FROM ml_short_labels l INDEXED BY ml_short_labels_horizon_date_ticker_idx
     INNER JOIN ticker_universe u ON u.ticker = l.ticker AND u.active = 1
     WHERE l.horizon_days = ?
     ORDER BY l.date DESC
     LIMIT 1`,
    args: [horizon],
  }
}
