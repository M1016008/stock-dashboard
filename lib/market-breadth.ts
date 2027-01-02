// lib/market-breadth.ts
// マーケットの推移の図の表 market_breadth_daily（設計 05-market-trend-design.md、オーナー 1/2 Q1・Q2「はい」）。
// 1 日・1 市場で 1 行。数え方は画面と同じ buildMarketToday の結果をそのまま写すので、画面の今日の値と表の今日の行は同じになる。
// ここは DB を読まない部分（表の形・行の作り方・比べ方）。読み書きは lib/server/market-breadth.ts。

import { MARKET_HERO_AXES } from '@/lib/market-hero'
import { MARKET_TODAY_MA_KEYS, type MarketTodayBody } from '@/lib/market-today'

/** 数え方の版。数え方を変えたら上げる（古い版の行は読まない・書き直す） */
export const MARKET_BREADTH_BASIS = 'market-today-v1'
export const MARKET_BREADTH_JOB_TYPE = 'market_breadth'
export const MARKET_BREADTH_BACKFILL_JOB_TYPE = 'market_breadth_backfill'

/**
 * batch_runs の job_type。市場と数え方の版を入れる（版を上げたら、その版の過去分が済むまで毎日の分と画面が待つ。
 * Codex T1〜T3 1 周目）
 */
export function marketBreadthJobType(kind: 'daily' | 'backfill', market: 'JP' | 'US'): string {
  return `${kind === 'backfill' ? MARKET_BREADTH_BACKFILL_JOB_TYPE : MARKET_BREADTH_JOB_TYPE}:${market}:${MARKET_BREADTH_BASIS}`
}
/** 毎日の分で数え直す日の数（取り直しで過去の日が変わることがあるため。6 ステージの分布と同じ 10 日） */
export const MARKET_BREADTH_RECENT_DATES = 10
/** 過去分の既定の長さ（直近 1 年。オーナー 1/2 Q2） */
export const MARKET_BREADTH_BACKFILL_SESSIONS = 250

import {
  MARKET_BREADTH_AXIS_KEYS as AXIS_KEYS,
  MARKET_BREADTH_MA_PERIODS as MA_PERIODS,
  MARKET_BREADTH_VALUE_COLUMNS,
  type MarketBreadthColumn,
} from '@/lib/market-breadth-ddl'

export { MARKET_BREADTH_DDL, MARKET_BREADTH_VALUE_COLUMNS, type MarketBreadthColumn } from '@/lib/market-breadth-ddl'

export type MarketBreadthRow = { market: 'JP' | 'US'; date: string } & Record<MarketBreadthColumn, string | number | null>

/**
 * 画面と同じ数（buildMarketToday の結果）から 1 行を作る。前の営業日と比べられない日は値上がり・値下がりを null にする
 * （0 件と区別する。画面の「—」と同じ）
 */
export function marketBreadthRowOf(body: MarketTodayBody): MarketBreadthRow {
  const compared = body.breadth.advances + body.breadth.declines + body.breadth.unchanged
  const breadthKnown = body.previousDate != null && compared > 0
  const row = {
    market: body.market,
    date: body.date,
    previous_date: body.previousDate,
    universe: body.universe,
    excluded: body.excluded,
    advances: breadthKnown ? body.breadth.advances : null,
    declines: breadthKnown ? body.breadth.declines : null,
    unchanged: breadthKnown ? body.breadth.unchanged : null,
    new_highs: body.highsLows.counted > 0 ? body.highsLows.newHighs : null,
    new_lows: body.highsLows.counted > 0 ? body.highsLows.newLows : null,
    highs_lows_counted: body.highsLows.counted,
  } as MarketBreadthRow
  MARKET_TODAY_MA_KEYS.forEach((key, index) => {
    const share = body.aboveMa[key].today
    row[`above_${MA_PERIODS[index]}` as MarketBreadthColumn] = share.above
    row[`counted_${MA_PERIODS[index]}` as MarketBreadthColumn] = share.counted
  })
  MARKET_HERO_AXES.forEach((_, index) => {
    const counts = body.stageAxes[index]?.today ?? [0, 0, 0, 0, 0, 0]
    row[`s1_${AXIS_KEYS[index]}` as MarketBreadthColumn] = counts[0]
    row[`s4_${AXIS_KEYS[index]}` as MarketBreadthColumn] = counts[3]
    row[`decided_${AXIS_KEYS[index]}` as MarketBreadthColumn] = counts.reduce((sum, value) => sum + value, 0)
  })
  return row
}

/** 書き直すかどうかを決める比べ方（値の列だけ。computed_at は見ない） */
export function marketBreadthSignature(row: Partial<Record<string, unknown>> | null | undefined): string {
  if (!row) return ''
  return [row.market, row.date, ...MARKET_BREADTH_VALUE_COLUMNS.map((column) => row[column] ?? null)].map((value) => String(value)).join('|')
}
