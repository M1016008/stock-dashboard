// scripts/test-physics-evaluate-resume.ts
//
// report-15 部品 5（physics-evaluate の年ごとの済み）と found-issues 15。npm run -s test:physics-evaluate-resume（隔離した試験の実行）。
// scripts/batch-ml-physics-evaluate.ts を本当に動かす。小さな DB は scripts/lib/physics-walkforward-fixture.ts（表の形は
// lib/db/migrate.ts の写し、値は作ったもの）。帳面の表は lib/us-weekly-ledger.ts の LEDGER_TABLE_SQL で作る（StepLedger.open と同じ文。open は
// .building の名前の file か、隔離が決めた米国株の file だけを受けるので、ここの file には使えない）。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { createClient } from '@libsql/client'

import { LEDGER_TABLE, LEDGER_TABLE_SQL } from '@/lib/us-weekly-ledger'
import { assertIsolatedTestDatabase } from './lib/isolated-test-guard'
import { buildPhysicsFixture, FIXTURE_FEATURE_SET, weekdays } from './lib/physics-walkforward-fixture'

const { db } = assertIsolatedTestDatabase(process.env.STOCKBOARD_DB_PATH, 'test:physics-evaluate-resume')
const root = process.cwd()
const DAYS = weekdays('2022-12-15', '2025-01-15')
// 2021 and 2022 have no training rows (the data starts 2022-12-15): years with nothing to write.
const SETTINGS = { SKIP_SCHEMA_ENSURE: '1', ML_PHYSICS_FEATURE_SET: FIXTURE_FEATURE_SET, ML_PHYSICS_HORIZONS: '5,10', ML_PHYSICS_EVAL_START_YEAR: '2021',
  ML_PHYSICS_EVAL_TRAIN_LIMIT: '400', ML_PHYSICS_EVAL_VALIDATION_LIMIT: '150', ML_PHYSICS_EVAL_EPOCHS: '3' }

function evaluate(env: Record<string, string> = {}): string {
  const result = spawnSync(path.join(root, 'node_modules', '.bin', 'tsx'), ['scripts/batch-ml-physics-evaluate.ts'], {
    cwd: root, env: { ...process.env, ...SETTINGS, ...env }, encoding: 'utf8', timeout: 120_000,
  })
  const out = `${result.stdout}\n${result.stderr}`
  assert.equal(result.status, 0, out)
  return out
}

async function query(sql: string, args: string[] = []): Promise<Array<Record<string, unknown>>> {
  const client = createClient({ url: `file:${db}` })
  try { return (await client.execute({ sql, args })).rows.map((row) => ({ ...row })) } finally { client.close() }
}

/** Every evaluation row but its write time. */
const evaluations = () => query(`SELECT evaluation_id, model_name, model_type, direction, horizon_days, evaluation_date, train_start_date,
  train_end_date, validation_start_date, validation_end_date, sample_count, precision_at_20, precision_at_50, precision_at_80, hit_rate,
  median_return_pct, avg_return_pct, max_drawdown_pct, metrics_json FROM ml_model_evaluations ORDER BY evaluation_id`)

/** found-issues 15: a year with no rows now writes nothing; an old row of that year (an earlier input) must not stay. */
async function testEmptyYear(): Promise<void> {
  await buildPhysicsFixture(db, DAYS)
  const stale = ['up', 'down', 'wait'].map((direction) => `walkforward_physics_v4_${direction}_h5_2021:2021-01-01:2022-01-01`)
  for (const id of stale) {
    await query(`INSERT INTO ml_model_evaluations (evaluation_id, model_name, model_type, direction, horizon_days, evaluation_date,
      validation_start_date, validation_end_date, metrics_json) VALUES (?, ?, 'ma_physics_walkforward', 'up', 5, '2022-01-01', '2021-01-01', '2022-01-01', '{}')`,
    [id, id.split(':')[0]])
  }
  evaluate()
  const left = (await query(`SELECT evaluation_id FROM ml_model_evaluations WHERE validation_start_date = '2021-01-01' OR evaluation_id LIKE '%_2021:%'`))
  assert.deepEqual(left, [], 'found-issues 15: the rows of a year that is empty now are gone')
  assert.ok((await evaluations()).length >= 15, 'the other years are written')
}

/** report-15 4-2: stopped after some years and started again with the same signature, the rows are those of a run straight through. */
async function testResume(): Promise<void> {
  await buildPhysicsFixture(db, DAYS)
  evaluate()
  const straight = await evaluations()
  await buildPhysicsFixture(db, DAYS)
  await query(LEDGER_TABLE_SQL)
  const step = { US_ML_LEDGER_STEP: 'batch:ml-physics-evaluate 000000000000', US_ML_LEDGER_SIGNATURE: 's1' }
  // A run that stops after 2023 (the end year is not in the record: the test gives the record itself).
  evaluate({ ...step, ML_PHYSICS_EVAL_END_YEAR: '2023' })
  const parts = (await query(`SELECT part FROM ${LEDGER_TABLE} WHERE step = ? AND signature = 's1' ORDER BY part`, [step.US_ML_LEDGER_STEP])).map((row) => row.part)
  assert.deepEqual(parts, ['h10:2021', 'h10:2022', 'h10:2023', 'h5:2021', 'h5:2022', 'h5:2023'], 'every year written, the empty ones too')
  let out = evaluate(step)
  assert.equal(out.match(/ml physics evaluate: RESUME horizon=\d+, year=\d+ \(done with the same signature\)/g)?.length, 6, out)
  assert.doesNotMatch(out, /RESUME horizon=5, year=2024/)
  assert.deepStrictEqual(await evaluations(), straight, 'started again: the same rows as straight through')
  // Another signature (another input or setting): no year is skipped, and the rows are the same again.
  out = evaluate({ ...step, US_ML_LEDGER_SIGNATURE: 's2' })
  assert.doesNotMatch(out, /RESUME/)
  assert.deepStrictEqual(await evaluations(), straight)
}

async function main(): Promise<void> {
  await testEmptyYear()
  await testResume()
  console.log('ok: physics-evaluate-resume (found-issues 15; stopped and started again = straight through; another signature)')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
