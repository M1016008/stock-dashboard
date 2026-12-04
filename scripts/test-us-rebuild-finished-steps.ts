// Proof that Classic labels/training finished in a US rebuild shadow (throwaway DB only).
import { createClient } from '@libsql/client'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ML_PRIMARY_HORIZONS } from '@/lib/backtest/ml-horizons'
import { finishedClassicSteps } from '@/lib/ml/us-rebuild-finished-steps'

async function main(): Promise<void> {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stockboard-finished-steps-'))
  const client = createClient({ url: `file:${path.join(directory, 'shadow.db')}` })
  try {
    await client.batch([
      'CREATE TABLE forward_extrema (ticker TEXT, date TEXT, horizon_days INTEGER)',
      'CREATE TABLE ml_training_labels (ticker TEXT, date TEXT, horizon_days INTEGER, computed_at INTEGER)',
      'CREATE TABLE ml_models (model_name TEXT, model_type TEXT, direction TEXT, horizon_days INTEGER, metrics_json TEXT, trained_at INTEGER)',
    ])
    for (const horizon of ML_PRIMARY_HORIZONS) {
      for (const date of ['2026-01-05', '2026-01-06']) {
        await client.execute({ sql: 'INSERT INTO forward_extrema VALUES (?, ?, ?)', args: ['AAPL', date, horizon] })
        await client.execute({ sql: 'INSERT INTO ml_training_labels VALUES (?, ?, ?, 1000)', args: ['AAPL', date, horizon] })
      }
    }
    const metrics = JSON.stringify({ mode: 'all_paged_multi', labelSource: 'extrema', trainStartDate: '1900-01-01' })
    for (const horizon of ML_PRIMARY_HORIZONS) {
      for (const direction of ['up', 'down']) {
        await client.execute({
          sql: "INSERT INTO ml_models VALUES (?, 'logistic_regression_v1', ?, ?, ?, 2000)",
          args: [`m_${direction}_${horizon}`, direction, horizon, metrics],
        })
      }
    }

    let proof = await finishedClassicSteps(client, '1900-01-01')
    assert.deepEqual(proof, { labels: true, train: true, reasons: [] })

    // A model from a different start date, or trained before the last label write, is not a proof.
    assert.equal((await finishedClassicSteps(client, '2010-01-01')).train, false)
    await client.execute("UPDATE ml_training_labels SET computed_at = 3000 WHERE horizon_days = 5 AND date = '2026-01-06'")
    proof = await finishedClassicSteps(client, '1900-01-01')
    assert.equal(proof.labels, true)
    assert.equal(proof.train, false)
    assert.ok(proof.reasons.some((reason) => reason.includes('trained_before_labels')))
    await client.execute('UPDATE ml_training_labels SET computed_at = 1000')

    // A missing model (h200 down) blocks the training skip only.
    await client.execute("DELETE FROM ml_models WHERE horizon_days = 200 AND direction = 'down'")
    proof = await finishedClassicSteps(client, '1900-01-01')
    assert.equal(proof.labels, true)
    assert.equal(proof.train, false)
    await client.execute(`INSERT INTO ml_models VALUES ('m_down_200', 'logistic_regression_v1', 'down', 200, '${metrics}', 2000)`)

    // An interrupted label run (fewer rows, or an older last date than forward_extrema) blocks both skips.
    await client.execute("DELETE FROM ml_training_labels WHERE horizon_days = 20 AND date = '2026-01-06'")
    proof = await finishedClassicSteps(client, '1900-01-01')
    assert.deepEqual([proof.labels, proof.train], [false, false])
    assert.ok(proof.reasons.some((reason) => reason.startsWith('labels:h20:1/2 rows')))
    await client.execute("INSERT INTO ml_training_labels VALUES ('AAPL', '2026-01-06', 20, 1000)")
    await client.execute("INSERT INTO forward_extrema VALUES ('AAPL', '2026-01-07', 40)")
    await client.execute("INSERT INTO ml_training_labels VALUES ('MSFT', '2026-01-05', 40, 1000)")
    proof = await finishedClassicSteps(client, '1900-01-01')
    assert.equal(proof.labels, false, 'same count but an older last date is not finished')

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
