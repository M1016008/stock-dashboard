import { epochDateInTokyo } from '@/lib/date-time'

// Display helpers for ml_model_evaluations rows. They only change words and dates on screen.

export function evaluationDirectionLabel(direction: string | null | undefined): string {
  if (direction === 'up') return '上昇候補'
  if (direction === 'down') return '下落警戒'
  // Physics "wait" rows are neither up nor down (same words as lib/backtest/ml-physics.ts:531).
  if (direction === 'wait') return '見送り候補'
  return direction || '-'
}

export function evaluationModelKind(modelType: string | null | undefined): 'classic' | 'physics' | 'objective' | 'other' {
  const value = modelType ?? ''
  if (value.includes('_objective_')) return 'objective'
  if (value.includes('_physics_')) return 'physics'
  if (value.startsWith('logistic_regression_v1')) return 'classic'
  return 'other'
}

// Walk-forward rows store the day after the last validated day (`f.date < ?` in
// scripts/batch-ml-evaluate.ts and scripts/batch-ml-physics-evaluate.ts). Objective rows store
// the last day itself (`f.date <= ?` in scripts/batch-ml-objective-validation.ts).
export function lastValidatedDate(modelType: string | null | undefined, validationEndDate: string | null | undefined): string | null {
  if (!validationEndDate) return null
  if (!(modelType ?? '').endsWith('_walkforward')) return validationEndDate
  const ms = Date.parse(`${validationEndDate}T00:00:00Z`)
  return Number.isFinite(ms) ? new Date(ms - 86_400_000).toISOString().slice(0, 10) : validationEndDate
}

export type EvaluationWindowRow = {
  model_type: string | null
  validation_start_date: string | null
  validation_end_date: string | null
  created_at: number | string | null
}

export type EvaluationWindow = {
  validationStartDate: string | null
  validationEndDate: string | null
  computedDate: string | null
}

// The validated period and the day the scores were computed (Tokyo date of created_at), kept apart.
export function summarizeEvaluationWindow(rows: readonly EvaluationWindowRow[]): EvaluationWindow {
  let validationStartDate: string | null = null
  let validationEndDate: string | null = null
  let latestCreatedAt = 0
  for (const row of rows) {
    const start = row.validation_start_date
    const end = lastValidatedDate(row.model_type, row.validation_end_date)
    if (start && (!validationStartDate || start < validationStartDate)) validationStartDate = start
    if (end && (!validationEndDate || end > validationEndDate)) validationEndDate = end
    const createdAt = Number(row.created_at)
    if (Number.isFinite(createdAt) && createdAt > latestCreatedAt) latestCreatedAt = createdAt
  }
  return { validationStartDate, validationEndDate, computedDate: epochDateInTokyo(latestCreatedAt) }
}
