// lib/server/screener/sparklines.ts
//
// 表の「20日の値動き」（③ T4）。表に描いている行の銘柄だけ、20 営業日前からその日までの終値を返す。
// その場で全銘柄を読まない（1 回に SPARKLINE_MAX_TICKERS 銘柄まで）。定期処理は使わない。
// 20 営業日前の日は /api/screener の pd.d20（21 番目に新しい日）と同じ決め方なので、線の両端は 20日騰落と同じ 2 日になる。

import { execAll, execGet } from '@/lib/db/client'

export const SPARKLINE_MAX_TICKERS = 500
export const SPARKLINE_POINTS = 21

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const TICKER_PATTERN = /^[0-9A-Za-z.-]{1,12}$/

export type SparklineRequest =
  | { ok: true; date: string; tickers: string[] }
  | { ok: false; error: string }

export function parseSparklineRequest(params: URLSearchParams): SparklineRequest {
  const date = params.get('date') ?? ''
  if (!DATE_PATTERN.test(date)) return { ok: false, error: 'date は YYYY-MM-DD で渡す' }
  const tickers = [...new Set((params.get('tickers') ?? '').split(',').map((ticker) => ticker.trim()).filter(Boolean))]
  if (tickers.length === 0) return { ok: false, error: 'tickers を 1 つ以上渡す' }
  if (tickers.length > SPARKLINE_MAX_TICKERS) return { ok: false, error: `tickers は ${SPARKLINE_MAX_TICKERS} 銘柄まで` }
  if (tickers.some((ticker) => !TICKER_PATTERN.test(ticker))) return { ok: false, error: 'tickers に使えない文字がある' }
  return { ok: true, date, tickers }
}

export type ScreenerSparklines = {
  date: string
  // 線の始まりの日（20 営業日前）。その日までの日が 21 本に満たないときは null（20日騰落と同じく出さない）
  startDate: string | null
  // 銘柄ごとの終値（古い順）。株価の無い銘柄は入れない
  series: Record<string, number[]>
}

export async function loadScreenerSparklines(date: string, tickers: string[]): Promise<ScreenerSparklines> {
  const start = await execGet<{ date: string | null }>(
    `SELECT CASE WHEN COUNT(*) = ${SPARKLINE_POINTS} THEN MIN(date) END AS date
     FROM (SELECT DISTINCT date FROM ohlcv_daily WHERE date <= ? ORDER BY date DESC LIMIT ${SPARKLINE_POINTS})`,
    [date],
  )
  const startDate = start?.date ?? null
  if (!startDate) return { date, startDate, series: {} }
  const rows = await execAll<{ ticker: string; close: number | null }>(
    `SELECT ticker, close FROM ohlcv_daily
     WHERE ticker IN (${tickers.map(() => '?').join(', ')}) AND date >= ? AND date <= ?
     ORDER BY ticker, date`,
    [...tickers, startDate, date],
  )
  const series: Record<string, number[]> = {}
  for (const row of rows) {
    const close = Number(row.close)
    if (!Number.isFinite(close) || close <= 0) continue
    ;(series[row.ticker] ??= []).push(close)
  }
  return { date, startDate, series }
}
