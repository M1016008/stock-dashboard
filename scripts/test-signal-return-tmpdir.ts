// 米国株の全期間の道（run-us-ml-job.ts の runFullHistory）から batch-signal-return-stats を呼んだとき、SQLite の一時ファイルが
// DB の隣に置かれ、本体の /tmp や既定の一時の場所（TMPDIR）に行かないこと（12/28、週次で本体の /tmp に 11.5 GB 溜まった）。
// 1. runFullHistory の signal-return の段が渡す env を、ソースの塊をそのまま評価して作る（runNpmOnce と同じく {...env, ...overrides}）。
//    US_SIGNAL_RETURN_TMPDIR が無ければ SIGNAL_RETURN_TMPDIR を渡さず、あればその値を渡す。
// 2. その env で道具を動かすと、一時の場所は DB の隣のフォルダ（無ければ作る）。一時ファイルはそこに開かれ（lsof で見る）、名前は残らない。
//    終わっても、途中で止めても、フォルダは空。途中で止めたときは signal_return_stats も前のまま。
// 3. 一時の場所を替えても、signal_return_stats の値（computed_at を除く）は同じ。
// 表の形は lib/db/migrate.ts の写し（daily_snapshots :570 は使う列だけ、forward_returns :813、technical_signals :2166・索引 :2183）。値は作ったもの。
import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createClient } from '@libsql/client'
import { ML_PRIMARY_HORIZON_LIST } from '@/lib/backtest/ml-horizons'
import { assertIsolatedRuntimeEnvironment } from '@/lib/runtime/isolation'

// It deletes the database at STOCKBOARD_DB_PATH and files next to it: only inside the temporary root of the isolated test
// runtime, compared by real paths (a symbolic link inside the root cannot lead outside it).
const isolationRoot = process.env.STOCKBOARD_ISOLATION_ROOT?.trim() ?? ''
if (assertIsolatedRuntimeEnvironment() !== 'test' || !process.env.STOCKBOARD_DB_PATH || !path.basename(isolationRoot).startsWith('stockboard-test-')
  || !path.resolve(process.env.STOCKBOARD_DB_PATH).startsWith(path.resolve(isolationRoot) + path.sep)) {
  throw new Error('Run with npm run test:signal-return-tmpdir (the isolated test runtime)')
}
fs.mkdirSync(path.dirname(process.env.STOCKBOARD_DB_PATH), { recursive: true })
if (!fs.realpathSync(path.dirname(process.env.STOCKBOARD_DB_PATH)).startsWith(fs.realpathSync(isolationRoot) + path.sep)) {
  throw new Error('test:signal-return-tmpdir refuses STOCKBOARD_DB_PATH outside the isolated test root')
}
// The database files themselves must not be links out of the root either (Codex 12/30): SQLite would open the target.
for (const suffix of ['', '-wal', '-shm']) {
  // A symbolic link, or a hard link (more than one name for the file, Codex 12/30), could share a file outside the root.
  const stat = fs.lstatSync(`${process.env.STOCKBOARD_DB_PATH}${suffix}`, { throwIfNoEntry: false })
  if (stat && (stat.isSymbolicLink() || stat.nlink > 1)) {
    throw new Error(`test:signal-return-tmpdir refuses STOCKBOARD_DB_PATH${suffix}: a symbolic or hard link`)
  }
}
const root = process.cwd()
const database = path.resolve(process.env.STOCKBOARD_DB_PATH)
const besideDb = path.join(path.dirname(database), '.signal-return-stats-tmp')
const TICKERS = 300
const DAYS = 700

/** The overrides runFullHistory passes to batch:signal-return-stats, evaluated from the source as it stands. */
function fullPathOverrides(jobEnv: Record<string, string | undefined>): Record<string, string | undefined> {
  const source = fs.readFileSync(path.join(root, 'scripts', 'run-us-ml-job.ts'), 'utf8')
  const start = source.indexOf('async function runFullHistory(')
  const end = source.indexOf('\nasync function ', start + 1)
  assert.ok(start >= 0 && end > start, 'runFullHistory is found')
  const body = source.slice(start, end)
  assert.doesNotMatch(body, /['"`]\/(private\/)?tmp\//, 'the full path names no /tmp folder for any step')
  const call = body.indexOf("runNpm('batch:signal-return-stats', env, {")
  assert.ok(call >= 0, 'the full path runs batch:signal-return-stats')
  const open = body.indexOf('{', call)
  let depth = 0
  let close = open
  for (; close < body.length; close += 1) {
    if (body[close] === '{') depth += 1
    if (body[close] === '}' && --depth === 0) break
  }
  const literal = body.slice(open, close + 1)
  const evaluate = new Function('env', 'analysisRecentDays', 'horizons', 'baseline', `return (${literal})`)
  return evaluate(jobEnv, '0', ML_PRIMARY_HORIZON_LIST, true) as Record<string, string | undefined>
}

/** What the child sees: spawn leaves out keys whose value is undefined, as runNpmOnce's spawn does. */
function childEnv(overrides: Record<string, string | undefined>): Record<string, string> {
  const merged: Record<string, string | undefined> = {
    ...process.env, USE_LOCAL_DB: '1', STOCKBOARD_DB_PATH: database, SKIP_SCHEMA_ENSURE: '1', ...overrides,
  }
  return Object.fromEntries(Object.entries(merged).filter((entry): entry is [string, string] => entry[1] !== undefined))
}

async function buildFixture(): Promise<void> {
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${database}${suffix}`, { force: true })
  fs.mkdirSync(path.dirname(database), { recursive: true })
  const client = createClient({ url: `file:${database}` })
  // 300 銘柄 × 700 日、1 日 1 つのシグナル（同じコードは 5 日おき）、7 つの horizon。つなぐと 147 万行で、並べ替えが一時ファイルにあふれる。
  await client.executeMultiple(`
    CREATE TABLE daily_snapshots (ticker TEXT NOT NULL, date TEXT NOT NULL, computed_at INTEGER NOT NULL DEFAULT (unixepoch()), PRIMARY KEY (ticker, date));
    CREATE TABLE forward_returns (ticker TEXT NOT NULL, date TEXT NOT NULL, horizon_days INTEGER NOT NULL, return_pct REAL NOT NULL, return_category TEXT NOT NULL, end_date TEXT NOT NULL, PRIMARY KEY (ticker, date, horizon_days));
    CREATE TABLE technical_signals (ticker TEXT NOT NULL, date TEXT NOT NULL, timescale TEXT NOT NULL, ma_period INTEGER NOT NULL DEFAULT 0, signal_code TEXT NOT NULL, signal_strength TEXT NOT NULL, direction TEXT NOT NULL, label TEXT NOT NULL, score_component REAL, value_json TEXT, computed_at INTEGER NOT NULL DEFAULT (unixepoch()), PRIMARY KEY (ticker, date, timescale, ma_period, signal_code));
    CREATE TABLE grid AS WITH RECURSIVE t(k) AS (SELECT 0 UNION ALL SELECT k + 1 FROM t WHERE k < ${TICKERS - 1}),
      d(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM d WHERE n < ${DAYS - 1})
      SELECT k, n, printf('T%04d', k) AS ticker, date('2022-01-03', '+' || n || ' days') AS date FROM t, d;
    INSERT INTO daily_snapshots (ticker, date) SELECT ticker, date FROM grid;
    INSERT INTO technical_signals (ticker, date, timescale, ma_period, signal_code, signal_strength, direction, label)
      SELECT ticker, date, 'daily', 0, 'S' || ((k + n) % 5), 'weak', 'up', 'x' FROM grid;
    INSERT INTO forward_returns SELECT g.ticker, g.date, h.value, ((g.k * 7919 + g.n * 104729 + h.value * 31) % 2001 - 1000) / 100.0, '', ''
      FROM grid g, json_each('[${ML_PRIMARY_HORIZON_LIST}]') h;
    DROP TABLE grid;
    CREATE INDEX tech_signal_ticker_code_date_idx ON technical_signals(ticker, signal_code, date);
  `)
  client.close()
}

async function statsRows(): Promise<{ count: number; sha256: string }> {
  const client = createClient({ url: `file:${database}` })
  const result = await client.execute(`SELECT signal_code, horizon_days, count, up_rate, down_rate, median_return_pct, avg_return_pct
    FROM signal_return_stats ORDER BY signal_code, horizon_days`)
  client.close()
  const rows = result.rows.map((row) => Array.from(row))
  return { count: rows.length, sha256: crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex') }
}

function descendants(pid: number): number[] {
  const table = spawnSync('/bin/ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' }).stdout
  const children = new Map<number, number[]>()
  for (const line of table.split('\n')) {
    const [child, parent] = line.trim().split(/\s+/).map(Number)
    if (child && parent) children.set(parent, [...(children.get(parent) ?? []), child])
  }
  const out: number[] = []
  for (const queue = [pid]; queue.length > 0;) {
    for (const child of children.get(queue.shift()!) ?? []) { out.push(child); queue.push(child) }
  }
  return out
}

/** Paths under `folder` that the run's processes hold open, deleted ones included. */
function openUnder(pids: number[], folder: string): string[] {
  if (pids.length === 0) return []
  const listed = spawnSync('/usr/sbin/lsof', ['-n', '-Fn', '-p', pids.join(',')], { encoding: 'utf8' }).stdout
  const real = fs.realpathSync(folder)
  return listed.split('\n').filter((line) => line.startsWith('n')).map((line) => line.slice(1))
    .filter((name) => name.startsWith(`${folder}/`) || name.startsWith(`${real}/`))
}

type Run = { status: number | null; signal: NodeJS.Signals | null; output: string; held: string[]; listedWhileHeld: string[][] }

/** Runs the tool in its own process group; with stopOnSpill, sends SIGTERM to the group once a temp file is seen open. */
async function runTool(env: Record<string, string>, folder: string, stopOnSpill = false): Promise<Run> {
  const child: ChildProcess = spawn(path.join(root, 'node_modules', '.bin', 'tsx'), ['scripts/batch-signal-return-stats.ts'], {
    cwd: root, env: env as NodeJS.ProcessEnv, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  child.stdout?.on('data', (chunk) => { output += chunk })
  child.stderr?.on('data', (chunk) => { output += chunk })
  const done = new Promise<{ status: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.on('close', (status, signal) => resolve({ status, signal }))
  })
  let exited = false
  void done.then(() => { exited = true })
  const held = new Set<string>()
  const listedWhileHeld: string[][] = []
  let stopped = false
  const deadline = Date.now() + 120_000
  while (!exited && Date.now() < deadline) {
    const open = fs.existsSync(folder) ? openUnder(descendants(child.pid!), folder) : []
    if (open.length > 0) {
      open.forEach((name) => held.add(path.basename(name)))
      listedWhileHeld.push(fs.readdirSync(folder))
      if (stopOnSpill && !stopped) { process.kill(-child.pid!, 'SIGTERM'); stopped = true }
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  if (!exited) process.kill(-child.pid!, 'SIGTERM')
  const { status, signal } = await done
  // The group's sqlite3 may outlive the parent for a moment: wait until no process of the group is left.
  for (let i = 0; i < 200 && spawnSync('/usr/bin/pgrep', ['-g', String(child.pid)]).status === 0; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return { status, signal, output, held: [...held], listedWhileHeld }
}

function tempOf(output: string): string {
  const match = output.match(/native single-pass aggregate .*, temp=(.+)$/m)
  assert.ok(match, `the tool logs its temp folder:\n${output}`)
  return match[1].trim()
}

async function main(): Promise<void> {
  await buildFixture()

  // 1. 全期間の道の env：US_SIGNAL_RETURN_TMPDIR が無ければ SIGNAL_RETURN_TMPDIR を渡さない。あれば、その値。
  const plain = fullPathOverrides({})
  assert.equal(plain.SIGNAL_RETURN_TMPDIR, undefined, 'unset: the tool chooses (next to the DB)')
  assert.equal(plain.BACKTEST_RECENT_DAYS, '0', 'the full path reads every date')
  const other = path.join(path.dirname(database), 'other-signal-return-tmp')
  assert.equal(fullPathOverrides({ US_SIGNAL_RETURN_TMPDIR: other }).SIGNAL_RETURN_TMPDIR, other, 'US_SIGNAL_RETURN_TMPDIR still moves it')
  const inherited = childEnv({ ...plain })
  assert.equal(inherited.SIGNAL_RETURN_TMPDIR, undefined, 'the child gets no SIGNAL_RETURN_TMPDIR')

  // 2. その env で動かす：DB の隣のフォルダを作り、一時ファイルはそこに開かれ、名前は残らない。終われば空。
  fs.rmSync(besideDb, { recursive: true, force: true })
  const normal = await runTool(inherited, besideDb)
  assert.equal(normal.status, 0, normal.output)
  assert.equal(tempOf(normal.output), besideDb, 'the temp folder is the one next to the DB')
  assert.notEqual(besideDb, '/tmp/stockboard-us-signal-return')
  if (process.env.TMPDIR) assert.ok(!besideDb.startsWith(`${path.resolve(process.env.TMPDIR)}/`), 'not the default temp place (TMPDIR)')
  assert.ok(fs.statSync(besideDb).isDirectory(), 'the folder is created when missing')
  assert.ok(normal.held.some((name) => name.startsWith('etilqs_')), `SQLite spilled its sort into the folder (fixture big enough): ${normal.held.join(',')}`)
  assert.ok(normal.listedWhileHeld.every((names) => names.length === 0), 'while open, the temp files have no names in the folder')
  assert.deepEqual(fs.readdirSync(besideDb), [], 'nothing is left after the run')
  const besideStats = await statsRows()
  assert.ok(besideStats.count > 0, 'the tool wrote rows')

  // 3. 一時の場所を替えても値は同じ（直す前の、場所を指定する形）。
  fs.rmSync(other, { recursive: true, force: true })
  const moved = await runTool(childEnv(fullPathOverrides({ US_SIGNAL_RETURN_TMPDIR: other })), other)
  assert.equal(moved.status, 0, moved.output)
  assert.equal(tempOf(moved.output), other)
  assert.ok(moved.held.some((name) => name.startsWith('etilqs_')), 'the moved run spills into its own folder')
  assert.deepEqual(fs.readdirSync(other), [])
  assert.deepEqual(await statsRows(), besideStats, 'the same values wherever the temp files go')

  // 途中で止める：一時ファイルが開かれたところで、処理の組に SIGTERM。フォルダは空で、表は前のまま。
  fs.rmSync(besideDb, { recursive: true, force: true })
  const stopped = await runTool(inherited, besideDb, true)
  assert.notEqual(stopped.status, 0, `the stopped run does not report success:\n${stopped.output}`)
  assert.ok(stopped.held.some((name) => name.startsWith('etilqs_')), 'it was stopped while a temp file was open')
  assert.deepEqual(fs.readdirSync(besideDb), [], 'nothing is left after a stop')
  assert.deepEqual(await statsRows(), besideStats, 'a stop before the write leaves the table as it was')

  fs.rmSync(besideDb, { recursive: true, force: true })
  fs.rmSync(other, { recursive: true, force: true })
  console.log(`signal-return tmpdir: ok (rows=${besideStats.count}, spill files seen ${normal.held.length}/${moved.held.length}/${stopped.held.length})`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
