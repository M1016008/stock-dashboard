// 全銘柄の上昇・下落確率の記録（③ T5a、lib/ml/probability-record*.ts）を、使い捨ての DB で確かめる（本番の DB は開かない）。
// 最初の記録だけ残す・そろった日と一部の日の区別・記録の時刻と late_record・モデルが無い日・米国株の DB・量と時間。
import { createClient } from '@libsql/client'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ensureSchema } from '@/lib/db/migrate'
import {
  ML_PROBABILITY_ACCURACY_SELECT,
  ML_PROBABILITY_LABELS,
  coverageStatus,
  modelInputsUsable,
  probabilityRows,
  toPerMille,
  usableForAccuracy,
} from '@/lib/ml/probability-record'
import { ML_PHYSICS_FEATURE_SET } from '@/lib/backtest/ml-physics'

// ─── 1. DB を読まない部分 ───
assert.equal(toPerMille(0.2374), 237)
assert.equal(toPerMille(0), 0)
assert.equal(toPerMille(1), 1000)
for (const bad of [null, undefined, Number.NaN, -0.01, 1.01, Number.POSITIVE_INFINITY]) assert.equal(toPerMille(bad), null)
assert.deepEqual(
  probabilityRows([
    { ticker: 'A', up: 0.5, down: 0.25 },
    { ticker: 'B', up: 0.5, down: null }, // 片方だけ（下落のモデルが無い）は作らない
    { ticker: 'A', up: 0.9, down: 0.9 }, // 同じ銘柄の 2 つ目は使わない
    { ticker: 'C', up: Number.NaN, down: 0.1 },
  ]),
  [{ ticker: 'A', upPm: 500, downPm: 250 }],
)
assert.equal(coverageStatus({ priceExpected: 3, priceRows: 3, featureMissing: 0 }), 'complete')
assert.equal(coverageStatus({ priceExpected: 3, priceRows: 2, featureMissing: 0 }), 'partial', '株価が J-Quants の数に足りない')
assert.equal(coverageStatus({ priceExpected: 3, priceRows: 3, featureMissing: 1 }), 'partial', '特徴量が抜けている')
assert.equal(coverageStatus({ priceExpected: null, priceRows: 3, featureMissing: 0 }), 'partial', 'J-Quants の数の記録が無い日')
// 確率を残す入力: 特徴量と重みが学習と同じ数で、どれも数（Codex 12/30。数が違うと dot が短い方で切れる）
assert.equal(modelInputsUsable([0.1, 0.2], [1, -2], 2), true)
for (const [vector, weights] of [[[], []], [[0.1], [1, 2]], [[0.1, 0.2], [1]], [[0.1, 0.2, 0.3], [1, 2]], [[0.1, Number.NaN], [1, 2]],
  [[0.1, '0.2'], [1, 2]], [null, [1, 2]], [[0.1, 0.2], null], [{ length: 2 }, [1, 2]]] as unknown[][]) {
  assert.equal(modelInputsUsable(vector, weights, 2), false, JSON.stringify([vector, weights]))
}
assert.equal(modelInputsUsable([], [], 0), false)
assert.equal(usableForAccuracy({ late_record: 0, day_status: 'complete' }), true)
assert.equal(usableForAccuracy({ late_record: 1, day_status: 'complete' }), false, '後の株価が入った後に書いた行')
assert.equal(usableForAccuracy({ late_record: 0, day_status: 'partial' }), false, '最初に書いた時にそろっていなかった日')

// 見出しに出す意味が、学習のラベルの SQL とずれていないか
const classicLabels = fs.readFileSync('scripts/batch-ml-labels.ts', 'utf8')
assert.match(classicLabels, /max_return_pct, -999999\) >= 10 THEN 1 ELSE 0 END AS up_label/)
assert.match(classicLabels, /min_return_pct, 999999\) <= -5 THEN 1 ELSE 0 END AS down_label/)
assert.deepEqual(ML_PROBABILITY_LABELS.classic[20], { upPct: 10, downPct: -5, exclusive: false })
const physicsLabels = fs.readFileSync('scripts/batch-ml-short-labels.ts', 'utf8')
assert.match(physicsLabels, /horizon_days <= 10 THEN 6\.0[\s\S]*horizon_days <= 20 THEN 10\.0[\s\S]*horizon_days <= 10 THEN -5\.0[\s\S]*horizon_days <= 20 THEN -8\.0/)
assert.deepEqual(ML_PROBABILITY_LABELS.physics[10], { upPct: 6, downPct: -5, exclusive: true })
assert.deepEqual(ML_PROBABILITY_LABELS.physics[20], { upPct: 10, downPct: -8, exclusive: true })

// バッチ: 10・20 日だけ、モデルがあるときだけ（代わりの点数は渡さない）、失敗しても候補の作成は止めない
for (const [file, family] of [['scripts/batch-ml-candidates.ts', 'classic'], ['scripts/batch-ml-physics-candidates.ts', 'physics']] as const) {
  const source = fs.readFileSync(file, 'utf8')
  assert.match(source, /if \(isProbabilityHorizon\(horizon\)\) \{/, file)
  assert.match(source, new RegExp(`await recordDailyProbabilitiesSafely\\(\\{\\n\\s+asOfDate: date,\\n\\s+family: '${family}',`), file)
  assert.match(source, /function modelProbability\(row: FeatureRow, model: ModelRow \| undefined\): number \| null \{\n\s+if \(!model/, file)
  const featureNames = family === 'classic' ? 'ML_FEATURE_NAMES' : 'ML_PHYSICS_FEATURE_NAMES'
  assert.match(source, new RegExp(`modelInputsUsable\\(parseJson<unknown>\\(row\\.vector_json, null\\), parseJson<unknown>\\(model\\.weights_json, null\\), ${featureNames}\\.length\\)\\) return null`), `${file}: 学習と同じ数の入力だけ`)
}
const fastServing = fs.readFileSync('scripts/run-ml-serving-fast.ts', 'utf8')
assert.match(fastServing, /import \{ countMissingModelFeatures, countMissingPhysicsFeatures \} from '@\/lib\/ml\/probability-record-db'/, '毎日の処理と同じ数え方を使う')

// ─── 2. 使い捨ての DB ───
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stockboard-ml-probability-'))
const dbPath = path.join(directory, 'test.db')
Object.assign(process.env, {
  NODE_ENV: 'test',
  EXTERNAL_STORAGE_REQUIRED: 'false',
  USE_LOCAL_DB: '1',
  STOCKBOARD_DB_PATH: dbPath,
  ML_DAILY_MIN_HISTORY_DAYS: '1',
  ML_PHYSICS_DAILY_MIN_HISTORY_DAYS: '1',
})
delete process.env.STOCKBOARD_DB_ROLE

const C = '2027-01-07' // 最初からそろっていた日
const D = '2027-01-08' // 一部の銘柄だけで始まった日
const NEXT = '2027-01-12'

async function main(): Promise<void> {
  const client = createClient({ url: `file:${dbPath}` })
  await ensureSchema(client)
  const { recordDailyProbabilities } = await import('@/lib/ml/probability-record-db')
  const daily = async (where = '') => (await client.execute(
    `SELECT model_family, horizon_days, ticker, up_prob_pm, down_prob_pm, recorded_at, late_record FROM ml_probability_daily ${where} ORDER BY model_family, horizon_days, ticker`,
  )).rows.map((row) => ({ ...row }))
  const run = async (family: number, horizon: number, date = D) => (await client.execute({
    sql: 'SELECT * FROM ml_probability_runs WHERE as_of_date = ? AND model_family = ? AND horizon_days = ?',
    args: [date, family, horizon],
  })).rows[0]
  const price = (ticker: string, date: string) => client.execute({
    sql: 'INSERT INTO ohlcv_daily (ticker, date, open, high, low, close, volume) VALUES (?, ?, 1, 1, 1, 1, 1)',
    args: [ticker, date],
  })
  const classicFeature = (ticker: string, date: string) => client.execute({
    sql: `INSERT INTO ml_feature_vectors (ticker, date, feature_json, vector_json) VALUES (?, ?, '{}', '[]')`,
    args: [ticker, date],
  })
  const models = { upModelName: 'ma_stage_up_h20_v1', downModelName: 'ma_stage_down_h20_v1' }

  // 表は migrate で作られる（行 ID なし）
  const ddl = await client.execute(`SELECT sql FROM sqlite_master WHERE name = 'ml_probability_daily'`)
  assert.match(String(ddl.rows[0]?.sql), /WITHOUT ROWID/)

  // ── 最初からそろっていた日 C: complete。後の回でそろい方が崩れても complete のまま ──
  await client.execute({ sql: 'INSERT INTO jquants_daily_coverage (date, expected_rows) VALUES (?, 3)', args: [C] })
  for (const ticker of ['1111', '2222', '3333']) {
    await price(ticker, C)
    await classicFeature(ticker, C)
  }
  const complete = await recordDailyProbabilities({
    asOfDate: C, family: 'classic', horizon: 20, ...models, nowSeconds: 500,
    scores: [{ ticker: '1111', up: 0.31, down: 0.12 }, { ticker: '2222', up: 0.05, down: 0.44 }, { ticker: '3333', up: 0.2, down: 0.2 }],
  })
  assert.deepEqual(complete, { recorded: true, dayStatus: 'complete', inserted: 3, total: 3, late: false })
  // 週次の作り直しなど、違うモデルの回は何も書かない（1 日 1 つのモデル）
  await price('4444', C)
  const changed = await recordDailyProbabilities({
    asOfDate: C, family: 'classic', horizon: 20, upModelName: 'ma_stage_up_h20_v2', downModelName: 'ma_stage_down_h20_v2', nowSeconds: 600,
    scores: [{ ticker: '4444', up: 0.5, down: 0.5 }],
  })
  assert.deepEqual(changed, { recorded: false, reason: 'model_changed' })
  // 4444 は株価があるのに特徴量が無い（今数えると partial）が、日は最初に書いた時の complete のまま
  const rerunC = await recordDailyProbabilities({ asOfDate: C, family: 'classic', horizon: 20, ...models, nowSeconds: 700, scores: [] })
  assert.deepEqual(rerunC, { recorded: true, dayStatus: 'complete', inserted: 0, total: 3, late: false })
  const runC = await run(1, 20, C)
  assert.deepEqual([runC?.status, Number(runC?.price_rows), Number(runC?.feature_missing), Number(runC?.first_recorded_at), Number(runC?.last_recorded_at)],
    ['complete', 3, 0, 500, 700], 'そろい方の数も最初に書いた時のまま')

  // ── 一部の銘柄だけで始まった日 D: J-Quants の 3 行のうち 2 行だけ → partial ──
  await client.execute({ sql: 'INSERT INTO jquants_daily_coverage (date, expected_rows) VALUES (?, 3)', args: [D] })
  for (const ticker of ['1111', '2222']) {
    await price(ticker, D)
    await classicFeature(ticker, D)
  }
  const first = await recordDailyProbabilities({
    asOfDate: D, family: 'classic', horizon: 20, ...models, nowSeconds: 1000,
    scores: [{ ticker: '1111', up: 0.31, down: 0.12 }, { ticker: '2222', up: 0.05, down: 0.44 }],
  })
  assert.deepEqual(first, { recorded: true, dayStatus: 'partial', inserted: 2, total: 2, late: false })

  // 残りの銘柄がそろった回: 抜けた銘柄だけ足し、前に書いた値は変えない（最初の記録）。
  // 前に書いた 2 行は一部の銘柄だけで計算した確率なので、日は partial のまま（精度の確かめに丸ごと使わない）
  await price('3333', D)
  await classicFeature('3333', D)
  const second = await recordDailyProbabilities({
    asOfDate: D, family: 'classic', horizon: 20, ...models, nowSeconds: 2000,
    scores: [{ ticker: '1111', up: 0.99, down: 0.99 }, { ticker: '2222', up: 0.05, down: 0.44 }, { ticker: '3333', up: 0.2, down: 0.2 }],
  })
  assert.deepEqual(second, { recorded: true, dayStatus: 'partial', inserted: 1, total: 3, late: false })
  const rows = await daily(`WHERE as_of_date = '${D}' AND model_family = 1 AND horizon_days = 20`)
  assert.deepEqual(rows.map((row) => [row.ticker, Number(row.up_prob_pm), Number(row.down_prob_pm), Number(row.recorded_at)]),
    [['1111', 310, 120, 1000], ['2222', 50, 440, 1000], ['3333', 200, 200, 2000]])
  const runD = await run(1, 20)
  assert.deepEqual([runD?.status, Number(runD?.price_rows), Number(runD?.first_recorded_at), Number(runD?.last_recorded_at), Number(runD?.written_rows)],
    ['partial', 2, 1000, 2000, 3])

  // モデルが無い（代わりの点数の日）: 行は書かず、日に no_model を残す。後でモデルができた回はふつうに書き、その回が「最初に書いた時」
  const noModel = await recordDailyProbabilities({
    asOfDate: D, family: 'classic', horizon: 10, upModelName: 'ma_stage_up_h10_v1', downModelName: undefined, nowSeconds: 4000,
    scores: [{ ticker: '1111', up: 0.4, down: null }],
  })
  assert.deepEqual(noModel, { recorded: false, reason: 'no_model' })
  assert.equal((await run(1, 10))?.status, 'no_model')
  assert.equal((await daily('WHERE horizon_days = 10')).length, 0)

  // 予測の日より後の株価が入った後に書いた行は late_record = 1（精度の確かめに使わない）
  await price('1111', NEXT)
  const late = await recordDailyProbabilities({
    asOfDate: D, family: 'classic', horizon: 10, upModelName: 'ma_stage_up_h10_v1', downModelName: 'ma_stage_down_h10_v1', nowSeconds: 5000,
    scores: [{ ticker: '1111', up: 0.4, down: 0.3 }],
  })
  assert.deepEqual(late, { recorded: true, dayStatus: 'complete', inserted: 1, total: 1, late: true }, 'no_model の後の最初の書き込みで日の状態が決まる')
  const runLate = await run(1, 10)
  assert.deepEqual([runLate?.up_model_name, Number(runLate?.first_recorded_at)], ['ma_stage_up_h10_v1', 5000])
  assert.equal((await daily('WHERE late_record = 1')).length, 1, '前に書いた行は late にならない')

  // 精度の確かめに使う行: complete の日 C の 3 行だけ。partial の日 D（後から足した 3333 も）と late の行は使わない
  const accuracy = await client.execute(`SELECT as_of_date, horizon_days, ticker FROM (${ML_PROBABILITY_ACCURACY_SELECT}) ORDER BY as_of_date, ticker`)
  assert.deepEqual(accuracy.rows.map((row) => [row.as_of_date, Number(row.horizon_days), row.ticker]),
    [[C, 20, '1111'], [C, 20, '2222'], [C, 20, '3333']])
  // usableForAccuracy も同じ答え
  const joined = await client.execute(`SELECT d.as_of_date, d.horizon_days, d.ticker, d.late_record, r.status AS day_status
    FROM ml_probability_daily d JOIN ml_probability_runs r USING (as_of_date, model_family, horizon_days) ORDER BY d.as_of_date, d.ticker`)
  assert.deepEqual(
    joined.rows.filter((row) => usableForAccuracy({ late_record: Number(row.late_record), day_status: String(row.day_status) })).map((row) => [row.as_of_date, Number(row.horizon_days), row.ticker]),
    accuracy.rows.map((row) => [row.as_of_date, Number(row.horizon_days), row.ticker]),
  )

  // ── 違うモデルの 2 回が同時に流れても、1 日の行は 1 つのモデルだけ（照らし合わせは書く取引の中、Codex 12/30）──
  // 2 つとも先の確かめ（日の記録なし）を通ってから書くので、取引の中の照らし合わせを外すとこの試験は落ちる
  const raced = await Promise.all([
    recordDailyProbabilities({
      asOfDate: C, family: 'classic', horizon: 10, upModelName: 'race_up_a', downModelName: 'race_down_a', nowSeconds: 800,
      scores: [{ ticker: '1111', up: 0.1, down: 0.1 }, { ticker: '2222', up: 0.1, down: 0.1 }],
    }),
    recordDailyProbabilities({
      asOfDate: C, family: 'classic', horizon: 10, upModelName: 'race_up_b', downModelName: 'race_down_b', nowSeconds: 800,
      scores: [{ ticker: '1111', up: 0.9, down: 0.9 }, { ticker: '2222', up: 0.9, down: 0.9 }, { ticker: '3333', up: 0.9, down: 0.9 }],
    }),
  ])
  assert.equal(raced.filter((result) => result.recorded).length, 1, '片方の回だけが書く')
  const winner = raced.findIndex((result) => result.recorded)
  assert.deepEqual(raced[1 - winner], { recorded: false, reason: 'model_changed' })
  const raceRun = await run(1, 10, C)
  assert.deepEqual([raceRun?.up_model_name, raceRun?.down_model_name], winner === 0 ? ['race_up_a', 'race_down_a'] : ['race_up_b', 'race_down_b'])
  assert.deepEqual((await daily(`WHERE as_of_date = '${C}' AND model_family = 1 AND horizon_days = 10`)).map((row) => Number(row.up_prob_pm)),
    winner === 0 ? [100, 100] : [900, 900, 900], '負けた回の銘柄は足さない')
  assert.equal(Number(raceRun?.written_rows), winner === 0 ? 2 : 3)

  // Physics: 入力の抜けは、その日の株価がある日本株（active）のうち Physics の特徴量が無い銘柄（Codex 12/30）。
  // 3333 は特徴量はあるが snapshot が無い（特徴量は snapshot を LEFT JOIN して作るので、snapshot が無くても行ができる。Codex #202 R2）。
  // 毎日の処理の数え方（daily_snapshots から数える）でも、特徴量だけを見る数え方でも 0 になり、complete と見えてしまう
  for (const ticker of ['1111', '2222', '3333']) {
    await client.execute({ sql: 'INSERT INTO ticker_universe (ticker, active) VALUES (?, 1)', args: [ticker] })
    if (ticker !== '3333') await client.execute({ sql: 'INSERT INTO daily_snapshots (ticker, date) VALUES (?, ?)', args: [ticker, D] })
    await client.execute({
      sql: `INSERT INTO ml_feature_vectors_v2 (ticker, date, feature_set, feature_json, vector_json) VALUES (?, ?, ?, '{}', '[]')`,
      args: [ticker, D, ML_PHYSICS_FEATURE_SET],
    })
  }
  const { countMissingPhysicsFeatures } = await import('@/lib/ml/probability-record-db')
  assert.equal(await countMissingPhysicsFeatures(D, 1), 0, '毎日の処理の数え方（変えていない）は snapshot の抜けを数えない')
  const physics = await recordDailyProbabilities({
    asOfDate: D, family: 'physics', horizon: 10, upModelName: 'physics_up_h10', downModelName: 'physics_down_h10', nowSeconds: 6000,
    scores: [{ ticker: '1111', up: 0.7, down: 0.1 }],
  })
  assert.equal(physics.recorded && physics.dayStatus, 'partial', 'Physics の入力（snapshot と特徴量）が無い銘柄がある')
  assert.equal(Number((await run(2, 10))?.feature_missing), 1)

  // 40 日（米国株の期間）と米国株の DB には書かない
  assert.deepEqual(await recordDailyProbabilities({ asOfDate: D, family: 'classic', horizon: 40, ...models, scores: [] }), { recorded: false, reason: 'horizon' })
  process.env.STOCKBOARD_DB_ROLE = 'us-analytics'
  assert.deepEqual(await recordDailyProbabilities({ asOfDate: D, family: 'classic', horizon: 20, ...models, scores: [] }), { recorded: false, reason: 'us_db' })
  delete process.env.STOCKBOARD_DB_ROLE

  // ─── 3. 量と時間（4,000 銘柄 × 2 モデル × 2 期間 = 1 日分） ───
  const BIG = '2027-02-01'
  const tickers = Array.from({ length: 4000 }, (_, index) => String(10000 + index))
  await client.execute({ sql: 'INSERT INTO jquants_daily_coverage (date, expected_rows) VALUES (?, 4000)', args: [BIG] })
  await client.batch(tickers.map((ticker) => ({ sql: `INSERT INTO ohlcv_daily (ticker, date, open, high, low, close, volume) VALUES (?, ?, 1, 1, 1, 1, 1)`, args: [ticker, BIG] })))
  await client.execute('VACUUM')
  const pages = async () => {
    const count = Number((await client.execute('PRAGMA page_count')).rows[0]?.page_count ?? 0)
    const size = Number((await client.execute('PRAGMA page_size')).rows[0]?.page_size ?? 0)
    return count * size
  }
  const beforeBytes = await pages()
  const started = performance.now()
  for (const family of ['classic', 'physics'] as const) {
    for (const horizon of [10, 20]) {
      const result = await recordDailyProbabilities({
        asOfDate: BIG, family, horizon, upModelName: `${family}_up_${horizon}`, downModelName: `${family}_down_${horizon}`,
        scores: tickers.map((ticker, index) => ({ ticker, up: (index % 997) / 997, down: (index % 991) / 991 })),
      })
      assert.equal(result.recorded && result.total, 4000)
    }
  }
  const elapsed = performance.now() - started
  await client.execute('VACUUM')
  const grown = (await pages()) - beforeBytes
  console.log(`1 日分（16,000 行）: 書く時間 ${(elapsed / 1000).toFixed(2)} 秒、DB の増え ${(grown / 1024).toFixed(0)} KiB（1 年 245 日で ${(grown * 245 / 1024 / 1024).toFixed(0)} MiB）`)

  client.close()
  fs.rmSync(directory, { recursive: true, force: true })
  console.log('ml probability record tests passed')
}

main().then(() => process.exit(0)).catch((error) => {
  console.error(error)
  fs.rmSync(directory, { recursive: true, force: true })
  process.exit(1)
})
