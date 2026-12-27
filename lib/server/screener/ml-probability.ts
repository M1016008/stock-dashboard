// lib/server/screener/ml-probability.ts
//
// 日本株の表の確率 4 列（③ T5b）。T5a（#202）が毎日残す ml_probability_daily を、一覧と同じ日付・Classic で読む。
// 一覧の控え（6 時間）の外で毎回付ける（その日の記録が後の回で足されても、6 時間待たずに出るように）。
// 主キーの頭（as_of_date, model_family）で読むので軽い。米国株には付けない（記録が無い）。

import { execAll } from '@/lib/db/client'
import { ML_PROBABILITY_FAMILY } from '@/lib/ml/probability-record'

export type ScreenerProbability = {
  probUp10: number | null
  probDown10: number | null
  probUp20: number | null
  probDown20: number | null
}

export type ScreenerProbabilityDay = {
  date: string
  // none: その日の記録が無い（モデルが無い日・記録を始める前の日）
  // partial: その日の最初の記録が、一部の銘柄がそろう前に計算された（精度の確かめには使わない。#202 の決まり）
  status: 'complete' | 'partial' | 'none'
  models: Array<{ horizonDays: number; upModel: string | null; downModel: string | null; trainedAt: string | null }>
  // 精度検証中（結果が出た日 N 日）の N: Classic・20 日で complete の日のうち、20 営業日がもう過ぎた日の数
  resolvedDays: number
}

const CLASSIC = ML_PROBABILITY_FAMILY.classic

type RunRow = { horizon_days: number; status: string; up_model_name: string | null; down_model_name: string | null; written_rows: number; trained_at: number | null }

export async function loadScreenerProbabilities(date: string): Promise<{ day: ScreenerProbabilityDay; byTicker: Map<string, ScreenerProbability> }> {
  const [runs, rows, resolved] = await Promise.all([
    execAll<RunRow>(
      `SELECT r.horizon_days, r.status, r.up_model_name, r.down_model_name, r.written_rows, m.trained_at
       FROM ml_probability_runs r
       LEFT JOIN ml_models m ON m.model_name = r.up_model_name
       WHERE r.as_of_date = ? AND r.model_family = ?
       ORDER BY r.horizon_days`,
      [date, CLASSIC],
    ),
    execAll<{ ticker: string; horizon_days: number; up_prob_pm: number; down_prob_pm: number }>(
      `SELECT ticker, horizon_days, up_prob_pm, down_prob_pm FROM ml_probability_daily WHERE as_of_date = ? AND model_family = ?`,
      [date, CLASSIC],
    ),
    // 20 営業日が過ぎた日 = 一番新しい株価の日から数えて 21 番目に新しい日（/api/screener の pd.d20 と同じ決め方）以前
    execAll<{ n: number }>(
      `SELECT COUNT(*) AS n FROM ml_probability_runs
       WHERE model_family = ? AND horizon_days = 20 AND status = 'complete'
         AND as_of_date <= (
           SELECT CASE WHEN COUNT(*) = 21 THEN MIN(date) END
           FROM (SELECT DISTINCT date FROM ohlcv_daily ORDER BY date DESC LIMIT 21)
         )`,
      [CLASSIC],
    ),
  ])

  const written = runs.filter((run) => run.status !== 'no_model' && Number(run.written_rows) > 0)
  const status: ScreenerProbabilityDay['status'] = written.length === 0
    ? 'none'
    : written.some((run) => run.status === 'partial') ? 'partial' : 'complete'
  const byTicker = new Map<string, ScreenerProbability>()
  for (const row of rows) {
    const item = byTicker.get(row.ticker) ?? { probUp10: null, probDown10: null, probUp20: null, probDown20: null }
    const up = Number(row.up_prob_pm) / 10
    const down = Number(row.down_prob_pm) / 10
    if (Number(row.horizon_days) === 10) { item.probUp10 = up; item.probDown10 = down }
    if (Number(row.horizon_days) === 20) { item.probUp20 = up; item.probDown20 = down }
    byTicker.set(row.ticker, item)
  }
  return {
    day: {
      date,
      status,
      models: written.map((run) => ({
        horizonDays: Number(run.horizon_days),
        upModel: run.up_model_name,
        downModel: run.down_model_name,
        trainedAt: run.trained_at == null ? null : new Date(Number(run.trained_at) * 1000).toISOString().slice(0, 10),
      })),
      resolvedDays: Number(resolved[0]?.n ?? 0),
    },
    byTicker,
  }
}

// 確率は参考の列なので、読めなくても一覧は出す（表が無い DB・壊れた行など）。読めなかった日は「記録なし」と同じに見せる
export async function loadScreenerProbabilitiesSafely(date: string): ReturnType<typeof loadScreenerProbabilities> {
  try {
    return await loadScreenerProbabilities(date)
  } catch (error) {
    console.error('screener ML probabilities failed:', error)
    return { day: { date, status: 'none', models: [], resolvedDays: 0 }, byTicker: new Map() }
  }
}

const EMPTY: ScreenerProbability = { probUp10: null, probDown10: null, probUp20: null, probDown20: null }

export function withProbabilities<Row extends { ticker: string }>(rows: Row[], byTicker: Map<string, ScreenerProbability>): Array<Row & ScreenerProbability> {
  return rows.map((row) => ({ ...row, ...(byTicker.get(row.ticker) ?? EMPTY) }))
}
