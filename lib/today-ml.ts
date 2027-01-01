// 「今日」③ ML の確率の形（オーナー 1/1 に案を OK）。DB は読まない（読むのは lib/server/today-ml.ts）。
// 初めは Classic だけ。20 日を先に出し、10 日は切り替え。上がる側・下がる側それぞれ上位 5 件を左右に並べる。
// 値は T5a（#202）が毎日残す ml_probability_daily・ml_probability_runs を読むだけで、計算・定期処理・保存した値は変えない。
// 当たりを測った数は出さない（オーナー 12/30）。かわりに「精度検証中（結果が出た日 N 日）」。

import { ML_PROBABILITY_LABELS, type ML_PROBABILITY_HORIZONS } from '@/lib/ml/probability-record'

export type TodayMlHorizon = (typeof ML_PROBABILITY_HORIZONS)[number]
export const TODAY_ML_HORIZONS: readonly TodayMlHorizon[] = [20, 10]
/** 切り替えの URL の名前。初めの 20 日は書かない */
export const TODAY_ML_HORIZON_PARAM = 'mlh'
export const TODAY_ML_LIMIT = 5

export function parseTodayMlHorizon(value: string | string[] | undefined): TodayMlHorizon {
  const raw = Array.isArray(value) ? value[0] : value
  return raw === '10' ? 10 : 20
}

/** no_table＝表がまだ無い DB、none＝まだ記録が無い、no_model＝その日のモデルが無い、error＝読めなかった */
export type TodayMlStatus = 'complete' | 'partial' | 'no_model' | 'none' | 'no_table' | 'error'

export type TodayMlStock = { ticker: string; name: string; code: string | null; probability: number }
export type TodayMlSide = 'up' | 'down'

export type TodayMl = {
  horizon: TodayMlHorizon
  status: TodayMlStatus
  /** 値の日（ml_probability_runs.as_of_date） */
  asOf: string | null
  /** その日の最後に書いた時刻（unix 秒） */
  finishedAt: number | null
  up: TodayMlStock[]
  down: TodayMlStock[]
  /** 売買代金の下限で、上位から除いた銘柄の数（上がる側・下がる側） */
  excluded: Record<TodayMlSide, number>
  /** 精度検証中（結果が出た日 N 日）の N（Classic・20 日。統合スクリーナーと同じ数え方）。読めなかった・表が無い時は null（0 と書かない） */
  resolvedDays: number | null
}

export const TODAY_ML_NONE_REASONS: Record<Exclude<TodayMlStatus, 'complete' | 'partial'>, string> = {
  no_table: '表がまだ無い',
  none: 'まだ記録が無い',
  no_model: 'その日のモデルが無い',
  error: '読めなかった',
}

/** 列の見出しの短い字（何の確率か・期間）。Classic は期間の中で一度でも届くか */
export function todayMlSideLabel(side: TodayMlSide, horizon: TodayMlHorizon): string {
  const label = ML_PROBABILITY_LABELS.classic[horizon]
  const pct = side === 'up' ? `+${label.upPct}%` : `−${Math.abs(label.downPct)}%`
  return `${horizon} 日以内に ${pct} に届く確率`
}

/** 両方の列に入った銘柄（Classic は上がる・下がるを別々に当てるので、値動きの大きい銘柄は両方に入りうる） */
export function todayMlBothTickers(data: Pick<TodayMl, 'up' | 'down'>): Set<string> {
  const down = new Set(data.down.map((stock) => stock.ticker))
  return new Set(data.up.filter((stock) => down.has(stock.ticker)).map((stock) => stock.ticker))
}

/** 0.0〜100.0 の確率の字 */
export const formatTodayMlProbability = (value: number) => `${value.toFixed(1)}%`

/** 切り替えの先。日本株の /today の URL（下限を残したもの）に期間を足し、③ の箱へ飛ぶ。初めの 20 日は書かない */
export function todayMlHorizonHrefs(jpHref: string): Record<TodayMlHorizon, string> {
  const joiner = jpHref.includes('?') ? '&' : '?'
  return { 20: `${jpHref}#today-ml`, 10: `${jpHref}${joiner}${TODAY_ML_HORIZON_PARAM}=10#today-ml` }
}

export type TodayMlBandInput = { valueDate: string | null; finishedAt: number | null; noneReason: string }

/** 更新の帯の「ML の確率」。数を出さない状態は理由 */
export function todayMlBand(data: TodayMl | null): TodayMlBandInput {
  if (!data) return { valueDate: null, finishedAt: null, noneReason: TODAY_ML_NONE_REASONS.error }
  if (data.status === 'complete' || data.status === 'partial') return { valueDate: data.asOf, finishedAt: data.finishedAt, noneReason: TODAY_ML_NONE_REASONS.none }
  return { valueDate: null, finishedAt: null, noneReason: TODAY_ML_NONE_REASONS[data.status] }
}

/** 統合スクリーナーの確率の並べ替え（下がる側は下がる確率の高い順） */
export function todayMlScreenerHref(side: TodayMlSide, horizon: TodayMlHorizon): string {
  return `/explore?sort=prob${side === 'up' ? 'Up' : 'Down'}${horizon}&dir=desc`
}
