// 表の 20日騰落と 20日の値動き（③ T4）を、使い捨ての DB で確かめる（本番の DB は開かない）。
// /api/screener の return20d と /api/screener/sparklines の線の両端が同じ 2 日になること、描いている行だけを読むこと。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { NextRequest } from 'next/server'

const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stockboard-screener-twenty-day-'))
Object.assign(process.env, {
  NODE_ENV: 'test',
  EXTERNAL_STORAGE_REQUIRED: 'false',
  USE_LOCAL_DB: '1',
  STOCKBOARD_DB_PATH: path.join(runtimeDir, 'stockboard.db'),
  SERVING_CACHE_DB_PATH: path.join(runtimeDir, 'serving-cache.db'),
  STOCK_DATA_INCIDENT_DIR: path.join(runtimeDir, 'incidents'),
})

const root = process.cwd()
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8')

// 営業日 25 日（土日を除く）
const DATES: string[] = []
for (let day = new Date(Date.UTC(2026, 5, 1)); DATES.length < 25; day = new Date(day.getTime() + 86_400_000)) {
  if (day.getUTCDay() !== 0 && day.getUTCDay() !== 6) DATES.push(day.toISOString().slice(0, 10))
}
const LAST = DATES.at(-1)!
const D20 = DATES.at(-21)! // 21 番目に新しい日（/api/screener の pd.d20 と同じ）

async function main(): Promise<void> {
  const { execRun } = await import('@/lib/db/client')
  const { GET: screener } = await import('@/app/api/screener/route')
  const { GET: sparklines } = await import('@/app/api/screener/sparklines/route')
  const { SPARKLINE_MAX_TICKERS, parseSparklineRequest } = await import('@/lib/server/screener/sparklines')

  // UP は毎日 +1 円、DOWN は毎日 −2 円、NEW は最後の 5 日だけ（20 営業日前の株価が無い）。0 円の日は線に入れない
  // HLT はその日（最後の日）の株価が無い（売買停止）、ZER はその日の終値が 0 円（Codex 12/30：線だけ前の日で終わらせない）
  // STA は 20 営業日前の終値が 0 円（Codex 12/30 2 周目：線だけ途中から描かない）
  const close = (ticker: string, index: number) => ticker === 'UP01' ? 100 + index : ticker === 'DN01' ? 300 - 2 * index : 50 + index
  for (const ticker of ['UP01', 'DN01', 'NEW1', 'HLT1', 'ZER1', 'STA1']) {
    await execRun(`INSERT INTO ticker_universe (ticker, name, active) VALUES (?, ?, 1)`, [ticker, `Synthetic ${ticker}`])
    for (const [index, date] of DATES.entries()) {
      if (ticker === 'NEW1' && index < DATES.length - 5) continue
      if (ticker === 'HLT1' && date === LAST) continue
      await execRun(
        `INSERT INTO ohlcv_daily (ticker, date, open, high, low, close, volume) VALUES (?, ?, 1, 1, 1, ?, 1000)`,
        [ticker, date, close(ticker, index)],
      )
    }
    await execRun(
      `INSERT INTO daily_snapshots (ticker, date, daily_a_stage, daily_b_stage, weekly_a_stage, weekly_b_stage, monthly_a_stage, monthly_b_stage)
       VALUES (?, ?, 1, 1, 1, 1, 1, 1)`,
      [ticker, LAST],
    )
  }
  await execRun(`UPDATE ohlcv_daily SET close = 0 WHERE ticker = 'DN01' AND date = ?`, [DATES[10]])
  await execRun(`UPDATE ohlcv_daily SET close = 0 WHERE ticker = 'ZER1' AND date = ?`, [LAST])
  await execRun(`UPDATE ohlcv_daily SET close = 0 WHERE ticker = 'STA1' AND date = ?`, [D20])

  // ─── /api/screener の 20日騰落 ───
  const response = await screener(new NextRequest(`http://local.test/api/screener?date=${LAST}&limit=10`))
  assert.equal(response.status, 200)
  const body = await response.json() as { results: Array<{ ticker: string; return20d: number | null }> }
  const byTicker = new Map(body.results.map((row) => [row.ticker, row.return20d]))
  const expected = (ticker: string) => 100 * (close(ticker, 24) - close(ticker, 4)) / close(ticker, 4)
  assert.ok(Math.abs(Number(byTicker.get('UP01')) - expected('UP01')) < 1e-9, `UP01 ${byTicker.get('UP01')}`)
  assert.ok(Math.abs(Number(byTicker.get('DN01')) - expected('DN01')) < 1e-9, `DN01 ${byTicker.get('DN01')}`)
  assert.equal(byTicker.get('NEW1'), null, '20 営業日前の株価が無い銘柄は値なし')
  assert.ok(byTicker.has('HLT1') && byTicker.has('ZER1'), 'その日の株価が無い銘柄も表の行はある')
  assert.equal(byTicker.get('HLT1'), null, 'その日の株価が無い銘柄は値なし')
  assert.equal(byTicker.get('ZER1'), null, 'その日の終値が 0 円の銘柄は −100% にせず値なし')
  assert.equal(byTicker.get('STA1'), null, '20 営業日前の終値が 0 円の銘柄は値なし')
  assert.match(read('app/api/screener/route.ts'), /const SCREENER_BUILT_ROWS_LOGIC_VERSION = '[^']*return20d'/, '一覧の控えの版を上げた')

  // 日が 21 本に満たない日は、一番古い日で数えず値なし（個別銘柄のカード #218 と同じ）
  const SHORT = DATES[15]
  await execRun(
    `INSERT INTO daily_snapshots (ticker, date, daily_a_stage, daily_b_stage, weekly_a_stage, weekly_b_stage, monthly_a_stage, monthly_b_stage)
     VALUES ('UP01', ?, 1, 1, 1, 1, 1, 1)`,
    [SHORT],
  )
  const shortResponse = await screener(new NextRequest(`http://local.test/api/screener?date=${SHORT}&limit=10`))
  assert.equal(shortResponse.status, 200)
  const shortRows = (await shortResponse.json() as { results: Array<{ ticker: string; return20d: number | null }> }).results
  assert.deepEqual(shortRows.map((row) => [row.ticker, row.return20d]), [['UP01', null]], '16 日しか無い日は 20日騰落なし')

  // ─── /api/screener/sparklines ───
  const lines = async (query: string) => {
    const result = await sparklines(new NextRequest(`http://local.test/api/screener/sparklines?${query}`))
    return { status: result.status, body: await result.json() as { startDate?: string | null; series?: Record<string, number[]>; error?: string } }
  }
  const latest = await lines(`date=${LAST}&tickers=UP01,DN01,NEW1,HLT1,ZER1,STA1,ZZZZ,UP01`)
  assert.equal(latest.status, 200)
  assert.equal(latest.body.startDate, D20)
  const up = latest.body.series!.UP01
  assert.equal(up.length, 21, '20 営業日前からその日まで 21 点')
  assert.ok(Math.abs(100 * (up.at(-1)! - up[0]) / up[0] - expected('UP01')) < 1e-9, '線の両端は 20日騰落と同じ 2 日')
  assert.equal(latest.body.series!.DN01.length, 20, '0 円の日は線に入れない')
  assert.equal(latest.body.series!.NEW1, undefined, '20 営業日前の株価が無い銘柄（新しく上場）は線も出さない（20日騰落と同じ「—」）')
  assert.equal(latest.body.series!.STA1, undefined, '20 営業日前の終値が 0 円の銘柄も線を出さない')
  assert.equal(latest.body.series!.ZZZZ, undefined, '株価の無い銘柄は入れない')
  assert.equal(latest.body.series!.HLT1, undefined, 'その日の株価が無い銘柄は線も出さない（20日騰落と同じ「—」）')
  assert.equal(latest.body.series!.ZER1, undefined, 'その日の終値が 0 円の銘柄も線を出さない')
  // 1 日前を頼めば、HLT1 はその日で終わる線がある（その日に株価があるから）
  assert.equal((await lines(`date=${DATES[23]}&tickers=HLT1`)).body.series!.HLT1.length, 21)
  assert.deepEqual(Object.keys(latest.body.series!).sort(), ['DN01', 'UP01'], '頼んだ銘柄だけ')
  // 頼んだ日に市場全体の株価が無いときは、前の日で終わる線を出さない
  assert.deepEqual((await lines(`date=2026-12-31&tickers=UP01`)).body, { date: '2026-12-31', startDate: D20, series: {} })

  // 過去の日付はその日まで（後の株価を混ぜない）
  const past = await lines(`date=${DATES[22]}&tickers=UP01`)
  assert.deepEqual([past.body.startDate, past.body.series!.UP01.length, past.body.series!.UP01.at(-1)], [DATES[2], 21, close('UP01', 22)])
  // 日が 21 本に満たない日は線も出さない（20日騰落と同じ）
  assert.deepEqual((await lines(`date=${DATES[19]}&tickers=UP01`)).body, { date: DATES[19], startDate: null, series: {} })
  assert.equal((await lines(`date=${DATES[20]}&tickers=UP01`)).body.startDate, DATES[0], 'ちょうど 21 日ならその日から')
  // 株価が 1 日も無い日より前
  assert.deepEqual((await lines(`date=2020-01-01&tickers=UP01`)).body, { date: '2020-01-01', startDate: null, series: {} })

  // 受け付けない頼み方は 400（全銘柄を一度に読ませない）
  const many = Array.from({ length: SPARKLINE_MAX_TICKERS + 1 }, (_, index) => `T${index}`).join(',')
  for (const query of [`date=${LAST}&tickers=${many}`, `date=2026-6-1&tickers=UP01`, `date=${LAST}&tickers=`, `date=${LAST}&tickers=UP01;DROP`]) {
    assert.equal((await lines(query)).status, 400, query.slice(0, 60))
  }
  assert.equal(SPARKLINE_MAX_TICKERS, 500)
  assert.deepEqual(parseSparklineRequest(new URLSearchParams({ date: LAST, tickers: ' UP01 , UP01,DN01 ' })), { ok: true, date: LAST, tickers: ['UP01', 'DN01'] })

  // ─── 画面 ───
  const client = read('components/screener/JpScreenerClient.tsx')
  assert.match(client, /'stage', 'sparkline20d', 'price', 'changePercent', 'return20d', 'volume'/, '見本の案D の順（ステージ → 20日の値動き → 終値 → 前日比 → 20日騰落 → 出来高）')
  assert.match(client, /fetch\(`\/api\/screener\/sparklines\?\$\{new URLSearchParams\(\{ date: referenceDate, tickers: missing\.join\(','\) \}\)\}`/)
  assert.match(client, /const missing = displayedResults\.map\(\(row\) => row\.ticker\)\.filter\(\(ticker\) => !known\.has\(ticker\)\)\.slice\(0, 500\)/, '描いている行のうち、まだ読んでいない銘柄だけ')
  assert.match(client, /pct\('return20d', '20日騰落', '値動き'\)/)
  const report = read('components/reports/DailyCloseReportView.tsx')
  assert.doesNotMatch(report, /function Sparkline/, '大引け概況の小さなチャートは components/ui に移した（同じものを 2 つ持たない）')
  assert.match(report, /import \{ Sparkline \} from '@\/components\/ui\/Sparkline'/)
  const part = read('components/ui/Sparkline.tsx')
  assert.match(part, /up \? 'var\(--color-price-up, #c62828\)' : 'var\(--color-price-down, #1565c0\)'/, '上昇の赤・下落の青（決まり）')

  fs.rmSync(runtimeDir, { recursive: true, force: true })
  console.log('screener twenty-day tests passed')
}

main().then(() => process.exit(0)).catch((error) => {
  console.error(error)
  fs.rmSync(runtimeDir, { recursive: true, force: true })
  process.exit(1)
})
