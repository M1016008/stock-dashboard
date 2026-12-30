// Classic candidate horizons (JP 20 days serving + 10 days recorded, US 40) and the outcome check, on a throwaway DB.
import { createClient } from '@libsql/client'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { ensureSchema } from '@/lib/db/migrate'
import { ML_FEATURE_NAMES, featureVector, type MlFeatureProfile } from '@/lib/backtest/ml'
import { classicCandidateHorizons } from '@/lib/backtest/ml-horizons'

assert.deepEqual(classicCandidateHorizons({}), [20, 10])
assert.deepEqual(classicCandidateHorizons({ STOCKBOARD_DB_ROLE: 'us-analytics' }), [40])
assert.deepEqual(classicCandidateHorizons({ ML_CANDIDATE_HORIZON: '40', ML_PREDICT_HORIZON: '40' }), [20, 10], 'old single-horizon settings are ignored')
assert.deepEqual(classicCandidateHorizons({ JP_ML_CANDIDATE_HORIZONS: '10, 20,10' }), [10, 20])
assert.deepEqual(classicCandidateHorizons({ US_ML_CANDIDATE_HORIZONS: '40' }), [20, 10], 'a US override does not change JP')
assert.deepEqual(classicCandidateHorizons({ STOCKBOARD_DB_ROLE: 'us-analytics', JP_ML_CANDIDATE_HORIZONS: '20,10' }), [40], 'a JP override does not change US')

const fastServing = fs.readFileSync(path.join(process.cwd(), 'scripts/run-ml-serving-fast.ts'), 'utf8')
assert.ok(
  fastServing.indexOf("await runRequired('batch:ml-predict')") < fastServing.indexOf("await runRequired('batch:ml-outcomes')"),
  'the daily serving chain must check outcomes after recording predictions',
)

const DATE = '2026-06-01'
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stockboard-ml-classic-'))
const dbPath = path.join(directory, 'test.db')
const testEnv = { NODE_ENV: 'test', EXTERNAL_STORAGE_REQUIRED: 'false', USE_LOCAL_DB: '1', STOCKBOARD_DB_PATH: dbPath }
Object.assign(process.env, testEnv)
const OLD_DATES = ['2026-01-05', '2026-01-06', '2026-01-07']

function profile(ticker: string, close: number, slope: number): MlFeatureProfile {
  const four = (value: number | null) => ({ sma5: value, sma25: value, sma75: value, sma200: value })
  return {
    ticker,
    date: DATE,
    close,
    stageCode: '1',
    prevStageCode: '1',
    maOrder: 'sma5 > sma25 > sma75 > sma200',
    sma: four(close * 0.98),
    slopes5: four(slope),
    slopes10: four(slope),
    gaps: { sma5To25Pct: slope, sma25To75Pct: slope, sma75To200Pct: slope },
    pricePosition: four(2),
    daysHeldAboveSma5: 3,
    recentHighDate: DATE,
    recentHigh: close,
    distanceToRecentHighPct: 0,
    brokeRecentHigh: false,
  }
}

function runScript(script: string, extra: Record<string, string> = {}): string {
  const result = spawnSync(path.join(process.cwd(), 'node_modules/.bin/tsx'), [script], {
    cwd: process.cwd(),
    encoding: 'utf8',
    // A minimal environment: only the throwaway DB is reachable (no .env file, no Turso, no Production path).
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...testEnv, ...extra } as NodeJS.ProcessEnv,
  })
  assert.equal(result.status, 0, `${script} failed:\n${result.stdout}\n${result.stderr}`)
  return `${result.stdout}${result.stderr}`
}

async function main(): Promise<void> {
  const client = createClient({ url: `file:${dbPath}` })
  try {
    await ensureSchema(client)
    const tickers: Array<[string, number, number]> = [['1111', 100, 2], ['2222', 200, -2], ['3333', 300, 0.5]]
    for (const [ticker, close, slope] of tickers) {
      const item = profile(ticker, close, slope)
      await client.execute({
        sql: 'INSERT INTO ml_feature_vectors (ticker, date, feature_json, vector_json) VALUES (?, ?, ?, ?)',
        args: [ticker, DATE, JSON.stringify(item), JSON.stringify(featureVector(item))],
      })
      await client.execute({ sql: 'INSERT INTO ticker_universe (ticker, name, active) VALUES (?, ?, 1)', args: [ticker, `name-${ticker}`] })
    }
    const weights = JSON.stringify(ML_FEATURE_NAMES.map((_, index) => (index % 3 === 0 ? 0.3 : -0.1)))
    for (const horizon of [10, 20, 40]) {
      for (const direction of ['up', 'down']) {
        await client.execute({
          sql: `INSERT INTO ml_models (model_name, model_type, direction, horizon_days, feature_names_json, weights_json, intercept, metrics_json, trained_at)
                VALUES (?, 'logistic_regression_v1', ?, ?, '[]', ?, 0, '{}', 1)`,
          args: [`ma_stage_${direction}_h${horizon}_test`, direction, horizon, weights],
        })
      }
    }

    // JP default: serving = 20 days, ml_predictions = 20 and 10 days, nothing for 40.
    const log = runScript('scripts/batch-ml-candidates.ts')
    assert.match(log, /horizon=20 \(serving\)/)
    assert.match(log, /horizon=10\b/)
    const serving = await client.execute('SELECT DISTINCT model_name FROM serving_ml_candidates')
    assert.deepEqual(serving.rows.map((row) => String(row.model_name)).sort(), ['ma_stage_down_h20_test', 'ma_stage_up_h20_test'])
    const horizons = await client.execute('SELECT horizon_days, COUNT(*) AS n FROM ml_predictions GROUP BY horizon_days ORDER BY horizon_days')
    assert.deepEqual(horizons.rows.map((row) => [Number(row.horizon_days), Number(row.n)]), [[10, 6], [20, 6]])

    // All-ticker probabilities (T5a): every ticker for 10 and 20 days, as partial days (no J-Quants row count here).
    const probabilities = await client.execute('SELECT horizon_days, COUNT(*) AS n FROM ml_probability_daily WHERE model_family = 1 GROUP BY horizon_days ORDER BY horizon_days')
    assert.deepEqual(probabilities.rows.map((row) => [Number(row.horizon_days), Number(row.n)]), [[10, 3], [20, 3]])
    const probabilityRuns = await client.execute('SELECT horizon_days, status, up_model_name FROM ml_probability_runs ORDER BY horizon_days')
    assert.deepEqual(probabilityRuns.rows.map((row) => [Number(row.horizon_days), String(row.status), String(row.up_model_name)]),
      [[10, 'partial', 'ma_stage_up_h10_test'], [20, 'partial', 'ma_stage_up_h20_test']])
    const h10Probabilities = async () => (await client.execute('SELECT ticker, up_prob_pm, down_prob_pm FROM ml_probability_daily WHERE horizon_days = 10 ORDER BY ticker'))
      .rows.map((row) => [String(row.ticker), Number(row.up_prob_pm), Number(row.down_prob_pm)])
    const firstH10 = await h10Probabilities()

    // A rerun with a different model (for example a weekly rollback) replaces the set instead of merging it.
    await client.execute(`UPDATE ml_models SET weights_json = ? WHERE horizon_days = 10`, [JSON.stringify(ML_FEATURE_NAMES.map(() => 0))])
    await client.execute(`UPDATE ml_models SET intercept = 5 WHERE horizon_days = 10`)
    await client.execute({
      sql: `INSERT INTO ml_predictions (as_of_date, horizon_days, direction, ticker, run_id, rank, score, model_name, feature_json, reason_json, explanation_json)
            VALUES (?, 10, 'up', 'STALE', 'old', 1, 0.9, 'm', '{}', '{}', '{}')`,
      args: [DATE],
    })
    runScript('scripts/batch-ml-candidates.ts', { ML_CANDIDATE_LIMIT: '2' })
    const rerun = await client.execute('SELECT direction, COUNT(*) AS n, MAX(rank) AS maxRank, SUM(ticker = \'STALE\') AS stale FROM ml_predictions WHERE horizon_days = 10 GROUP BY direction ORDER BY direction')
    assert.deepEqual(rerun.rows.map((row) => [String(row.direction), Number(row.n), Number(row.maxRank), Number(row.stale)]), [['down', 2, 2, 0], ['up', 2, 2, 0]])
    assert.deepEqual(await h10Probabilities(), firstH10, 'a rerun with changed weights keeps the first recorded probabilities')

    runScript('scripts/batch-ml-candidates.ts')

    // The resync records serving rows as 20 days, and skips rows left from another horizon.
    await client.execute(`DELETE FROM ml_predictions`)
    await client.execute({
      sql: `INSERT INTO serving_ml_candidates (as_of_date, direction, rank, ticker, candidate_score, model_name, feature_json, reason_json, explanation_json)
            VALUES (?, 'up', 99, '9999', 0.1, 'ma_stage_up_h40_old', '{}', '{}', '{}'),
                   (?, 'down', 99, '8888', 0.1, 'heuristic_fallback', '{}', '{}', '{}')`,
      args: [DATE, DATE],
    })
    const predictLog = runScript('scripts/batch-ml-predict.ts')
    assert.match(predictLog, /skipped 2 rows whose model horizon is not 20/, 'a 40-day row and a horizon-less heuristic row are not recorded as 20')
    const recorded = await client.execute('SELECT horizon_days, COUNT(*) AS n, SUM(ticker IN (\'9999\', \'8888\')) AS old FROM ml_predictions GROUP BY horizon_days')
    assert.deepEqual(recorded.rows.map((row) => [Number(row.horizon_days), Number(row.n), Number(row.old)]), [[20, 6, 0]])

    // Outcomes: only predictions whose forward_extrema row exists (horizon passed) are judged, and old predictions that
    // can never be judged do not block newer ones even when they fill the LIMIT.
    for (const date of OLD_DATES) {
      await client.execute({
        sql: `INSERT INTO ml_predictions (as_of_date, horizon_days, direction, ticker, run_id, rank, score, model_name, feature_json, reason_json, explanation_json)
              VALUES (?, 20, 'down', 'DELISTED', 'old', 1, 0.5, 'm', '{}', '{}', '{}')`,
        args: [date],
      })
    }
    await client.execute({
      sql: `INSERT INTO forward_extrema (ticker, date, horizon_days, return_pct, end_date, max_return_pct, min_return_pct, days_to_max, days_to_min)
            VALUES ('2222', ?, 20, -6, '2026-06-29', 1, -7.5, 3, 12)`,
      args: [DATE],
    })
    const outcomeLog = runScript('scripts/batch-ml-outcomes.ts', { ML_OUTCOME_LIMIT: '2' })
    assert.match(outcomeLog, /ml outcomes synced: pending=2, inserted=2/)
    const outcomes = await client.execute('SELECT ticker, direction, hit_label, miss_label FROM ml_prediction_outcomes ORDER BY direction')
    assert.deepEqual(
      outcomes.rows.map((row) => [String(row.ticker), String(row.direction), Number(row.hit_label), Number(row.miss_label)]),
      [['2222', 'down', 1, 0], ['2222', 'up', 0, 1]],
    )
    const again = runScript('scripts/batch-ml-outcomes.ts')
    assert.match(again, /pending=0, inserted=0/, 'judged predictions are not judged twice')
    // An old prediction whose forward_extrema row arrives late (for example after a price backfill) is still judged.
    await client.execute({
      sql: `INSERT INTO forward_extrema (ticker, date, horizon_days, return_pct, end_date, max_return_pct, min_return_pct, days_to_max, days_to_min)
            VALUES ('DELISTED', ?, 20, 3, '2026-06-29', 12, -1, 4, 9)`,
      args: [OLD_DATES[0]],
    })
    assert.match(runScript('scripts/batch-ml-outcomes.ts'), /pending=1, inserted=1/)
    const lateGap = await client.execute({
      sql: `SELECT hit_label, miss_label FROM ml_prediction_outcomes WHERE as_of_date = ? AND ticker = 'DELISTED'`,
      args: [OLD_DATES[0]],
    })
    assert.deepEqual(
      lateGap.rows.map((row) => [Number(row.hit_label), Number(row.miss_label)]),
      [[0, 1]],
      'a 12% rise is a miss, not a hit, for a down prediction',
    )

    // A direction with nothing valid left in serving still clears its recorded set.
    await client.execute(`DELETE FROM serving_ml_candidates WHERE direction = 'down'`)
    await client.execute({
      sql: `INSERT INTO ml_predictions (as_of_date, horizon_days, direction, ticker, run_id, rank, score, model_name, feature_json, reason_json, explanation_json)
            VALUES (?, 20, 'down', 'ZZZZ', 'old', 9, 0.5, 'm', '{}', '{}', '{}')`,
      args: [DATE],
    })
    runScript('scripts/batch-ml-predict.ts')
    const cleared = await client.execute({ sql: `SELECT COUNT(*) AS n FROM ml_predictions WHERE as_of_date = ? AND horizon_days = 20 AND direction = 'down'`, args: [DATE] })
    assert.equal(Number(cleared.rows[0]?.n), 0)

    // API: 10 days and past dates come from the horizon-bearing record; 40-day serving rows are never labelled 20.
    runScript('scripts/batch-ml-candidates.ts')
    await client.execute({
      sql: `INSERT INTO serving_ml_candidates (as_of_date, direction, rank, ticker, candidate_score, model_name, feature_json, reason_json, explanation_json)
            VALUES (?, 'up', 1, '9999', 0.1, 'ma_stage_up_h40_old', '{}', '{}', '{}')`,
      args: [DATE],
    })
    const { GET } = await import('@/app/api/backtest/ml-candidates/route')
    const call = async (query: string) => {
      const response = await GET(new NextRequest(`http://local.test/api/backtest/ml-candidates?${query}`))
      return { status: response.status, body: await response.json() as { source?: string; horizonDays?: number; candidates?: Array<{ direction: string; modelName: string }> } }
    }
    assert.equal((await call('horizon=7')).status, 400, 'unsupported horizons are rejected')
    const ten = await call('horizon=10&direction=both&limit=1')
    assert.equal(ten.body.source, 'ml_predictions')
    assert.deepEqual(ten.body.candidates?.map((item) => item.direction).sort(), ['down', 'up'], 'both directions, limit per direction')
    const past40 = await call(`horizon=40&date=${DATE}&direction=up&limit=5`)
    assert.equal(past40.body.source, 'ml_predictions')
    assert.equal(past40.body.horizonDays, 40)
    assert.equal(past40.body.candidates?.length, 0, 'no 40-day record exists here, and serving rows are not returned as 40 or 20')
    const latest20 = await call('direction=up&limit=5')
    assert.equal(latest20.body.source, 'ml_predictions', 'a serving table still holding a 40-day row falls back to the record')
    assert.ok(latest20.body.candidates?.every((item) => /_h20_/.test(item.modelName)))

    // US analytics keeps its 40-day serving candidates.
    await client.execute('DELETE FROM serving_ml_candidates')
    await client.execute('DELETE FROM ml_predictions')
    runScript('scripts/batch-ml-candidates.ts', { STOCKBOARD_DB_ROLE: 'us-analytics', US_ANALYTICS_DB_PATH: dbPath })
    const us = await client.execute('SELECT DISTINCT horizon_days FROM ml_predictions')
    assert.deepEqual(us.rows.map((row) => Number(row.horizon_days)), [40])

    console.log('ml classic candidates: ok')
  } finally {
    client.close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
