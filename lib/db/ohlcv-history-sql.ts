/**
 * SQL that is true exactly when
 * `(SELECT COUNT(*) FROM ohlcv_daily h WHERE h.ticker = <tickerSql>) >= minRows`
 * is true, but stops at the minRows-th price row instead of counting the
 * ticker's whole history. `tickerSql` must be a column reference written by
 * the caller (for example `o.ticker`), never user input.
 */
export function ohlcvHistoryAtLeastSql(tickerSql: string, minRows: number): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*$/.test(tickerSql)) {
    throw new Error(`Unsafe ticker column: ${tickerSql}`)
  }
  // The COUNT(*) form fails on NaN or Infinity too (libsql refuses them as
  // arguments; inlined, SQLite reads them as unknown columns).
  if (!Number.isFinite(minRows)) throw new RangeError(`minRows must be finite: ${minRows}`)
  if (minRows <= 0) return '1'
  const offset = Math.ceil(minRows) - 1
  return `EXISTS (
    SELECT 1 FROM ohlcv_daily h
    WHERE h.ticker = ${tickerSql}
    ORDER BY h.date
    LIMIT 1 OFFSET ${offset}
  )`
}
