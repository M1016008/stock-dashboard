// lib/market-page.ts
// マーケットの画面（計画 05-market-plan、M1 骨組み）の小さな決まり：URL、時間軸の名前、上昇（1）と下降（4）の割合、
// 「—」の理由の字。画面の部品と試験が同じ関数を使う。数の書き方は lib/table-format.ts に寄せる。

import type { StageDistributionAxis } from '@/lib/stage-distribution'
import type { StageDistributionCounts, StageDistributionNotReadyReason, StageDistributionSnapshot } from '@/lib/server/stage-distribution'
import { NO_VALUE } from '@/lib/table-format'

export type MarketArea = 'JP' | 'US'

const MINUS = '−'

/** /market の URL。米国株は ?area=us（「今日」・/explore と同じ）。ほかの引数は持たない */
export function marketHref(area: MarketArea): string {
  return area === 'US' ? '/market?area=us' : '/market'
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
export function stageShares(counts: Pick<StageDistributionCounts, 'stages'> | null): { decided: number; up: number; down: number } | null {
  if (!counts) return null
  const decided = counts.stages.reduce((sum, value) => sum + value, 0)
  if (decided <= 0) return null
  return { decided, up: counts.stages[0] / decided, down: counts.stages[3] / decided }
}

export type MarketAxisRow = {
  axis: StageDistributionAxis
  label: string
  /** 0〜1 の割合 */
  up: number | null
  down: number | null
  /** 上昇 − 下降（割合の差、0〜1 の単位） */
  spread: number | null
  /** 差の前の週からの変わり（前の週の値が無ければ null） */
  spreadWeekChange: number | null
}

export function marketAxisRows(snapshot: Extract<StageDistributionSnapshot, { status: 'ok' }>): MarketAxisRow[] {
  return snapshot.axes.map((view) => {
    const now = stageShares(view.current)
    const week = stageShares(view.previousWeek)
    const spread = now ? now.up - now.down : null
    const weekSpread = week ? week.up - week.down : null
    return {
      axis: view.axis,
      label: MARKET_AXIS_LABELS[view.axis],
      up: now?.up ?? null,
      down: now?.down ?? null,
      spread,
      spreadWeekChange: spread != null && weekSpread != null ? spread - weekSpread : null,
    }
  })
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

/** 6 ステージの分布が出せないときの理由（lib/server/stage-distribution.ts の not_ready・no_data を言葉にする） */
export function stageDistributionUnavailableText(
  snapshot: Exclude<StageDistributionSnapshot, { status: 'ok' }> | { status: 'failed' },
): string {
  if (snapshot.status === 'failed') return '分布の表が読めなかった'
  if (snapshot.status === 'no_data') return 'その日までの分布がまだ無い'
  const reasons: Record<StageDistributionNotReadyReason, string> = {
    no_table: '分布の表がまだ無い',
    backfill_pending: '過去分の作り直しの途中',
    basis_mismatch: '数え方の版が違う行が混ざっている',
    incomplete: '6 本の線のどれかが欠けている',
  }
  return reasons[snapshot.reason]
}

/**
 * まだ出さない欄の理由。画面に出す字なので、開発の言葉（PR・承認など）は使わない（オーナー 12/30「今日」の決まりと同じ）。
 * 指数と市場の中身のずれは、観測として出す（売買のサインとしては書かない。オーナー 1/1）。
 */
export const MARKET_PENDING = {
  nikkei: '公式データの取り込み待ち',
  jpIndices: '指数の推移は準備中',
  jpTodayCounts: '今日の数は準備中',
  jpStageTrend: '推移の図は準備中',
  industries: '業種ごとの強弱は準備中',
  breadthToday: '今日の値は準備中',
  breadthTrend: '推移には毎日の記録が要る。記録はまだ無い',
  usStageTrend: '米国株の推移には毎日の記録が要る。記録はまだ無い',
  usIndustries: '米国株の業種の分け方を決めてから出す',
  usBreadth: '準備中',
} as const

export const MARKET_DIVERGENCE_NOTE = '指数と市場の中身の向きのずれは観測として出す。売買のサインではない。'
