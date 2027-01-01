// lib/server/market-breadth.ts
// market_breadth_daily の読み書き（設計 05-market-trend-design.md の 4・5 章）。
//   毎日の分：直近 10 日を画面と同じ読み出し（getMarketToday）で数え直し、保存した行と違う日だけ書き直す。
//            過去分（--backfill）が済むまでは何もしない（過去分を流す日はオーナーの別の承認。6 ステージの分布と同じ形）。
//   過去分：直近 N 営業日（既定 250＝1 年）を 1 日ずつ数えて書く。もう一度流しても同じ結果になる。
// 画面はこの表をまだ読まない（図の画面は T3）。

import { execAll, execGet, execRun } from '@/lib/db/client'
import {
  MARKET_BREADTH_BASIS,
  marketBreadthJobType,
  MARKET_BREADTH_VALUE_COLUMNS,
  marketBreadthRowOf,
  marketBreadthSignature,
  type MarketBreadthRow,
} from '@/lib/market-breadth'
import type { MarketTodayResult } from '@/lib/market-today'
import { getMarketToday } from '@/lib/server/market-today'
import { getUsMarketToday } from '@/lib/server/market-us-today'

export type MarketBreadthMarket = 'JP' | 'US'
type Loader = (input: { date: string | null }) => Promise<MarketTodayResult>

const LOADERS: Record<MarketBreadthMarket, { load: Loader; dates: (limit: number) => Promise<string[]> }> = {
  JP: {
    load: getMarketToday,
    // 数える日は daily_snapshots にある日（画面と同じ）
    dates: async (limit) => (await execAll<{ date: string }>(
      `SELECT DISTINCT date FROM daily_snapshots ORDER BY date DESC LIMIT ?`, [limit])).map((row) => row.date),
  },
  US: {
    load: getUsMarketToday,
    // 数える日は market_daily_snapshots にある日（画面の「その日」と同じ。索引 market_date を使う）
    dates: async (limit) => (await execAll<{ date: string }>(
      `SELECT DISTINCT date FROM market_daily_snapshots WHERE market = 'US' ORDER BY date DESC LIMIT ?`, [limit])).map((row) => row.date),
  },
}

const COLUMNS = ['market', 'date', ...MARKET_BREADTH_VALUE_COLUMNS, 'basis'] as const

async function upsert(row: MarketBreadthRow): Promise<void> {
  await execRun(
    `INSERT OR REPLACE INTO market_breadth_daily (${COLUMNS.join(', ')}, computed_at) VALUES (${COLUMNS.map(() => '?').join(', ')}, unixepoch())`,
    COLUMNS.map((column) => (column === 'basis' ? MARKET_BREADTH_BASIS : row[column as keyof MarketBreadthRow] ?? null)),
  )
}

/** dates の日を数え、保存した行（同じ版）と違う日だけ書く。書いた日の数を返す */
export async function refreshMarketBreadthDates(
  market: MarketBreadthMarket,
  dates: readonly string[],
  onDate?: (date: string) => Promise<void> | void,
): Promise<{ changed: string[]; skipped: string[] }> {
  const changed: string[] = []
  const skipped: string[] = []
  for (const date of dates) {
    const result = await LOADERS[market].load({ date })
    // その日の行が無い（さらに前の日が返る）日は書かない
    if (result.status !== 'ok' || result.date !== date) { skipped.push(date); continue }
    const next = marketBreadthRowOf(result)
    const stored = await execGet<Record<string, unknown>>(
      `SELECT * FROM market_breadth_daily WHERE market = ? AND date = ? AND basis = ?`, [market, date, MARKET_BREADTH_BASIS])
    if (marketBreadthSignature(stored) !== marketBreadthSignature(next)) {
      await upsert(next)
      changed.push(date)
    }
    await onDate?.(date)
  }
  return { changed, skipped }
}

/**
 * この市場・この版の最後の過去分が成功しているか。流し直しの途中（running）・失敗の間は false
 * （途中の行を毎日の分と画面に混ぜない。Codex T1〜T3 1 周目）
 */
export async function marketBreadthBackfillDone(market: MarketBreadthMarket): Promise<boolean> {
  const latest = await execGet<{ status: string }>(
    `SELECT status FROM batch_runs WHERE job_type = ? ORDER BY id DESC LIMIT 1`, [marketBreadthJobType('backfill', market)])
  return latest?.status === 'success'
}

/** 毎日の分。過去分が済んでいなければ何もしない（表も作らない） */
export async function runMarketBreadthDaily(market: MarketBreadthMarket, recentDates: number, onDate?: (date: string) => Promise<void> | void) {
  if (!(await marketBreadthBackfillDone(market))) {
    return { status: 'waiting_for_backfill' as const, dates: 0, changed: 0 }
  }
  const dates = (await LOADERS[market].dates(recentDates)).sort()
  const { changed } = await refreshMarketBreadthDates(market, dates, onDate)
  return { status: 'ok' as const, dates: dates.length, changed: changed.length }
}

/** 過去分。直近 sessions 日を古い順に数えて書く */
export async function runMarketBreadthBackfill(market: MarketBreadthMarket, sessions: number, onDate?: (date: string) => Promise<void> | void) {
  const dates = (await LOADERS[market].dates(sessions)).sort()
  // 元が空のとき（読む DB の取り違えなど）は成功にしない
  if (dates.length === 0) throw new Error(`market breadth backfill (${market}): no snapshot dates`)
  const { changed, skipped } = await refreshMarketBreadthDates(market, dates, onDate)
  // 数えられなかった日があれば成功にしない（古い行が残ったまま毎日の分と画面を開けない）
  if (skipped.length > 0) throw new Error(`market breadth backfill (${market}): could not count ${skipped.length} dates: ${skipped.slice(0, 5).join(', ')}`)
  return { status: 'ok' as const, dates: dates.length, changed: changed.length, skipped: 0 }
}
