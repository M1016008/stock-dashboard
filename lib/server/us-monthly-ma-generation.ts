import { US_MONTHLY_MA_PRICE_BASIS } from '@/lib/us-ma25m-monitor'

export type UsMonthlyMaGenerationRun = {
  id: number
  status: string
  payloadJson: string
  totalTickers: number
  succeeded: number
  failed: number
  finishedAt: number | null
  snapshotMaxComputedAt: number | null
}

export type UsMonthlyMaGenerationAttestation =
  | { ok: true; generation: number; priceBasis: string }
  | { ok: false; reason: 'unavailable' | 'price_basis_mismatch' | 'incomplete'; actualPriceBasis: string | null }

export function attestUsMonthlyMaGeneration(
  run: UsMonthlyMaGenerationRun | undefined,
): UsMonthlyMaGenerationAttestation {
  if (!run?.payloadJson) return { ok: false, reason: 'unavailable', actualPriceBasis: null }

  let payload: Record<string, unknown>
  try {
    payload = JSON.parse(run.payloadJson) as Record<string, unknown>
  } catch {
    return { ok: false, reason: 'incomplete', actualPriceBasis: null }
  }

  const priceBasis = typeof payload.priceBasis === 'string' ? payload.priceBasis : null
  if (priceBasis !== US_MONTHLY_MA_PRICE_BASIS) {
    return { ok: false, reason: 'price_basis_mismatch', actualPriceBasis: priceBasis }
  }

  const complete = run.status === 'success'
    && run.finishedAt != null
    && run.totalTickers > 0
    && run.succeeded === run.totalTickers
    && run.failed === 0
    && (run.snapshotMaxComputedAt == null || run.snapshotMaxComputedAt <= run.finishedAt)
    && payload.stage === 'complete'
    && payload.tickerStart == null
    && payload.tickerEnd == null
    && payload.limit == null
    && payload.tickers == null

  return complete
    ? { ok: true, generation: run.id, priceBasis }
    : { ok: false, reason: 'incomplete', actualPriceBasis: priceBasis }
}

// 世代（キャッシュの鍵と、読み終わった後の確かめ）は、画面が読む行だけを見る。
// 米国株の値動き（約 5,000 万行）や Snapshot を日の範囲で全部たどると、本番の大きさでは
// Web が止まる（12/25 の本番の点検で、同じ形の /api/us/hex が 7 分止めた）。
export type UsMonthlyMaSourceIdentity = {
  latestDate: string | null
  sessionStart: string | null
  priceRows: number | null
  priceMaxImportedAt: number | null
  snapshotMaxComputedAt: number | null
}

// 一覧: SPY の直近 N 回の取引日（本文の sessions と同じ）の値動きと Snapshot だけを、日ごとに索引で読む。
// Snapshot は、本文が 15 か月線に使う「10 か月前の月末」（anchor_snapshot。月ごとに SPY のその月の最後の取引日）も見る。
// 作り直しは銘柄ごとに古い日から 300 行ずつ書くので、10 か月前だけが先に書かれる間がある（Codex R1）。
export const US_MONTHLY_MA_LIST_IDENTITY_SQL = `WITH latest AS (
  SELECT MAX(s.date) AS date
  FROM market_daily_snapshots s
  WHERE s.market = 'US'
    AND EXISTS (
      SELECT 1 FROM market_ohlcv_daily calendar
      WHERE calendar.market = 'US' AND calendar.ticker = 'SPY' AND calendar.date = s.date
    )
), sessions AS (
  SELECT date
  FROM market_ohlcv_daily
  WHERE market = 'US' AND ticker = 'SPY' AND date <= (SELECT date FROM latest)
  ORDER BY date DESC
  LIMIT ?
), prices AS (
  SELECT COUNT(*) AS priceRows, MAX(p.imported_at) AS priceMaxImportedAt
  FROM sessions
  CROSS JOIN market_ohlcv_daily p INDEXED BY market_ohlcv_market_date_ticker_idx
  WHERE p.market = 'US' AND p.date = sessions.date
), anchor_dates AS (
  SELECT DISTINCT (
    SELECT MAX(calendar.date)
    FROM market_ohlcv_daily calendar
    WHERE calendar.market = 'US' AND calendar.ticker = 'SPY'
      AND calendar.date >= date(month_keys.monthKey || '-01', '-10 months')
      AND calendar.date < date(month_keys.monthKey || '-01', '-9 months')
  ) AS date
  FROM (SELECT DISTINCT substr(date, 1, 7) AS monthKey FROM sessions) month_keys
), snapshot_dates AS (
  SELECT date FROM sessions
  UNION
  SELECT date FROM anchor_dates WHERE date IS NOT NULL
), snapshots AS (
  SELECT MAX(s.computed_at) AS snapshotMaxComputedAt
  FROM snapshot_dates
  CROSS JOIN market_daily_snapshots s INDEXED BY market_snapshots_market_date_ticker_idx
  WHERE s.market = 'US' AND s.date = snapshot_dates.date
)
SELECT latest.date AS latestDate,
  (SELECT MIN(date) FROM sessions) AS sessionStart,
  prices.priceRows,
  prices.priceMaxImportedAt,
  snapshots.snapshotMaxComputedAt
FROM latest, prices, snapshots`

// 個別: その銘柄と暦（SPY）の値動き、その銘柄の Snapshot だけを見る（基準日があれば、その日まで）。
export function usMonthlyMaDetailIdentitySql(hasCutoff: boolean): string {
  const cutoff = hasCutoff ? ' AND date <= ?' : ''
  return `WITH prices AS (
  SELECT COUNT(*) AS priceRows, MAX(imported_at) AS priceMaxImportedAt
  FROM market_ohlcv_daily
  WHERE market = 'US' AND ticker IN (?, 'SPY')${cutoff}
), snapshots AS (
  SELECT MAX(computed_at) AS snapshotMaxComputedAt
  FROM market_daily_snapshots
  WHERE market = 'US' AND ticker = ?${cutoff}
)
SELECT NULL AS latestDate, NULL AS sessionStart,
  prices.priceRows, prices.priceMaxImportedAt, snapshots.snapshotMaxComputedAt
FROM prices, snapshots`
}

export function usMonthlyMaDetailIdentityParams(ticker: string, cutoffDate: string | null): string[] {
  return cutoffDate ? [ticker, cutoffDate, ticker, cutoffDate] : [ticker, ticker]
}

// 世代の確かめ（attest）に使う、最後に成功した Snapshot の計算。Snapshot の最大の時刻は上の読み込みから足す。
export const US_MONTHLY_MA_GENERATION_RUN_SQL = `SELECT id, status, payload_json AS payloadJson,
  total_tickers AS totalTickers, succeeded, failed, finished_at AS finishedAt
FROM market_data_runs
WHERE market = 'US' AND job_type = 'snapshot_compute' AND status = 'success'
ORDER BY id DESC LIMIT 1`

export function withSnapshotMaxComputedAt(
  run: Omit<UsMonthlyMaGenerationRun, 'snapshotMaxComputedAt'> | undefined,
  identity: UsMonthlyMaSourceIdentity | undefined,
): UsMonthlyMaGenerationRun | undefined {
  return run ? { ...run, snapshotMaxComputedAt: identity?.snapshotMaxComputedAt ?? null } : undefined
}

// 読み始めと読み終わりで比べる鍵（キャッシュの鍵にも使う）。
export function usMonthlyMaSourceKey(identity: UsMonthlyMaSourceIdentity): string {
  return [
    identity.latestDate ?? '',
    identity.sessionStart ?? '',
    identity.priceRows ?? 'null',
    identity.priceMaxImportedAt ?? 'null',
  ].join(':')
}
