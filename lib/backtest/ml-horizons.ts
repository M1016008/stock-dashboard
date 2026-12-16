export const ML_PRIMARY_HORIZONS = [5, 10, 20, 40, 60, 90, 200] as const

export type MlPrimaryHorizon = typeof ML_PRIMARY_HORIZONS[number]

export const ML_PRIMARY_HORIZON_LIST = ML_PRIMARY_HORIZONS.join(',')

export function isMlPrimaryHorizon(value: number): value is MlPrimaryHorizon {
  return ML_PRIMARY_HORIZONS.includes(value as MlPrimaryHorizon)
}

// Classic (logistic_regression_v1) candidate horizons. The first one fills serving_ml_candidates and every one is
// recorded in ml_predictions for later outcome checks. JP shows 20 days first and 10 days next to it (owner decision
// 2026-12-03); the US analytics DB keeps its 40-day candidates until decided separately.
export const JP_CLASSIC_CANDIDATE_HORIZONS = [20, 10] as const
export const US_CLASSIC_CANDIDATE_HORIZONS = [40] as const

// Overrides are per market, so a setting meant for one market is never inherited by the other's job
// (run-us-ml-job copies the host environment). The old single-horizon variables are no longer read.
export function classicCandidateHorizons(env: Record<string, string | undefined> = process.env): number[] {
  const us = env.STOCKBOARD_DB_ROLE === 'us-analytics'
  const explicit = ((us ? env.US_ML_CANDIDATE_HORIZONS : env.JP_ML_CANDIDATE_HORIZONS) ?? '')
    .split(',')
    .map((value) => Number(value.trim()))
    .filter((value) => Number.isInteger(value) && value > 0)
  if (explicit.length > 0) return Array.from(new Set(explicit))
  return us ? [...US_CLASSIC_CANDIDATE_HORIZONS] : [...JP_CLASSIC_CANDIDATE_HORIZONS]
}
