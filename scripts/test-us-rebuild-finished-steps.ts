// Proof that Classic labels/training finished in a US rebuild shadow (throwaway DB only).
import { createClient, type Client } from '@libsql/client'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ML_PRIMARY_HORIZONS } from '@/lib/backtest/ml-horizons'
import { finishedClassicSteps } from '@/lib/ml/us-rebuild-finished-steps'

const START = '1900-01-01'
const metrics = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({ mode: 'all_paged_multi', labelSource: 'extrema', trainStartDate: START, samples: 2, ...overrides })

async function setModels(client: Client, trainedAt: number, overrides: Record<string, unknown> = {}): Promise<void> {
  await client.execute('DELETE FROM ml_models')
  for (const horizon of ML_PRIMARY_HORIZONS) {
    for (const direction of ['up', 'down']) {
      await client.execute({
        sql: "INSERT INTO ml_models VALUES (?, 'logistic_regression_v1', ?, ?, ?, ?)",
        args: [`m_${direction}_${horizon}`, direction, horizon, metrics(overrides), trainedAt],
      })
    }
  }
}

async function main(): Promise<void> {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stockboard-finished-steps-'))
  const client = createClient({ url: `file:${path.join(directory, 'shadow.db')}` })
  try {
    await client.batch([
      'CREATE TABLE forward_extrema (ticker TEXT, date TEXT, horizon_days INTEGER, computed_at INTEGER, PRIMARY KEY (ticker, date, horizon_days))',
      'CREATE TABLE ml_training_labels (ticker TEXT, date TEXT, horizon_days INTEGER, computed_at INTEGER, PRIMARY KEY (ticker, date, horizon_days))',
      'CREATE TABLE ml_models (model_name TEXT PRIMARY KEY, model_type TEXT, direction TEXT, horizon_days INTEGER, metrics_json TEXT, trained_at INTEGER)',
    ])
    // The shadow starts from a copy: labels with the same keys exist from before the rebuild (computed_at 100), and
    // forward_extrema was rewritten in the rebuild (computed_at 1000).
    for (const horizon of ML_PRIMARY_HORIZONS) {
      for (const date of ['2026-01-05', '2026-01-06']) {
        await client.execute({ sql: 'INSERT INTO forward_extrema VALUES (?, ?, ?, 1000)', args: ['AAPL', date, horizon] })
        await client.execute({ sql: 'INSERT INTO ml_training_labels VALUES (?, ?, ?, 100)', args: ['AAPL', date, horizon] })
      }
    }
    await setModels(client, 50)

    // Copied rows with the same count and last date are not a finished label run.
    let proof = await finishedClassicSteps(client, START)
    assert.deepEqual([proof.labels, proof.train], [false, false])
    assert.ok(proof.reasons.some((reason) => reason.startsWith('labels:h5:0/2 rows')))

    // An interrupted label run (some chunks rewritten) is not finished either.
    await client.execute("UPDATE ml_training_labels SET computed_at = 2000 WHERE date = '2026-01-05'")
    assert.equal((await finishedClassicSteps(client, START)).labels, false)

    // A completed run rewrote every row after forward_extrema; a leftover old label row (a key no longer in
    // forward_extrema) is what a completed run leaves too, and does not block the proof.
    await client.execute('UPDATE ml_training_labels SET computed_at = 2000')
    await client.execute("INSERT INTO ml_training_labels VALUES ('OLD', '2001-01-02', 5, 100)")
    proof = await finishedClassicSteps(client, START)
    assert.equal(proof.labels, true)
    // Models copied from production (trained before the labels) are not a proof.
    assert.equal(proof.train, false)
    assert.ok(proof.reasons.some((reason) => reason.includes('trained_before_labels')))

    await setModels(client, 3000)
    proof = await finishedClassicSteps(client, START)
    assert.deepEqual(proof, { labels: true, train: true, reasons: [] })

    // A later label write of a horizon outside the 7 does not make the models stale.
    await client.execute("INSERT INTO ml_training_labels VALUES ('AAPL', '2026-01-05', 15, 9999)")
    assert.equal((await finishedClassicSteps(client, START)).train, true)

    // Another start date, the single-horizon mode, no samples, or models from different runs are not a proof.
    assert.equal((await finishedClassicSteps(client, '2010-01-01')).train, false)
    for (const overrides of [{ mode: 'all_paged' }, { samples: 0 }, { labelSource: 'model_labels' }]) {
      await setModels(client, 3000, overrides)
      assert.equal((await finishedClassicSteps(client, START)).train, false, JSON.stringify(overrides))
    }
    await setModels(client, 3000)
    await client.execute("UPDATE ml_models SET trained_at = 3100 WHERE model_name = 'm_down_200'")
    proof = await finishedClassicSteps(client, START)
    assert.equal(proof.train, false)
    assert.ok(proof.reasons.includes('train:models_from_different_runs'))

    // A missing model (h200 down) blocks the training skip only.
    await setModels(client, 3000)
    await client.execute("DELETE FROM ml_models WHERE model_name = 'm_down_200'")
    proof = await finishedClassicSteps(client, START)
    assert.deepEqual([proof.labels, proof.train], [true, false])

    // forward_extrema rewritten again after the labels (a new price base): labels and training must be redone.
    await setModels(client, 3000)
    await client.execute("UPDATE forward_extrema SET computed_at = 2500 WHERE horizon_days = 20 AND date = '2026-01-06'")
    proof = await finishedClassicSteps(client, START)
    assert.deepEqual([proof.labels, proof.train], [false, false])

    // The foundation keeps training only together with labels, and only when prices and forward_extrema were kept.
    const foundation = fs.readFileSync(path.join(process.cwd(), 'scripts/ensure-us-adjusted-foundation.ts'), 'utf8')
    assert.ok(foundation.includes('keepClassicTrain = trainSkipRequested && keepClassicLabels && proof.train'))
    assert.ok(foundation.includes('pricesUntouchedThisRun && keepForwardExtrema'))
    assert.ok(foundation.includes("US_ML_SKIP_ML_LABELS: keepClassicLabels ? '1' : '0'"))
    assert.ok(foundation.includes("US_ML_SKIP_ML_TRAIN: keepClassicTrain ? '1' : '0'"))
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
