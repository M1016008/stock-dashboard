// batch-forward-extrema.ts を銘柄の区切りごとに子の処理へ分けても、書く行・値・日付の覆い（coverage）・batch_runs が元と同じこと。
// 区切りの途中で子が失敗したら全体が失敗し、次の回は続きの区切りから動いて、同じ結果になること。
// 区切りの設定・子が受ける銘柄・complete の行・子への SIGTERM・子が行の数を書くフォルダ（#211 の見直しの指摘）。
// 小さな DB の表の形は lib/db/migrate.ts（ensureSchema）、値は作ったもの。
// GOLDEN は、元のスクリプト（aad6b3a、1 つの処理で全銘柄）をこの DB で動かした結果の sha256。
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createClient } from '@libsql/client'
import { ensureSchema } from '@/lib/db/migrate'
import { assertIsolatedRuntimeEnvironment } from '@/lib/runtime/isolation'

// It deletes the database at STOCKBOARD_DB_PATH and files next to it: only inside the temporary root of the isolated test
// runtime, compared by real paths (a symbolic link inside the root cannot lead outside it).
const isolationRoot = process.env.STOCKBOARD_ISOLATION_ROOT?.trim() ?? ''
if (assertIsolatedRuntimeEnvironment() !== 'test' || !process.env.STOCKBOARD_DB_PATH || !path.basename(isolationRoot).startsWith('stockboard-test-')
  || !path.resolve(process.env.STOCKBOARD_DB_PATH).startsWith(path.resolve(isolationRoot) + path.sep)) {
  throw new Error('Run with npm run test:forward-extrema-chunks (the isolated test runtime)')
}
fs.mkdirSync(path.dirname(process.env.STOCKBOARD_DB_PATH), { recursive: true })
if (!fs.realpathSync(path.dirname(process.env.STOCKBOARD_DB_PATH)).startsWith(fs.realpathSync(isolationRoot) + path.sep)) {
  throw new Error('test:forward-extrema-chunks refuses STOCKBOARD_DB_PATH outside the isolated test root')
}
// The database files themselves must not be links out of the root either (Codex 12/30): SQLite would open the target.
for (const suffix of ['', '-wal', '-shm']) {
  // A symbolic link, or a hard link (more than one name for the file, Codex 12/30), could share a file outside the root.
  const stat = fs.lstatSync(`${process.env.STOCKBOARD_DB_PATH}${suffix}`, { throwIfNoEntry: false })
  if (stat && (stat.isSymbolicLink() || stat.nlink > 1)) {
    throw new Error(`test:forward-extrema-chunks refuses STOCKBOARD_DB_PATH${suffix}: a symbolic or hard link`)
  }
}
const root = process.cwd()
const database = process.env.STOCKBOARD_DB_PATH
const checkpoints = fs.mkdtempSync(path.join(os.tmpdir(), 'forward-extrema-checkpoints-'))
const ACTIVE = Array.from({ length: 12 }, (_, i) => `T${String(i).padStart(5, '0')}`)

// 米国株の週次（incremental）、日本株の日次に近い形（incremental 切・model_labels あり）、全期間の道（使っていない銘柄も）。
const MODES = {
  weekly: { BACKTEST_RECENT_DAYS: '60', FORWARD_EXTREMA_ACTIVE_ONLY: '1', FORWARD_EXTREMA_INCREMENTAL_UPSERT: '1', FORWARD_EXTREMA_WRITE_MODEL_LABELS: '0' },
  daily: { BACKTEST_RECENT_DAYS: '60', FORWARD_EXTREMA_ACTIVE_ONLY: '1', FORWARD_EXTREMA_INCREMENTAL_UPSERT: '0', FORWARD_EXTREMA_WRITE_MODEL_LABELS: '1' },
  baseline: { BACKTEST_RECENT_DAYS: '0', FORWARD_EXTREMA_ACTIVE_ONLY: '0', FORWARD_EXTREMA_INCREMENTAL_UPSERT: '0', FORWARD_EXTREMA_WRITE_MODEL_LABELS: '0' },
} as const
type Mode = keyof typeof MODES
const GOLDEN: Record<Mode, string> = {
  weekly: '08d2a69bec6083a686b9c5dd2e8bd49ad2c3905c1da3296aa5d5384403ede705',
  daily: '88e55b24e0ee6d7fbfec4a768fbf76d731c90d7d0a503250ff3e46e033218a18',
  baseline: '0065e973d962b8edc08a739a988666f64a15fe13fab69dac19b08f68f7d16611',
}

function weekdays(from: string, count: number): string[] {
  const out: string[] = []
  for (const day = new Date(`${from}T00:00:00Z`); out.length < count; day.setUTCDate(day.getUTCDate() + 1)) {
    if (day.getUTCDay() !== 0 && day.getUTCDay() !== 6) out.push(day.toISOString().slice(0, 10))
  }
  return out
}

async function buildFixture(failOn?: string): Promise<void> {
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${database}${suffix}`, { force: true })
  fs.rmSync(checkpoints, { recursive: true, force: true })
  fs.mkdirSync(path.dirname(database), { recursive: true })
  const client = createClient({ url: `file:${database}` })
  await ensureSchema(client)
  let seed = 20261228
  const next = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return seed / 2147483648
  }
  const statements: Array<{ sql: string; args: Array<string | number> }> = []
  // A00000 は使っているが日足なし、X00000 は使っていない（全期間の道では入る）。
  for (const [ticker, active] of [...ACTIVE.map((t) => [t, 1] as const), ['A00000', 1] as const, ['X00000', 0] as const]) {
    statements.push({ sql: 'INSERT INTO ticker_universe (ticker, name, active) VALUES (?, ?, ?)', args: [ticker, ticker, active] })
  }
  for (const [index, ticker] of [...ACTIVE, 'X00000'].entries()) {
    // T00003 は 150 日だけ（200 日の先は埋まらない）、T00005 は途中に 4 週の穴、ほかは長さを少しずつ変える。
    let days = weekdays(index % 2 === 0 ? '2024-01-02' : '2024-02-12', ticker === 'T00003' ? 150 : 420 - index * 9)
    if (ticker === 'T00005') days = days.filter((day) => day < '2024-09-02' || day >= '2024-09-30')
    let price = 20 + next() * 80
    for (const day of days) {
      const open = price
      const close = Math.max(0.5, price * (1 + (next() - 0.5) * 0.08))
      statements.push({
        sql: 'INSERT INTO ohlcv_daily (ticker, date, open, high, low, close, volume) VALUES (?, ?, ?, ?, ?, ?, ?)',
        args: [ticker, day, open, Math.max(open, close) * (1 + next() * 0.03), Math.min(open, close) * (1 - next() * 0.03), close, Math.floor(next() * 1e7)],
      })
      price = close
    }
  }
  // 前の回の行：古い日付（直近だけの回では残る）と、直近の日付の古い値（書き換わる）。
  for (const [ticker, date] of [['T00001', '2023-06-01'], ['X00000', '2023-06-01'], ['T00002', '2025-03-03'], ['T00002', '2025-03-04']]) {
    for (const horizon of [5, 20]) {
      statements.push({
        sql: `INSERT INTO forward_extrema (ticker, date, horizon_days, return_pct, hit_10, hit_20, hit_40, computed_at) VALUES (?, ?, ?, 99, 1, 1, 1, 0)`,
        args: [ticker, date, horizon],
      })
      statements.push({ sql: 'INSERT OR IGNORE INTO forward_extrema_date_coverage (horizon_days, date, updated_at) VALUES (?, ?, 0)', args: [horizon, date] })
    }
  }
  await client.batch(statements, 'write')
  if (failOn) {
    await client.execute(`CREATE TRIGGER fext_fail BEFORE INSERT ON forward_extrema WHEN NEW.ticker = '${failOn}'
      BEGIN SELECT RAISE(ABORT, 'forward_extrema test failure'); END`)
  }
  client.close()
}

// stdout だけで数える（子の出力も同じ stdout に出る）。運用はログの complete の行を数えるので、complete は親の 1 回だけ。
const completeLines = (stdout: string) => stdout.match(/^forward_extrema complete: \d+ rows$/gm)?.length ?? 0
const chunkDoneLines = (stdout: string) => stdout.match(/^forward_extrema chunk done: \d+ rows$/gm)?.length ?? 0

const BASE_ENV = {
  FORWARD_EXTREMA_START_DATE: '1900-01-01',
  FORWARD_EXTREMA_HORIZONS: '5,10,20,40,60,90,200',
  FORWARD_EXTREMA_PROGRESS_EVERY: '4',
  FORWARD_EXTREMA_WRITE_BATCH_TICKERS: '2',
  FORWARD_EXTREMA_RESUME: '1',
  STOCKBOARD_CHECKPOINT_DIR: checkpoints,
}

function run(env: Record<string, string>): { status: number | null; output: string; stdout: string } {
  const result = spawnSync(path.join(root, 'node_modules', '.bin', 'tsx'), ['scripts/batch-forward-extrema.ts'], {
    cwd: root,
    env: { ...process.env, ...BASE_ENV, ...env },
    encoding: 'utf8',
    timeout: 180_000,
  })
  return { status: result.status, output: `${result.stdout}\n${result.stderr}`, stdout: result.stdout }
}

type Started = { pid: number; stdout: () => string; stderr: () => string; exited: () => boolean; done: Promise<{ status: number | null; output: string }> }

/** Starts the tool without waiting, as node with this test's tsx loader (as the driver starts its children): its PID is the driver's. */
function start(env: Record<string, string>): Started {
  const driver = spawn(process.execPath, [...process.execArgv, 'scripts/batch-forward-extrema.ts'], {
    cwd: root,
    env: { ...process.env, ...BASE_ENV, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  let exited = false
  driver.stdout?.on('data', (chunk) => { stdout += chunk })
  driver.stderr?.on('data', (chunk) => { stderr += chunk })
  driver.once('exit', () => { exited = true })
  const done = new Promise<{ status: number | null; output: string }>((resolve) => {
    driver.once('close', (status) => resolve({ status, output: `${stdout}\n${stderr}` }))
  })
  return { pid: driver.pid ?? 0, stdout: () => stdout, stderr: () => stderr, exited: () => exited, done }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function until(check: () => boolean, what: string, timeoutMs = 30_000): Promise<void> {
  for (const started = Date.now(); !check(); await sleep(20)) {
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting until ${what}`)
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** Files and folders the tool left in the temporary folder (the test's checkpoint folder aside). */
const leftovers = () => fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('forward-extrema-') && name !== path.basename(checkpoints))

/**
 * Sends SIGTERM to the driver (once or twice) while its first ticker process waits to write: this test holds the
 * database's write lock from before that process starts until the driver has passed the signal on.
 */
async function interrupt(times: 1 | 2): Promise<{ status: number | null; output: string; childPid: number; waitedForChild: boolean; runs: unknown[][]; written: unknown[] }> {
  await buildFixture()
  const driver = start({ ...MODES.weekly, FORWARD_EXTREMA_TICKER_PROCESS_CHUNK: '12' })
  let childPid = 0
  try {
    await until(() => /^forward_extrema bounded-memory driver: /m.test(driver.stdout()), 'the driver starts')
    const lock = await createClient({ url: `file:${database}` }).transaction('write')
    await until(() => (driver.stdout().match(/^forward_extrema build: /gm)?.length ?? 0) === 2, 'the first ticker process starts')
    childPid = Number(execFileSync('pgrep', ['-P', String(driver.pid)], { encoding: 'utf8' }).trim())
    process.kill(driver.pid, 'SIGTERM')
    await until(() => /passed it to the ticker process/.test(driver.stderr()), 'the driver passes the signal on', 10_000)
    let waitedForChild = true
    if (times === 2) {
      process.kill(driver.pid, 'SIGTERM')
      await sleep(1_000)
      waitedForChild = !driver.exited()
    }
    await lock.rollback()
    lock.close()
    const { status, output } = await driver.done
    const client = createClient({ url: `file:${database}` })
    const runs = (await client.execute('SELECT status, error_summary FROM batch_runs ORDER BY id')).rows.map((row) => Array.from(row))
    const written = (await client.execute('SELECT DISTINCT ticker FROM forward_extrema WHERE computed_at > 0 ORDER BY ticker')).rows.map((row) => row[0])
    client.close()
    return { status, output, childPid, waitedForChild, runs, written }
  } finally {
    for (const pid of [driver.pid, childPid]) if (pid > 0 && alive(pid)) process.kill(pid, 'SIGKILL')
  }
}

async function state(): Promise<{ extrema: unknown[][]; coverage: unknown[][]; labels: unknown[][]; runs: unknown[][]; sha256: string }> {
  const client = createClient({ url: `file:${database}` })
  const rows = async (sql: string) => (await client.execute(sql)).rows.map((row) => Array.from(row))
  const extrema = await rows(`SELECT ticker, date, horizon_days, return_pct, end_date, max_return_pct, max_return_date, days_to_max, min_return_pct,
    min_return_date, days_to_min, hit_10, hit_20, hit_40, days_to_10, days_to_20, days_to_40 FROM forward_extrema ORDER BY ticker, date, horizon_days`)
  const coverage = await rows(`SELECT horizon_days, date FROM forward_extrema_date_coverage ORDER BY horizon_days, date`)
  const labels = await rows(`SELECT ticker, date, horizon_days, return_pct, max_return_pct, min_return_pct, days_to_max, hit_10, hit_20, hit_40, reward_score, label_json
    FROM model_labels ORDER BY ticker, date, horizon_days`)
  const runs = await rows(`SELECT job_type, status, total_tickers, succeeded, failed, rows_inserted FROM batch_runs ORDER BY id`)
  client.close()
  const sha256 = crypto.createHash('sha256').update(JSON.stringify({ extrema, coverage, labels, runs })).digest('hex')
  return { extrema, coverage, labels, runs, sha256 }
}

async function main(): Promise<void> {
  const record = process.env.FORWARD_EXTREMA_TEST_RECORD === '1'
  for (const mode of Object.keys(MODES) as Mode[]) {
    await buildFixture()
    const whole = run(MODES[mode])
    assert.equal(whole.status, 0, whole.output)
    assert.equal(completeLines(whole.stdout), 1, `${mode}: one complete line`)
    const before = await state()
    if (record) {
      console.log(`record ${mode}: ${before.sha256} extrema=${before.extrema.length} coverage=${before.coverage.length} labels=${before.labels.length} runs=${JSON.stringify(before.runs)}`)
      continue
    }
    assert.equal(before.sha256, GOLDEN[mode], `${mode}: the default run writes what aad6b3a wrote`)
    assert.deepStrictEqual(before.runs.map((row) => row.slice(0, 2)), [['forward_extrema', 'success']], `${mode}: one batch_runs row, as before`)
    assert.ok(before.extrema.some((row) => row[0] === 'T00000' && row[2] === 200), `${mode}: the 200-day horizon is filled`)
    assert.equal(before.extrema.some((row) => row[0] === 'X00000' && row[1] !== '2023-06-01'), mode === 'baseline', `${mode}: the inactive ticker is computed only on the baseline path`)
    if (mode !== 'baseline') assert.ok(before.extrema.some((row) => row[0] === 'T00001' && row[1] === '2023-06-01'), `${mode}: older rows stay when computing recent days`)
    if (mode === 'daily') assert.ok(before.labels.length > 0, 'daily: model_labels are written')
    for (const chunk of ['1', '3', '50']) {
      await buildFixture()
      const chunked = run({ ...MODES[mode], FORWARD_EXTREMA_TICKER_PROCESS_CHUNK: chunk })
      assert.equal(chunked.status, 0, chunked.output)
      const after = await state()
      assert.deepStrictEqual(after, before, `${mode}: chunk=${chunk} gives the same rows, coverage, labels and batch_runs`)
      // 13 銘柄（全期間の道は使っていない X00000、ほかは日足のない A00000 を含む）。区切りより少なければ、今と同じく 1 つの処理。
      const tickers = ACTIVE.length + 1
      const builds = chunked.output.match(/^forward_extrema build: /gm)?.length ?? 0
      assert.equal(builds, Number(chunk) < tickers ? 1 + Math.ceil(tickers / Number(chunk)) : 1, `${mode}: chunk=${chunk} runs one child per chunk under one driver`)
      assert.equal(completeLines(chunked.stdout), 1, `${mode}: chunk=${chunk} prints the complete line once (the driver's)`)
      assert.equal(chunkDoneLines(chunked.stdout), builds - 1, `${mode}: chunk=${chunk} each child prints its own done line`)
    }
  }
  if (record) return

  // 区切りの設定：ちょうど '0' だけが 1 つの処理（切）。1 以上の整数でないもの（数でない・空・小数）は 200 に戻る（13 銘柄なので 1 つの処理）。
  for (const [setting, resolved] of [['abc', '200'], ['', '200'], ['0.5', '200'], ['2.5', '200'], ['0', 'off']] as const) {
    await buildFixture()
    const odd = run({ ...MODES.weekly, FORWARD_EXTREMA_TICKER_PROCESS_CHUNK: setting })
    assert.equal(odd.status, 0, odd.output)
    assert.equal(odd.output.match(/^forward_extrema build: /gm)?.length ?? 0, 1, `chunk setting '${setting}': one process`)
    assert.match(odd.output, new RegExp(`^forward_extrema one process: ticker_process_chunk=${resolved}$`, 'm'), `chunk setting '${setting}' is ${resolved}`)
    assert.equal((await state()).sha256, GOLDEN.weekly, `chunk setting '${setting}': same rows`)
  }

  // 子（結果のファイルがある処理）は、親が JSON で送った名前の一覧を、送った数のとおりに受けたときだけ動く。
  // 空・読めない一覧・空の名前で全銘柄に戻らない。名前は送ったとおりに使う（前後の空白を削らない。Codex 12/30）。
  const childResult = path.join(path.dirname(database), 'child-result.json')
  const preexisting = 8
  for (const [names, count] of [['', '1'], ['[]', '0'], ['not json', '1'], ['["T00000",""]', '2'], ['["T00000","T00001"]', '3'], ['["T00000"]', ''], ['T00000,T00001', '2']] as const) {
    await buildFixture()
    const child = run({ ...MODES.weekly, FORWARD_EXTREMA_CHILD_TICKERS: names, FORWARD_EXTREMA_CHILD_RESULT_FILE: childResult, ...(count ? { FORWARD_EXTREMA_CHILD_TICKER_COUNT: count } : {}) })
    assert.notEqual(child.status, 0, `a child given '${names}' (count ${count || 'none'}) fails`)
    assert.match(child.output, /forward_extrema ticker process got \d+ tickers; the driver sent /)
    assert.equal((await state()).extrema.length, preexisting, `a child given '${names}' writes nothing`)
    assert.ok(!fs.existsSync(childResult), 'a failed child writes no row count')
  }
  // TICKERS of the parent is not a child's list: a child given only TICKERS fails too.
  await buildFixture()
  const onlyTickers = run({ ...MODES.weekly, TICKERS: 'T00000', FORWARD_EXTREMA_CHILD_RESULT_FILE: childResult, FORWARD_EXTREMA_CHILD_TICKER_COUNT: '1' })
  assert.notEqual(onlyTickers.status, 0, 'a child given only TICKERS fails')
  await buildFixture()
  const goodChild = run({ ...MODES.weekly, FORWARD_EXTREMA_CHILD_TICKERS: '["T00000","T00001"]', FORWARD_EXTREMA_CHILD_RESULT_FILE: childResult, FORWARD_EXTREMA_CHILD_TICKER_COUNT: '2' })
  assert.equal(goodChild.status, 0, goodChild.output)
  assert.deepStrictEqual([completeLines(goodChild.stdout), chunkDoneLines(goodChild.stdout)], [0, 1], 'a child prints its done line, not the complete line')
  const goodRows = (await state()).extrema
  assert.ok(goodRows.some((row) => row[0] === 'T00000') && goodRows.some((row) => row[0] === 'T00001' && row[1] !== '2023-06-01'), 'a child given the names and their count runs them')
  assert.equal(goodRows.filter((row) => row[0] !== 'T00000' && row[0] !== 'T00001').length, 6, 'and only them (the other rows are the 6 prepared ones)')
  fs.rmSync(childResult, { force: true })
  // A name with a space around it is used as sent, not trimmed into another ticker's name.
  await buildFixture()
  const spaced = run({ ...MODES.weekly, FORWARD_EXTREMA_CHILD_TICKERS: '[" T00000"]', FORWARD_EXTREMA_CHILD_RESULT_FILE: childResult, FORWARD_EXTREMA_CHILD_TICKER_COUNT: '1' })
  assert.equal(spaced.status, 0, spaced.output)
  assert.equal((await state()).extrema.length, preexisting, "a child given ' T00000' does not write T00000's rows")
  fs.rmSync(childResult, { force: true })

  // 銘柄の順は A00000, T00000.. なので、3 つ目の区切りは T00005..T00007。T00007 の書き込みで失敗する。
  // 全体が失敗し、batch_runs は失敗の 1 行。T00005・T00006 は書かれ、T00007 から先は書かれない。
  await buildFixture('T00007')
  // 進み具合の記録の間隔を大きくし、区切りごとの checkpoint だけで続きから動くことを確かめる。
  const failed = run({ ...MODES.weekly, FORWARD_EXTREMA_TICKER_PROCESS_CHUNK: '3', FORWARD_EXTREMA_PROGRESS_EVERY: '100' })
  assert.notEqual(failed.status, 0, failed.output)
  assert.match(failed.output, /forward_extrema ticker process failed at T00005\.\.T00007: code=1/)
  assert.equal(completeLines(failed.stdout), 0, 'a failed run prints no complete line')
  assert.equal(chunkDoneLines(failed.stdout), 2, 'the two chunks before the failure printed their done lines')
  assert.deepStrictEqual(leftovers(), [], 'a failed run removes the folder of row counts too')
  const partial = await state()
  assert.deepStrictEqual(partial.runs.map((row) => row.slice(0, 2)), [['forward_extrema', 'failed']])
  for (const ticker of ['T00005', 'T00006']) assert.ok(partial.extrema.some((row) => row[0] === ticker && row[1] !== '2023-06-01'), `${ticker} was written`)
  for (const ticker of ['T00007', 'T00008', 'T00009', 'T00010', 'T00011']) assert.ok(!partial.extrema.some((row) => row[0] === ticker), `${ticker} was not written`)

  // 次の回は続きの区切りから動き、終わりの行・値・coverage は 1 回で動いたときと同じ。batch_runs は失敗と成功の 2 行（今と同じ形）。
  const client = createClient({ url: `file:${database}` })
  await client.execute('DROP TRIGGER fext_fail')
  client.close()
  const resumed = run({ ...MODES.weekly, FORWARD_EXTREMA_TICKER_PROCESS_CHUNK: '3', FORWARD_EXTREMA_PROGRESS_EVERY: '100' })
  assert.equal(resumed.status, 0, resumed.output)
  assert.match(resumed.output, /forward_extrema resumed at 6\/13/)
  assert.equal((resumed.output.match(/^forward_extrema build: /gm)?.length ?? 0), 1 + 3, 'the resumed run starts from the failed chunk')
  assert.equal(completeLines(resumed.stdout), 1, 'the resumed run prints one complete line')
  const after = await state()
  await buildFixture()
  assert.equal(run(MODES.weekly).status, 0)
  const once = await state()
  assert.deepStrictEqual({ ...after, runs: [], sha256: '' }, { ...once, runs: [], sha256: '' }, 'the resumed run ends with the same rows and coverage')
  assert.deepStrictEqual(after.runs.map((row) => row.slice(0, 2)), [['forward_extrema', 'failed'], ['forward_extrema', 'success']])

  // 子が行の数を書くファイルは、親が mkdtemp で作った自分だけのフォルダの中（前もって分かる名前ではない）。元の名前
  // （forward-extrema-<親の pid>-0.json）に置いたリンクの先には書かず、終わるとフォルダは消える。
  assert.ok(fs.realpathSync(os.tmpdir()).startsWith(fs.realpathSync(isolationRoot) + path.sep), 'the temporary folder is inside the isolated root')
  await buildFixture()
  const planted = start({ ...MODES.weekly, FORWARD_EXTREMA_TICKER_PROCESS_CHUNK: '3' })
  const link = path.join(os.tmpdir(), `forward-extrema-${planted.pid}-0.json`)
  const target = path.join(path.dirname(database), 'planted-target.json')
  fs.symlinkSync(target, link)
  const plantedRun = await planted.done
  assert.equal(plantedRun.status, 0, plantedRun.output)
  assert.ok(!fs.existsSync(target), 'nothing is written through a link at a name known in advance')
  fs.unlinkSync(link)
  assert.deepStrictEqual(leftovers(), [], 'the folder of row counts is removed')

  // 親が SIGTERM を受けると、動いている子にも送る。子は今の書き込みの区切り（2 銘柄）の後で止まり、親は子が止まってから
  // 中断を記録する（失敗の 1 行）。
  const once1 = await interrupt(1)
  assert.equal(once1.status, 1, once1.output)
  assert.equal(once1.output.match(/forward_extrema received SIGTERM/g)?.length ?? 0, 2, 'the driver and its ticker process both received SIGTERM')
  assert.ok(once1.childPid > 0 && !alive(once1.childPid), 'the ticker process has stopped')
  assert.deepStrictEqual(once1.written, ['T00000'], 'the ticker process stopped after its current write batch (A00000, T00000)')
  assert.equal(once1.runs.length, 1)
  assert.equal(once1.runs[0][0], 'failed')
  assert.match(String(once1.runs[0][1]), /^interrupted by SIGTERM; forward_extrema ticker process failed at A00000\.\.T00010: code=1/)

  // 2 回目のシグナル：親は子を止めてから終わる（子が止まるまで親は残る）。batch_runs は動いているまま（今と同じ。次の回が片付ける）。
  const twice = await interrupt(2)
  assert.ok(twice.waitedForChild, 'the driver waits for its ticker process after a second signal')
  assert.equal(twice.status, 143, twice.output)
  assert.ok(twice.childPid > 0 && !alive(twice.childPid), 'the ticker process has stopped')
  assert.deepStrictEqual(twice.written, ['T00000'], 'the ticker process stopped after its current write batch')
  assert.deepStrictEqual(twice.runs.map((row) => row[0]), ['running'])
  // 2 回目は親が子を待ってすぐ終わる（後片付けを通らない）ので、行の数のフォルダが空のまま残る。中身が無いことを確かめて消す。
  for (const name of leftovers()) {
    assert.deepStrictEqual(fs.readdirSync(path.join(os.tmpdir(), name)), [], `${name} is an empty folder`)
    fs.rmdirSync(path.join(os.tmpdir(), name))
  }

  console.log('ok: forward-extrema-chunks (same rows, coverage, labels and batch_runs as aad6b3a for chunks 1/3/50 on the weekly, daily and baseline paths; a failed chunk fails the run and the next run resumes; odd chunk settings use 200; a child runs only the tickers sent; one complete line; SIGTERM reaches the child; row counts in a private folder)')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
