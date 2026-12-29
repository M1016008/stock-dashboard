import assert from 'node:assert/strict'
import { endOfTokyoDateEpoch } from '@/lib/date-time'
import { ensureReady, execRun } from '@/lib/db/client'
import { getMlModelStatus } from '@/lib/queries/ml-insights'
import { getJpMlPitAvailability } from '@/lib/server/ml-pit'

// found-issues 9: the computed day and the validated period come from the stored rows, and a
// past date never sees rows computed after it. Runs in the isolated runtime (empty temp DB).
async function main() {
  await ensureReady()
  const model = 'synthetic_physics_up_h20'
  const modelType = 'logistic_regression_physics_v4_walkforward'
  await execRun(
    `INSERT INTO ml_models (model_name, model_type, direction, horizon_days, feature_names_json, weights_json, metrics_json, trained_at)
     VALUES (?, ?, 'up', 20, '[]', '[]', '{}', ?)`,
    [model, modelType, endOfTokyoDateEpoch('2025-06-01') - 86_400],
  )
  const insert = (id: string, start: string, end: string, createdAt: number) => execRun(
    `INSERT INTO ml_model_evaluations
       (evaluation_id, model_name, model_type, direction, horizon_days, evaluation_date,
        validation_start_date, validation_end_date, sample_count, metrics_json, created_at)
     VALUES (?, ?, ?, 'up', 20, ?, ?, ?, 100, '{}', ?)`,
    [id, model, modelType, end, start, end, createdAt],
  )
  // 2025 fold computed on 2026-01-05 (Tokyo), 2026 fold computed at UTC 2026-12-26 15:30 = Tokyo 12-27.
  await insert('fold-2025', '2025-01-01', '2026-01-01', endOfTokyoDateEpoch('2026-01-05') - 3_600)
  await insert('fold-2026', '2026-01-01', '2027-01-01', Date.UTC(2026, 11, 26, 15, 30) / 1000)

  const status = await getMlModelStatus()
  assert.equal(status.latestEvaluationDate, '2027-01-01')
  assert.deepEqual(status.latestEvaluationWindow, {
    validationStartDate: '2026-01-01',
    validationEndDate: '2026-12-31',
    computedDate: '2026-12-27',
  })

  // 2026-06-30: the 2026 fold was computed later and its date is later, so only the 2025 fold counts.
  const past = await getJpMlPitAvailability('2026-06-30')
  assert.equal(past.evaluationDate, '2026-01-01')
  assert.equal(past.evaluationComputedDate, '2026-01-05')
  assert.equal(past.validationStartDate, '2025-01-01')
  assert.equal(past.validationEndDate, '2025-12-31')

  // 2026-01-04: the 2025 fold has its date but was computed on 01-05, so nothing is shown.
  const beforeComputed = await getJpMlPitAvailability('2026-01-04')
  assert.equal(beforeComputed.evaluationDate, null)
  assert.equal(beforeComputed.evaluationComputedDate, null)
  assert.equal(beforeComputed.validationEndDate, null)

  console.log('ML evaluation window tests passed')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
