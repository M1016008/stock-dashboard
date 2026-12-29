// 週次を速くする直し 3-1 の試験: physics-evaluate の行の読み込みを 2 段にしても、選ぶ行・並び・中身が元（aad6b3a）と同じこと。
// 小さな DB は scripts/lib/physics-walkforward-fixture.ts（表の形は lib/db/migrate.ts の写し、値は作ったもの）。
// 元の問い合わせは、この試験の中にだけ残す。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createClient, type Client } from '@libsql/client'
import { ML_PHYSICS_FEATURE_NAMES } from '@/lib/backtest/ml-physics'
import { latestLabelDateQuery, loadWalkforwardRows, type ReadRows, type RowsQuery } from '@/lib/ml/physics-walkforward-rows'
import { sampleKeySql, sampleOrderSql } from '@/lib/ml/sample-order'
import { assertIsolatedRuntimeEnvironment } from '@/lib/runtime/isolation'
import { buildPhysicsFixture, FIXTURE_FEATURE_SET as FEATURE_SET, FIXTURE_OTHER_SET, weekdays } from './lib/physics-walkforward-fixture'

if (assertIsolatedRuntimeEnvironment() !== 'test' || !process.env.STOCKBOARD_DB_PATH?.includes('stockboard-test-')) {
  throw new Error('Run with npm run test:physics-evaluate-rows (the isolated test runtime)')
}
const root = process.cwd()
const runtimeDatabase = process.env.STOCKBOARD_DB_PATH
const workDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'physics-evaluate-rows-'))
const DAYS = weekdays('2022-12-15', '2025-01-15') // 2024-12-31 は 366 日目
const START = '1900-01-01'

// aad6b3a の scripts/batch-ml-physics-evaluate.ts:83-111（maxLabelYear と loadRows）。並べ方の鍵だけは lib/ml/sample-order.ts
// （12/28 の直しで英字の銘柄の鍵が変わった。数字の銘柄は元と同じ、scripts/test-sample-order.ts）。
// activeOnly = false は scripts/batch-ml-physics-train.ts の年ごとの学習の行（使っていない銘柄・一覧にない銘柄も読む）。
function oldLoadRowsQuery(featureSet: string, horizon: number, from: string, to: string, limit: number, activeOnly = true): RowsQuery {
  return {
    sql: `SELECT f.date, f.vector_json, l.up_label, l.down_label, l.wait_label, l.return_pct, l.max_return_pct, l.min_return_pct
      FROM ml_feature_vectors_v2 f
      INNER JOIN ml_short_labels l ON l.ticker = f.ticker AND l.date = f.date
      ${activeOnly ? 'INNER JOIN ticker_universe u ON u.ticker = f.ticker AND u.active = 1' : ''}
      WHERE f.feature_set = ? AND l.horizon_days = ? AND f.date >= ? AND f.date < ?
      ${sampleOrderSql('f.ticker', 'f.date')}
      LIMIT ?`,
    args: [featureSet, horizon, from, to, limit],
  }
}
const OLD_MAX_LABEL_DATE = `SELECT MAX(l.date) AS date FROM ml_short_labels l INNER JOIN ticker_universe u ON u.ticker = l.ticker AND u.active = 1 WHERE l.horizon_days = ?`

const reader = (client: Client): ReadRows => async <T>(sql: string, args: Array<string | number>) =>
  (await client.execute({ sql, args })).rows.map((row) => ({ ...row })) as unknown as T[]

async function testRows(client: Client): Promise<number> {
  const read = reader(client)
  let cases = 0
  let rowsCompared = 0
  const folds: Array<[string, string]> = []
  for (let year = 2021; year <= 2026; year += 1) folds.push([START, `${year}-01-01`], [`${year}-01-01`, `${year + 1}-01-01`])
  folds.push(['2024-12-31', '2025-01-01'], ['2024-02-29', '2024-03-01'])
  for (const featureSet of [FEATURE_SET, FIXTURE_OTHER_SET]) {
    for (const horizon of [5, 10, 20]) {
      for (const [from, to] of folds) {
        for (const limit of [60000, 25000, 37, 11]) {
          const before = (await client.execute(oldLoadRowsQuery(featureSet, horizon, from, to, limit))).rows.map((row) => ({ ...row }))
          for (const chunk of [5000, 7, 1]) {
            const after = await loadWalkforwardRows(read, { featureSet, horizon, from, to, limit, chunk })
            assert.deepStrictEqual(after, before, `set=${featureSet} h=${horizon} ${from}..${to} limit=${limit} chunk=${chunk}`)
            cases += 1
          }
          rowsCompared += before.length
        }
      }
    }
  }
  assert.ok(rowsCompared > 50_000, `rows compared ${rowsCompared}`)
  for (const [from, to] of [['2024-01-01', '2025-01-01'], [START, '2026-01-01']]) {
    for (const limit of [5000, 37, -1]) {
      const before = (await client.execute(oldLoadRowsQuery(FEATURE_SET, 5, from, to, limit, false))).rows.map((row) => ({ ...row }))
      const after = await loadWalkforwardRows(read, { featureSet: FEATURE_SET, horizon: 5, from, to, limit, chunk: 7, activeOnly: false })
      assert.deepStrictEqual(after, before, `activeOnly=false ${from}..${to} limit=${limit}`)
      cases += 1
    }
  }
  const everyTicker = await loadWalkforwardRows(read, { featureSet: FEATURE_SET, horizon: 5, from: START, to: '2026-01-01', limit: -1, activeOnly: false })
  assert.ok(everyTicker.length > (await loadWalkforwardRows(read, { featureSet: FEATURE_SET, horizon: 5, from: START, to: '2026-01-01', limit: -1 })).length, 'activeOnly=false also reads inactive and unlisted tickers')
  // The order has ties on its first value (7203 and 7203.T; BRK-B and BRK.B differ) and the fixture has the awkward rows.
  const ties = await client.execute(`SELECT COUNT(*) AS n FROM (SELECT ${sampleKeySql('ticker', 'date')} AS v, date
    FROM ml_feature_vectors_v2 WHERE feature_set = ? GROUP BY v, date HAVING COUNT(*) > 1)`, [FEATURE_SET])
  assert.ok(Number(ties.rows[0].n) > 100, 'ties on the order value within one date')
  const all = await loadWalkforwardRows(read, { featureSet: FEATURE_SET, horizon: 5, from: START, to: '2026-01-01', limit: 100_000 })
  assert.ok(all.some((row) => row.date === '2024-12-31'), 'day 366')
  assert.ok(all.some((row) => row.vector_json === '[0.1, 0.2'), 'broken vector')
  assert.ok(all.some((row) => JSON.parse(row.vector_json).length === ML_PHYSICS_FEATURE_NAMES.length), 'full vectors')
  return cases
}

async function testLatestYear(file: string): Promise<void> {
  const client = createClient({ url: `file:${file}` })
  const latest = async (query: RowsQuery) => ((await client.execute(query)).rows[0]?.date as string | null | undefined) ?? null
  for (const horizon of [5, 10, 20]) {
    const old = await latest({ sql: OLD_MAX_LABEL_DATE, args: [horizon] })
    assert.equal(await latest(latestLabelDateQuery(horizon, 'ml_short_labels_horizon_idx')), old, `horizon ${horizon}`)
    assert.equal(await latest(latestLabelDateQuery(horizon)), old, `horizon ${horizon}, status index`)
  }
  const plan = async (query: RowsQuery) => (await client.execute({ sql: `EXPLAIN QUERY PLAN ${query.sql}`, args: query.args })).rows.map((row) => String(row.detail)).join(' | ')
  const latestPlan = await plan(latestLabelDateQuery(5, 'ml_short_labels_horizon_idx'))
  assert.match(latestPlan, /SEARCH l USING INDEX ml_short_labels_horizon_idx \(horizon_days=\?\)/, latestPlan)
  assert.doesNotMatch(latestPlan, /TEMP B-TREE/, latestPlan)
  client.close()
  // Without the index only status-evaluate creates, the query physics-evaluate uses still runs.
  const droppedFile = path.join(workDirectory, 'no-status-index.db')
  await buildPhysicsFixture(droppedFile, DAYS)
  const dropped = createClient({ url: `file:${droppedFile}` })
  await dropped.execute(`DROP INDEX ml_short_labels_horizon_date_ticker_idx`)
  const value = async (query: RowsQuery) => ((await dropped.execute(query)).rows[0]?.date as string | null | undefined) ?? null
  assert.equal(await value(latestLabelDateQuery(5, 'ml_short_labels_horizon_idx')), await value({ sql: OLD_MAX_LABEL_DATE, args: [5] }))
  dropped.close()
}

async function testPlansAndChanges(file: string): Promise<void> {
  const client = createClient({ url: `file:${file}` })
  const plans: string[] = []
  const recording: ReadRows = async <T>(sql: string, args: Array<string | number>) => {
    plans.push((await client.execute({ sql: `EXPLAIN QUERY PLAN ${sql}`, args })).rows.map((row) => String(row.detail)).join(' | '))
    return reader(client)<T>(sql, args)
  }
  await loadWalkforwardRows(recording, { featureSet: FEATURE_SET, horizon: 5, from: '2024-01-01', to: '2025-01-01', limit: 60000 })
  const [choose, fetch] = plans
  console.log(`plan step 1: ${choose}\nplan step 2: ${fetch}`)
  // Step 1 reads the feature rows from the index only (labels are read as the old query read them).
  assert.match(choose, /f USING COVERING INDEX ml_feature_vectors_v2_feature_ticker_date_idx/, choose)
  assert.match(fetch, /SCAN json_each[^|]*\| SEARCH f USING INDEX [^|]*\(ticker=\? AND date=\? AND feature_set=\?\) \| SEARCH l USING INDEX [^|]*\(ticker=\? AND date=\? AND horizon_days=\?\)/, fetch)
  const old = (await client.execute({ sql: `EXPLAIN QUERY PLAN ${oldLoadRowsQuery(FEATURE_SET, 5, '2024-01-01', '2025-01-01', 60000).sql}`, args: oldLoadRowsQuery(FEATURE_SET, 5, '2024-01-01', '2025-01-01', 60000).args })).rows.map((row) => String(row.detail)).join(' | ')
  assert.doesNotMatch(old, /f USING COVERING INDEX/, `the old query reads the table rows of f: ${old}`)

  // A chosen row that is gone (or changed key) by the time it is read stops the fold instead of returning other rows.
  let chosen: Array<{ ticker: string; date: string }> = []
  const changing: ReadRows = async <T>(sql: string, args: Array<string | number>) => {
    if (chosen.length > 0) await client.execute({ sql: `DELETE FROM ml_short_labels WHERE horizon_days = 5 AND ticker = ? AND date = ?`, args: [chosen[100].ticker, chosen[100].date] })
    const rows = await reader(client)<T>(sql, args)
    if (chosen.length === 0) chosen = rows as unknown as typeof chosen
    return rows
  }
  await assert.rejects(
    loadWalkforwardRows(changing, { featureSet: FEATURE_SET, horizon: 5, from: '2024-01-01', to: '2025-01-01', limit: 60000, chunk: 50 }),
    (error: Error) => error.message.includes(`${chosen[100].ticker}@${chosen[100].date} was chosen but not found`),
  )
  client.close()
}

function runPhysicsEvaluate(minTrainDays: string, protectedYears = '10') {
  return spawnSync(path.join(root, 'node_modules', '.bin', 'tsx'), ['scripts/batch-ml-physics-evaluate.ts'], {
    cwd: root,
    env: { ...process.env, SKIP_SCHEMA_ENSURE: '1', ML_PHYSICS_FEATURE_SET: FEATURE_SET, ML_PHYSICS_HORIZONS: '5,10', ML_PHYSICS_EVAL_START_YEAR: '2023',
      ML_PHYSICS_EVAL_TRAIN_LIMIT: '400', ML_PHYSICS_EVAL_VALIDATION_LIMIT: '150', ML_PHYSICS_EVAL_EPOCHS: '3',
      ML_PHYSICS_EVAL_MIN_TRAIN_ROWS: '1', ML_PHYSICS_EVAL_MIN_TRAIN_DAYS: minTrainDays, ML_PHYSICS_EVAL_THIN_PROTECTED_YEARS: protectedYears },
    encoding: 'utf8',
    timeout: 120_000,
  })
}

async function testWholeScript(dropIndexes: string[] = []): Promise<{ evaluations: Array<Record<string, unknown>>; output: string; stdout: string; stderr: string }> {
  // スクリプトを本当に動かして、各 fold の学習と確かめの行の数が、元の問い合わせで選んだ行（長さの合うベクトル）の数と同じこと。
  // 学習は、確かめの年の前の、先の本数ぶんの日付（ラベルの日付で数える）で止まる（scripts/test-walkforward-purge.ts）。
  // dropIndexes: the indexes the script names in INDEXED BY, removed first (a database where migrate never created them).
  await buildPhysicsFixture(runtimeDatabase, DAYS)
  if (dropIndexes.length > 0) {
    const setup = createClient({ url: `file:${runtimeDatabase}` })
    for (const index of dropIndexes) await setup.execute(`DROP INDEX ${index}`)
    setup.close()
  }
  const first = runPhysicsEvaluate('1')
  assert.equal(first.status, 0, `${first.stdout}\n${first.stderr}`)
  const client = createClient({ url: `file:${runtimeDatabase}` })
  const purgedEnd = async (horizon: number, cut: string): Promise<string | null> => {
    const dates = (await client.execute({ sql: `SELECT DISTINCT date FROM ml_short_labels WHERE horizon_days = ? AND date < ? ORDER BY date`, args: [horizon, cut] })).rows
    return dates.length >= horizon ? String(dates[dates.length - horizon].date) : null
  }
  const evaluations = (await client.execute(`SELECT horizon_days, direction, train_end_date, validation_start_date, validation_end_date, sample_count, metrics_json FROM ml_model_evaluations ORDER BY 1, 3, 2`)).rows
  const full = (rows: Array<Record<string, unknown>>) => rows.filter((row) => {
    try { return JSON.parse(String(row.vector_json)).length === ML_PHYSICS_FEATURE_NAMES.length } catch { return false }
  }).length
  let folds = 0
  for (const horizon of [5, 10]) {
    const latest = (await client.execute({ sql: OLD_MAX_LABEL_DATE, args: [horizon] })).rows[0].date as string
    for (let year = 2023; year <= Number(latest.slice(0, 4)); year += 1) {
      const end = await purgedEnd(horizon, `${year}-01-01`)
      const train = end ? full((await client.execute(oldLoadRowsQuery(FEATURE_SET, horizon, START, end, 400))).rows.map((r) => ({ ...r }))) : 0
      const validation = full((await client.execute(oldLoadRowsQuery(FEATURE_SET, horizon, `${year}-01-01`, `${year + 1}-01-01`, 150))).rows.map((r) => ({ ...r })))
      if (train > 0 && validation > 0) folds += 1
    }
  }
  assert.ok(folds >= 5, `folds ${folds}`)
  assert.equal(evaluations.length, folds * 3, 'every fold × up/down/wait')
  for (const row of evaluations) {
    const horizon = Number(row.horizon_days)
    const metrics = JSON.parse(String(row.metrics_json)) as { trainSamples: number; validationSamples: number }
    assert.equal(row.train_end_date, await purgedEnd(horizon, String(row.validation_start_date)), `train end h=${horizon} ${row.validation_start_date}`)
    const train = (await client.execute(oldLoadRowsQuery(FEATURE_SET, horizon, START, String(row.train_end_date), 400))).rows.map((r) => ({ ...r }))
    const validation = (await client.execute(oldLoadRowsQuery(FEATURE_SET, horizon, String(row.validation_start_date), String(row.validation_end_date), 150))).rows.map((r) => ({ ...r }))
    assert.equal(metrics.trainSamples, full(train), `train h=${horizon} ${row.train_end_date}`)
    assert.equal(metrics.validationSamples, full(validation), `validation h=${horizon} ${row.validation_start_date}`)
    assert.equal(Number(row.sample_count), full(validation))
  }
  const evaluated = evaluations.map((row) => ({ ...row }))
  // A floor no fold reaches: every fold is thin. Keeping back the newest 2 years (2024-2025), 2023 is old (its rows would
  // be removed at the end) but 2024 is broken data: the run fails and removes no row, 2023's included. With no year kept
  // back, no fold is evaluated and the rows of the run above are removed. (Once, on the database with the indexes.)
  if (dropIndexes.length === 0) {
    await client.execute(`INSERT INTO ml_model_evaluations (evaluation_id, model_type, direction, horizon_days, evaluation_date, metrics_json) VALUES ('other:keep', 'other', 'up', 5, '2024-01-01', '{}')`)
    const guarded = runPhysicsEvaluate('100000', '2')
    assert.notEqual(guarded.status, 0, guarded.stdout)
    assert.match(guarded.stderr, /horizon=5, year=2024 is thin, .* within the newest 2 years \(newest 2025\): stopped without removing any row/, guarded.stderr)
    assert.equal(Number((await client.execute(`SELECT COUNT(*) AS n FROM ml_model_evaluations`)).rows[0].n), evaluations.length + 1, 'no row is removed')
    const removed = runPhysicsEvaluate('100000', '0')
    assert.equal(removed.status, 0, `${removed.stdout}\n${removed.stderr}`)
    const thin = Number(/ml physics evaluate: (\d+) thin folds not evaluated, their earlier rows removed/.exec(removed.stdout)?.[1])
    assert.ok(thin >= folds, removed.stdout)
    const left = (await client.execute(`SELECT evaluation_id FROM ml_model_evaluations`)).rows.map((row) => row.evaluation_id)
    assert.deepEqual(left, ['other:keep'], 'thin folds remove their rows and only theirs')
  }
  client.close()
  return { evaluations: evaluated, output: `${first.stdout}\n${first.stderr}`, stdout: String(first.stdout), stderr: String(first.stderr) }
}

async function testWholeScriptWithoutIndexes(withIndexes: Array<Record<string, unknown>>): Promise<void> {
  // A database without the two indexes the script names: it reads without them (slower) and writes the same evaluations.
  const indexes = ['ml_feature_vectors_v2_feature_ticker_date_idx', 'ml_short_labels_horizon_idx']
  const { evaluations, output, stdout, stderr } = await testWholeScript(indexes)
  assert.deepStrictEqual(evaluations, withIndexes)
  // Not silently: on both streams (the job's .log and .err), at the start and again at the end.
  for (const stream of [stdout, stderr]) {
    for (const index of indexes) assert.match(stream, new RegExp(`\\[physics-evaluate\\] WARNING index ${index} is missing`), output)
    assert.match(stream, /\[physics-evaluate\] WARNING finished in [\d.]+ minutes without ml_feature_vectors_v2_feature_ticker_date_idx, ml_short_labels_horizon_idx/, output)
  }
}

async function main(): Promise<void> {
  const file = path.join(workDirectory, 'rows.db')
  await buildPhysicsFixture(file, DAYS)
  const client = createClient({ url: `file:${file}` })
  const cases = await testRows(client)
  client.close()
  await testPlansAndChanges(file)
  await testLatestYear(file)
  const { evaluations } = await testWholeScript()
  await testWholeScriptWithoutIndexes(evaluations)
  console.log(`physics evaluate rows test OK: cases=${cases}, plans, a change between the steps, latest year, whole script, without the indexes`)
}

main()
  .finally(() => fs.rmSync(workDirectory, { recursive: true, force: true }))
  .catch((error) => {
    console.error(error)
    process.exit(1)
  })
