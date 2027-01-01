// lib/server/market-trend.ts
// マーケットの推移の図の読み出し（T3）。market_breadth_daily（同じ版の行）と、重ねる指数（日本株 TOPIX・米国株 SPY）を読む。
// 表は過去分の処理が作る。本番ではそれを流すまで表が無いので、無い・空なら null（画面は準備中の 1 行に戻す）。

import { execAll, execGet } from '@/lib/db/client'
import { MARKET_BREADTH_BACKFILL_SESSIONS, MARKET_BREADTH_BASIS, marketBreadthJobType } from '@/lib/market-breadth'
import { marketTrendSeries, type MarketTrendRow, type MarketTrendSeries } from '@/lib/market-trend'

/** 図に使う点が 2 つ未満なら出さない */
export const MARKET_TREND_MIN_POINTS = 2

export async function loadMarketTrend(market: 'JP' | 'US', until: string | null): Promise<MarketTrendSeries | null> {
  let rows: MarketTrendRow[]
  try {
    rows = await execAll<MarketTrendRow>(`
      SELECT date, advances, declines, above_25, counted_25, above_75, counted_75, above_150, counted_150,
        s1_da, s4_da, decided_da, s1_wa, s4_wa, decided_wa, s1_ma, s4_ma, decided_ma
      FROM market_breadth_daily WHERE market = ? AND basis = ? AND date <= ?
      ORDER BY date DESC LIMIT ?`, [market, MARKET_BREADTH_BASIS, until ?? '9999-12-31', MARKET_BREADTH_BACKFILL_SESSIONS])
  } catch (error) {
    // 表がまだ無い（過去分を流す前）
    if (error instanceof Error && /no such table/i.test(error.message)) return null
    throw error
  }
  if (rows.length < MARKET_TREND_MIN_POINTS) return null
  // この版の最後の過去分が成功しているときだけ出す（初めの途中・流し直しの途中・失敗の後は、行が混ざるので出さない。Codex T1〜T3 1 周目）
  const backfill = await execGet<{ status: string }>(
    `SELECT status FROM batch_runs WHERE job_type = ? ORDER BY id DESC LIMIT 1`, [marketBreadthJobType('backfill', market)])
  if (backfill?.status !== 'success') return null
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
