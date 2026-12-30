import { epochDateInTokyo } from '@/lib/date-time'

// Display helpers for ml_model_evaluations rows. They only change words and dates on screen.

export function evaluationDirectionLabel(direction: string | null | undefined): string {
  if (direction === 'up') return '上昇候補'
  if (direction === 'down') return '下落警戒'
  // Physics "wait" rows are neither up nor down (same words as lib/backtest/ml-physics.ts:531).
  if (direction === 'wait') return '見送り候補'
  return direction || '-'
}

// The word before 「モデル」 in the model list of /backtest. A wait model is not a down model (found-issues 22, owner 12/30 ②-13).
export function modelDirectionWord(direction: string | null | undefined): string {
  if (direction === 'up') return '上昇'
  if (direction === 'down') return '下落'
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
  /** The rows differ in period or computed day: the dates are a range and the latest day (Codex 12/30). */
  mixed?: boolean
  /** Some row has no end date. */
  unknownEnd?: boolean
}

// The validated period and the day the scores were computed (Tokyo date of created_at), kept apart.
export function summarizeEvaluationWindow(rows: readonly EvaluationWindowRow[]): EvaluationWindow {
  let validationStartDate: string | null = null
  let validationEndDate: string | null = null
  let latestCreatedAt = 0
  const kinds = new Set<string>()
  let unknownEnd = false
  for (const row of rows) {
    const start = row.validation_start_date
    const end = lastValidatedDate(row.model_type, row.validation_end_date)
    if (!end) unknownEnd = true
    kinds.add(`${start ?? ''}|${end ?? ''}|${epochDateInTokyo(Number(row.created_at)) ?? ''}`)
    if (start && (!validationStartDate || start < validationStartDate)) validationStartDate = start
    if (end && (!validationEndDate || end > validationEndDate)) validationEndDate = end
    const createdAt = Number(row.created_at)
    if (Number.isFinite(createdAt) && createdAt > latestCreatedAt) latestCreatedAt = createdAt
  }
  return { validationStartDate, validationEndDate, computedDate: epochDateInTokyo(latestCreatedAt), mixed: kinds.size > 1, unknownEnd }
}

/**
 * The words for a window. Walk-forward periods are the fold's bounds (a calendar year), not the last day that had labels,
 * so they are called 検証の区切り (Codex 12/30).
 */
export function evaluationWindowWords(window: EvaluationWindow | null | undefined): { computed: string; period: string } {
  const computed = `${window?.computedDate ?? '計算日不明'}${window?.mixed ? '（最新）' : ''}`
  const range = `${window?.validationStartDate ?? '-'}〜${window?.validationEndDate ?? '-'}`
  const period = `検証の区切り${window?.mixed ? 'の範囲' : ''}${range}${window?.unknownEnd ? '（終わりが不明の行あり）' : ''}`
  return { computed, period }
}
