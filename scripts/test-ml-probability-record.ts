// 全銘柄の上昇・下落確率の記録（③ T5a、lib/ml/probability-record*.ts）を、使い捨ての DB で確かめる（本番の DB は開かない）。
// 最初の記録だけ残す・そろった日と一部の日の区別・記録の時刻と late_record・モデルが無い日・米国株の DB・量と時間。
import { createClient } from '@libsql/client'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ensureSchema } from '@/lib/db/migrate'
import {
  ML_PROBABILITY_LABELS,
  coverageStatus,
  probabilityRows,
  toPerMille,
  usableForAccuracy,
} from '@/lib/ml/probability-record'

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
assert.equal(usableForAccuracy({ late_record: 0 }), true)
assert.equal(usableForAccuracy({ late_record: 1 }), false)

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

const D = '2027-01-08'
const NEXT = '2027-01-12'

async function main(): Promise<void> {
  const client = createClient({ url: `file:${dbPath}` })
  await ensureSchema(client)
  const { recordDailyProbabilities } = await import('@/lib/ml/probability-record-db')
  const daily = async (where = '') => (await client.execute(
    `SELECT model_family, horizon_days, ticker, up_prob_pm, down_prob_pm, recorded_at, late_record FROM ml_probability_daily ${where} ORDER BY model_family, horizon_days, ticker`,
  )).rows.map((row) => ({ ...row }))
  const run = async (family: number, horizon: number) => (await client.execute({
    sql: 'SELECT * FROM ml_probability_runs WHERE as_of_date = ? AND model_family = ? AND horizon_days = ?',
    args: [D, family, horizon],
  })).rows[0]
  const price = (ticker: string, date: string) => client.execute({
    sql: 'INSERT INTO ohlcv_daily (ticker, date, open, high, low, close, volume) VALUES (?, ?, 1, 1, 1, 1, 1)',
    args: [ticker, date],
  })
  const classicFeature = (ticker: string) => client.execute({
    sql: `INSERT INTO ml_feature_vectors (ticker, date, feature_json, vector_json) VALUES (?, ?, '{}', '[]')`,
    args: [ticker, D],
  })

  // 表は migrate で作られる（行 ID なし）
  const ddl = await client.execute(`SELECT sql FROM sqlite_master WHERE name = 'ml_probability_daily'`)
  assert.match(String(ddl.rows[0]?.sql), /WITHOUT ROWID/)

  // 株価は J-Quants の 3 行のうち 2 行だけ（一部の銘柄だけで終わった日）
  await client.execute({ sql: 'INSERT INTO jquants_daily_coverage (date, expected_rows) VALUES (?, 3)', args: [D] })
  for (const ticker of ['1111', '2222']) {
    await price(ticker, D)
    await classicFeature(ticker)
  }
  const models = { upModelName: 'ma_stage_up_h20_v1', downModelName: 'ma_stage_down_h20_v1' }
  const first = await recordDailyProbabilities({
    asOfDate: D, family: 'classic', horizon: 20, ...models, nowSeconds: 1000,
    scores: [{ ticker: '1111', up: 0.31, down: 0.12 }, { ticker: '2222', up: 0.05, down: 0.44 }],
  })
  assert.deepEqual(first, { recorded: true, status: 'partial', inserted: 2, total: 2, late: false })
  assert.equal((await run(1, 20))?.status, 'partial')
  assert.equal(Number((await run(1, 20))?.price_rows), 2)

  // 残りの銘柄がそろった回: 抜けた銘柄だけ足し、前に書いた値は変えない（最初の記録）。日は complete になる
  await price('3333', D)
  await classicFeature('3333')
  const second = await recordDailyProbabilities({
    asOfDate: D, family: 'classic', horizon: 20, ...models, nowSeconds: 2000,
    scores: [{ ticker: '1111', up: 0.99, down: 0.99 }, { ticker: '2222', up: 0.05, down: 0.44 }, { ticker: '3333', up: 0.2, down: 0.2 }],
  })
  assert.deepEqual(second, { recorded: true, status: 'complete', inserted: 1, total: 3, late: false })
  const rows = await daily('WHERE model_family = 1 AND horizon_days = 20')
  assert.deepEqual(rows.map((row) => [row.ticker, Number(row.up_prob_pm), Number(row.down_prob_pm), Number(row.recorded_at)]),
    [['1111', 310, 120, 1000], ['2222', 50, 440, 1000], ['3333', 200, 200, 2000]])
  const completeRun = await run(1, 20)
  assert.equal(completeRun?.status, 'complete')
  assert.equal(Number(completeRun?.first_recorded_at), 1000)
  assert.equal(Number(completeRun?.last_recorded_at), 2000)
  assert.equal(Number(completeRun?.written_rows), 3)

  // 週次の作り直しなど、違うモデルの回は何も書かない（1 日 1 つのモデル）
  await client.execute({ sql: 'INSERT INTO ohlcv_daily (ticker, date, open, high, low, close, volume) VALUES (?, ?, 1, 1, 1, 1, 1)', args: ['4444', D] })
  const changed = await recordDailyProbabilities({
    asOfDate: D, family: 'classic', horizon: 20, upModelName: 'ma_stage_up_h20_v2', downModelName: 'ma_stage_down_h20_v2', nowSeconds: 3000,
    scores: [{ ticker: '4444', up: 0.5, down: 0.5 }],
  })
  assert.deepEqual(changed, { recorded: false, reason: 'model_changed' })
  assert.equal((await daily('WHERE model_family = 1 AND horizon_days = 20')).length, 3)

  // complete の日は、後の回の数え方が partial でも complete のまま（4444 は株価があるのに特徴量が無い）
  const after = await recordDailyProbabilities({ asOfDate: D, family: 'classic', horizon: 20, ...models, nowSeconds: 3500, scores: [] })
  assert.deepEqual(after, { recorded: true, status: 'partial', inserted: 0, total: 3, late: false })
  assert.equal((await run(1, 20))?.status, 'complete')

  // モデルが無い（代わりの点数の日）: 行は書かず、日に no_model を残す。後でモデルができた回はふつうに書く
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
  assert.equal(late.recorded && late.late, true)
  const lateRows = await daily('WHERE horizon_days = 10')
  assert.deepEqual(lateRows.map((row) => [row.ticker, Number(row.late_record), usableForAccuracy({ late_record: Number(row.late_record) })]), [['1111', 1, false]])
  assert.equal((await run(1, 10))?.up_model_name, 'ma_stage_up_h10_v1', 'no_model の日にモデルの名前が入る')
  assert.equal((await daily('WHERE horizon_days = 20 AND late_record = 1')).length, 0, '前に書いた行は late にならない')

  // Physics: 特徴量の抜けは daily_snapshots と ml_feature_vectors_v2 で数える（毎日の処理と同じ）
  for (const ticker of ['1111', '2222', '3333']) {
    await client.execute({ sql: 'INSERT INTO daily_snapshots (ticker, date) VALUES (?, ?)', args: [ticker, D] })
  }
  const physics = await recordDailyProbabilities({
    asOfDate: D, family: 'physics', horizon: 10, upModelName: 'physics_up_h10', downModelName: 'physics_down_h10', nowSeconds: 6000,
    scores: [{ ticker: '1111', up: 0.7, down: 0.1 }],
  })
  assert.equal(physics.recorded && physics.status, 'partial', 'Physics の特徴量が無い銘柄がある')
  assert.equal(Number((await run(2, 10))?.feature_missing), 3)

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
