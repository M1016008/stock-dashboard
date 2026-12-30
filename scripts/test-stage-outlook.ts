// 「次の 6 ステージの見込み」（lib/stage-outlook.ts・scripts/build-stage-outlook.ts）を、隔離の試験環境の一時の DB と
// 合成のデータで確かめる（本番の DB は開かない）。答え合わせには、手順 0（12/20、12/14 の写し）で数えた問い合わせ
// （報告フォルダ backup-20261213/ssd-read-sql-20261220-m0/b2-outlook.sql）を、期間と除く銘柄だけ定数に替えて使う。
// 除く銘柄 1663 と期間（2016-11-01〜2022-12-30）は lib/research/discovery-period.ts と計画書 (b) の 2 章に合わせた。
import './lib/require-isolated-test-db'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { execAll, execGet, execRun } from '@/lib/db/client'
import { acquireExclusiveUpdateLock } from '@/lib/server/update-lock'
import { assertIsolatedRuntimeEnvironment } from '@/lib/runtime/isolation'
import {
  STAGE_OUTLOOK_DEFINITION,
  STAGE_OUTLOOK_END,
  STAGE_OUTLOOK_EXCLUDED_TICKERS,
  STAGE_OUTLOOK_START,
  StageOutlookAccumulator,
  stageOutlookCode,
  type StageOutlookDay,
} from '@/lib/stage-outlook'

// 表を消す・書くので、隔離の試験環境（launcher が一時フォルダの DB・Turso なしを固定する）でだけ動かす。
if (assertIsolatedRuntimeEnvironment() !== 'test' || !process.env.STOCKBOARD_DB_PATH?.includes('stockboard-test-')) {
  throw new Error('run this test through `npm run test:stage-outlook` (isolated test runtime)')
}

// ─── 1. 数え方（DB を読まない部分） ───
function pureChecks(): void {
  assert.equal(stageOutlookCode([1, 2, 3, 4, 5, 6]), '123456')
  assert.equal(stageOutlookCode([null, 7, 0, 4, 4, 4]), '---444') // 1〜6 でない値は決まらない桁
  assert.equal(stageOutlookCode([1.5, 2, 3, 4, 5, 6]), '-23456')

  // 25 本の日。dayIndex は 0..24 だが、12 本目の前に 11 営業日の空白（12 本目以降は +11）。
  const day = (k: number, close: number, code: string | null): StageOutlookDay => ({
    dayIndex: k < 12 ? k : k + 11, date: `2020-01-${String(k + 1).padStart(2, '0')}`, close, code,
  })
  const days = Array.from({ length: 25 }, (_, k) => day(k, 100 + k, '111111'))
  days[0] = day(0, 100, '1-1111')  // 決まらない桁がある日は場面にしない
  days[13] = day(13, 113, null)     // スナップショットが無い日（3 本目の 10 本先）は除く
  days[15] = day(15, 105, '222-22') // 決まらない桁がある日（場面にしない）
  const accumulator = new StageOutlookAccumulator(40)
  accumulator.addTicker('T001', days)
  const summary = accumulator.summaryRows()
  const h10 = summary.find((row) => row.code === '111111' && row.horizonDays === 10)!
  // 場面は 0..24 本目のうち null・'-' を含む 0・13・15 本目を除く 22 個。10 本先があるのは 1..12・14 本目の 13 個。
  // 空白（12 本目の前）をまたぐのは 2..11 本目（10 本先が 12..21 本目）の 10 個 → 除く。残りは 1 本目（10 本先は 11 本目）と
  // 12・14 本目（10 本先は 22・24 本目）で、どれも上がった。
  assert.equal(accumulator.scenes, 22)
  assert.deepEqual([h10.nUp, h10.nDown, h10.nFlat, h10.nExcluded, h10.nTickersUp, h10.nDates], [3, 0, 0, 10, 1, 3])
  const h20 = summary.find((row) => row.code === '111111' && row.horizonDays === 20)!
  // 20 本先があるのは 1..4 本目。どれも空白をまたぐ → 除く。
  assert.deepEqual([h20.nUp, h20.nDown, h20.nFlat, h20.nExcluded, h20.nDates], [0, 0, 0, 4, 0])
  assert.equal(summary.some((row) => row.code.includes('-')), false)

  // 空白の無い 2 本目の銘柄: 5 本目の 10 本先は同じ終値、3 本目の 10 本先はスナップショットが無い、決まらない桁の次のコード
  const plain = Array.from({ length: 22 }, (_, k): StageOutlookDay => ({ dayIndex: k, date: `2021-02-${String(k + 1).padStart(2, '0')}`, close: 200 - k, code: '333333' }))
  plain[13] = { ...plain[13], code: null }
  plain[15] = { ...plain[15], close: plain[5].close, code: '3-3333' }
  plain[16] = { ...plain[16], code: '33-333' }
  accumulator.addTicker('T002', plain)
  const t2 = accumulator.summaryRows().find((row) => row.code === '333333' && row.horizonDays === 10)!
  // 10 本先があるのは 0..11 本目（12 個、どれも場面）。3 本目は 10 本先（13 本目）にスナップショットが無いので除く、
  // 5 本目は 10 本先（15 本目）が同じ終値（変わらず）、残り 10 個は下がった。6 本目の 10 本先（16 本目）は決まらない桁のコード。
  assert.deepEqual([t2.nUp, t2.nDown, t2.nFlat, t2.nExcluded, t2.nTickersDown, t2.nDates], [0, 10, 1, 1, 1, 11])
  const next = accumulator.nextRows().filter((row) => row.code === '333333' && row.horizonDays === 10)
    .map((row) => [row.direction, row.nextCode, row.n, row.nTickers].join('|')).sort()
  assert.deepEqual(next, ['down|33-333|1|1', 'down|333333|9|1'])
  const t2h20 = accumulator.summaryRows().find((row) => row.code === '333333' && row.horizonDays === 20)!
  assert.deepEqual([t2h20.nDown, t2h20.nExcluded], [2, 0]) // 0・1 本目 → 20・21 本目、どちらも下がった
  assert.throws(() => accumulator.addTicker('T001', days), /added twice/)
  assert.throws(() => new StageOutlookAccumulator(40).addTicker('T009', [plain[1], plain[0]]), /not in date order/)

  // 空白がちょうど 10 営業日なら数える（11 営業日で除くのは上の T001）。6 本目の前に 10 日の空白、0・1 本目の 10 本先は 10・11 本目
  const edge = new StageOutlookAccumulator(40)
  edge.addTicker('T010', Array.from({ length: 12 }, (_, k): StageOutlookDay => ({
    dayIndex: k < 6 ? k : k + 10, date: `2022-03-${String(k + 1).padStart(2, '0')}`, close: 300 + k, code: '444444' })))
  const e10 = edge.summaryRows().find((row) => row.code === '444444' && row.horizonDays === 10)!
  assert.deepEqual([e10.nUp, e10.nExcluded], [2, 0])
}

// ─── 2. 作る道具（一時の DB） ───
function weekdays(start: string, end: string): string[] {
  const dates: string[] = []
  for (const day = new Date(`${start}T00:00:00Z`); day.toISOString().slice(0, 10) <= end; day.setUTCDate(day.getUTCDate() + 1)) {
    if (day.getUTCDay() !== 0 && day.getUTCDay() !== 6) dates.push(day.toISOString().slice(0, 10))
  }
  return dates
}

// 2016-10 の日（期間の前）と、2022-10〜2023-01（期間の終わりをまたぐ）の日。
const DATES = [...weekdays('2016-10-17', '2016-12-30'), ...weekdays('2022-10-03', '2023-01-31')]
const TICKERS = ['A001', 'A002', 'B001', 'G001', 'N001', STAGE_OUTLOOK_EXCLUDED_TICKERS[0]]
// コードは 9 日ごとに替わる。7 日に 1 日は 1 本の線が決まらない（NULL）。
const stageFor = (tickerIndex: number, dateIndex: number, axis: number): number | null =>
  dateIndex % 7 === 3 && axis === tickerIndex % 6 ? null : ((Math.floor((tickerIndex * 5 + dateIndex) / 9) + axis) % 6) + 1
const closeFor = (tickerIndex: number, dateIndex: number): number =>
  tickerIndex === 1 && dateIndex >= 10 && dateIndex % 10 === 0 ? closeFor(tickerIndex, dateIndex - 10) // 10 本先が同じ終値（変わらず）
    : 100 + ((tickerIndex * 31 + dateIndex * 17) % 23) - 11

async function seed(): Promise<void> {
  const statements: string[] = []
  TICKERS.forEach((ticker, t) => {
    DATES.forEach((date, d) => {
      if (ticker === 'G001' && d >= 20 && d < 34) return // 14 営業日の売買の空白（ほかの銘柄は売買がある）
      if (ticker === 'N001' && d % 4 === 1) { /* スナップショットの無い日（終値だけ） */ } else {
        const stages = [0, 1, 2, 3, 4, 5].map((axis) => stageFor(t, d, axis))
        // 期間の後の日は、期間の中の数に効かないことを見るため、全部 1 の決まったコードにする
        const values = date > STAGE_OUTLOOK_END ? [1, 1, 1, 1, 1, 1] : stages
        statements.push(`INSERT INTO daily_snapshots (ticker, date, daily_a_stage, daily_b_stage, weekly_a_stage, weekly_b_stage, monthly_a_stage, monthly_b_stage)
          VALUES ('${ticker}', '${date}', ${values.map((value) => value ?? 'NULL').join(', ')})`)
      }
      // 期間の後の終値は大きく跳ねさせる（読んでしまうと上がった・下がったの数が変わる）
      const close = date > STAGE_OUTLOOK_END ? 10_000 + d : closeFor(t, d)
      statements.push(`INSERT INTO ohlcv_daily (ticker, date, open, high, low, close, volume) VALUES ('${ticker}', '${date}', ${close}, ${close}, ${close}, ${close}, 1000)`)
    })
  })
  for (const statement of statements) await execRun(statement)
}

// 手順 0 の問い合わせ（b2-outlook.sql）。期間と除く銘柄だけを定数から入れた。
const REFERENCE_SQL = `
WITH td AS (
  SELECT date, ROW_NUMBER() OVER (ORDER BY date) AS gd
  FROM (SELECT DISTINCT date FROM ohlcv_daily WHERE date BETWEEN '${STAGE_OUTLOOK_START}' AND '${STAGE_OUTLOOK_END}')
),
j AS (
  SELECT o.ticker AS ticker, o.date AS date, o.close AS close, td.gd AS gd,
         CASE WHEN s.ticker IS NULL THEN NULL ELSE
           COALESCE(s.daily_a_stage, '-') || COALESCE(s.daily_b_stage, '-') || COALESCE(s.weekly_a_stage, '-') ||
           COALESCE(s.weekly_b_stage, '-') || COALESCE(s.monthly_a_stage, '-') || COALESCE(s.monthly_b_stage, '-') END AS code
  FROM ohlcv_daily AS o NOT INDEXED
  JOIN td ON td.date = o.date
  LEFT JOIN daily_snapshots AS s ON s.ticker = o.ticker AND s.date = o.date
  WHERE o.date BETWEEN '${STAGE_OUTLOOK_START}' AND '${STAGE_OUTLOOK_END}'
    AND o.ticker NOT IN (${STAGE_OUTLOOK_EXCLUDED_TICKERS.map((ticker) => `'${ticker}'`).join(',')})
),
w1 AS (
  SELECT ticker, date, close, code, gd - LAG(gd) OVER win - 1 AS gap_before,
         LEAD(code, 10) OVER win AS c10, LEAD(close, 10) OVER win AS p10,
         LEAD(code, 20) OVER win AS c20, LEAD(close, 20) OVER win AS p20
  FROM j
  WINDOW win AS (PARTITION BY ticker ORDER BY date)
),
w2 AS (
  SELECT *,
    MAX(gap_before) OVER (PARTITION BY ticker ORDER BY date ROWS BETWEEN 1 FOLLOWING AND 10 FOLLOWING) AS gap10,
    MAX(gap_before) OVER (PARTITION BY ticker ORDER BY date ROWS BETWEEN 1 FOLLOWING AND 20 FOLLOWING) AS gap20
  FROM w1
),
ev AS (
  SELECT ticker, date, code, close, 10 AS h, c10 AS nc, p10 AS np, gap10 AS gap FROM w2 WHERE code NOT LIKE '%-%'
  UNION ALL
  SELECT ticker, date, code, close, 20 AS h, c20 AS nc, p20 AS np, gap20 AS gap FROM w2 WHERE code NOT LIKE '%-%'
),
cls AS MATERIALIZED (
  SELECT code, h, ticker, date,
    CASE WHEN np IS NULL THEN 'no_next'
         WHEN COALESCE(gap, 0) > 10 THEN 'gap'
         WHEN nc IS NULL THEN 'no_code'
         WHEN np > close THEN 'up'
         WHEN np < close THEN 'down'
         ELSE 'flat' END AS dir,
    nc
  FROM ev
)`

type Count = { code: string; h: number; dir: string; next_code: string; n: number; tickers: number; dates: number }

async function reference() {
  const rows = await execAll<Count>(`${REFERENCE_SQL}
    SELECT code, h, dir, nc AS next_code, COUNT(*) AS n, COUNT(DISTINCT ticker) AS tickers, COUNT(DISTINCT date) AS dates
    FROM cls WHERE dir IN ('up', 'down') GROUP BY code, h, dir, nc
    UNION ALL
    SELECT code, h, dir, '*', COUNT(*), COUNT(DISTINCT ticker), COUNT(DISTINCT date) FROM cls GROUP BY code, h, dir
    UNION ALL
    SELECT code, h, 'counted', '*', COUNT(*), 0, COUNT(DISTINCT date) FROM cls WHERE dir IN ('up', 'down', 'flat') GROUP BY code, h`)
  const pick = (code: string, h: number, dir: string) => rows.find((row) => row.code === code && row.h === h && row.dir === dir && row.next_code === '*')
  const keys = [...new Set(rows.map((row) => `${row.code}|${row.h}`))].sort()
  const summary = keys.flatMap((key) => {
    const [code, h] = [key.split('|')[0], Number(key.split('|')[1])]
    const n = (dir: string) => Number(pick(code, h, dir)?.n ?? 0)
    const tickers = (dir: string) => Number(pick(code, h, dir)?.tickers ?? 0)
    // 期間の外（no_next）だけの組は、道具では行を作らない
    if (n('up') + n('down') + n('flat') + n('gap') + n('no_code') === 0) return []
    return [[code, h, n('up'), n('down'), n('flat'), tickers('up'), tickers('down'), Number(pick(code, h, 'counted')?.dates ?? 0), n('gap') + n('no_code')].join('|')]
  })
  const next = rows.filter((row) => row.next_code !== '*' && (row.dir === 'up' || row.dir === 'down'))
    .map((row) => [row.code, row.h, row.dir, row.next_code, row.n, row.tickers].join('|')).sort()
  const dirs = new Set(rows.map((row) => row.dir))
  return { summary, next, dirs }
}

async function stored(definition = STAGE_OUTLOOK_DEFINITION) {
  const summary = (await execAll<Record<string, string | number>>(
    `SELECT * FROM stage_code_outlook_summary WHERE definition = ? ORDER BY code, horizon_days`, [definition]))
    .map((row) => [row.code, row.horizon_days, row.n_up, row.n_down, row.n_flat, row.n_tickers_up, row.n_tickers_down, row.n_dates, row.n_excluded].join('|'))
  const next = (await execAll<Record<string, string | number>>(
    `SELECT * FROM stage_code_outlook_next WHERE definition = ?`, [definition]))
    .map((row) => [row.code, row.horizon_days, row.direction, row.next_code, row.n, row.n_tickers].join('|')).sort()
  return { summary, next }
}

function run(expectedStatus = 0, extraEnv: Record<string, string> = {}): string {
  // 子の処理も、この試験の隔離の環境（一時の DB）をそのまま受け継ぐ
  const result = spawnSync('./node_modules/.bin/tsx', ['scripts/build-stage-outlook.ts'], {
    cwd: process.cwd(), env: { ...process.env, STAGE_OUTLOOK_MAX_MBPS: '0', ...extraEnv },
    encoding: 'utf8', timeout: 180_000, maxBuffer: 16 * 1024 * 1024,
  })
  assert.equal(result.status, expectedStatus, `${result.stdout}\n${result.stderr}`)
  return result.stdout + result.stderr
}

async function dbChecks(): Promise<void> {
  await seed()
  const expected = await reference()
  // 合成のデータに、手順 0 のすべての分け方（上がった・下がった・変わらず・空白・スナップショット無し・期間の外）がある
  for (const dir of ['up', 'down', 'flat', 'gap', 'no_code', 'no_next']) assert.ok(expected.dirs.has(dir), `synthetic data lacks ${dir}`)
  assert.ok(expected.next.some((row) => row.split('|')[3].includes('-')), 'synthetic data lacks a next code with an undetermined digit')

  // 本番は SKIP_SCHEMA_ENSURE=1 で migrate が動かないので、表が無くても道具が作る
  await execRun(`DROP TABLE stage_code_outlook_summary`)
  await execRun(`DROP TABLE stage_code_outlook_next`)
  const tables = async () => (await execAll<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'stage_code_outlook_%'`)).length
  // 読む速さの上限が数でない・負なら、何もせずに止まる（上限なしにしない）
  for (const value of ['abc', '-1', '']) assert.match(run(1, { STAGE_OUTLOOK_MAX_MBPS: value }), /STAGE_OUTLOOK_MAX_MBPS must be a number >= 0/)
  // ほかの書き手がロックを持っている間は、表も作らずに止まる（表を作るのはロックを取った後）
  const other = await acquireExclusiveUpdateLock('stage_transitions')
  assert.ok(other)
  assert.match(run(1, { SKIP_SCHEMA_ENSURE: '1' }), /stage outlook deferred: another update writer is active/)
  await other.release()
  assert.equal(await tables(), 0)
  const first = run(0, { SKIP_SCHEMA_ENSURE: '1' })
  assert.match(first, new RegExp(`stage outlook: ${STAGE_OUTLOOK_DEFINITION.replace(/[.]/g, '\\.')}: 5 tickers`)) // 1663 は読まない
  const built = await stored()
  assert.deepEqual(built.summary, expected.summary)
  assert.deepEqual(built.next, expected.next)
  assert.ok(built.next.length > 0 && built.summary.length > 0)

  // もう一度流しても同じ（行が倍にならない）。別の定義の版の行は消さない
  await execRun(`INSERT INTO stage_code_outlook_summary (definition, code, horizon_days, n_up, n_down, n_flat, n_tickers_up, n_tickers_down, n_dates, n_excluded)
    VALUES ('v0-old', '111111', 10, 1, 1, 0, 1, 1, 1, 0)`)
  run()
  assert.deepEqual(await stored(), built)
  assert.deepEqual((await stored('v0-old')).summary, ['111111|10|1|1|0|1|1|1|0'])

  // 期間の後の行を替えても、結果は変わらない（2022-12-30 より後は読まない）
  await execRun(`UPDATE ohlcv_daily SET close = close * 3 WHERE date > ?`, [STAGE_OUTLOOK_END])
  await execRun(`UPDATE daily_snapshots SET daily_a_stage = 6 WHERE date > ?`, [STAGE_OUTLOOK_END])
  run()
  assert.deepEqual(await stored(), built)

  // 期間の中の終値が変われば、結果も変わる（読んだ値で数えている）
  await execRun(`UPDATE ohlcv_daily SET close = 1 WHERE ticker = 'A001' AND date = '2022-12-01'`)
  run()
  assert.notDeepEqual(await stored(), built)
  assert.deepEqual(await stored(), { summary: (await reference()).summary, next: (await reference()).next })

  // 書く途中で止まったら（2 つ目の表に入れる文が失敗）、2 つの表とも前の行のまま（消すのと入れるのは 1 つの取引）
  const before = await stored()
  await execRun(`CREATE TRIGGER stage_outlook_test_abort BEFORE INSERT ON stage_code_outlook_next BEGIN SELECT RAISE(ABORT, 'stage outlook test abort'); END`)
  assert.match(run(1), /stage outlook test abort/)
  await execRun(`DROP TRIGGER stage_outlook_test_abort`)
  assert.deepEqual(await stored(), before)

  // ステージが 6 つそろう日が 1 つも無い（スナップショットが空など）ときも失敗にして、前の行を残す（この後の試験は元の値を使わない）
  await execRun(`UPDATE daily_snapshots SET daily_a_stage = NULL WHERE date >= ? AND date <= ?`, [STAGE_OUTLOOK_START, STAGE_OUTLOOK_END])
  assert.match(run(1), /no day has all six stages in the period; nothing was rewritten/)
  assert.deepEqual(await stored(), before)

  // 記録の行（batch_runs）を書けないときも、ロックは返す
  await execRun(`CREATE TRIGGER stage_outlook_test_runs BEFORE INSERT ON batch_runs WHEN NEW.job_type = 'stage_outlook_build'
    BEGIN SELECT RAISE(ABORT, 'stage outlook test batch_runs'); END`)
  assert.match(run(1), /stage outlook test batch_runs/)
  await execRun(`DROP TRIGGER stage_outlook_test_runs`)
  assert.equal((await execGet<{ status: string }>(`SELECT status FROM update_locks WHERE job_type = 'stage_outlook_build'`))?.status, 'idle')
  assert.deepEqual(await stored(), before)

  // 元が空のときは失敗にして、前の行を残す
  await execRun(`DELETE FROM ohlcv_daily WHERE date >= ? AND date <= ?`, [STAGE_OUTLOOK_START, STAGE_OUTLOOK_END])
  assert.match(run(1), /ohlcv_daily has no rows in the period; nothing was rewritten/)
  assert.deepEqual(await stored(), before)

  const runs = (await execAll<{ job_type: string; status: string }>(`SELECT job_type, status FROM batch_runs ORDER BY id`))
    .map((row) => `${row.job_type}:${row.status}`)
  assert.deepEqual(runs, [...Array(4).fill('stage_outlook_build:success'), ...Array(3).fill('stage_outlook_build:failed')])
}

// ─── 3. つなぎ（ロックの一覧と表の形） ───
function sourceChecks(): void {
  const updateLock = readFileSync('lib/server/update-lock.ts', 'utf8')
  for (const list of ['EXCLUSIVE_UPDATE_JOB_TYPES', 'JP_STOCKBOARD_UPDATE_JOB_TYPES']) {
    const start = updateLock.indexOf(`export const ${list} = [`)
    assert.ok(start >= 0, list)
    assert.match(updateLock.slice(start, updateLock.indexOf('] as const', start)), /'stage_outlook_build'/, list)
  }
  assert.match(updateLock, /\/scripts\\\/build-stage-outlook\\\.\(\?:ts\|js\)\\b\//)
  assert.match(readFileSync('lib/db/migrate.ts', 'utf8'), /\.\.\.STAGE_OUTLOOK_DDL,/)
  // 毎日の処理からは呼ばない
  assert.doesNotMatch(readFileSync('scripts/refresh-after-ohlcv.ts', 'utf8'), /build-stage-outlook/)
}

async function main(): Promise<void> {
  pureChecks()
  sourceChecks()
  await dbChecks()
  console.log('stage outlook: PASS')
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
