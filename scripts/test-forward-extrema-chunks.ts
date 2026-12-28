// batch-forward-extrema.ts を銘柄の区切りごとに子の処理へ分けても、書く行・値・日付の覆い（coverage）・batch_runs が元と同じこと。
// 区切りの途中で子が失敗したら全体が失敗し、次の回は続きの区切りから動いて、同じ結果になること。
// 小さな DB の表の形は lib/db/migrate.ts（ensureSchema）、値は作ったもの。
// GOLDEN は、元のスクリプト（aad6b3a、1 つの処理で全銘柄）をこの DB で動かした結果の sha256。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createClient } from '@libsql/client'
import { ensureSchema } from '@/lib/db/migrate'

if (process.env.STOCKBOARD_RUNTIME_SCOPE !== 'test' || !process.env.STOCKBOARD_DB_PATH) {
  throw new Error('Run with npm run test:forward-extrema-chunks (the isolated test runtime)')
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

function run(env: Record<string, string>): { status: number | null; output: string } {
  const result = spawnSync(path.join(root, 'node_modules', '.bin', 'tsx'), ['scripts/batch-forward-extrema.ts'], {
    cwd: root,
    env: {
      ...process.env,
      FORWARD_EXTREMA_START_DATE: '1900-01-01',
      FORWARD_EXTREMA_HORIZONS: '5,10,20,40,60,90,200',
      FORWARD_EXTREMA_PROGRESS_EVERY: '4',
      FORWARD_EXTREMA_WRITE_BATCH_TICKERS: '2',
      FORWARD_EXTREMA_RESUME: '1',
      STOCKBOARD_CHECKPOINT_DIR: checkpoints,
      ...env,
    },
    encoding: 'utf8',
    timeout: 180_000,
  })
  return { status: result.status, output: `${result.stdout}\n${result.stderr}` }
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
    }
  }
  if (record) return

  // 銘柄の順は A00000, T00000.. なので、3 つ目の区切りは T00005..T00007。T00007 の書き込みで失敗する。
  // 全体が失敗し、batch_runs は失敗の 1 行。T00005・T00006 は書かれ、T00007 から先は書かれない。
  await buildFixture('T00007')
  // 進み具合の記録の間隔を大きくし、区切りごとの checkpoint だけで続きから動くことを確かめる。
  const failed = run({ ...MODES.weekly, FORWARD_EXTREMA_TICKER_PROCESS_CHUNK: '3', FORWARD_EXTREMA_PROGRESS_EVERY: '100' })
  assert.notEqual(failed.status, 0, failed.output)
  assert.match(failed.output, /forward_extrema ticker process failed at T00005\.\.T00007: code=1/)
  assert.doesNotMatch(failed.output, /forward_extrema complete: \d+ rows\s*$/)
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
  const after = await state()
  await buildFixture()
  assert.equal(run(MODES.weekly).status, 0)
  const once = await state()
  assert.deepStrictEqual({ ...after, runs: [], sha256: '' }, { ...once, runs: [], sha256: '' }, 'the resumed run ends with the same rows and coverage')
  assert.deepStrictEqual(after.runs.map((row) => row.slice(0, 2)), [['forward_extrema', 'failed'], ['forward_extrema', 'success']])

  console.log('ok: forward-extrema-chunks (same rows, coverage, labels and batch_runs as aad6b3a for chunks 1/3/50 on the weekly, daily and baseline paths; a failed chunk fails the run and the next run resumes)')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
