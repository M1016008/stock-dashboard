// The fixed order the yearly training samples and the walk-forward folds take their rows in, before a LIMIT.
//
// The old key multiplied CAST(ticker AS INTEGER), which is 0 for a ticker that starts with a letter. US rows were then
// ordered by day of year alone, so a LIMIT kept the first trading day(s) of each year, alphabetically (owner finding,
// 2026-12-28). A ticker that casts to a number (every JP code: 4 digits, or 3 digits and a letter) keeps the old key, so
// JP samples do not change. Any other ticker gets a hash of its first six characters, mixed with the calendar day by a
// golden-ratio step, so the rows a LIMIT keeps spread over all tickers and all dates; the same rows every time.
const SAMPLE_KEY_MODULUS = 1_000_003
// 131^i mod 1000003, for the first six characters.
const CHARACTER_WEIGHTS = [1, 131, 17161, 248085, 499039, 373914]
// ≈ 1000003 × 0.618034: consecutive days land far apart, so each ticker is drawn on dates spread over the window.
const DAY_STEP = 618_034

/** The SQL expression of the sample key of a row, for `ticker` and `date` columns (ISO dates). */
export function sampleKeySql(ticker: string, date: string): string {
  const tickerHash = CHARACTER_WEIGHTS
    .map((weight, index) => `COALESCE(unicode(substr(${ticker}, ${index + 1}, 1)), 0) * ${weight}`)
    .join(' + ')
  return `(CASE WHEN CAST(${ticker} AS INTEGER) <> 0
      THEN (CAST(${ticker} AS INTEGER) * 1009 + CAST(strftime('%j', ${date}) AS INTEGER) * 917) % ${SAMPLE_KEY_MODULUS}
      ELSE ((${tickerHash}) * 1009 + CAST(julianday(${date}) AS INTEGER) * ${DAY_STEP}) % ${SAMPLE_KEY_MODULUS} END)`
}

/** ORDER BY the sample key, then date and ticker (a total order when (ticker, date) is unique). */
export function sampleOrderSql(ticker: string, date: string): string {
  return `ORDER BY ${sampleKeySql(ticker, date)}, ${date}, ${ticker}`
}
