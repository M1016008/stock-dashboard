import { epochDateInTokyo } from '@/lib/date-time'
import type { EvaluationWindow } from '@/lib/ml/evaluation-labels'

export type JpMlReliabilityStatusSource = {
  latestFeatureDate: string | null
  latestEvaluationDate: string | null
  latestEvaluationWindow?: EvaluationWindow | null
  models: Array<{
    modelType: string
    trainedAt: number | string | null
  }>
  evaluations: Array<{
    sampleCount: number
  }>
  healthChecks: Array<{
    checkKey: string
    status: string
  }>
}

export type JpMlReliabilityStatus = {
  featureDate: string | null
  modelDate: string | null
  evaluationDate: string | null
  evaluationComputedDate: string | null
  validationStartDate: string | null
  validationEndDate: string | null
  validationMixed: boolean
  validationUnknownEnd: boolean
  validationRuns: number
  validationSamples: number
  healthIssueCount: number
}

export function summarizeJpMlReliabilityStatus(source: JpMlReliabilityStatusSource): JpMlReliabilityStatus {
  const trainedModels = source.models
    .map((model) => ({ ...model, trainedEpoch: Number(model.trainedAt) }))
    .filter((model) => Number.isFinite(model.trainedEpoch) && model.trainedEpoch > 0)
  const latestEpoch = trainedModels.length > 0 ? Math.max(...trainedModels.map((model) => model.trainedEpoch)) : null
  const latestTypes = new Set(
    trainedModels
      .filter((model) => model.trainedEpoch === latestEpoch)
      .map((model) => model.modelType)
      .filter(Boolean),
  )
  const relevantHealth = source.healthChecks.filter((check) => {
    if (!check.checkKey.startsWith('model_deterioration.')) return true
    return latestTypes.size === 0 || Array.from(latestTypes).some((modelType) => check.checkKey.includes(modelType))
  })
  const validationSamples = source.evaluations.reduce((sum, row) => {
    const value = Number(row.sampleCount)
    return Number.isFinite(value) && value > 0 ? sum + value : sum
  }, 0)

  return {
    featureDate: source.latestFeatureDate,
    // The training day in Japan (owner 12/30, Q-E): the weekly run trains at 00:30 on Sunday, which is Saturday in UTC.
    modelDate: latestEpoch == null ? null : epochDateInTokyo(latestEpoch),
    evaluationDate: source.latestEvaluationDate,
    evaluationComputedDate: source.latestEvaluationWindow?.computedDate ?? null,
    validationStartDate: source.latestEvaluationWindow?.validationStartDate ?? null,
    validationEndDate: source.latestEvaluationWindow?.validationEndDate ?? null,
    validationMixed: source.latestEvaluationWindow?.mixed ?? false,
    validationUnknownEnd: source.latestEvaluationWindow?.unknownEnd ?? false,
    validationRuns: source.evaluations.length,
    validationSamples,
    healthIssueCount: relevantHealth.filter((check) => check.status !== 'ok').length,
  }
}
