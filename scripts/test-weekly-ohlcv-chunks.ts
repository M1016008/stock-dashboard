// batch-weekly-ohlcv.ts を銘柄の区切りごとに子の処理へ分けても、weekly_ohlcv に書く行と値が元と同じこと。
// 区切りの途中で子が失敗したら、全体が失敗し、後の区切りは動かないこと。
// 小さな DB の表の形は lib/db/migrate.ts の写し（ticker_universe :125、ohlcv_daily :173、weekly_ohlcv :2147）、値は作ったもの。
// GOLDEN は、元のスクリプト（aad6b3a、1 つの処理で全銘柄）をこの DB で動かした結果の sha256（computed_at を除く全列）。
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createClient } from '@libsql/client'
import { assertIsolatedRuntimeEnvironment } from '@/lib/runtime/isolation'

// It deletes the database at STOCKBOARD_DB_PATH and files next to it: only inside the temporary root of the isolated test
// runtime, compared by real paths (a symbolic link inside the root cannot lead outside it).
const isolationRoot = process.env.STOCKBOARD_ISOLATION_ROOT?.trim() ?? ''
if (assertIsolatedRuntimeEnvironment() !== 'test' || !process.env.STOCKBOARD_DB_PATH || !path.basename(isolationRoot).startsWith('stockboard-test-')
  || !path.resolve(process.env.STOCKBOARD_DB_PATH).startsWith(path.resolve(isolationRoot) + path.sep)) {
  throw new Error('Run with npm run test:weekly-ohlcv-chunks (the isolated test runtime)')
}
fs.mkdirSync(path.dirname(process.env.STOCKBOARD_DB_PATH), { recursive: true })
if (!fs.realpathSync(path.dirname(process.env.STOCKBOARD_DB_PATH)).startsWith(fs.realpathSync(isolationRoot) + path.sep)) {
  throw new Error('test:weekly-ohlcv-chunks refuses STOCKBOARD_DB_PATH outside the isolated test root')
}
// The database files themselves must not be links out of the root either (Codex 12/30): SQLite would open the target.
for (const suffix of ['', '-wal', '-shm']) {
  // A symbolic link, or a hard link (more than one name for the file, Codex 12/30), could share a file outside the root.
  const stat = fs.lstatSync(`${process.env.STOCKBOARD_DB_PATH}${suffix}`, { throwIfNoEntry: false })
  if (stat && (stat.isSymbolicLink() || stat.nlink > 1)) {
    throw new Error(`test:weekly-ohlcv-chunks refuses STOCKBOARD_DB_PATH${suffix}: a symbolic or hard link`)
  }
}
const root = process.cwd()
const database = process.env.STOCKBOARD_DB_PATH
const GOLDEN = {
  all: 'b7301d276d0080b84e260c5b278190b7ad106cb6bb140ee60205e1308892e267',
  recent: 'e4737c9b59697ee80aad22ded57021c46a8fe18d2117801bb2d91514da17798e',
}
const ACTIVE = Array.from({ length: 12 }, (_, i) => `T${String(i).padStart(5, '0')}`)

function weekdays(from: string, count: number): string[] {
  const out: string[] = []
  for (const day = new Date(`${from}T00:00:00Z`); out.length < count; day.setUTCDate(day.getUTCDate() + 1)) {
    if (day.getUTCDay() !== 0 && day.getUTCDay() !== 6) out.push(day.toISOString().slice(0, 10))
  }
  return out
}

async function buildFixture(options: { failOn?: string; staleWeekly?: boolean } = {}): Promise<void> {
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${database}${suffix}`, { force: true })
  fs.mkdirSync(path.dirname(database), { recursive: true })
  const client = createClient({ url: `file:${database}` })
  await client.executeMultiple(`
    CREATE TABLE ticker_universe (ticker TEXT PRIMARY KEY, name TEXT, active INTEGER NOT NULL DEFAULT 1, added_at INTEGER NOT NULL DEFAULT (unixepoch()));
    CREATE TABLE ohlcv_daily (ticker TEXT NOT NULL, date TEXT NOT NULL, open REAL NOT NULL, high REAL NOT NULL, low REAL NOT NULL, close REAL NOT NULL, volume INTEGER NOT NULL, PRIMARY KEY (ticker, date));
    CREATE TABLE weekly_ohlcv (ticker TEXT NOT NULL, date TEXT NOT NULL, week_start_date TEXT NOT NULL, week_end_date TEXT NOT NULL, open REAL NOT NULL, high REAL NOT NULL, low REAL NOT NULL, close REAL NOT NULL, volume INTEGER NOT NULL, ma_5 REAL, ma_13 REAL, ma_25 REAL, ma_50 REAL, ma_100 REAL, computed_at INTEGER NOT NULL DEFAULT (unixepoch()), PRIMARY KEY (ticker, date));
    CREATE INDEX weekly_ohlcv_date_idx ON weekly_ohlcv(date);
  `)
  let seed = 20261228
  const next = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return seed / 2147483648
  }
  const statements: Array<{ sql: string; args: Array<string | number> }> = []
  const tickers = [...ACTIVE, 'X00000']
  for (const [index, ticker] of tickers.entries()) {
    statements.push({ sql: 'INSERT INTO ticker_universe (ticker, name, active) VALUES (?, ?, ?)', args: [ticker, ticker, ticker === 'X00000' ? 0 : 1] })
    // T00003 は 1 日だけ、T00004 は日足なし、T00005 は途中に 6 週の穴、T00006 は土日の行あり、ほかは年をまたぐ約 2 年半（MA100 まで埋まる）。
    let days = ticker === 'T00003' ? ['2026-12-24'] : ticker === 'T00004' ? [] : weekdays(index % 2 === 0 ? '2024-06-03' : '2024-07-17', 600 - index * 7)
    if (ticker === 'T00005') days = days.filter((day) => day < '2025-03-03' || day >= '2025-04-14')
    if (ticker === 'T00006') days = [...days, '2025-01-04', '2025-01-05', '2026-03-01'].sort()
    let price = 20 + next() * 80
    for (const day of days) {
      const open = price
      const close = Math.max(0.5, price * (1 + (next() - 0.5) * 0.06))
      statements.push({
        sql: 'INSERT INTO ohlcv_daily VALUES (?, ?, ?, ?, ?, ?, ?)',
        args: [ticker, day, open, Math.max(open, close) * (1 + next() * 0.02), Math.min(open, close) * (1 - next() * 0.02), close, Math.floor(next() * 1e7)],
      })
      price = close
    }
  }
  if (options.staleWeekly) {
    // 前の回の行（古い値）。直近だけを書く回では、古い週はこのまま残り、直近の週だけが書き換わる。
    for (const ticker of ACTIVE) {
      for (const day of weekdays('2024-06-07', 700).filter((_, i) => i % 5 === 0)) {
        statements.push({
          sql: `INSERT INTO weekly_ohlcv (ticker, date, week_start_date, week_end_date, open, high, low, close, volume, computed_at)
            VALUES (?, ?, ?, ?, 1, 1, 1, 1, 1, 0)`,
          args: [ticker, day, day, day],
        })
      }
    }
  }
  await client.batch(statements, 'write')
  if (options.failOn) {
    await client.execute(`CREATE TRIGGER weekly_fail BEFORE INSERT ON weekly_ohlcv WHEN NEW.ticker = '${options.failOn}'
      BEGIN SELECT RAISE(ABORT, 'weekly_ohlcv test failure'); END`)
  }
  client.close()
}

function run(env: Record<string, string>): { status: number | null; output: string } {
  const result = spawnSync(path.join(root, 'node_modules', '.bin', 'tsx'), ['scripts/batch-weekly-ohlcv.ts'], {
    cwd: root,
    env: { ...process.env, SKIP_SCHEMA_ENSURE: '1', BACKTEST_RECENT_DAYS: '0', ...env },
    encoding: 'utf8',
    timeout: 120_000,
  })
  return { status: result.status, output: `${result.stdout}\n${result.stderr}` }
}

async function weeklyRows(): Promise<{ rows: unknown[][]; sha256: string }> {
  const client = createClient({ url: `file:${database}` })
  const result = await client.execute(`SELECT ticker, date, week_start_date, week_end_date, open, high, low, close, volume, ma_5, ma_13, ma_25, ma_50, ma_100
    FROM weekly_ohlcv ORDER BY ticker, date`)
  client.close()
  const rows = result.rows.map((row) => Array.from(row))
  return { rows, sha256: crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex') }
}

async function outcome(fixture: { staleWeekly?: boolean }, env: Record<string, string>): Promise<{ rows: unknown[][]; sha256: string; output: string }> {
  await buildFixture(fixture)
  const result = run(env)
  assert.equal(result.status, 0, result.output)
  return { ...(await weeklyRows()), output: result.output }
}

async function main(): Promise<void> {
  const record = process.env.WEEKLY_OHLCV_TEST_RECORD === '1'
  for (const [name, fixture, recentDays] of [['all', {}, '0'], ['recent', { staleWeekly: true }, '30']] as const) {
    // 元と同じ 1 つの処理（TICKERS で全銘柄を渡す）と、区切り 1・5・50（50 は 1 つの子）。
    const single = await outcome(fixture, { BACKTEST_RECENT_DAYS: recentDays, TICKERS: ACTIVE.join(',') })
    if (record) {
      const whole = await outcome(fixture, { BACKTEST_RECENT_DAYS: recentDays })
      console.log(`record ${name}: single=${single.sha256} whole=${whole.sha256} rows=${whole.rows.length}`)
      continue
    }
    assert.equal(single.sha256, GOLDEN[name], `${name}: the per-ticker loop writes what aad6b3a wrote`)
    assert.ok(single.rows.some((row) => row[0] === 'T00000' && row[13] !== null), `${name}: MA100 is filled`)
    assert.ok(!single.rows.some((row) => row[0] === 'X00000'), `${name}: the inactive ticker writes nothing`)
    assert.ok(single.rows.filter((row) => row[0] === 'T00004').every((row) => row[7] === 1), `${name}: the ticker without daily rows writes nothing`)
    assert.equal(single.rows.some((row) => row[0] === 'T00000' && row[7] === 1), name === 'recent', `${name}: older weeks are kept only when writing recent days`)
    for (const chunk of ['1', '5', '50']) {
      const chunked = await outcome(fixture, { BACKTEST_RECENT_DAYS: recentDays, WEEKLY_OHLCV_TICKER_CHUNK: chunk })
      assert.deepStrictEqual(chunked.rows, single.rows, `${name}: chunk=${chunk} writes the same rows and values`)
      assert.equal(chunked.sha256, GOLDEN[name])
      const children = chunked.output.match(/^weekly_ohlcv build: /gm)?.length ?? 0
      assert.equal(children, Math.ceil(ACTIVE.length / Number(chunk)), `${name}: chunk=${chunk} runs one child per chunk`)
      assert.equal(chunked.output.match(/^weekly_ohlcv complete: /gm)?.length, 1, `${name}: chunk=${chunk}: one complete line, the parent's`)
    }
  }
  if (record) return

  // 数でない・小数の区切りの設定は 50 に戻る（1 つの処理で全銘柄、の形に黙って戻らない）。
  for (const setting of ['abc', '2.5', '0']) {
    const odd = await outcome({}, { BACKTEST_RECENT_DAYS: '0', WEEKLY_OHLCV_TICKER_CHUNK: setting })
    assert.equal(odd.sha256, GOLDEN.all, `chunk setting ${setting}: same rows`)
    assert.match(odd.output, /bounded-memory driver: \d+ tickers, chunk=50,/, `chunk setting ${setting} falls back to 50`)
  }

  // 3 つ目の区切り（T00006..T00008）の T00007 で書き込みが失敗する。全体が失敗し、4 つ目からは動かない。
  await buildFixture({ failOn: 'T00007' })
  const failed = run({ WEEKLY_OHLCV_TICKER_CHUNK: '3' })
  assert.notEqual(failed.status, 0, failed.output)
  assert.match(failed.output, /weekly_ohlcv ticker process failed at T00006\.\.T00008: code=1/)
  assert.doesNotMatch(failed.output, /weekly_ohlcv complete: bounded-memory/)
  const written = new Set((await weeklyRows()).rows.map((row) => row[0]))
  for (const ticker of ['T00000', 'T00001', 'T00002', 'T00005', 'T00006']) assert.ok(written.has(ticker), `${ticker} was written before the failure`)
  for (const ticker of ['T00007', 'T00008', 'T00009', 'T00010', 'T00011']) assert.ok(!written.has(ticker), `${ticker} was not written`)

  // A child never falls back to every ticker: without its list it fails (aad6b3a's per-ticker loop would read them all).
  await buildFixture({})
  const orphan = run({ WEEKLY_OHLCV_PROCESS_CHILD: '1' })
  assert.notEqual(orphan.status, 0, orphan.output)
  assert.match(orphan.output, /WEEKLY_OHLCV_CHILD_TICKERS is not a list of tickers/)
  assert.equal((await weeklyRows()).rows.length, 0, 'the child without its list wrote nothing')

  // SIGTERM to the parent stops the running child too, and the parent ends after it with a failure.
  await buildFixture({})
  const stopped = await new Promise<{ status: number | null; output: string }>((resolve) => {
    const child = spawn(path.join(root, 'node_modules', '.bin', 'tsx'), ['scripts/batch-weekly-ohlcv.ts'], {
      cwd: root, env: { ...process.env, SKIP_SCHEMA_ENSURE: '1', BACKTEST_RECENT_DAYS: '0', WEEKLY_OHLCV_TICKER_CHUNK: '1' },
    })
    let output = ''
    let sent = false
    const take = (data: Buffer) => {
      output += data.toString()
      if (!sent && /weekly_ohlcv chunk complete: 1\//.test(output)) {
        sent = true
        child.kill('SIGTERM')
      }
    }
    child.stdout.on('data', take)
    child.stderr.on('data', take)
    child.on('exit', (status) => resolve({ status, output }))
  })
  assert.equal(stopped.status, 1, stopped.output)
  assert.match(stopped.output, /weekly_ohlcv stopped by SIGTERM/, stopped.output)
  assert.doesNotMatch(stopped.output, /weekly_ohlcv complete: bounded-memory/)

  console.log('ok: weekly-ohlcv-chunks (same rows and values as aad6b3a for chunks 1/5/50, all and recent days; odd settings fall back to 50; a failed chunk fails the run)')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
