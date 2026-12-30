import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { endOfTokyoDateEpoch } from '@/lib/date-time'
import { ensureReady, execRun } from '@/lib/db/client'
import { getMlModelStatus, getMlPerformance } from '@/lib/queries/ml-insights'
import { getJpMlPitAvailability } from '@/lib/server/ml-pit'
import { assertIsolatedRuntimeEnvironment } from '@/lib/runtime/isolation'

// found-issues 9: the computed day and the validated period come from the stored rows, and a
// past date never sees rows computed after it. Runs in the isolated runtime (empty temp DB).
// It writes to and empties ml_models and ml_model_evaluations: only in the isolated test runtime's own database (a hand run
// with STOCKBOARD_DB_PATH, or without STOCKBOARD_RUNTIME_SCOPE, must not reach another one; test-guard sweep 12/30).
function assertOwnTestDatabase(): void {
  const isolationRoot = process.env.STOCKBOARD_ISOLATION_ROOT?.trim() ?? ''
  const database = process.env.STOCKBOARD_DB_PATH?.trim() ?? ''
  if (assertIsolatedRuntimeEnvironment() !== 'test' || !path.basename(isolationRoot).startsWith('stockboard-test-') || !database
    || !path.resolve(database).startsWith(path.resolve(isolationRoot) + path.sep)) {
    throw new Error('Run with npm run test:ml-evaluation-window (the isolated test runtime)')
  }
  fs.mkdirSync(path.dirname(database), { recursive: true })
  const outside = !fs.realpathSync(path.dirname(database)).startsWith(fs.realpathSync(isolationRoot) + path.sep)
  // A symbolic link, or a hard link (more than one name for the file, Codex 12/30), could share a file outside the root.
  const linked = ['', '-wal', '-shm'].some((suffix) => {
    const stat = fs.lstatSync(`${database}${suffix}`, { throwIfNoEntry: false })
    return Boolean(stat && (stat.isSymbolicLink() || stat.nlink > 1))
  })
  if (outside || linked) throw new Error(`test:ml-evaluation-window refuses ${database}: outside the isolated test root or a link`)
}

async function main() {
  assertOwnTestDatabase()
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
    mixed: false,
    unknownEnd: false,
  })

  // 2026-06-30: the 2026 fold was computed later and its date is later, so only the 2025 fold counts.
  const past = await getJpMlPitAvailability('2026-06-30')
  assert.equal(past.evaluationDate, '2026-01-01')
  assert.equal(past.evaluationComputedDate, '2026-01-05')
  assert.equal(past.validationStartDate, '2025-01-01')
  assert.equal(past.validationEndDate, '2025-12-31')
  assert.equal(past.validationMixed, false)
  assert.equal(past.validationUnknownEnd, false)

  // 2026-01-04: the 2025 fold has its date but was computed on 01-05, so nothing is shown.
  const beforeComputed = await getJpMlPitAvailability('2026-01-04')
  assert.equal(beforeComputed.evaluationDate, null)
  assert.equal(beforeComputed.evaluationComputedDate, null)
  assert.equal(beforeComputed.validationEndDate, null)

  // /backtest: a Physics wait row keeps direction 'up' for the other readers and carries 'wait' for the label.
  await execRun(
    `INSERT INTO ml_model_evaluations
       (evaluation_id, model_name, model_type, direction, horizon_days, evaluation_date,
        validation_start_date, validation_end_date, sample_count, metrics_json, created_at)
     VALUES ('fold-2026-wait', ?, ?, 'wait', 20, '2027-01-01', '2026-01-01', '2027-01-01', 100, '{}', ?)`,
    [model, modelType, Date.UTC(2026, 11, 26, 15, 30) / 1000],
  )
  const performance = await getMlPerformance({ date: '2027-01-01' })
  const wait = performance.rows.find((row) => row.payload?.evaluationDirection === 'wait')
  assert.equal(wait?.direction, 'up')
  assert.equal(wait?.payload?.modelType, modelType)

  // The stored names differ between the two tables (walkforward_… in ml_model_evaluations, ma_physics_… in ml_models:
  // scripts/batch-ml-physics-evaluate.ts and batch-ml-physics-train.ts), so the past-date filter, which needs the same
  // name in both (lib/server/ml-pit.ts, older than this change), finds no row for such names (found-issues 17).
  await execRun(`DELETE FROM ml_model_evaluations`)
  await execRun(`DELETE FROM ml_models`)
  await execRun(
    `INSERT INTO ml_models (model_name, model_type, direction, horizon_days, feature_names_json, weights_json, metrics_json, trained_at)
     VALUES ('ma_physics_v4_up_h20_v1', ?, 'up', 20, '[]', '[]', '{}', ?)`,
    [modelType, endOfTokyoDateEpoch('2025-06-01') - 86_400],
  )
  await execRun(
    `INSERT INTO ml_model_evaluations
       (evaluation_id, model_name, model_type, direction, horizon_days, evaluation_date,
        validation_start_date, validation_end_date, sample_count, metrics_json, created_at)
     VALUES ('real-names', 'walkforward_physics_v4_up_h20_2025', ?, 'up', 20, '2026-01-01', '2025-01-01', '2026-01-01', 100, '{}', ?)`,
    [modelType, endOfTokyoDateEpoch('2026-01-05') - 3_600],
  )
  const realNames = await getJpMlPitAvailability('2026-06-30')
  assert.equal(realNames.evaluationDate, null)
  assert.equal(realNames.evaluationComputedDate, null)

  console.log('ML evaluation window tests passed')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
