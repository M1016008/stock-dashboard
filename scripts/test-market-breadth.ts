import './lib/require-isolated-test-db'
// マーケットの推移の図の表 market_breadth_daily（設計 05-market-trend-design.md、T1・T2）の試験。試験用の一時的な DB で確かめる。
// 偽物の出どころ: 銘柄・値・日付は架空。表の列は lib/db/migrate.ts の daily_snapshots・ohlcv_daily・ticker_universe・batch_runs・market_* の定義のとおり。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execAll, execRun } from '@/lib/db/client'
import {
  marketBreadthJobType,
  MARKET_BREADTH_DDL,
  MARKET_BREADTH_VALUE_COLUMNS,
  marketBreadthRowOf,
  marketBreadthSignature,
} from '@/lib/market-breadth'
import { MARKET_BREADTH_AXIS_KEYS, MARKET_BREADTH_MA_PERIODS } from '@/lib/market-breadth-ddl'
import { MARKET_HERO_AXES } from '@/lib/market-hero'
import { MARKET_TODAY_MA_KEYS, type MarketTodayBody } from '@/lib/market-today'
import { refreshMarketBreadthDates, runMarketBreadthBackfill, runMarketBreadthDaily } from '@/lib/server/market-breadth'
import { getMarketToday } from '@/lib/server/market-today'
import { getUsMarketToday } from '@/lib/server/market-us-today'
import { loadMarketTrend } from '@/lib/server/market-trend'

// 表の形は画面の数え方と同じ並び（migrate が読む DDL はほかの lib を import しないので、ここで突き合わせる）
assert.deepEqual([...MARKET_BREADTH_MA_PERIODS], MARKET_TODAY_MA_KEYS.map((key) => key.slice(3)))
assert.deepEqual([...MARKET_BREADTH_AXIS_KEYS], MARKET_HERO_AXES.map((axis) => axis.toLowerCase()))
for (const column of MARKET_BREADTH_VALUE_COLUMNS) assert.match(MARKET_BREADTH_DDL[0], new RegExp(`\\b${column}\\b`))

async function main() {
  await execRun(`CREATE TABLE IF NOT EXISTS historical_universe (ticker TEXT PRIMARY KEY, sector33_code TEXT, sector33_name TEXT, name TEXT)`)
  await execRun(`INSERT INTO ticker_universe (ticker, name, sector33_code) VALUES ('1001', 'A', '3050'), ('1002', 'B', '3650'), ('1003', 'C', '9999')`)
  const snap = (ticker: string, date: string, ma: number, code: string) => execRun(
    `INSERT INTO daily_snapshots (ticker, date, ma_5, ma_25, ma_75, ma_150, ma_300, daily_a_stage, daily_b_stage, weekly_a_stage, weekly_b_stage, monthly_a_stage, monthly_b_stage)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [ticker, date, ma, ma, ma, ma, ma, ...code.split('').map(Number)])
  const px = (ticker: string, date: string, close: number) =>
    execRun(`INSERT INTO ohlcv_daily (ticker, date, open, high, low, close, volume) VALUES (?, ?, ?, ?, ?, ?, 1000)`, [ticker, date, close, close, close, close])
  // 12/25（金）・12/28（月）・12/29（火）。1003 は「その他」で除く
  const days = ['2026-12-25', '2026-12-28', '2026-12-29']
  for (const [index, day] of days.entries()) {
    await snap('1001', day, 100, index === 2 ? '111111' : '211111')
    await snap('1002', day, 100, '444444')
    await snap('1003', day, 100, '111111')
    await px('1001', day, 100 + index * 5)
    await px('1002', day, 100 - index * 5)
    await px('1003', day, 100)
  }

  // 推移の図：行が無いうちは出さない（準備中に残す）
  assert.equal(await loadMarketTrend('JP', null), null)
  // 過去分が済むまで、毎日の分は何もしない（表にも触れない）
  assert.deepEqual(await runMarketBreadthDaily('JP', 10), { status: 'waiting_for_backfill', dates: 0, changed: 0 })
  assert.equal((await execAll(`SELECT * FROM market_breadth_daily`)).length, 0)

  // 過去分：3 日とも書く。行は画面の読み出し（getMarketToday）と同じ数
  const seen: string[] = []
  assert.deepEqual(await runMarketBreadthBackfill('JP', 250, (date) => { seen.push(date) }), { status: 'ok', dates: 3, changed: 3, skipped: 0 })
  assert.deepEqual(seen, days)
  const rows = await execAll<Record<string, unknown>>(`SELECT * FROM market_breadth_daily WHERE market = 'JP' ORDER BY date`)
  assert.deepEqual(rows.map((row) => row.date), days)
  const screen = (await getMarketToday({ date: '2026-12-29' })) as MarketTodayBody
  assert.equal(marketBreadthSignature(rows[2]), marketBreadthSignature(marketBreadthRowOf(screen)))
  assert.equal(rows[2].basis, 'market-today-v1')
  assert.deepEqual([rows[2].previous_date, rows[2].universe, rows[2].excluded], ['2026-12-28', 2, 1])
  assert.deepEqual([rows[2].advances, rows[2].declines, rows[2].unchanged], [1, 1, 0])
  assert.deepEqual([rows[2].above_25, rows[2].counted_25], [1, 2])
  assert.deepEqual([rows[2].s1_da, rows[2].s4_da, rows[2].decided_da], [1, 1, 2])
  // いちばん古い日は前の営業日（12/24）の値が無い：値上がり・値下がりは 0 でなく null
  assert.deepEqual([rows[0].previous_date, rows[0].advances, rows[0].declines], [null, null, null])

  // 推移の図（T3）：表の行と TOPIX を読む。いちばん古い日は前の営業日と比べられないので騰落ラインを切る
  await execRun(`INSERT INTO indices_daily (code, date, close) VALUES ('0000', '2026-12-25', 2000), ('0000', '2026-12-29', 2100)`)
  assert.equal(await loadMarketTrend('JP', null), null) // 行はあるが過去分の成功がまだ（途中）：出さない
  // 数えた日の数が 2 の成功（範囲を狭めた流し直し）：古い 1 行は出さない
  await execRun(`INSERT INTO batch_runs (job_type, started_at, finished_at, status, total_tickers) VALUES (?, unixepoch(), unixepoch(), 'success', 2)`, [marketBreadthJobType('backfill', 'JP')])
  assert.deepEqual((await loadMarketTrend('JP', null))?.dates, days.slice(1))
  assert.equal(await loadMarketTrend('JP', '2026-12-28'), null) // 窓（新しい 2 日）の中で 12/28 までは 1 点：窓の外の 12/25 は入れない
  await execRun(`INSERT INTO batch_runs (job_type, started_at, finished_at, status) VALUES (?, unixepoch(), unixepoch(), 'success')`, [marketBreadthJobType('backfill', 'JP')])
  assert.equal(await loadMarketTrend('JP', null), null) // 数えた日の数が無い成功は使わない
  await execRun(`INSERT INTO batch_runs (job_type, started_at, finished_at, status, total_tickers) VALUES (?, unixepoch(), unixepoch(), 'success', 3)`, [marketBreadthJobType('backfill', 'JP')])
  const trend = await loadMarketTrend('JP', null)
  assert.ok(trend)
  assert.deepEqual(trend.dates, days)
  assert.deepEqual(trend.adLine, [null, 0, 0])
  assert.deepEqual(trend.index, [2000, null, 2100])
  assert.deepEqual(trend.above[25], [0, 0.5, 0.5]) // 12/25 は終値＝線（上ではない）
  assert.deepEqual(trend.spread.da, [-0.5, -0.5, 0])
  assert.deepEqual((await loadMarketTrend('JP', '2026-12-28'))?.dates, days.slice(0, 2))
  assert.equal(await loadMarketTrend('JP', '2026-12-25'), null) // 点が 1 つだけ

  // その日の行が無い日（さらに前の日が返る）は書かず、数えられなかった日として返す（過去分はこのとき成功にしない）
  assert.deepEqual(await refreshMarketBreadthDates('JP', ['2026-12-26']), { changed: [], skipped: ['2026-12-26'] })
  // もう一度流しても同じ（書き直さない）
  assert.equal((await runMarketBreadthBackfill('JP', 250)).changed, 0)

  // 毎日の分：過去分が成功した後だけ動き、取り直しで変わった日だけ書き直す
  assert.deepEqual(await runMarketBreadthDaily('JP', 10), { status: 'ok', dates: 3, changed: 0 })
  await execRun(`UPDATE ohlcv_daily SET close = 90 WHERE ticker = '1001' AND date = '2026-12-28'`)
  assert.deepEqual(await runMarketBreadthDaily('JP', 10), { status: 'ok', dates: 3, changed: 1 }) // 12/28 だけ（12/29 は上がり・下がりの数が同じ）
  const after = await execAll<{ date: string; advances: number; declines: number }>(`SELECT date, advances, declines FROM market_breadth_daily WHERE date >= '2026-12-28' ORDER BY date`)
  assert.deepEqual(after.map((row) => [row.date, row.advances, row.declines]), [['2026-12-28', 0, 2], ['2026-12-29', 1, 1]])
  // 最後の過去分が失敗なら、毎日の分はまた待つ（流し直しの途中の行を混ぜない）
  await execRun(`INSERT INTO batch_runs (job_type, started_at, status) VALUES (?, unixepoch(), 'failed')`, [marketBreadthJobType('backfill', 'JP')])
  assert.equal(await loadMarketTrend('JP', null), null) // 流し直しが失敗・途中の間は図も出さない（行が混ざるため）
  assert.equal((await runMarketBreadthDaily('JP', 10)).status, 'waiting_for_backfill')

  // 米国株（T2）：株だけ・補正後の終値で、画面（getUsMarketToday）と同じ行。日本株の行とは混ざらない
  await execRun(`INSERT INTO market_universe (market, ticker, name, asset_type, source) VALUES ('US', 'AAPL', 'Apple', 'Stock', 'test'), ('US', 'MSFT', 'Microsoft', NULL, 'test'), ('US', 'SPY', 'SPDR', 'ETF', 'test')`)
  const usDays = ['2026-12-23', '2026-12-24', '2026-12-28'] // 12/25 は休場
  for (const [index, day] of usDays.entries()) {
    for (const ticker of ['AAPL', 'MSFT', 'SPY']) {
      const adj = ticker === 'MSFT' ? 100 - index : 100 + index
      await execRun(`INSERT INTO market_ohlcv_daily (market, ticker, date, open, high, low, close, volume, adj_high, adj_low, adj_close, source) VALUES ('US', ?, ?, 1, ?, ?, ?, 1, ?, ?, ?, 'test')`,
        [ticker, day, adj * 4, adj * 4, adj * 4, adj, adj, adj])
      await execRun(`INSERT INTO market_daily_snapshots (market, ticker, date, ma_5, ma_25, ma_75, ma_150, ma_300, daily_a_stage, daily_b_stage, weekly_a_stage, weekly_b_stage, monthly_a_stage, monthly_b_stage)
        VALUES ('US', ?, ?, 100, 100, 100, 100, 100, 1, 1, 1, 1, 1, 1)`, [ticker, day])
    }
  }
  assert.equal((await runMarketBreadthDaily('US', 10)).status, 'waiting_for_backfill') // 米国株の過去分は別に数える
  assert.deepEqual(await runMarketBreadthBackfill('US', 250), { status: 'ok', dates: 3, changed: 3, skipped: 0 })
  const usRows = await execAll<Record<string, unknown>>(`SELECT * FROM market_breadth_daily WHERE market = 'US' ORDER BY date`)
  assert.deepEqual(usRows.map((row) => row.date), usDays)
  const usScreen = (await getUsMarketToday({ date: '2026-12-28' })) as MarketTodayBody
  assert.equal(marketBreadthSignature(usRows[2]), marketBreadthSignature(marketBreadthRowOf(usScreen)))
  assert.deepEqual([usRows[2].previous_date, usRows[2].universe, usRows[2].advances, usRows[2].declines], ['2026-12-24', 2, 1, 1]) // SPY は除く
  assert.equal((await execAll(`SELECT * FROM market_breadth_daily WHERE market = 'JP'`)).length, 3)

  // 米国株の日次の 1 段：2 年足の段の後、失敗しても止めない・やり直さない、環境変数 1 つで飛ばせる
  const usUpdate = readFileSync('scripts/update-us-latest.ts', 'utf8')
  assert.ok(usUpdate.indexOf("runCommand('npm', ['run', 'batch:market-breadth:us'], { MARKET_BREADTH_SKIP_LOCK: '1', UPDATE_CHILD_TIMEOUT_MINUTES: '25' }, heartbeat)") > usUpdate.indexOf("runNpm('batch:two-year-line-serving'"))
  assert.equal(usUpdate.includes("runNpm('batch:market-breadth"), false)
  assert.match(usUpdate, /process\.env\.MARKET_BREADTH_DAILY !== '0'/)

  // 日次の 1 段：6 ステージの分布の後、失敗しても止めない、環境変数 1 つで飛ばせる。日次のロックの仲間に入れる
  const refresh = readFileSync('scripts/refresh-after-ohlcv.ts', 'utf8')
  assert.ok(refresh.indexOf("runScript('scripts/batch-market-breadth.ts', { MARKET_BREADTH_SKIP_LOCK: '1' }, 25)") > refresh.indexOf("runScript('scripts/batch-stage-distribution.ts'"))
  assert.equal(refresh.includes("runRequired('scripts/batch-market-breadth.ts'"), false)
  assert.match(refresh, /process\.env\.MARKET_BREADTH_DAILY !== '0'/)
  const updateLock = readFileSync('lib/server/update-lock.ts', 'utf8')
  assert.match(updateLock, /batch-market-breadth/)
  // 手で流す過去分と日次は互いに待つ（既存の calendar_stage_backfill_jp/us と同じ形。過去分は日次の時間を避けて流す）。
  // 片側だけにすると、過去分が読む間に日次が元の表を書き換えて、混ざった数で成功しうる（Codex T1〜T3 2 周目の直しの確かめ）
  const listBody = (list: string) => updateLock.slice(updateLock.indexOf(`export const ${list}`), updateLock.indexOf('] as const', updateLock.indexOf(`export const ${list}`)))
  assert.match(listBody('US_ISOLATED_UPDATE_JOB_TYPES'), /'market_breadth'/)
  for (const list of ['EXCLUSIVE_UPDATE_JOB_TYPES', 'JP_STOCKBOARD_UPDATE_JOB_TYPES']) {
    assert.match(listBody(list), /'market_breadth'/, list)
    assert.match(listBody(list), /'calendar_stage_backfill_jp'/, list)
  }
  // 版を入れた job_type：版を上げると、前の版の成功では毎日の分が動かない
  assert.equal(marketBreadthJobType('backfill', 'JP'), 'market_breadth_backfill:JP:market-today-v1')
  // 表を作る文はロックを取った後、毎日の分には時間の上限
  const batch = readFileSync('scripts/batch-market-breadth.ts', 'utf8')
  assert.ok(batch.indexOf('MARKET_BREADTH_DDL) await execRun') > batch.indexOf('  try {\n'))
  assert.ok(batch.indexOf('  try {\n') > batch.indexOf('acquireExclusiveUpdateLock(MARKET_BREADTH_JOB_TYPE)'))
  assert.match(batch, /MARKET_BREADTH_MAX_MINUTES \?\? \(backfill \? 0 : 20\)/)
  assert.match(readFileSync('scripts/refresh-after-ohlcv.ts', 'utf8'), /runScript\('scripts\/batch-market-breadth\.ts', \{ MARKET_BREADTH_SKIP_LOCK: '1' \}, 25\)/)
  console.log('test-market-breadth: ok')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
