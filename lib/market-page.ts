// lib/market-page.ts
// マーケットの画面（計画 05-market-plan、M1 骨組み）の小さな決まり：URL、時間軸の名前、上昇（1）と下降（4）の割合、
// 「—」の理由の字。画面の部品と試験が同じ関数を使う。数の書き方は lib/table-format.ts に寄せる。

import type { StageDistributionAxis } from '@/lib/stage-distribution'
import { NO_VALUE } from '@/lib/table-format'
import { parseTurnoverFloor, type TurnoverFloor } from '@/lib/turnover-floor'

export type MarketArea = 'JP' | 'US'

const MINUS = '−'

/** 上位 5 の売買代金の下限の URL の名前（見本 05-market-v2 の 2 章。保存はしない） */
export const MARKET_FLOOR_PARAM = 'floor'
/** 下限の既定：日本株 10 億円、米国株 $50M（オーナー 1/1）。段は「今日」と同じ TURNOVER_FLOOR_STEPS */
export const MARKET_DEFAULT_FLOOR: Record<MarketArea, number> = { JP: 1e9, US: 5e7 }

/** /market の URL。米国株は ?area=us（「今日」・/explore と同じ）。下限は既定と違うときだけ ?floor= を付ける */
export function marketHref(area: MarketArea, floorMin?: number): string {
  const params = new URLSearchParams()
  if (area === 'US') params.set('area', 'us')
  if (floorMin != null && floorMin !== MARKET_DEFAULT_FLOOR[area]) params.set(MARKET_FLOOR_PARAM, String(floorMin))
  const query = params.toString()
  return query ? `/market?${query}` : '/market'
}

/** ?floor= を読む。無い・読めない値は既定（10 億円・$50M）。読み方は「今日」の parseTurnoverFloor と同じ（円・ドルの整数） */
export function parseMarketFloor(area: MarketArea, raw: string | string[] | undefined): TurnoverFloor {
  const value = Array.isArray(raw) ? raw[0] : raw
  return parseTurnoverFloor(area, value != null && /^\d{1,15}$/.test(value) ? value : String(MARKET_DEFAULT_FLOOR[area]))
}

/** 「業種の6ステージ」の見出しの右。表に出る業種の数（固定の 33 にしない。④ 1/2）。業種が無い日は「日足A」だけ */
export function marketSectorsNote(count: number): string {
  return count > 0 ? `${count} 業種、日足A` : '日足A'
}

export function parseMarketArea(value: string | string[] | undefined): MarketArea {
  const raw = Array.isArray(value) ? value[0] : value
  return raw === 'us' ? 'US' : 'JP'
}

export const MARKET_AXIS_LABELS: Record<StageDistributionAxis, string> = {
  DA: '日足A',
  DB: '日足B',
  WA: '週足A',
  WB: '週足B',
  MA: '月足A',
  MB: '月足B',
}

/**
 * 上昇（ステージ 1）と下降（ステージ 4）の割合。分母はステージが決まった銘柄（1〜6 の合計）で、
 * 決まらない銘柄（unknown）と除いた銘柄（excluded）は入れない。決まった銘柄が 0 なら null。
 */
export function stageShares(counts: { stages: readonly number[] } | null): { decided: number; up: number; down: number } | null {
  if (!counts) return null
  const decided = counts.stages.reduce((sum, value) => sum + value, 0)
  if (decided <= 0) return null
  return { decided, up: counts.stages[0] / decided, down: counts.stages[3] / decided }
}

/** 割合: 12.3%（小数 1 桁）。無ければ「—」 */
export function formatShare(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return NO_VALUE
  return `${(value * 100).toFixed(1)}%`
}

/** 割合の差: +1.2pt／−0.4pt／0.0pt（0 は符号なし）。無ければ「—」 */
export function formatPoint(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return NO_VALUE
  const text = Math.abs(value * 100).toFixed(1)
  if (text === '0.0') return '0.0pt'
  return `${value > 0 ? '+' : MINUS}${text}pt`
}
