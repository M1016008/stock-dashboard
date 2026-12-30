// scripts/batch-ml-candidates.ts
//
// 最新取引日のML特徴量から、Turso表示用の候補銘柄を圧縮生成する。

import { execAll, execBatch, execGet, execRun } from '@/lib/db/client'
import {
  ML_FEATURE_NAMES,
  buildCandidateExplanation,
  dot,
  featureVector,
  heuristicScore,
  sigmoid,
  type MlDirection,
  type MlFeatureProfile,
} from '@/lib/backtest/ml'
import { classicCandidateHorizons } from '@/lib/backtest/ml-horizons'
import { isProbabilityHorizon, modelInputsUsable } from '@/lib/ml/probability-record'
import { recordDailyProbabilitiesSafely } from '@/lib/ml/probability-record-db'

type FeatureRow = {
  ticker: string
  date: string
  feature_json: string
  vector_json: string
  name: string | null
  sector_large: string | null
}

type ModelRow = {
  model_name: string
  direction: MlDirection
  horizon_days: number
  weights_json: string
  intercept: number
}

const LIMIT = Number(process.env.ML_CANDIDATE_LIMIT ?? 80)
const HORIZONS = classicCandidateHorizons()

function parseJson<T>(value: string | null | undefined, fallback: T): T {
  try {
    return value ? JSON.parse(value) as T : fallback
  } catch {
    return fallback
  }
}

function modelScore(row: FeatureRow, model: ModelRow | undefined, direction: MlDirection): number {
  const profile = parseJson<MlFeatureProfile | null>(row.feature_json, null)
  const vector = parseJson<number[]>(row.vector_json, [])
  if (!profile) return 0
  if (model) {
    const weights = parseJson<number[]>(model.weights_json, [])
    return sigmoid((model.intercept ?? 0) + dot(weights, vector))
  }
  return heuristicScore(profile, direction)
}

async function latestDate(): Promise<string | null> {
  return (await execGet<{ date: string | null }>(`SELECT MAX(date) AS date FROM ml_feature_vectors`))?.date ?? null
}

// 全銘柄の確率（③ T5a）。モデルがあるときだけ。代わりの点数（heuristic）は確率ではないので出さない
function modelProbability(row: FeatureRow, model: ModelRow | undefined): number | null {
  if (!model || parseJson<MlFeatureProfile | null>(row.feature_json, null) == null) return null
  if (!modelInputsUsable(parseJson<unknown>(row.vector_json, null), parseJson<unknown>(model.weights_json, null), ML_FEATURE_NAMES.length)) return null
  return modelScore(row, model, model.direction)
}

async function models(horizon: number): Promise<Map<MlDirection, ModelRow>> {
  const rows = await execAll<ModelRow>(
    `
    SELECT model_name, direction, horizon_days, weights_json, intercept
    FROM ml_models
    WHERE horizon_days = ?
      AND model_type = 'logistic_regression_v1'
    ORDER BY trained_at DESC
    `,
    [horizon],
  )
  const map = new Map<MlDirection, ModelRow>()
  for (const row of rows) {
    if (!map.has(row.direction)) map.set(row.direction, row)
  }
  return map
}

async function features(date: string): Promise<FeatureRow[]> {
  return execAll<FeatureRow>(
    `
    SELECT f.ticker, f.date, f.feature_json, f.vector_json, u.name,
           COALESCE(u.sector17_name, sm.sector_large) AS sector_large
    FROM ml_feature_vectors f
    LEFT JOIN ticker_universe u ON u.ticker = f.ticker
    LEFT JOIN sector_master sm ON sm.ticker = f.ticker
    WHERE f.date = ?
    `,
    [date],
  )
}

// Only the first horizon fills serving_ml_candidates (the screens' read model); every horizon is recorded in
// ml_predictions so batch-ml-outcomes can check it after the horizon has passed.
async function buildDirection(
  date: string,
  direction: MlDirection,
  rows: FeatureRow[],
  model: ModelRow | undefined,
  horizon: number,
  serving: boolean,
): Promise<number> {
  // The heuristic name carries the horizon too, so every serving row says which horizon it belongs to.
  const fallbackName = `heuristic_fallback_h${horizon}`
  const runId = `${date}:${horizon}:${direction}:${model?.model_name ?? fallbackName}`
  const ranked = rows
    .map((row) => {
      const profile = parseJson<MlFeatureProfile | null>(row.feature_json, null)
      const score = modelScore(row, model, direction)
      return { row, profile, score }
    })
    .filter((item): item is { row: FeatureRow; profile: MlFeatureProfile; score: number } => item.profile != null && Number.isFinite(item.score))
    .sort((a, b) => b.score - a.score)
    .slice(0, LIMIT)

  await execRun(
    `
    INSERT OR REPLACE INTO ml_prediction_runs
      (run_id, as_of_date, horizon_days, direction, model_name, model_type, prediction_count, source, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, unixepoch())
    `,
    [
      runId,
      date,
      horizon,
      direction,
      model?.model_name ?? fallbackName,
      model ? 'logistic_regression_v1' : 'heuristic_fallback',
      ranked.length,
      'batch-ml-candidates',
      'success',
    ],
  )
  // Replace the whole date/horizon/direction set in one batch (one transaction), so a rerun or a weekly rollback
  // does not leave tickers chosen only by an earlier model next to the new ranking.
  await execBatch([
    ...(serving ? [{ sql: `DELETE FROM serving_ml_candidates WHERE as_of_date = ? AND direction = ?`, args: [date, direction] }] : []),
    {
      sql: `DELETE FROM ml_predictions WHERE as_of_date = ? AND horizon_days = ? AND direction = ?`,
      args: [date, horizon, direction],
    },
    ...ranked.flatMap((item, index) => {
    const explanation = buildCandidateExplanation(item.profile, direction, item.score)
    const vector = featureVector(item.profile)
    const featureJson = JSON.stringify({ ...item.profile, vector, featureNames: ML_FEATURE_NAMES })
    const reasonJson = JSON.stringify(explanation.mesh)
    const explanationJson = JSON.stringify(explanation)
    const score = Number(item.score.toFixed(6))
    const rank = index + 1
    return [
      ...(serving ? [{
        sql: `
          INSERT OR REPLACE INTO serving_ml_candidates
            (as_of_date, direction, rank, ticker, name, sector_large, candidate_score,
             model_name, feature_json, reason_json, explanation_json, computed_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, unixepoch())
        `,
        args: [
          date,
          direction,
          rank,
          item.row.ticker,
          item.row.name,
          item.row.sector_large,
          score,
          model?.model_name ?? fallbackName,
          featureJson,
          reasonJson,
          explanationJson,
        ],
      }] : []),
      {
        sql: `
          INSERT OR REPLACE INTO ml_predictions
            (as_of_date, horizon_days, direction, ticker, run_id, rank, score,
             model_name, feature_json, reason_json, explanation_json, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, unixepoch())
        `,
        args: [
          date,
          horizon,
          direction,
          item.row.ticker,
          runId,
          rank,
          score,
          model?.model_name ?? fallbackName,
          featureJson,
          reasonJson,
          explanationJson,
        ],
      },
    ]
  }),
  ])
  return ranked.length
}

async function main() {
  const date = await latestDate()
  if (!date) {
    console.log('ml candidates: ml_feature_vectors is empty')
    return
  }
  const rows = await features(date)
  for (const [index, horizon] of HORIZONS.entries()) {
    const modelMap = await models(horizon)
    for (const direction of ['up', 'down'] as const) {
      if (!modelMap.has(direction)) console.warn(`ml candidates ${date}: no ${direction} model for horizon=${horizon}; using heuristic_fallback`)
    }
    const up = await buildDirection(date, 'up', rows, modelMap.get('up'), horizon, index === 0)
    const down = await buildDirection(date, 'down', rows, modelMap.get('down'), horizon, index === 0)
    console.log(`ml candidates ${date}: up=${up}, down=${down}, rows=${rows.length}, horizon=${horizon}${index === 0 ? ' (serving)' : ''}`)
    if (isProbabilityHorizon(horizon)) {
      const upModel = modelMap.get('up')
      const downModel = modelMap.get('down')
      await recordDailyProbabilitiesSafely({
        asOfDate: date,
        family: 'classic',
        horizon,
        upModelName: upModel?.model_name,
        downModelName: downModel?.model_name,
        scores: rows.map((row) => ({ ticker: row.ticker, up: modelProbability(row, upModel), down: modelProbability(row, downModel) })),
      })
    }
  }
}

main().then(() => {
  process.exit(0)
}).catch((error) => {
  console.error(error)
  process.exit(1)
})
