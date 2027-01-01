// lib/server/market-indices.ts
// マーケットの画面の日本株の指数（TOPIX・グロース250）の終値と 20 日の小さい線（見本 05-market-v2、オーナー 1/1）。
// 今ある indices_daily だけを読む（毎日の更新の scripts/batch-indices.ts が 0000・0070 を入れる）。新しい表・書き込みは無い。
// 指数の取り込みは毎日の更新の「任意」の段なので、株の日より古いことがある。そのときは指数の日をそのまま出す。

import { execAll } from '@/lib/db/client'
import { marketIndexTile, type MarketIndexTile } from '@/lib/market-hero'
import { getPreviousJpTradingDate } from '@/lib/server/jp-market-calendar'

export const MARKET_JP_INDICES = [
  { code: '0000', label: 'TOPIX' },
  { code: '0070', label: 'グロース250' },
] as const

/** 小さい線の点の数（今日を入れて 21 点＝20 日の動き） */
export const MARKET_INDEX_POINTS = 21

/** asOf（株の日）までの、指数ごとのいちばん新しい 21 点。asOf が null なら表のいちばん新しい日まで */
export async function loadJpIndexTiles(asOf: string | null): Promise<MarketIndexTile[]> {
  const until = asOf ?? '9999-12-31'
  const rows = await Promise.all(MARKET_JP_INDICES.map((index) => execAll<{ date: string; close: number | null }>(
    `SELECT date, close FROM indices_daily WHERE code = ? AND date <= ? ORDER BY date DESC LIMIT ?`,
    [index.code, until, MARKET_INDEX_POINTS],
  )))
  return MARKET_JP_INDICES.map((index, position) => marketIndexTile(
    index.code,
    index.label,
    rows[position].map((row) => ({ date: row.date, close: row.close == null ? null : Number(row.close) })),
    // 前日比は休場を除いた前の営業日とだけ比べる（その日が欠けていれば「—」。オーナー 1/1）
    getPreviousJpTradingDate,
  ))
}
