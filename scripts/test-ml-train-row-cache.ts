// 週次を速くする直し 2 の試験: batch-ml-train の all_paged（7 つの先をまとめて学ぶ道）で、2 回目からの読み込みをその回だけの
// 一時ファイルからにしても、学習に渡す行の並び・値・ラベルと、モデルの数（64 ビットのまま）が元（aad6b3a）と同じこと。
// 小さな DB の表の形は lib/db/migrate.ts の写し（ml_feature_vectors :2417、ml_training_labels :2442、
// forward_extrema_date_coverage :2210、ohlcv_daily :173、ml_models :2476）。値は作ったもの: 半端な小数・とても小さい数と大きい数、壊れた JSON、数の足りない行、数でない要素、
// 欠けたラベル、先ごとに違う切りの日。元の問い合わせと行の回し方は、この試験の中にだけ残す。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createClient, type Client, type InValue } from '@libsql/client'
import { ML_FEATURE_NAMES } from '@/lib/backtest/ml'
import { createModelState, evaluateModelState, labelMapKey, minDate, parseVector, resetMetrics, updateModelState, type ModelState } from '@/lib/ml/online-logistic'
import { CACHE_FILE_NAME, freeSpaceSetting, planRowCache, RunRowCache, SKIP, verifyCopyProblem, type CachedRow } from '@/lib/ml/train-row-cache'
import { assertIsolatedRuntimeEnvironment } from '@/lib/runtime/isolation'

// The test deletes STOCKBOARD_DB_PATH (and -wal, -shm) and files next to it: only inside the temporary root of the isolated
// test runtime, compared by real paths (a symbolic link inside the root cannot lead outside it).
const isolationRoot = process.env.STOCKBOARD_ISOLATION_ROOT?.trim() ?? ''
if (assertIsolatedRuntimeEnvironment() !== 'test' || !process.env.STOCKBOARD_DB_PATH || !path.basename(isolationRoot).startsWith('stockboard-test-')
  || !path.resolve(process.env.STOCKBOARD_DB_PATH).startsWith(path.resolve(isolationRoot) + path.sep)) {
  throw new Error('Run with npm run test:ml-train-row-cache (the isolated test runtime)')
}
const root = process.cwd()
const folder = path.dirname(process.env.STOCKBOARD_DB_PATH)
fs.mkdirSync(folder, { recursive: true })
if (!fs.realpathSync(folder).startsWith(fs.realpathSync(isolationRoot) + path.sep)) {
  throw new Error(`test:ml-train-row-cache refuses ${folder}: outside the isolated test root`)
}
const HORIZONS = [5, 10, 20]
const PAGE_DATES = 7
const LR = 0.02
const EPOCHS = 3
const TICKERS = ['1301', '130A', '7203', '72030', 'AAPL', 'BRK.B', 'aapl', '9999']
const WIDTH = ML_FEATURE_NAMES.length

function weekdays(from: string, count: number): string[] {
  const days: string[] = []
  for (let t = Date.parse(`${from}T00:00:00Z`); days.length < count; t += 86_400_000) {
    const day = new Date(t)
    if (day.getUTCDay() !== 0 && day.getUTCDay() !== 6) days.push(day.toISOString().slice(0, 10))
  }
  return days
}
const DAYS = weekdays('2024-01-01', 90)
// The last day with labels, per horizon. The cut-off is the earlier of it and the market's (DAYS[89 - horizon]): 5 → 84, 10 → 70,
// 20 → 69; so 20-day labels run past their cut-off, and some rows train no model at all.
const LABEL_END: Record<number, number> = { 5: 88, 10: 70, 20: 88 }

function vectorJson(ti: number, di: number): string {
  if (ti === 2 && di === 40) return '[0.1, 0.2'
  if (ti === 3 && di === 41) return JSON.stringify(Array.from({ length: WIDTH - 1 }, () => 0.5))
  const odd = [1 / 3, 0.1 + 0.2, 5e-324, 1e-300, -2.5e10, 1.7976931348623157e308 / 1e300]
  return JSON.stringify(Array.from({ length: WIDTH }, (_, k) => {
    if (ti === 4 && di === 42 && k === 3) return 'abc'
    if (ti === 4 && di === 42 && k === 4) return null
    const seed = (ti * 7919 + di * 104729 + k * 1299709) % 1000003
    return k < odd.length && seed % 5 === 0 ? odd[k] : (seed / 1000003 - 0.5) * (k % 4 === 0 ? 3.7 : 0.9)
  }))
}

async function buildFixture(file: string): Promise<void> {
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${file}${suffix}`, { force: true })
  const client = createClient({ url: `file:${file}` })
  await client.batch([
    `CREATE TABLE ml_feature_vectors (ticker TEXT NOT NULL, date TEXT NOT NULL, stage_code TEXT, feature_json TEXT NOT NULL,
      vector_json TEXT NOT NULL, computed_at INTEGER NOT NULL DEFAULT (unixepoch()), PRIMARY KEY (ticker, date))`,
    `CREATE INDEX ml_feature_vectors_date_idx ON ml_feature_vectors(date)`,
    `CREATE TABLE ml_training_labels (ticker TEXT NOT NULL, date TEXT NOT NULL, horizon_days INTEGER NOT NULL, return_pct REAL,
      max_return_pct REAL, min_return_pct REAL, up_label INTEGER NOT NULL DEFAULT 0, down_label INTEGER NOT NULL DEFAULT 0,
      reward_score REAL, label_json TEXT, computed_at INTEGER NOT NULL DEFAULT (unixepoch()), PRIMARY KEY (ticker, date, horizon_days))`,
    `CREATE INDEX ml_training_labels_date_idx ON ml_training_labels(date, horizon_days)`,
    `CREATE TABLE forward_extrema_date_coverage (horizon_days INTEGER NOT NULL, date TEXT NOT NULL,
      updated_at INTEGER NOT NULL DEFAULT (unixepoch()), PRIMARY KEY (horizon_days, date))`,
    `CREATE TABLE ohlcv_daily (ticker TEXT NOT NULL, date TEXT NOT NULL, open REAL NOT NULL, high REAL NOT NULL, low REAL NOT NULL,
      close REAL NOT NULL, volume INTEGER NOT NULL, PRIMARY KEY (ticker, date))`,
    `CREATE TABLE ml_models (model_name TEXT PRIMARY KEY, model_type TEXT NOT NULL, direction TEXT NOT NULL, horizon_days INTEGER NOT NULL,
      feature_names_json TEXT NOT NULL, weights_json TEXT NOT NULL, intercept REAL NOT NULL DEFAULT 0, metrics_json TEXT NOT NULL,
      trained_at INTEGER NOT NULL DEFAULT (unixepoch()))`,
  ], 'write')
  const statements: Array<{ sql: string; args: InValue[] }> = []
  // Inserted in reverse, so that the table's order is not the order the queries ask for.
  for (const [di, date] of [...DAYS.entries()].reverse()) {
    statements.push({ sql: `INSERT INTO ohlcv_daily VALUES ('1301', ?, 1, 1, 1, 1, 1)`, args: [date] })
    for (const [ti, ticker] of [...TICKERS.entries()].reverse()) {
      if ((ti * 5 + di) % 13 === 0) continue
      statements.push({ sql: `INSERT INTO ml_feature_vectors (ticker, date, feature_json, vector_json) VALUES (?, ?, '{}', ?)`, args: [ticker, date, vectorJson(ti, di)] })
      for (const horizon of HORIZONS) {
        if (di > LABEL_END[horizon] || (ti + di + horizon) % 9 === 0) continue
        statements.push({ sql: `INSERT INTO ml_training_labels (ticker, date, horizon_days, up_label, down_label) VALUES (?, ?, ?, ?, ?)`,
          args: [ticker, date, horizon, (ti * di + horizon) % 3 === 0 ? 1 : 0, (ti + di * horizon) % 4 === 0 ? 1 : 0] })
      }
    }
    for (const horizon of HORIZONS) {
      if (di <= LABEL_END[horizon] && (di + horizon) % 11 !== 0) statements.push({ sql: `INSERT INTO forward_extrema_date_coverage (horizon_days, date) VALUES (?, ?)`, args: [horizon, date] })
    }
  }
  await client.batch(statements, 'write')
  client.close()
}

// aad6b3a の scripts/batch-ml-train.ts（confirmedCutoffDate :86-108、ページの問い合わせ :243-275、forEachMultiHorizonPage :277-323、
// trainAllHorizonsPaged :393-424）の写し。学習に渡す行ごとに、先・ラベル・数（64 ビット）を sha256 に入れる。
async function oldDigests(file: string): Promise<string[]> {
  const client = createClient({ url: `file:${file}` })
  const one = async (sql: string, args: InValue[] = []) => (await client.execute({ sql, args })).rows[0]?.date as string | null
  const latest = await one(`SELECT MAX(date) AS date FROM ml_feature_vectors`)
  const states: Array<{ horizon: number; end: string; up: ModelState; down: ModelState }> = []
  for (const horizon of HORIZONS) {
    const market = await one(`SELECT MIN(date) AS date FROM (SELECT DISTINCT date FROM ohlcv_daily WHERE date <= ? ORDER BY date DESC LIMIT ?)`, [latest, horizon + 1])
    const label = await one(`SELECT MAX(date) AS date FROM ml_training_labels WHERE horizon_days = ?`, [horizon])
    states.push({ horizon, end: minDate(null, market, label)!, up: createModelState(WIDTH), down: createModelState(WIDTH) })
  }
  const maxEnd = states.map((state) => state.end).sort().at(-1)!
  const dates = (await client.execute({ sql: `SELECT DISTINCT date FROM forward_extrema_date_coverage WHERE horizon_days IN (?, ?, ?) AND date >= ? AND date <= ? ORDER BY date ASC`,
    args: [...HORIZONS, '1900-01-01', maxEnd] })).rows.map((row) => String(row.date))
  const pass = async (onRow: (state: (typeof states)[number], row: { vector: number[]; up: number; down: number }) => void) => {
    const hash = createHash('sha256')
    for (let offset = 0; offset < dates.length; offset += PAGE_DATES) {
      const page = dates.slice(offset, offset + PAGE_DATES)
      const marks = page.map(() => '?').join(', ')
      const features = (await client.execute({ sql: `SELECT ticker, date, vector_json FROM ml_feature_vectors WHERE date IN (${marks}) ORDER BY date ASC, ticker ASC`, args: page })).rows
      const labels = (await client.execute({ sql: `SELECT ticker, date, horizon_days, up_label, down_label FROM ml_training_labels WHERE horizon_days IN (?, ?, ?) AND date IN (${marks})`, args: [...HORIZONS, ...page] })).rows
      const byKey = new Map<string, Map<number, Record<string, unknown>>>()
      for (const label of labels) {
        const key = labelMapKey(String(label.ticker), String(label.date))
        byKey.set(key, (byKey.get(key) ?? new Map()).set(Number(label.horizon_days), { ...label }))
      }
      for (const feature of features) {
        const vector = parseVector(String(feature.vector_json))
        if (vector.length !== WIDTH) continue
        const featureLabels = byKey.get(labelMapKey(String(feature.ticker), String(feature.date)))
        if (!featureLabels) continue
        for (const state of states) {
          if (String(feature.date) > state.end) continue
          const label = featureLabels.get(state.horizon)
          if (!label) continue
          const row = { vector, up: label.up_label ? 1 : 0, down: label.down_label ? 1 : 0 }
          hash.update(`${state.horizon},${row.up},${row.down};`).update(new Uint8Array(Float64Array.from(row.vector).buffer))
          onRow(state, row)
        }
      }
    }
    return hash.digest('hex')
  }
  const lines: string[] = []
  for (let epoch = 1; epoch <= EPOCHS; epoch += 1) {
    lines.push(`epoch=${epoch}: ${await pass((state, row) => { updateModelState(state.up, row.vector, row.up, LR); updateModelState(state.down, row.vector, row.down, LR) })}`)
  }
  for (const state of states) { resetMetrics(state.up); resetMetrics(state.down) }
  lines.push(`evaluate: ${await pass((state, row) => { evaluateModelState(state.up, row.vector, row.up); evaluateModelState(state.down, row.vector, row.down) })}`)
  for (const state of states) {
    for (const [direction, model] of [['up', state.up], ['down', state.down]] as const) {
      const bits = Float64Array.from([...model.weights, model.intercept, model.samples, model.positives, model.correct])
      lines.push(`model horizon=${state.horizon} direction=${direction}: ${createHash('sha256').update(new Uint8Array(bits.buffer)).digest('hex')}`)
    }
  }
  client.close()
  return lines
}

/** Runs the script on a copy of the small database, at the path the isolated runtime pins. */
async function runScript(fixture: string, env: Record<string, string>) {
  const file = process.env.STOCKBOARD_DB_PATH!
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${file}${suffix}`, { force: true })
  fs.copyFileSync(fixture, file)
  const result = spawnSync(path.join(root, 'node_modules', '.bin', 'tsx'), ['scripts/batch-ml-train.ts'], {
    cwd: root,
    env: { ...process.env, USE_LOCAL_DB: '1', SKIP_SCHEMA_ENSURE: '1', ML_TRAIN_SAMPLE_MODE: 'all_paged', ML_TRAIN_LABEL_SOURCE: 'extrema',
      ML_TRAIN_LIMIT: '0', ML_TRAIN_START_DATE: '1900-01-01', ML_HORIZONS: HORIZONS.join(','), ML_TRAIN_PAGE_DATES: String(PAGE_DATES), ML_MODEL_VERSION: 't', ML_TRAIN_DIGEST: '1', ...env },
    encoding: 'utf8',
    timeout: 120_000,
  })
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  const client = createClient({ url: `file:${file}` })
  const models = (await client.execute(`SELECT model_name, model_type, direction, horizon_days, feature_names_json, weights_json, intercept, metrics_json FROM ml_models ORDER BY model_name`)).rows.map((row) => ({ ...row }))
  client.close()
  const digests = result.stdout.split('\n').filter((line) => line.startsWith('ml train digest ')).map((line) => line.slice('ml train digest '.length))
  return { stdout: result.stdout, models, digests }
}

async function testWholeScript(): Promise<void> {
  const fixture = path.join(folder, 'fixture.db')
  await buildFixture(fixture)
  const expected = await oldDigests(fixture)
  const listing = () => fs.readdirSync(folder).filter((name) => !/\.db(-wal|-shm)?$/.test(name)).sort()
  const before = listing()
  const runs: Record<string, Awaited<ReturnType<typeof runScript>>> = {}
  for (const [name, env] of [['off', { ML_TRAIN_FEATURE_CACHE: '0' }], ['on', {}]] as const) {
    runs[name] = await runScript(fixture, env)
    assert.deepEqual(runs[name].digests, expected, `${name}: the rows given to the models and their exact numbers`)
    assert.deepEqual(listing(), before, `${name}: nothing left in the folder`)
  }
  assert.deepEqual(runs.on.models, runs.off.models)
  assert.equal(runs.off.models.length, HORIZONS.length * 2)
  assert.match(runs.off.stdout, /ml train cache: off \(ML_TRAIN_FEATURE_CACHE=0\)/)
  assert.ok(runs.on.stdout.includes(`ml train cache: on (${path.join(folder, CACHE_FILE_NAME)},`))
  const pages = Number(/page=\d+\/(\d+)/.exec(runs.on.stdout)![1])
  for (const [phase, hits] of [['epoch=1/3', 0], ['epoch=2/3', pages], ['epoch=3/3', pages], ['evaluate', pages]] as const) {
    assert.ok(runs.on.stdout.includes(`ml train multi ${phase}: pages from the run's file=${hits}/${pages}\n`), phase)
  }
  assert.ok(pages >= 10, `pages ${pages}`)
  console.log(`ml-train-row-cache: whole script, ${pages} pages, ${expected.length} digests the same as aad6b3a, cache off and on`)
}

async function testCache(): Promise<void> {
  const place = { file: path.join(folder, CACHE_FILE_NAME), floorBytes: 0, floorPercent: 0 }
  const odd = [1 / 3, 5e-324, -0.1, 1e308, -1e-300, Number.MIN_VALUE * 3, 0.1 + 0.2]
  const page = (seed: number, count = 5): CachedRow[] => Array.from({ length: count }, (_, row) => ({
    vector: Array.from({ length: WIDTH }, (_, k) => odd[(seed + row + k) % odd.length] * (k + 1)),
    marks: Uint8Array.from([SKIP, (seed + row) % 4, row % 2 ? SKIP : 3]),
  }))
  const same = (a: CachedRow[], b: CachedRow[]) => {
    assert.equal(a.length, b.length)
    a.forEach((row, index) => {
      assert.ok(row.vector.every((value, k) => Object.is(value, b[index].vector[k])))
      assert.deepEqual([...row.marks], [...b[index].marks])
    })
  }
  let version = 7
  let free = 10 ** 12
  const open = () => new RunRowCache(place, WIDTH, 3, async () => version, () => ({ bavail: free / 4096, bsize: 4096, blocks: 10 ** 12 / 4096 }))
  const loads: number[] = []
  const load = (seed: number) => async () => { loads.push(seed); return page(seed) }

  // Written once, read back with the same bits; the name is gone at once, and nothing is left after close. A file already
  // at the plain name is not this run's: it is kept. Two runs at once each have their own file.
  fs.writeFileSync(place.file, 'not the run\'s')
  let cache = open()
  const other = open()
  assert.equal(fs.readFileSync(place.file, 'utf8'), 'not the run\'s')
  fs.rmSync(place.file)
  same(await other.rows(1, async () => page(9)), page(9))
  same(await other.rows(1, async () => page(8)), page(9))
  other.close()
  same(await cache.rows(1, load(1)), page(1))
  same(await cache.rows(2, load(2)), page(2))
  same(await cache.rows(1, load(1)), page(1))
  same(await cache.rows(2, load(2)), page(2))
  assert.deepEqual([loads.splice(0), cache.hits, cache.reason], [[1, 2], 2, null])
  // A changed byte: the page is read from the database, and so is every page after.
  fs.writeSync(cache.fd, Buffer.from([0xab]), 0, 1, 17)
  same(await cache.rows(1, load(1)), page(1))
  same(await cache.rows(2, load(2)), page(2))
  assert.deepEqual([loads.splice(0), cache.reason], [[1, 2], 'read: CRC differs'])
  cache.close()

  // The database changes: from then on, every page from the database.
  cache = open()
  await cache.rows(1, load(1))
  version = 8
  await cache.rows(1, load(1))
  await cache.rows(2, load(2))
  await cache.rows(2, load(2))
  assert.deepEqual([loads.splice(0), cache.reason], [[1, 1, 2, 2], 'the database changed during the run'])
  cache.close()

  // Too little free space: no page written after that, the pages written before are still read.
  cache = open()
  await cache.rows(1, load(1))
  free = 1_000
  await cache.rows(2, load(2))
  await cache.rows(1, load(1))
  await cache.rows(2, load(2))
  assert.deepEqual([loads.splice(0), cache.hits, cache.reason], [[1, 2, 2], 1, null])
  cache.close()
  free = 10 ** 12

  // A row of another size: the file is no longer used.
  cache = open()
  await cache.rows(1, async () => [{ vector: [1, 2], marks: Uint8Array.from([1, 1, 1]) }])
  assert.equal(cache.reason, 'write: row of another size')
  cache.close()
  assert.deepEqual(fs.readdirSync(folder).filter((name) => name.includes('ml-train-cache')), [])

  // Where the file may go: never on the internal disk, never without the storage check (a fake external volume fails it).
  const reason = (dbPath: string, env: Record<string, string | undefined>) => {
    const plan = planRowCache(dbPath, env as NodeJS.ProcessEnv)
    return plan.file ?? plan.reason
  }
  assert.equal(reason(process.env.STOCKBOARD_DB_PATH!, { ML_TRAIN_FEATURE_CACHE: '0' }), 'ML_TRAIN_FEATURE_CACHE=0')
  for (const bad of [{ STOCK_DATA_MIN_FREE_BYTES: 'abc' }, { STOCK_DATA_MIN_FREE_BYTES: '-1' }, { STOCK_DATA_MIN_FREE_PERCENT: '101' }, { STOCK_DATA_MIN_FREE_PERCENT: 'x' }]) {
    assert.equal(reason(process.env.STOCKBOARD_DB_PATH!, { ...process.env, ...bad }), 'invalid STOCK_DATA_MIN_FREE_BYTES or STOCK_DATA_MIN_FREE_PERCENT', JSON.stringify(bad))
  }
  assert.equal(reason('/Users/someone/dev/stock-dashboard/data/stockboard.db', {}), 'the database is not on an external volume')
  assert.match(reason('/Volumes/Fake Volume/StockBoard/stockboard.db', {}), /^storage check: /)
  assert.equal(reason(process.env.STOCKBOARD_DB_PATH!, { STOCKBOARD_RUNTIME_SCOPE: 'development' }), 'runtime scope development (not a stockboard-verify- copy)')
  assert.equal(reason(process.env.STOCKBOARD_DB_PATH!, { STOCKBOARD_RUNTIME_SCOPE: 'development', STOCKBOARD_ISOLATION_ROOT: path.join(folder, 'stockboard-verify-1') }),
    'runtime scope development (not a stockboard-verify- copy)')
  assert.equal(reason(process.env.STOCKBOARD_DB_PATH!, { STOCKBOARD_RUNTIME_SCOPE: 'preview' }), 'runtime scope preview')
  assert.equal(reason(process.env.STOCKBOARD_DB_PATH!, process.env), place.file)
  // Blank settings are the defaults, not 0.
  assert.deepEqual([freeSpaceSetting('', 5), freeSpaceSetting(' ', 5), freeSpaceSetting(undefined, 5), freeSpaceSetting('7', 5)], [5, 5, 5, 7])
  assert.match(reason('/private/tmp/elsewhere/stockboard.db', process.env), /^storage check: /)

  // The real-copy comparison's development root (OWC StockBoard Development/stockboard-verify-*), with a stand-in for the
  // OWC folder inside the test root: after realpath, only a stockboard-verify-<name> folder and a file below it pass.
  const base = path.join(folder, 'owc-dev')
  const made = (...parts: string[]) => { const dir = path.join(...parts); fs.mkdirSync(dir, { recursive: true }); return dir }
  const copy = made(base, 'stockboard-verify-20270103', 'new')
  const elsewhere = made(folder, 'elsewhere', 'new')
  fs.symlinkSync(path.join(folder, 'elsewhere'), path.join(base, 'stockboard-verify-link'))
  fs.symlinkSync(path.join(folder, 'elsewhere'), path.join(copy, 'data'))
  made(base, 'stockboard-verify-', 'new')
  made(base, 'stockboard-verifyx-1', 'new')
  made(`${base}-2`, 'stockboard-verify-1', 'new')
  const problem = (root: string | undefined, file = path.join(root ?? '/', 'stockboard.db')) => verifyCopyProblem(root, file, base)
  assert.equal(problem(copy), null)
  assert.equal(problem(path.join(base, 'stockboard-verify-20270103')), null)
  assert.equal(problem(path.join(base, 'stockboard-verify-link', 'new')), 'not a stockboard-verify- copy') // a link out of the folder
  assert.equal(problem(copy, path.join(copy, 'data', 'stockboard.db')), 'outside the isolation root') // the file's folder links out
  assert.equal(problem(copy, path.join(elsewhere, 'stockboard.db')), 'outside the isolation root')
  for (const root of [path.join(base, 'stockboard-verify-', 'new'), path.join(base, 'stockboard-verifyx-1', 'new'), path.join(`${base}-2`, 'stockboard-verify-1', 'new'),
    path.join(base, 'stockboard-verify-20270103', '..', '..', 'elsewhere'), base, 'stockboard-verify-1/new', undefined]) {
    assert.equal(problem(root), 'not a stockboard-verify- copy', String(root))
  }
  console.log('ml-train-row-cache: file cases ok')
}

async function main(): Promise<void> {
  await testCache()
  await testWholeScript()
  console.log('ml-train-row-cache: ok')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
