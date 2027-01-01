// 「今日」③ ML の確率を読むだけ（書かない・計算しない）。日本株・Classic・選んだ期間の、いちばん新しい記録の日。
// 上がる側・下がる側それぞれ、確率の高い順に上位 CANDIDATES 件を主キーの範囲（as_of_date, model_family, horizon_days）から取り、
// その分だけ売買代金（20 日平均。① と同じ式）・銘柄名・6 ステージを付けて、下限を満たす TODAY_ML_LIMIT 件を出す。
// 問い合わせは 表の有無 1 回・その日の状態 1 回・上位 2 回・結果が出た日の数 1 回。新しい索引・表は作らない。

import { execAll } from '@/lib/db/client'
import { ML_PROBABILITY_FAMILY } from '@/lib/ml/probability-record'
import { countResolvedDays } from '@/lib/server/screener/ml-probability'
import { STAGE_TRANSITION_AVERAGE_SESSIONS } from '@/lib/stage-transition-scanner'
import { todayConditionCode } from '@/lib/today-conditions'
import { TODAY_ML_LIMIT, type TodayMl, type TodayMlHorizon, type TodayMlSide, type TodayMlStock } from '@/lib/today-ml'

const CLASSIC = ML_PROBABILITY_FAMILY.classic
// 下限で除く銘柄があっても 5 件そろうように、上位から読む数（確率の高い銘柄は売買代金の小さい銘柄が多い）
const CANDIDATES = 500

type RunRow = { as_of_date: string; status: string; written_rows: number; last_recorded_at: number | null }
type PickRow = {
  ticker: string; name: string; prob_pm: number; active: number | null; avg_turnover: number | null
  s1: number | null; s2: number | null; s3: number | null; s4: number | null; s5: number | null; s6: number | null
}

const COLUMN: Record<TodayMlSide, 'up_prob_pm' | 'down_prob_pm'> = { up: 'up_prob_pm', down: 'down_prob_pm' }

// 並べ方は確率の高い順、同じ確率はコードの順（画面の並びと同じ。外側でも同じ順に並べ直す）
const pickSql = (column: 'up_prob_pm' | 'down_prob_pm') => `
  WITH ranked AS MATERIALIZED (
    SELECT p.ticker, p.${column} AS prob_pm
    FROM ml_probability_daily AS p
    WHERE p.as_of_date = ? AND p.model_family = ? AND p.horizon_days = ?
    ORDER BY p.${column} DESC, p.ticker
    LIMIT ${CANDIDATES}
  )
  SELECT r.ticker, COALESCE(NULLIF(TRIM(u.name), ''), r.ticker) AS name, r.prob_pm, u.active,
         (SELECT AVG(recent.close * recent.volume) FROM (
            SELECT close, volume FROM ohlcv_daily WHERE ticker = r.ticker AND date <= ?
            ORDER BY date DESC LIMIT ${STAGE_TRANSITION_AVERAGE_SESSIONS}) AS recent) AS avg_turnover,
         s.daily_a_stage AS s1, s.daily_b_stage AS s2, s.weekly_a_stage AS s3, s.weekly_b_stage AS s4,
         s.monthly_a_stage AS s5, s.monthly_b_stage AS s6
  FROM ranked AS r
  LEFT JOIN ticker_universe AS u ON u.ticker = r.ticker
  LEFT JOIN daily_snapshots AS s ON s.ticker = r.ticker AND s.date = ?
  ORDER BY r.prob_pm DESC, r.ticker`

/** 下限を満たす上位 TODAY_ML_LIMIT 件と、その前に除いた数（売買代金が下限より小さい・無い、上場していない） */
export function pickTodayMlStocks(rows: PickRow[], minTurnover: number): { stocks: TodayMlStock[]; excluded: number } {
  const stocks: TodayMlStock[] = []
  let excluded = 0
  for (const row of rows) {
    if (stocks.length >= TODAY_ML_LIMIT) break
    const turnover = row.avg_turnover == null ? null : Number(row.avg_turnover)
    if (Number(row.active) !== 1 || turnover == null || !(turnover >= minTurnover)) {
      excluded += 1
      continue
    }
    stocks.push({
      ticker: row.ticker,
      name: row.name || row.ticker,
      code: todayConditionCode([row.s1, row.s2, row.s3, row.s4, row.s5, row.s6]),
      probability: Number(row.prob_pm) / 10,
    })
  }
  return { stocks, excluded }
}

const empty = (horizon: TodayMlHorizon, status: TodayMl['status'], run?: RunRow): TodayMl => ({
  horizon, status, asOf: run?.as_of_date ?? null, finishedAt: run?.last_recorded_at == null ? null : Number(run.last_recorded_at),
  up: [], down: [], excluded: { up: 0, down: 0 }, resolvedDays: 0,
})

export async function getTodayMl(horizon: TodayMlHorizon, minTurnover: number): Promise<TodayMl> {
  try {
    const tables = await execAll<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('ml_probability_daily', 'ml_probability_runs')`,
    )
    if (tables.length < 2) return empty(horizon, 'no_table')
    const [run] = await execAll<RunRow>(
      `SELECT as_of_date, status, written_rows, last_recorded_at FROM ml_probability_runs
       WHERE model_family = ? AND horizon_days = ? ORDER BY as_of_date DESC LIMIT 1`,
      [CLASSIC, horizon],
    )
    if (!run) return empty(horizon, 'none')
    if (run.status === 'no_model' || Number(run.written_rows) <= 0) return empty(horizon, 'no_model', run)
    const params = [run.as_of_date, CLASSIC, horizon, run.as_of_date, run.as_of_date]
    const [upRows, downRows, resolvedDays] = await Promise.all([
      execAll<PickRow>(pickSql(COLUMN.up), params),
      execAll<PickRow>(pickSql(COLUMN.down), params),
      countResolvedDays(),
    ])
    const up = pickTodayMlStocks(upRows, minTurnover)
    const down = pickTodayMlStocks(downRows, minTurnover)
    return {
      ...empty(horizon, run.status === 'partial' ? 'partial' : 'complete', run),
      up: up.stocks,
      down: down.stocks,
      excluded: { up: up.excluded, down: down.excluded },
      resolvedDays,
    }
  } catch (error) {
    console.error('[today] ML probabilities read failed', error)
    return empty(horizon, 'error')
  }
}
