// Proof that Classic labels/training finished in a US rebuild shadow (throwaway DB only).
import { createClient, type Client } from '@libsql/client'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ML_PRIMARY_HORIZONS } from '@/lib/backtest/ml-horizons'
import { finishedClassicSteps } from '@/lib/ml/us-rebuild-finished-steps'

const START = '1900-01-01'
const LABEL_STEP = JSON.stringify({ daysToMax: 1, source: 'forward_extrema' })
const FEATURE_STEP = JSON.stringify({ daysToMax: 1, upLabel: 0 })
const metrics = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({ mode: 'all_paged_multi', labelSource: 'extrema', trainStartDate: START, samples: 2, ...overrides })

async function setModels(client: Client, trainedAt: number, overrides: Record<string, unknown> = {}, version = '202612041930'): Promise<void> {
  await client.execute('DELETE FROM ml_models')
  for (const horizon of ML_PRIMARY_HORIZONS) {
    for (const direction of ['up', 'down']) {
      await client.execute({
        sql: "INSERT INTO ml_models VALUES (?, 'logistic_regression_v1', ?, ?, ?, ?)",
        args: [`ma_stage_${direction}_h${horizon}_${version}`, direction, horizon, metrics(overrides), trainedAt],
      })
    }
  }
}

async function setLabels(client: Client, computedAt: number, labelJson: string): Promise<void> {
  await client.execute({ sql: 'UPDATE ml_training_labels SET computed_at = ?, label_json = ?', args: [computedAt, labelJson] })
}

async function main(): Promise<void> {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stockboard-finished-steps-'))
  const client = createClient({ url: `file:${path.join(directory, 'shadow.db')}` })
  try {
    await client.batch([
      'CREATE TABLE forward_extrema (ticker TEXT, date TEXT, horizon_days INTEGER, computed_at INTEGER, PRIMARY KEY (ticker, date, horizon_days))',
      'CREATE TABLE ml_training_labels (ticker TEXT, date TEXT, horizon_days INTEGER, label_json TEXT, computed_at INTEGER, PRIMARY KEY (ticker, date, horizon_days))',
      'CREATE TABLE ml_models (model_name TEXT PRIMARY KEY, model_type TEXT, direction TEXT, horizon_days INTEGER, metrics_json TEXT, trained_at INTEGER)',
    ])
    // The shadow starts from a copy: label rows with the same keys exist from before the rebuild (computed_at 100), and
    // forward_extrema was rewritten in the rebuild (computed_at 1000).
    for (const horizon of ML_PRIMARY_HORIZONS) {
      for (const date of ['2026-01-05', '2026-01-06']) {
        await client.execute({ sql: 'INSERT INTO forward_extrema VALUES (?, ?, ?, 1000)', args: ['AAPL', date, horizon] })
        await client.execute({ sql: 'INSERT INTO ml_training_labels VALUES (?, ?, ?, ?, 100)', args: ['AAPL', date, horizon, LABEL_STEP] })
      }
    }
    await setModels(client, 50)

    // Copied rows with the same count and last date are not a finished label run.
    let proof = await finishedClassicSteps(client, START)
    assert.deepEqual([proof.labels, proof.train], [false, false])
    assert.ok(proof.reasons.some((reason) => reason.startsWith('labels:h5:0/2 keys')))

    // Rows rewritten by the feature step (fresh, but without the label step's source) are not the label step.
    await setLabels(client, 1500, FEATURE_STEP)
    assert.equal((await finishedClassicSteps(client, START)).labels, false)

    // An interrupted label run (some keys rewritten) is not finished either.
    await client.execute({ sql: "UPDATE ml_training_labels SET computed_at = 2000, label_json = ? WHERE date = '2026-01-05'", args: [LABEL_STEP] })
    assert.equal((await finishedClassicSteps(client, START)).labels, false)

    // A fresh label row for a key that is not in forward_extrema does not stand in for a missing one.
    await client.execute({ sql: "INSERT INTO ml_training_labels VALUES ('ORPHAN', '2026-01-07', 5, ?, 2000)", args: [LABEL_STEP] })
    assert.equal((await finishedClassicSteps(client, START)).labels, false)

    // A completed run rewrote every key after forward_extrema; leftover rows outside forward_extrema do not block it.
    await setLabels(client, 2000, LABEL_STEP)
    await client.execute({ sql: "INSERT INTO ml_training_labels VALUES ('OLD', '2001-01-02', 5, ?, 100)", args: [LABEL_STEP] })
    proof = await finishedClassicSteps(client, START)
    assert.equal(proof.labels, true)
    // Models copied from production (trained before the labels) are not a proof.
    assert.equal(proof.train, false)
    assert.ok(proof.reasons.some((reason) => reason.includes('trained_before_labels')))

    // Models written in the same second as the last label are not a proof either (strictly after).
    await setModels(client, 2000)
    assert.equal((await finishedClassicSteps(client, START)).train, false)

    await setModels(client, 3000)
    proof = await finishedClassicSteps(client, START)
    assert.deepEqual(proof, { labels: true, train: true, reasons: [] })

    // A later label write outside the 7 horizons, or for a key outside forward_extrema, does not make the models stale.
    await client.execute({ sql: "INSERT INTO ml_training_labels VALUES ('AAPL', '2026-01-05', 15, ?, 9999)", args: [LABEL_STEP] })
    await client.execute("UPDATE ml_training_labels SET computed_at = 9999 WHERE ticker = 'ORPHAN'")
    assert.equal((await finishedClassicSteps(client, START)).train, true)

    // Another start date, the single-horizon mode, no samples, or other label sources are not a proof.
    assert.equal((await finishedClassicSteps(client, '2010-01-01')).train, false)
    for (const overrides of [{ mode: 'all_paged' }, { samples: 0 }, { labelSource: 'model_labels' }]) {
      await setModels(client, 3000, overrides)
      assert.equal((await finishedClassicSteps(client, START)).train, false, JSON.stringify(overrides))
    }
    // Models of two runs: different versions in the same second, or the same version 3 seconds apart.
    await setModels(client, 3000)
    await client.execute("UPDATE ml_models SET model_name = 'ma_stage_down_h200_202612041931' WHERE model_name = 'ma_stage_down_h200_202612041930'")
    proof = await finishedClassicSteps(client, START)
    assert.equal(proof.train, false)
    assert.ok(proof.reasons.includes('train:models_from_different_runs'))
    await setModels(client, 3000)
    await client.execute("UPDATE ml_models SET trained_at = 3003 WHERE model_name = 'ma_stage_down_h200_202612041930'")
    assert.equal((await finishedClassicSteps(client, START)).train, false)
    await client.execute("UPDATE ml_models SET trained_at = 3001 WHERE model_name = 'ma_stage_down_h200_202612041930'")
    assert.equal((await finishedClassicSteps(client, START)).train, true, 'one batch may cross a second boundary')

    // A missing model (h200 down) blocks the training skip only.
    await setModels(client, 3000)
    await client.execute("DELETE FROM ml_models WHERE model_name = 'ma_stage_down_h200_202612041930'")
    proof = await finishedClassicSteps(client, START)
    assert.deepEqual([proof.labels, proof.train], [true, false])

    // forward_extrema rewritten again after the labels (a new price base), or without a write time: redo both.
    await setModels(client, 3000)
    await client.execute("UPDATE forward_extrema SET computed_at = 2500 WHERE horizon_days = 20 AND date = '2026-01-06'")
    proof = await finishedClassicSteps(client, START)
    assert.deepEqual([proof.labels, proof.train], [false, false])
    await client.execute('UPDATE forward_extrema SET computed_at = 1000')
    assert.equal((await finishedClassicSteps(client, START)).train, true)
    await client.execute("UPDATE forward_extrema SET computed_at = NULL WHERE horizon_days = 40 AND date = '2026-01-05'")
    proof = await finishedClassicSteps(client, START)
    assert.deepEqual([proof.labels, proof.train], [false, false])
    assert.ok(proof.reasons.includes('labels:forward_extrema_without_write_time'))

    // The foundation keeps training only together with labels, and only when prices and forward_extrema were kept.
    const foundation = fs.readFileSync(path.join(process.cwd(), 'scripts/ensure-us-adjusted-foundation.ts'), 'utf8')
    // Training kept only with the labels, only when this run left prices and forward_extrema alone (fast6 split the
    // decision into classicSkipPlan / keptClassicSteps, tested in scripts/test-us-rebuild-fast6.ts).
    assert.ok(foundation.includes('keptClassicSteps(labelsSkipRequested, trainSkipRequested, proof)'))
    assert.ok(foundation.includes('pricesUntouched: pricesUntouchedThisRun,\n      keepExtrema: keepForwardExtrema,'))
    assert.ok(foundation.includes("US_ML_SKIP_ML_LABELS: keepClassicLabels ? '1' : '0'"))
    assert.ok(foundation.includes("US_ML_SKIP_ML_TRAIN: keepClassicTrain ? '1' : '0'"))
    // The label step writes the source the proof looks for; the model names carry one version per run.
    assert.ok(fs.readFileSync(path.join(process.cwd(), 'scripts/batch-ml-labels.ts'), 'utf8').includes("'source', 'forward_extrema'"))
    assert.ok(fs.readFileSync(path.join(process.cwd(), 'scripts/batch-ml-train.ts'), 'utf8').includes('return `ma_stage_${direction}_h${horizon}_${MODEL_VERSION}`'))
    console.log('us rebuild finished steps: ok')
  } finally {
    client.close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
