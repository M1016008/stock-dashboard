// 切りの日をまたぐ行を学習から外す直し（2026-12-28 オーナー、計画は report-11）の試験。
// 1. purgedTrainEnd: 確かめの年の前の、先の本数ぶんの日付で学習が止まること（日付は表とは別に数える）。索引で引くこと。
// 2. scripts/batch-ml-evaluate.ts を小さな DB で本当に動かす: 学習の終わり・学習の行の数・ID の形、学習が薄い年は書かず、
//    前の回の同じ ID の行を回の最後に消し、ほかの行は残すこと。新しい年が薄いときは 1 行も消さずに失敗すること
//    （オーナー 12/28）。physics の側は scripts/test-physics-evaluate-rows.ts で見る。
// 表の形は lib/db/migrate.ts の写し（ticker_universe :125、ml_feature_vectors :2417、ml_training_labels :2442、
// ml_short_labels :2457、ml_model_evaluations :2536）。値は作ったもの。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createClient, type Client, type InValue } from '@libsql/client'
import { ML_FEATURE_NAMES } from '@/lib/backtest/ml'
import { purgedTrainEnd, trainSpan, walkforwardGuardSetting, type ReadRows } from '@/lib/ml/physics-walkforward-rows'
import { isolatedFixtureTarget, weekdays } from './lib/physics-walkforward-fixture'

if (process.env.STOCKBOARD_RUNTIME_SCOPE !== 'test' || !process.env.STOCKBOARD_DB_PATH) {
  throw new Error('Run with npm run test:walkforward-purge (the isolated test runtime)')
}
const root = process.cwd()
const runtimeDatabase = process.env.STOCKBOARD_DB_PATH
const workDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'walkforward-purge-'))
const DAYS = weekdays('2022-11-01', '2025-01-31')
const TICKERS = ['1301', '7203', '9984', 'AAPL']
const HORIZONS = [5, 20]
const OLD_IDS = ['up', 'down'].flatMap((direction) => [5, 20].map((horizon) => `walkforward_${direction}_h${horizon}_2023:2023-01-01:2024-01-01`))

const reader = (client: Client): ReadRows => async <T>(sql: string, args: Array<string | number>) =>
  (await client.execute({ sql, args })).rows.map((row) => ({ ...row })) as unknown as T[]

// The expected end, counted without SQL: the `horizon`-th last label date before `cut`, or null.
function expectedEnd(labelDates: string[], horizon: number, cut: string): string | null {
  const before = labelDates.filter((date) => date < cut)
  return before.length >= horizon ? before[before.length - horizon] : null
}

// Each ticker misses some days (so the calendar is the union), and a label needs `horizon` later bars of its ticker.
function labelRows(): Array<{ ticker: string; date: string; horizon: number }> {
  const rows: Array<{ ticker: string; date: string; horizon: number }> = []
  TICKERS.forEach((ticker, ti) => {
    const bars = DAYS.filter((_, di) => (ti * 3 + di) % 17 !== 0)
    for (const horizon of [1, ...HORIZONS, 200]) {
      bars.forEach((date, bi) => { if (bi + horizon < bars.length) rows.push({ ticker, date, horizon }) })
    }
  })
  return rows
}

async function testBoundary(): Promise<void> {
  const client = createClient({ url: `file:${path.join(workDirectory, 'labels.db')}` })
  await client.batch([
    `CREATE TABLE ml_short_labels (ticker TEXT NOT NULL, date TEXT NOT NULL, horizon_days INTEGER NOT NULL, label_json TEXT NOT NULL DEFAULT '{}', PRIMARY KEY (ticker, date, horizon_days))`,
    `CREATE INDEX ml_short_labels_date_idx ON ml_short_labels(date, horizon_days)`,
    `CREATE INDEX ml_short_labels_horizon_idx ON ml_short_labels(horizon_days, date)`,
    `CREATE TABLE ml_training_labels (ticker TEXT NOT NULL, date TEXT NOT NULL, horizon_days INTEGER NOT NULL, PRIMARY KEY (ticker, date, horizon_days))`,
    `CREATE INDEX ml_training_labels_date_idx ON ml_training_labels(date, horizon_days)`,
  ], 'write')
  const rows = labelRows()
  const statements = rows.flatMap(({ ticker, date, horizon }) => ['ml_short_labels', 'ml_training_labels'].map((table) => ({
    sql: `INSERT INTO ${table} (ticker, date, horizon_days) VALUES (?, ?, ?)`, args: [ticker, date, horizon] as InValue[],
  })))
  await client.batch(statements, 'write')
  let cases = 0
  for (const labels of ['ml_short_labels', 'ml_training_labels'] as const) {
    for (const horizon of [1, ...HORIZONS, 200]) {
      const dates = [...new Set(rows.filter((row) => row.horizon === horizon).map((row) => row.date))].sort()
      for (const cut of ['2022-11-15', '2023-01-01', '2023-06-01', '2024-01-01', '2025-01-01']) {
        const end = await purgedTrainEnd(reader(client), { labels, horizon, cut })
        assert.equal(end, expectedEnd(dates, horizon, cut), `${labels} h${horizon} ${cut}`)
        cases += 1
      }
    }
    // One index seek per step: no scan of the table and no sort.
    const plan = (await client.execute({ sql: `EXPLAIN QUERY PLAN SELECT date FROM ${labels} WHERE horizon_days = ? AND date < ? ORDER BY date DESC LIMIT 1`, args: [5, '2024-01-01'] }))
      .rows.map((row) => String(row.detail)).join(' | ')
    assert.match(plan, /USING (COVERING )?INDEX/, `${labels}: ${plan}`)
    assert.doesNotMatch(plan, /TEMP B-TREE/, `${labels}: ${plan}`)
  }
  assert.equal(await purgedTrainEnd(reader(client), { labels: 'ml_short_labels', horizon: 5, cut: '2022-11-02' }), null, 'fewer label dates than the horizon')
  client.close()
  assert.ok(cases >= 40)
  assert.deepEqual(trainSpan([{ date: 'a' }, { date: 'a' }, { date: 'b' }], { rows: 3, days: 2 }), { rows: 3, days: 2, thin: false })
  assert.equal(trainSpan([{ date: 'a' }, { date: 'a' }, { date: 'b' }], { rows: 4, days: 2 }).thin, true, 'too few rows')
  assert.equal(trainSpan([{ date: 'a' }, { date: 'a' }, { date: 'b' }], { rows: 3, days: 3 }).thin, true, 'too few dates')
}

function vectorJson(seed: number): string {
  return JSON.stringify(ML_FEATURE_NAMES.map((_, k) => Number((((seed * 7919 + k * 104729) % 1000) / 500 - 1).toFixed(3))))
}

async function buildClassicFixture(path_: string): Promise<void> {
  // #214 Codex 1: it deletes the file, so only inside the isolated test root (a wrong STOCKBOARD_DB_PATH is refused first).
  const file = isolatedFixtureTarget(path_, 'walkforward-purge fixture')
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${file}${suffix}`, { force: true })
  const client = createClient({ url: `file:${file}` })
  await client.batch([
    `CREATE TABLE ticker_universe (ticker TEXT PRIMARY KEY, name TEXT, active INTEGER NOT NULL DEFAULT 1, added_at INTEGER NOT NULL DEFAULT (unixepoch()))`,
    `CREATE TABLE ml_feature_vectors (ticker TEXT NOT NULL, date TEXT NOT NULL, stage_code TEXT, feature_json TEXT NOT NULL,
      vector_json TEXT NOT NULL, computed_at INTEGER NOT NULL DEFAULT (unixepoch()), PRIMARY KEY (ticker, date))`,
    `CREATE INDEX ml_feature_vectors_date_idx ON ml_feature_vectors(date)`,
    `CREATE TABLE ml_training_labels (ticker TEXT NOT NULL, date TEXT NOT NULL, horizon_days INTEGER NOT NULL, return_pct REAL,
      max_return_pct REAL, min_return_pct REAL, up_label INTEGER NOT NULL DEFAULT 0, down_label INTEGER NOT NULL DEFAULT 0,
      reward_score REAL, label_json TEXT, computed_at INTEGER NOT NULL DEFAULT (unixepoch()), PRIMARY KEY (ticker, date, horizon_days))`,
    `CREATE INDEX ml_training_labels_date_idx ON ml_training_labels(date, horizon_days)`,
    `CREATE TABLE ml_model_evaluations (evaluation_id TEXT PRIMARY KEY, model_name TEXT, model_type TEXT NOT NULL, direction TEXT NOT NULL,
      horizon_days INTEGER NOT NULL, evaluation_date TEXT NOT NULL, train_start_date TEXT, train_end_date TEXT, validation_start_date TEXT,
      validation_end_date TEXT, sample_count INTEGER NOT NULL DEFAULT 0, precision_at_20 REAL, precision_at_50 REAL, precision_at_80 REAL,
      hit_rate REAL, median_return_pct REAL, avg_return_pct REAL, max_drawdown_pct REAL, metrics_json TEXT NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()))`,
  ], 'write')
  const statements: Array<{ sql: string; args: InValue[] }> = TICKERS.map((ticker) => ({
    sql: `INSERT INTO ticker_universe (ticker, active) VALUES (?, ?)`, args: [ticker, ticker === '9984' ? 0 : 1],
  }))
  let seed = 0
  const labels = labelRows()
  for (const { ticker, date } of labels.filter((row) => row.horizon === 1)) {
    seed += 1
    // A short vector is read but not trained on.
    statements.push({ sql: `INSERT INTO ml_feature_vectors (ticker, date, feature_json, vector_json) VALUES (?, ?, '{}', ?)`, args: [ticker, date, seed % 29 === 0 ? '[1,2]' : vectorJson(seed)] })
  }
  for (const { ticker, date, horizon } of labels.filter((row) => HORIZONS.includes(row.horizon))) {
    const r = ((date.charCodeAt(9) * 31 + ticker.charCodeAt(0) * 7 + horizon) % 100) / 10 - 5
    statements.push({
      sql: `INSERT INTO ml_training_labels (ticker, date, horizon_days, return_pct, max_return_pct, min_return_pct, up_label, down_label) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [ticker, date, horizon, r, Math.abs(r) + 1, -Math.abs(r) - 1, r > 1 ? 1 : 0, r < -1 ? 1 : 0],
    })
  }
  // A row of the fold that will be thin, as an earlier run (before the purge) wrote it, and a row of another evaluation.
  const metrics = '{}'
  for (const id of [...OLD_IDS, 'objective_enhanced_holdout:keep']) {
    statements.push({ sql: `INSERT INTO ml_model_evaluations (evaluation_id, model_type, direction, horizon_days, evaluation_date, metrics_json) VALUES (?, 'old', 'up', 20, '2024-01-01', ?)`, args: [id, metrics] })
  }
  await client.batch(statements, 'write')
  client.close()
}

function runClassic(floorDays: string, protectedYears: string) {
  return spawnSync(path.join(root, 'node_modules', '.bin', 'tsx'), ['scripts/batch-ml-evaluate.ts'], {
    cwd: root,
    env: { ...process.env, SKIP_SCHEMA_ENSURE: '1', ML_HORIZONS: HORIZONS.join(','), ML_EVAL_START_YEAR: '2023', ML_EVAL_TRAIN_START_DATE: '1900-01-01',
      ML_EVAL_TRAIN_LIMIT: '100000', ML_EVAL_VALIDATION_LIMIT: '100000', ML_EVAL_EPOCHS: '2', ML_EVAL_MIN_TRAIN_ROWS: '1', ML_EVAL_MIN_TRAIN_DAYS: floorDays,
      ML_EVAL_THIN_PROTECTED_YEARS: protectedYears },
    encoding: 'utf8',
    timeout: 120_000,
  })
}

async function testClassicNewestYearThin(): Promise<void> {
  // 400 日の床では h5 の 2023 年（約 39 日、古い年）も 2024 年（約 300 日）も薄い。新しい 2 年（2024・2025）は消してよい年ではないので、
  // 2024 年で失敗する。先に見つけた 2023 年の前の行も、消さずに残る。
  await buildClassicFixture(runtimeDatabase)
  const result = runClassic('400', '2')
  assert.notEqual(result.status, 0, result.stdout)
  assert.match(result.stderr, /fold horizon=5, year=2024 is thin, .* within the newest 2 years \(newest 2025\): stopped without removing any row/, result.stderr)
  const client = createClient({ url: `file:${runtimeDatabase}` })
  const left = (await client.execute(`SELECT evaluation_id FROM ml_model_evaluations ORDER BY evaluation_id`)).rows.map((row) => String(row.evaluation_id))
  assert.deepEqual(left, [...OLD_IDS, 'objective_enhanced_holdout:keep'].sort(), 'no row is removed')
  client.close()
}

async function testClassicScript(): Promise<void> {
  await buildClassicFixture(runtimeDatabase)
  // 2023 の h20 は学習が 2022-11 から 20 日前までの約 24 日だけ: 30 日の床で薄い年になる。h5 の 2023 は約 39 日。
  // 新しい 2 年（2024・2025）だけを守る: 2023 年は古い年なので、薄ければ前の行を消してよい。
  const result = runClassic('30', '2')
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  const stdout = result.stdout
  assert.match(stdout, /ml evaluate: 1 thin folds not evaluated, their earlier rows removed: h20\/2023 \(\d+ rows, \d+ days\)/, stdout)
  const client = createClient({ url: `file:${runtimeDatabase}` })
  const labelDates = async (horizon: number) => (await client.execute({ sql: `SELECT DISTINCT date FROM ml_training_labels WHERE horizon_days = ? ORDER BY date`, args: [horizon] })).rows.map((row) => String(row.date))
  const rows = (await client.execute(`SELECT * FROM ml_model_evaluations WHERE model_type = 'logistic_regression_v1_walkforward' ORDER BY evaluation_id`)).rows
  // Trained on the active tickers' full vectors with a label of the horizon in [from, to).
  const count = async (horizon: number, from: string, to: string, what = 'COUNT(*)') => Number((await client.execute({
    sql: `SELECT ${what} AS n FROM ml_feature_vectors f JOIN ml_training_labels l ON l.ticker = f.ticker AND l.date = f.date
          JOIN ticker_universe u ON u.ticker = f.ticker AND u.active = 1
          WHERE l.horizon_days = ? AND f.date >= ? AND f.date < ? AND f.vector_json <> '[1,2]'`,
    args: [horizon, from, to],
  })).rows[0].n)
  const thin: string[] = []
  let evaluated = 0
  for (const horizon of HORIZONS) {
    for (const year of [2023, 2024, 2025]) {
      const validation = await count(horizon, `${year}-01-01`, `${year + 1}-01-01`)
      const end = expectedEnd(await labelDates(horizon), horizon, `${year}-01-01`)
      const trainRows = end ? await count(horizon, '1900-01-01', end) : 0
      const trainDays = end ? await count(horizon, '1900-01-01', end, 'COUNT(DISTINCT f.date)') : 0
      for (const direction of ['up', 'down']) {
        const id = `walkforward_${direction}_h${horizon}_${year}:${year}-01-01:${year + 1}-01-01`
        const row = rows.find((item) => item.evaluation_id === id)
        if (validation === 0 || !end || trainRows < 1 || trainDays < 30) {
          assert.equal(row, undefined, `${id} is not evaluated`)
          continue
        }
        assert.ok(row, `the id keeps its form: ${id}`)
        assert.equal(row.train_end_date, end, `${id} train end`)
        assert.equal(row.validation_start_date, `${year}-01-01`)
        const metrics = JSON.parse(String(row.metrics_json)) as { trainSamples: number; trainDays: number; trainEndRule: string }
        assert.equal(metrics.trainSamples, trainRows, `${id} train rows`)
        assert.equal(metrics.trainDays, trainDays, `${id} train dates`)
        assert.equal(metrics.trainEndRule, 'purge_label_dates')
        assert.equal(Number(row.sample_count), validation, `${id} validation rows`)
        evaluated += 1
      }
      if (validation > 0 && (!end || trainRows < 1 || trainDays < 30)) thin.push(`h${horizon}/${year}`)
    }
  }
  assert.deepEqual(thin, ['h20/2023'], 'the fixture has one thin fold')
  assert.equal(rows.length, evaluated)
  assert.ok(evaluated >= 8, `evaluated ${evaluated}`)
  const kept = (await client.execute(`SELECT evaluation_id FROM ml_model_evaluations WHERE model_type <> 'logistic_regression_v1_walkforward'`)).rows.map((row) => row.evaluation_id)
  assert.deepEqual(kept, ['objective_enhanced_holdout:keep'], 'the thin fold\'s earlier rows are removed, other rows stay')
  client.close()
}

/** #214 Codex 1 and 4: the fixture deletes only inside the test root; the thin-fold settings are fixed outside the tests. */
async function testGuards(): Promise<void> {
  const outside = path.join(path.dirname(fs.realpathSync(process.env.STOCKBOARD_ISOLATION_ROOT!)), 'walkforward-purge-refused.db')
  await assert.rejects(buildClassicFixture(outside), /walkforward-purge fixture refuses/, 'Codex 1: a path outside the test root')
  assert.equal(fs.existsSync(outside), false)
  assert.equal(walkforwardGuardSetting('ML_EVAL_THIN_PROTECTED_YEARS', 10, {}), 10, 'unset: the fixed value')
  assert.throws(() => walkforwardGuardSetting('ML_EVAL_THIN_PROTECTED_YEARS', 10, { ML_EVAL_THIN_PROTECTED_YEARS: '0' }), /only the isolated test runtime/,
    'Codex 4: outside the isolated runtime, no lower value')
  assert.throws(() => walkforwardGuardSetting('ML_EVAL_THIN_PROTECTED_YEARS', 10, { ...process.env, ML_EVAL_THIN_PROTECTED_YEARS: 'ten' }), /whole number/,
    'Codex 4: a typo does not turn the guard off (NaN)')
  assert.equal(walkforwardGuardSetting('ML_EVAL_THIN_PROTECTED_YEARS', 10, { ...process.env, ML_EVAL_THIN_PROTECTED_YEARS: '0' }), 0)
  const run = runClassic('30', 'x')
  assert.notEqual(run.status, 0, 'Codex 4: the script stops on a bad setting')
  assert.match(`${run.stdout}${run.stderr}`, /ML_EVAL_THIN_PROTECTED_YEARS=x: fixed at 10/)
}

async function main(): Promise<void> {
  await testGuards()
  await testBoundary()
  await testClassicScript()
  await testClassicNewestYearThin()
  console.log('walk-forward purge test OK: guards (Codex 1, 4), boundary (2 label tables, 4 horizons, 5 cuts, index plans), classic script, thin fold, thin newest year')
}

main()
  .finally(() => fs.rmSync(workDirectory, { recursive: true, force: true }))
  .catch((error) => {
    console.error(error)
    process.exit(1)
  })
