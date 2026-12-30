import assert from 'node:assert/strict'
import fs from 'node:fs'
import { assessMlReliability } from '@/lib/ml/reliability'
import { summarizeJpMlReliabilityStatus } from '@/lib/ml/reliability-status'
import {
  evaluationDirectionLabel,
  evaluationModelKind,
  lastValidatedDate,
  summarizeEvaluationWindow,
  evaluationWindowWords,
  modelDirectionWord,
} from '@/lib/ml/evaluation-labels'

const healthy = assessMlReliability({
  asOfDate: '2026-08-14',
  featureDate: '2026-08-14',
  modelDate: '2026-08-10',
  evaluationDate: '2026-08-13',
  similarityScores: [0.94, 0.88, 0.84, 0.81, 0.8],
  completedPredictions: 12,
  hitPredictions: 8,
  validationRuns: 21,
  validationSamples: 20_000,
  healthIssueCount: 0,
})
assert.equal(healthy.tone, 'good')
assert.equal(healthy.outOfDistribution, false)
assert.equal(healthy.historicalAccuracy, 8 / 12)

const lowSimilarity = assessMlReliability({
  asOfDate: '2026-08-14',
  featureDate: '2026-08-14',
  modelDate: '2026-08-10',
  evaluationDate: '2026-08-13',
  similarityScores: [0.61, 0.58],
  completedPredictions: 0,
  hitPredictions: 0,
  validationRuns: 2,
  validationSamples: 100,
  healthIssueCount: 0,
})
assert.equal(lowSimilarity.tone, 'limited')
assert.equal(lowSimilarity.outOfDistribution, true)
assert.match(lowSimilarity.warnings.join(' '), /最高類似度/)

const warned = assessMlReliability({
  asOfDate: '2026-08-14',
  featureDate: '2026-08-14',
  modelDate: '2026-08-10',
  evaluationDate: '2027-01-01',
  similarityScores: [0.91, 0.86, 0.82],
  completedPredictions: 3,
  hitPredictions: 2,
  validationRuns: 4,
  validationSamples: 1_000,
  healthIssueCount: 2,
})
assert.equal(warned.tone, 'caution')
assert.match(warned.warnings.join(' '), /劣化・鮮度警告/)
assert.match(warned.warnings.join(' '), /検証期間の表示日/)

const futureModel = assessMlReliability({
  asOfDate: '2026-01-15',
  featureDate: '2026-01-15',
  modelDate: '2026-08-13',
  evaluationDate: '2026-01-14',
  similarityScores: [0.91, 0.86, 0.82],
  completedPredictions: 8,
  hitPredictions: 5,
  validationRuns: 4,
  validationSamples: 1_000,
  healthIssueCount: 0,
})
assert.equal(futureModel.tone, 'caution')
assert.match(futureModel.warnings.join(' '), /モデル学習日2026-08-13が特徴量基準日より後/)

const missing = assessMlReliability({
  asOfDate: null,
  featureDate: null,
  modelDate: null,
  evaluationDate: null,
  similarityScores: [],
  completedPredictions: 0,
  hitPredictions: 0,
  validationRuns: null,
  validationSamples: null,
  healthIssueCount: 0,
})
assert.equal(missing.tone, 'limited')
assert.equal(missing.outOfDistribution, true)

const compactStatus = summarizeJpMlReliabilityStatus({
  latestFeatureDate: '2026-08-14',
  latestEvaluationDate: '2026-08-13',
  models: [
    { modelType: 'legacy_v1', trainedAt: 1_700_000_000 },
    { modelType: 'current_v4', trainedAt: 1_765_843_200 },
  ],
  evaluations: [{ sampleCount: 100 }, { sampleCount: 250 }],
  healthChecks: [
    { checkKey: 'model_deterioration.legacy_v1.up.h5', status: 'fail' },
    { checkKey: 'model_deterioration.current_v4.up.h5', status: 'warn' },
    { checkKey: 'ml_feature_vectors_v2', status: 'ok' },
  ],
})
assert.equal(compactStatus.featureDate, '2026-08-14')
assert.equal(compactStatus.validationRuns, 2)
assert.equal(compactStatus.validationSamples, 350)
assert.equal(compactStatus.healthIssueCount, 1)

// found-issues 10: physics 'wait' rows are neither up nor down; the model kind is shown.
assert.equal(evaluationDirectionLabel('up'), '上昇候補')
assert.equal(evaluationDirectionLabel('down'), '下落警戒')
assert.equal(evaluationDirectionLabel('wait'), '見送り候補')
assert.equal(evaluationModelKind('logistic_regression_v1_walkforward'), 'classic')
assert.equal(evaluationModelKind('logistic_regression_physics_v4_walkforward'), 'physics')
assert.equal(evaluationModelKind('logistic_regression_physics_v4_objective_enhanced_holdout'), 'objective')

// found-issues 9: walk-forward ends are exclusive, objective ends are inclusive.
assert.equal(lastValidatedDate('logistic_regression_physics_v4_walkforward', '2027-01-01'), '2026-12-31')
assert.equal(lastValidatedDate('logistic_regression_physics_v4_objective_enhanced_holdout', '2023-12-31'), '2023-12-31')
// Computed day is the Tokyo date: UTC 2026-12-26 15:30 is 2026-12-27 00:30 in Tokyo.
const boundaryEpoch = Date.UTC(2026, 11, 26, 15, 30) / 1000
const window = summarizeEvaluationWindow([
  { model_type: 'logistic_regression_physics_v4_walkforward', validation_start_date: '2026-01-01', validation_end_date: '2027-01-01', created_at: boundaryEpoch },
  { model_type: 'logistic_regression_v1_walkforward', validation_start_date: '2026-01-01', validation_end_date: '2027-01-01', created_at: boundaryEpoch - 3600 },
])
assert.deepEqual(window, { validationStartDate: '2026-01-01', validationEndDate: '2026-12-31', computedDate: '2026-12-27', mixed: true, unknownEnd: false }) // computed on 12-26 and 12-27 (Tokyo)

const base = {
  asOfDate: '2026-12-29',
  featureDate: '2026-12-29',
  modelDate: '2026-12-26',
  evaluationDate: '2027-01-01',
  similarityScores: [0.94, 0.88, 0.84, 0.81, 0.8],
  completedPredictions: 12,
  hitPredictions: 8,
  validationRuns: 21,
  validationSamples: 20_000,
  healthIssueCount: 0,
}
// Scores computed before the feature date cannot hold later data: no boundary warning.
const computedBefore = assessMlReliability({
  ...base,
  evaluationComputedDate: window.computedDate,
  validationStartDate: window.validationStartDate,
  validationEndDate: window.validationEndDate,
})
assert.equal(computedBefore.tone, 'good')
assert.doesNotMatch(computedBefore.warnings.join(' '), /検証境界/)
assert.match(computedBefore.notes.join(' '), /2026-12-27に計算（検証の区切り2026-01-01〜2026-12-31）/)
// Computed after a past feature date while the period runs past it: warn.
const computedAfter = assessMlReliability({
  ...base,
  asOfDate: '2026-06-01',
  featureDate: '2026-06-01',
  modelDate: '2026-05-30',
  evaluationComputedDate: '2026-12-27',
  validationStartDate: '2026-01-01',
  validationEndDate: '2026-12-31',
})
assert.equal(computedAfter.tone, 'caution')
assert.match(computedAfter.warnings.join(' '), /検証の区切り2026-01-01〜2026-12-31が特徴量基準日2026-06-01より後を含み、2026-12-27に計算/)

const windowStatus = summarizeJpMlReliabilityStatus({
  latestFeatureDate: '2026-12-29',
  latestEvaluationDate: '2027-01-01',
  latestEvaluationWindow: window,
  models: [],
  evaluations: [],
  healthChecks: [],
})
assert.equal(windowStatus.evaluationComputedDate, '2026-12-27')
assert.equal(windowStatus.validationEndDate, '2026-12-31')
// The flags reach the status the stock screen reads (Codex 12/30, round 2).
assert.equal(windowStatus.validationMixed, true)
assert.equal(windowStatus.validationUnknownEnd, false)

// The training day is the day in Japan (owner 12/30, Q-E): 15:30 UTC on 12/26 is 00:30 on 12/27 in Tokyo.
const trainedStatus = (trainedAt: number) => summarizeJpMlReliabilityStatus({
  latestFeatureDate: '2026-12-29', latestEvaluationDate: null, models: [{ modelType: 'current_v4', trainedAt }], evaluations: [], healthChecks: [],
}).modelDate
assert.equal(trainedStatus(Date.UTC(2026, 11, 26, 15, 30) / 1000), '2026-12-27')
assert.equal(trainedStatus(Date.UTC(2026, 11, 26, 14, 59) / 1000), '2026-12-26')

// Edges of the boundary warning.
const boundary = (extra: Partial<Parameters<typeof assessMlReliability>[0]>) => assessMlReliability({
  ...base, asOfDate: '2026-06-01', featureDate: '2026-06-01', modelDate: '2026-05-30', ...extra,
}).warnings.join(' ')
// Computed on the feature date itself: nothing after it existed yet.
assert.doesNotMatch(boundary({ evaluationComputedDate: '2026-06-01', validationStartDate: '2026-01-01', validationEndDate: '2026-12-31' }), /検証/)
// No computed day: warn, and say it is unknown.
assert.match(boundary({ evaluationComputedDate: null, validationStartDate: '2026-01-01', validationEndDate: '2026-12-31' }), /計算日不明に計算した値/)
// A computed day without a validated end: fall back to the stored evaluation date (2027-01-01, after the feature date).
assert.match(boundary({ evaluationComputedDate: '2026-12-27', validationStartDate: null, validationEndDate: null }), /検証期間の表示日2027-01-01が特徴量基準日より先/)
assert.equal(evaluationDirectionLabel(null), '-')
assert.equal(evaluationModelKind(null), 'other')
assert.equal(evaluationModelKind('ma_stage_up_h5_v1'), 'other')

// Rows of different periods or computed days are shown as a range and the latest day; a row without an end says so (Codex 12/30).
{
  const walk = 'logistic_regression_physics_v4_walkforward'
  const same = summarizeEvaluationWindow([
    { model_type: walk, validation_start_date: '2026-01-01', validation_end_date: '2027-01-01', created_at: Date.UTC(2026, 11, 26, 15, 30) / 1000 },
    { model_type: walk, validation_start_date: '2026-01-01', validation_end_date: '2027-01-01', created_at: Date.UTC(2026, 11, 26, 16, 0) / 1000 },
  ])
  assert.deepEqual(evaluationWindowWords(same), { computed: '2026-12-27', period: '検証の区切り2026-01-01〜2026-12-31' })
  const mixed = summarizeEvaluationWindow([
    { model_type: walk, validation_start_date: '2025-01-01', validation_end_date: '2026-01-01', created_at: Date.UTC(2026, 0, 4, 15, 0) / 1000 },
    { model_type: walk, validation_start_date: '2026-01-01', validation_end_date: null, created_at: Date.UTC(2026, 11, 26, 15, 30) / 1000 },
  ])
  assert.deepEqual(evaluationWindowWords(mixed), { computed: '2026-12-27（最新）', period: '検証の区切りの範囲2025-01-01〜2025-12-31（終わりが不明の行あり）' })
  assert.match(assessMlReliability({ ...base, evaluationComputedDate: '2026-12-27', validationStartDate: '2025-01-01', validationEndDate: '2025-12-31', validationMixed: true }).notes.join(' '),
    /2026-12-27（最新）に計算（検証の区切りの範囲2025-01-01〜2025-12-31）/)
}

// /backtest's model list called every non-up model 「下落モデル」, wait models too (found-issues 22, before #216: app/backtest/page.tsx:1256).
assert.equal(modelDirectionWord('up'), '上昇')
assert.equal(modelDirectionWord('down'), '下落')
assert.equal(modelDirectionWord('wait'), '見送り候補')
assert.equal(modelDirectionWord('sideways'), 'sideways')
// The list must use the word above, not a fixed or two-way word (Codex 12/30 W216-c22, low).
const backtestPage = fs.readFileSync('app/backtest/page.tsx', 'utf8')
assert.doesNotMatch(backtestPage, /direction === 'up' \? '上昇' : '下落'\}モデル/)
assert.match(backtestPage, /\{modelDirectionWord\(model\.direction\)\}モデル/)

console.log('ML reliability tests passed')
