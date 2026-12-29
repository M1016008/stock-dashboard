// scripts/batch-ml-physics-evaluate.ts
//
// 現行 ma_physics 特徴量セットの短期モデルをウォークフォワード検証する。

import { execAll, execBatch, execGet } from '@/lib/db/client'
import { latestLabelDateQuery, loadWalkforwardRows, purgedTrainEnd, trainSpan, walkforwardGuardSetting, type WalkforwardLabeledRow } from '@/lib/ml/physics-walkforward-rows'
import { dot, sigmoid } from '@/lib/backtest/ml'
import {
  ML_PHYSICS_FEATURE_NAMES,
  ML_PHYSICS_DEFAULT_HORIZON_LIST,
  ML_PHYSICS_FEATURE_SET,
  ML_PHYSICS_MODEL_TYPE,
  ML_PHYSICS_VERSION,
  type PhysicsDirection,
} from '@/lib/backtest/ml-physics'

type ScoredRow = {
  score: number
  hit: number
  returnPct: number
  maxReturnPct: number | null
  minReturnPct: number | null
}

const HORIZONS = (process.env.ML_PHYSICS_HORIZONS ?? ML_PHYSICS_DEFAULT_HORIZON_LIST)
  .split(',')
  .map((value) => Number(value.trim()))
  .filter((value) => Number.isFinite(value) && value > 0)
const START_DATE = process.env.ML_PHYSICS_EVAL_TRAIN_START_DATE?.trim() || '1900-01-01'
const START_YEAR = Number(process.env.ML_PHYSICS_EVAL_START_YEAR ?? 1900)
const END_YEAR_ENV = process.env.ML_PHYSICS_EVAL_END_YEAR ? Number(process.env.ML_PHYSICS_EVAL_END_YEAR) : null
const TRAIN_LIMIT = Number(process.env.ML_PHYSICS_EVAL_TRAIN_LIMIT ?? 60000)
const VALIDATION_LIMIT = Number(process.env.ML_PHYSICS_EVAL_VALIDATION_LIMIT ?? 25000)
const EPOCHS = Number(process.env.ML_PHYSICS_EVAL_EPOCHS ?? 40)
const LR = Number(process.env.ML_PHYSICS_EVAL_LR ?? 0.05)
// A fold that trains on fewer rows or dates than this is not evaluated (thin fold; proposal A, owner 2026-12-28).
const MIN_TRAIN = { rows: walkforwardGuardSetting('ML_PHYSICS_EVAL_MIN_TRAIN_ROWS', 5000), days: walkforwardGuardSetting('ML_PHYSICS_EVAL_MIN_TRAIN_DAYS', 60) }
// Only an old year can be thin: a thin fold among the newest years of the labels is taken for broken data.
const THIN_PROTECTED_YEARS = walkforwardGuardSetting('ML_PHYSICS_EVAL_THIN_PROTECTED_YEARS', 10)
const DIRECTIONS: PhysicsDirection[] = ['up', 'down', 'wait']
const thinFolds: string[] = []
const thinRemovals: Array<{ sql: string; args: Array<string | number | null> }> = []

function parseVector(value: string): number[] {
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed.map((item) => Number(item) || 0) : []
  } catch {
    return []
  }
}

function median(values: number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
}

function round(value: number | null | undefined, digits = 6): number | null {
  if (value == null || !Number.isFinite(value)) return null
  const scale = 10 ** digits
  return Math.round(value * scale) / scale
}

function train(rows: Array<{ vector: number[]; label: number }>) {
  const weights = Array.from({ length: ML_PHYSICS_FEATURE_NAMES.length }, () => 0)
  let intercept = 0
  for (let epoch = 0; epoch < EPOCHS; epoch += 1) {
    for (const row of rows) {
      const pred = sigmoid(intercept + dot(weights, row.vector))
      const error = pred - row.label
      intercept -= LR * error
      for (let i = 0; i < weights.length; i += 1) weights[i] -= LR * error * (row.vector[i] ?? 0)
    }
  }
  return { weights, intercept }
}

// The indexes the queries name in INDEXED BY come from lib/db/migrate.ts, which scheduled runs skip (SKIP_SCHEMA_ENSURE=1).
// A missing one would stop the script (no such index); read without the hint instead: slower, same rows and value.
const HINTED_INDEXES = ['ml_feature_vectors_v2_feature_ticker_date_idx', 'ml_short_labels_horizon_idx'] as const
const HINTED_TABLES: Record<(typeof HINTED_INDEXES)[number], string> = {
  ml_feature_vectors_v2_feature_ticker_date_idx: 'ml_feature_vectors_v2',
  ml_short_labels_horizon_idx: 'ml_short_labels',
}
let presentIndexes = new Set<string>(HINTED_INDEXES)

async function checkHintedIndexes(): Promise<void> {
  // SQLite names are case-insensitive, and the hint works only on its own table (Codex 12/30, round 2).
  const rows = await execAll<{ name: string; tbl_name: string }>(
    `SELECT name, tbl_name FROM sqlite_master WHERE type = 'index' AND lower(name) IN (${HINTED_INDEXES.map(() => '?').join(', ')})`,
    [...HINTED_INDEXES],
  )
  presentIndexes = new Set(HINTED_INDEXES.filter((index) => rows.some((row) =>
    row.name.toLowerCase() === index && row.tbl_name.toLowerCase() === HINTED_TABLES[index])))
  for (const index of HINTED_INDEXES) {
    // Not silently slower (owner 12/30): the same line on stdout and stderr (the job's .log and .err), and again at the end.
    if (!presentIndexes.has(index)) warnBoth(`index ${index} is missing: reading without it (same rows, much slower; see PR #207)`)
  }
}

function warnBoth(text: string): void {
  const line = `[physics-evaluate] WARNING ${text}`
  console.log(line)
  console.error(line)
}

function missingIndexes(): string[] {
  return HINTED_INDEXES.filter((index) => !presentIndexes.has(index))
}

async function maxLabelYear(horizon: number): Promise<number | null> {
  // This script does not create ml_short_labels_horizon_date_ticker_idx, so it reads the index from lib/db/migrate.ts.
  const query = latestLabelDateQuery(horizon, presentIndexes.has('ml_short_labels_horizon_idx') ? 'ml_short_labels_horizon_idx' : null)
  const date = (await execGet<{ date: string | null }>(query.sql, query.args))?.date
  return date ? Number(date.slice(0, 4)) : null
}

async function loadRows(horizon: number, from: string, to: string, limit: number): Promise<WalkforwardLabeledRow[]> {
  return loadWalkforwardRows(execAll, {
    featureSet: ML_PHYSICS_FEATURE_SET, horizon, from, to, limit,
    withoutIndexHint: !presentIndexes.has('ml_feature_vectors_v2_feature_ticker_date_idx'),
  })
}

function precisionAt(rows: ScoredRow[], n: number): number | null {
  const top = rows.slice(0, n)
  if (top.length === 0) return null
  return top.filter((row) => row.hit).length / top.length
}

function summarize(rows: ScoredRow[]) {
  const returns = rows.map((row) => row.returnPct).filter(Number.isFinite)
  const hitRate = rows.length ? rows.filter((row) => row.hit).length / rows.length : null
  const avg = returns.reduce((sum, value) => sum + value, 0) / Math.max(1, returns.length)
  const drawdowns = rows.map((row) => row.minReturnPct).filter((value): value is number => value != null && Number.isFinite(value))
  return {
    sampleCount: rows.length,
    precisionAt20: precisionAt(rows, 20),
    precisionAt50: precisionAt(rows, 50),
    precisionAt80: precisionAt(rows, 80),
    hitRate,
    medianReturnPct: median(returns),
    avgReturnPct: returns.length ? avg : null,
    maxDrawdownPct: drawdowns.length ? Math.min(...drawdowns) : null,
  }
}

function labelFor(row: { up: number; down: number; wait: number }, direction: PhysicsDirection): number {
  if (direction === 'up') return row.up
  if (direction === 'down') return row.down
  return row.wait
}

function modelNameFor(direction: PhysicsDirection, horizon: number, year: number): string {
  return `walkforward_physics_v${ML_PHYSICS_VERSION}_${direction}_h${horizon}_${year}`
}

async function evaluateFold(horizon: number, year: number, newestYear: number): Promise<Array<{ sql: string; args: Array<string | number | null> }>> {
  const validationStart = `${year}-01-01`
  const validationEnd = `${year + 1}-01-01`
  // Training stops `horizon` label dates before the validation year: the rows after that have their answers in it.
  const trainEnd = await purgedTrainEnd(execAll, { labels: 'ml_short_labels', horizon, cut: validationStart })
  const [trainRows, validationRows] = await Promise.all([
    trainEnd ? loadRows(horizon, START_DATE, trainEnd, TRAIN_LIMIT) : Promise.resolve([]),
    loadRows(horizon, validationStart, validationEnd, VALIDATION_LIMIT),
  ])
  const parsedTrain = trainRows
    .map((row) => ({ date: row.date, vector: parseVector(row.vector_json), up: row.up_label ? 1 : 0, down: row.down_label ? 1 : 0, wait: row.wait_label ? 1 : 0 }))
    .filter((row) => row.vector.length === ML_PHYSICS_FEATURE_NAMES.length)
  const parsedValidation = validationRows
    .map((row) => ({
      vector: parseVector(row.vector_json),
      up: row.up_label ? 1 : 0,
      down: row.down_label ? 1 : 0,
      wait: row.wait_label ? 1 : 0,
      returnPct: Number(row.return_pct ?? 0),
      maxReturnPct: row.max_return_pct,
      minReturnPct: row.min_return_pct,
    }))
    .filter((row) => row.vector.length === ML_PHYSICS_FEATURE_NAMES.length)
  if (parsedValidation.length === 0) return []
  const span = trainSpan(parsedTrain, MIN_TRAIN)
  if (!trainEnd || span.thin) {
    const thin = `train rows=${span.rows}, days=${span.days} (floor ${MIN_TRAIN.rows} rows, ${MIN_TRAIN.days} days)`
    if (year > newestYear - THIN_PROTECTED_YEARS) {
      throw new Error(`ml physics evaluate: fold horizon=${horizon}, year=${year} is thin, ${thin}, within the newest `
        + `${THIN_PROTECTED_YEARS} years (newest ${newestYear}): stopped without removing any row; check the data`)
    }
    // Not evaluated, and the rows an earlier run wrote for this fold (trained before the purge) are removed at the end of
    // the run, so that no year keeps a value of the old training rows. Every one is named in the log and in the last line.
    thinFolds.push(`h${horizon}/${year} (${span.rows} rows, ${span.days} days)`)
    console.log(`ml physics evaluate: thin fold horizon=${horizon}, year=${year}: ${thin}, not evaluated; its earlier rows are removed at the end`)
    thinRemovals.push(...DIRECTIONS.map((direction) => ({
      sql: `DELETE FROM ml_model_evaluations WHERE evaluation_id = ?`,
      args: [`${modelNameFor(direction, horizon, year)}:${validationStart}:${validationEnd}`],
    })))
    return []
  }

  const statements: Array<{ sql: string; args: Array<string | number | null> }> = []
  for (const direction of DIRECTIONS) {
    const model = train(parsedTrain.map((row) => ({ vector: row.vector, label: labelFor(row, direction) })))
    const scored = parsedValidation
      .map((row) => ({
        score: sigmoid(model.intercept + dot(model.weights, row.vector)),
        hit: labelFor(row, direction),
        returnPct: row.returnPct,
        maxReturnPct: row.maxReturnPct,
        minReturnPct: row.minReturnPct,
      }))
      .sort((a, b) => b.score - a.score)
    const summary = summarize(scored)
    const modelName = modelNameFor(direction, horizon, year)
    statements.push({
      sql: `
        INSERT OR REPLACE INTO ml_model_evaluations
          (evaluation_id, model_name, model_type, direction, horizon_days, evaluation_date,
           train_start_date, train_end_date, validation_start_date, validation_end_date,
           sample_count, precision_at_20, precision_at_50, precision_at_80, hit_rate,
           median_return_pct, avg_return_pct, max_drawdown_pct, metrics_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, unixepoch())
      `,
      args: [
        `${modelName}:${validationStart}:${validationEnd}`,
        modelName,
        `${ML_PHYSICS_MODEL_TYPE}_walkforward`,
        direction,
        horizon,
        validationEnd.slice(0, 10),
        START_DATE,
        trainEnd,
        validationStart,
        validationEnd,
        summary.sampleCount,
        round(summary.precisionAt20),
        round(summary.precisionAt50),
        round(summary.precisionAt80),
        round(summary.hitRate),
        round(summary.medianReturnPct, 4),
        round(summary.avgReturnPct, 4),
        round(summary.maxDrawdownPct, 4),
        JSON.stringify({
          mode: 'walk_forward',
          universeScope: 'current_active',
          featureSet: ML_PHYSICS_FEATURE_SET,
          horizon,
          direction,
          year,
          trainSamples: parsedTrain.length,
          trainDays: span.days,
          trainEndRule: 'purge_label_dates',
          validationSamples: parsedValidation.length,
          epochs: EPOCHS,
          lr: LR,
          ...summary,
        }),
      ],
    })
  }
  return statements
}

async function main() {
  const started = Date.now()
  await checkHintedIndexes()
  const statements: Array<{ sql: string; args: Array<string | number | null> }> = []
  for (const horizon of HORIZONS) {
    const newestYear = await maxLabelYear(horizon)
    if (!newestYear) continue
    const endYear = Math.max(START_YEAR, END_YEAR_ENV ?? newestYear)
    for (let year = START_YEAR; year <= endYear; year += 1) {
      statements.push(...await evaluateFold(horizon, year, newestYear))
      if (statements.length >= 45) await execBatch(statements.splice(0, statements.length))
      console.log(`ml physics evaluate: horizon=${horizon}, year=${year}`)
    }
  }
  if (statements.length > 0) await execBatch(statements)
  // Every fold is done: only now, in one batch, remove the earlier rows of the thin folds (a run that stops removes none).
  if (thinRemovals.length > 0) await execBatch(thinRemovals)
  console.log(`ml physics evaluate: ${thinFolds.length} thin folds not evaluated, their earlier rows removed${thinFolds.length ? `: ${thinFolds.join(', ')}` : ''}`)
  if (missingIndexes().length > 0) {
    warnBoth(`finished in ${((Date.now() - started) / 60000).toFixed(1)} minutes without ${missingIndexes().join(', ')}`)
  }
  console.log('ml physics evaluate complete')
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error)
    process.exit(1)
  })
