// lib/server/market-trend.ts
// マーケットの推移の図の読み出し（T3）。market_breadth_daily（同じ版の行）と、重ねる指数（日本株 TOPIX・米国株 SPY）を読む。
// 表は過去分の処理が作る。本番ではそれを流すまで表が無いので、無い・空なら null（画面は準備中の 1 行に戻す）。

import { execAll, execGet } from '@/lib/db/client'
import { MARKET_BREADTH_BACKFILL_SESSIONS, MARKET_BREADTH_BASIS, marketBreadthJobType } from '@/lib/market-breadth'
import { marketTrendSeries, type MarketTrendRow, type MarketTrendSeries } from '@/lib/market-trend'

/** 図に使う点が 2 つ未満なら出さない */
export const MARKET_TREND_MIN_POINTS = 2

/** この版の最後の過去分（成功の行には数えた日の数 total_tickers がある） */
async function latestBackfill(market: 'JP' | 'US') {
  return execGet<{ id: number; status: string; dates: number | null }>(
    `SELECT id, status, total_tickers AS dates FROM batch_runs WHERE job_type = ? ORDER BY id DESC LIMIT 1`, [marketBreadthJobType('backfill', market)])
}

export async function loadMarketTrend(market: 'JP' | 'US', until: string | null): Promise<MarketTrendSeries | null> {
  // この版の最後の過去分が成功しているときだけ出す（初めの途中・流し直しの途中・失敗の後は、行が混ざるので出さない）。
  // 読むのは、その過去分が数えた日の数まで（範囲を狭めて流し直した後に、範囲の外の古い行を出さない）。
  // 行を読む前と後で同じ過去分の成功であることを確かめる（読む間に流し直しが始まった・終わった時は出さない。Codex T1〜T3 2 周目）
  const before = await latestBackfill(market)
  const limit = Math.min(MARKET_BREADTH_BACKFILL_SESSIONS, Number(before?.dates ?? 0))
  if (before?.status !== 'success' || !(limit >= MARKET_TREND_MIN_POINTS)) return null
  let rows: MarketTrendRow[]
  try {
    rows = await execAll<MarketTrendRow>(`
      SELECT date, advances, declines, above_25, counted_25, above_75, counted_75, above_150, counted_150,
        s1_da, s4_da, decided_da, s1_wa, s4_wa, decided_wa, s1_ma, s4_ma, decided_ma
      FROM market_breadth_daily WHERE market = ? AND basis = ?
      ORDER BY date DESC LIMIT ?`, [market, MARKET_BREADTH_BASIS, limit])
  } catch (error) {
    // 表がまだ無い（過去分を流す前）
    if (error instanceof Error && /no such table/i.test(error.message)) return null
    throw error
  }
  // 日の窓は過去分が数えた範囲（新しい方から数えた日の数）で先に決め、その中で until より後を外す
  // （until で先に絞ると、窓の外の古い行が入る。Codex T1〜T3 2 周目の直しの確かめ）
  if (until) rows = rows.filter((row) => row.date <= until)
  if (rows.length < MARKET_TREND_MIN_POINTS) return null
  const after = await latestBackfill(market)
  if (after?.id !== before.id || after.status !== 'success') return null
  const first = rows.at(-1)!.date
  const last = rows[0].date
  const index = market === 'JP'
    ? await execAll<{ date: string; close: number | null }>(
      `SELECT date, close FROM indices_daily WHERE code = '0000' AND date >= ? AND date <= ?`, [first, last])
    : await execAll<{ date: string; close: number | null }>(
      `SELECT date, COALESCE(adj_close, close) AS close FROM market_ohlcv_daily WHERE market = 'US' AND ticker = 'SPY' AND date >= ? AND date <= ?`, [first, last])
  const closes = new Map(index.flatMap((row) => (row.close != null && Number(row.close) > 0 ? [[row.date, Number(row.close)] as const] : [])))
  return marketTrendSeries(rows.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, key === 'date' || value == null ? value : Number(value)])) as MarketTrendRow), closes)
}
