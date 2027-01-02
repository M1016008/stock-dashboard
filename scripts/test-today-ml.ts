// 「今日」③ ML の確率（lib/today-ml.ts・lib/server/today-ml.ts・components/today/TodayMlBox.tsx）を、
// 隔離した試験環境の DB（run-isolated-runtime.ts test が作る一時フォルダ）の合成の行で確かめる。本番の DB は開かない。
// 行の形は lib/ml/probability-record.ts の ML_PROBABILITY_DDL（T5a #202）と lib/db/schema.ts の表（ticker_universe・daily_snapshots・ohlcv_daily）。
import './lib/require-isolated-test-db'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { execAll, execRun } from '@/lib/db/client'
import { assertIsolatedRuntimeEnvironment } from '@/lib/runtime/isolation'
import { TodayMlBox } from '@/components/today/TodayMlBox'
import { todayStatusItems } from '@/components/today/today-format'
import { ML_PROBABILITY_DDL, ML_PROBABILITY_FAMILY } from '@/lib/ml/probability-record'
import { countResolvedDays } from '@/lib/server/screener/ml-probability'
import { getTodayMl } from '@/lib/server/today-ml'
import {
  parseTodayMlHorizon,
  todayMlBand,
  todayMlBothTickers,
  todayMlHorizonHrefs,
  todayMlScreenerHref,
  todayMlSideLabel,
  type TodayMl,
} from '@/lib/today-ml'
import { parseTurnoverFloor } from '@/lib/turnover-floor'

if (assertIsolatedRuntimeEnvironment() !== 'test' || !process.env.STOCKBOARD_DB_PATH?.includes('stockboard-test-')) {
  throw new Error('run this test through `npm run test:today-ml` (isolated test runtime)')
}

const FLOOR = 100_000_000
const floor = parseTurnoverFloor('JP', undefined)

function pureChecks(): void {
  assert.equal(parseTodayMlHorizon(undefined), 20, '初めは 20 日')
  assert.equal(parseTodayMlHorizon('10'), 10)
  assert.equal(parseTodayMlHorizon(['10', '20']), 10)
  assert.equal(parseTodayMlHorizon('5'), 20, '知らない値は 20 日')
  // 列の見出し：何の確率か（届く幅・期間）。Classic は 10 日・20 日とも +10%／−5%
  assert.equal(todayMlSideLabel('up', 20), '20 日以内に +10% に届く確率')
  assert.equal(todayMlSideLabel('down', 20), '20 日以内に −5% に届く確率')
  assert.equal(todayMlSideLabel('down', 10), '10 日以内に −5% に届く確率')
  assert.deepEqual(todayMlHorizonHrefs('/today'), { 20: '/today#today-ml', 10: '/today?mlh=10#today-ml' })
  assert.deepEqual(todayMlHorizonHrefs('/today?jpMinTurnover=300000000'), { 20: '/today?jpMinTurnover=300000000#today-ml', 10: '/today?jpMinTurnover=300000000&mlh=10#today-ml' })
  assert.equal(todayMlScreenerHref('down', 10), '/explore?sort=probDown10&dir=desc')
  const stock = (ticker: string) => ({ ticker, name: ticker, code: null, probability: 1 })
  assert.deepEqual([...todayMlBothTickers({ up: [stock('A'), stock('B')], down: [stock('B'), stock('C')] })], ['B'])
  // 帯：数を出せる日は値の日と済んだ時刻、ほかは理由（0 件と書かない）
  const base: TodayMl = { horizon: 20, status: 'complete', asOf: '2026-12-30', finishedAt: 100, up: [], down: [], excluded: { up: 0, down: 0 }, resolvedDays: 0 }
  assert.deepEqual(todayMlBand(base), { valueDate: '2026-12-30', finishedAt: 100, noneReason: 'まだ記録が無い' })
  assert.equal(todayMlBand({ ...base, status: 'partial' }).valueDate, '2026-12-30', '一部だけの日も値は出す')
  assert.equal(todayMlBand({ ...base, status: 'no_model' }).noneReason, 'その日のモデルが無い')
  assert.equal(todayMlBand({ ...base, status: 'no_table' }).noneReason, '表がまだ無い')
  assert.equal(todayMlBand({ ...base, status: 'none' }).noneReason, 'まだ記録が無い')
  assert.equal(todayMlBand(null).noneReason, '読めなかった')
}

// NOT NULL で既定の無い列は 0 か '' で埋めて 1 行入れる（表の形は schema.ts のまま。試験で使う列だけ値を渡す）
async function insert(table: string, values: Record<string, unknown>): Promise<void> {
  const columns = await execAll<{ name: string; type: string; notnull: number; dflt_value: unknown }>(`PRAGMA table_info(${table})`)
  const row: Record<string, unknown> = {}
  for (const column of columns) {
    if (column.name in values) row[column.name] = values[column.name]
    else if (column.notnull && column.dflt_value == null) row[column.name] = /INT|REAL|NUM/i.test(column.type) ? 0 : ''
  }
  const names = Object.keys(row)
  await execRun(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`, names.map((name) => row[name] as never))
}

const CLASSIC = ML_PROBABILITY_FAMILY.classic
const probability = (date: string, ticker: string, horizon: number, up: number, down: number, family: number = CLASSIC) =>
  insert('ml_probability_daily', { as_of_date: date, model_family: family, horizon_days: horizon, ticker, up_prob_pm: up, down_prob_pm: down, recorded_at: 1 })
const run = (date: string, horizon: number, status: string, written: number, last = 5000) =>
  insert('ml_probability_runs', { as_of_date: date, model_family: CLASSIC, horizon_days: horizon, status, written_rows: written, first_recorded_at: 1, last_recorded_at: last })

async function readChecks(): Promise<void> {
  for (const ddl of ML_PROBABILITY_DDL) await execRun(ddl)
  const before = await getTodayMl(20, FLOOR)
  assert.deepEqual([before.status, before.resolvedDays], ['none', 0], '記録がまだ無い。結果が出た日は数えられるので 0 と出す')

  // 売買代金（20 日平均）：L* は 2 億（下限 1 億を満たす）、S* は 5 千万（満たさない）、N は株価が無い、D は上場していない
  const tickers = ['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7', 'S1', 'S2', 'N1', 'D1']
  for (const ticker of tickers) {
    await insert('ticker_universe', { ticker, name: `銘柄${ticker}`, active: ticker === 'D1' ? 0 : 1 })
    if (ticker === 'N1') continue
    const turnover = ticker.startsWith('S') ? 50_000_000 : 200_000_000
    await insert('ohlcv_daily', { ticker, date: '2026-12-29', close: 100, volume: turnover / 100 })
    await insert('ohlcv_daily', { ticker, date: '2026-12-30', close: 100, volume: turnover / 100 })
  }
  // 値の日より後の株価は売買代金に入れない（12/31 に大きな出来高）
  await insert('ohlcv_daily', { ticker: 'S1', date: '2026-12-31', close: 100, volume: 1e9 })
  await insert('daily_snapshots', { ticker: 'L1', date: '2026-12-30', daily_a_stage: 1, daily_b_stage: 2, weekly_a_stage: 3, weekly_b_stage: 4, monthly_a_stage: 5, monthly_b_stage: 6 })
  await insert('daily_snapshots', { ticker: 'L1', date: '2026-12-29', daily_a_stage: 6, daily_b_stage: 6, weekly_a_stage: 6, weekly_b_stage: 6, monthly_a_stage: 6, monthly_b_stage: 6 })

  // 12/30 の 20 日：上がる確率の高い順は S1・N1・D1（どれも除く）・L1・L2＝L3（同じ確率はコードの順）・L4・L5・L6・L7
  await run('2026-12-30', 20, 'complete', 11)
  const rows: Array<[string, number, number]> = [
    ['S1', 990, 10], ['N1', 980, 20], ['D1', 970, 30], ['L1', 900, 800], ['L3', 800, 40], ['L2', 800, 50],
    ['L4', 700, 60], ['L5', 600, 70], ['L6', 500, 900], ['L7', 400, 80], ['S2', 300, 950],
  ]
  for (const [ticker, up, down] of rows) await probability('2026-12-30', ticker, 20, up, down)
  // ほかの期間・モデル・前の日は混ぜない
  await probability('2026-12-30', 'L7', 20, 999, 999, ML_PROBABILITY_FAMILY.physics)
  await probability('2026-12-30', 'L7', 10, 999, 999)
  await probability('2026-12-29', 'L7', 20, 999, 999)
  await run('2026-12-29', 20, 'complete', 1)

  const data = await getTodayMl(20, FLOOR)
  assert.equal(data.status, 'complete')
  assert.equal(data.asOf, '2026-12-30', 'いちばん新しい記録の日')
  assert.equal(data.finishedAt, 5000)
  assert.deepEqual(data.up.map((stock) => stock.ticker), ['L1', 'L2', 'L3', 'L4', 'L5'], '下限・上場していない・株価が無いを除き、同じ確率はコードの順')
  assert.equal(data.excluded.up, 3)
  assert.deepEqual(data.up.map((stock) => stock.probability), [90, 80, 80, 70, 60])
  // 下がる側：S2（950）は除く
  assert.deepEqual(data.down.map((stock) => stock.ticker), ['L6', 'L1', 'L7', 'L5', 'L4'])
  assert.equal(data.excluded.down, 1)
  assert.deepEqual([...todayMlBothTickers(data)], ['L1', 'L4', 'L5'], '両方の列に入った銘柄（L6・L7 は上がる側の 5 件に入らない）')
  // 6 桁は値の日（12/30）の行。名前は ticker_universe
  assert.deepEqual([data.up[0].code, data.up[0].name, data.up[1].code], ['123456', '銘柄L1', null])
  // 下限を上げると 5 件に満たない（売買代金 2 億を超える銘柄は無い）
  assert.deepEqual((await getTodayMl(20, 300_000_000)).up, [])
  // 結果が出た日の数は統合スクリーナーと同じ読み出し
  assert.equal(data.resolvedDays, await countResolvedDays())

  // 10 日：その期間の記録の日（12/30 の 10 日は run が無い → まだ記録が無い）。一部だけの日は partial、モデルが無い日は数を出さない
  assert.equal((await getTodayMl(10, FLOOR)).status, 'none')
  await run('2026-12-30', 10, 'partial', 1)
  const partial = await getTodayMl(10, FLOOR)
  assert.deepEqual([partial.status, partial.up.map((stock) => stock.ticker)], ['partial', ['L7']])
  await run('2026-12-31', 10, 'no_model', 0)
  const noModel = await getTodayMl(10, FLOOR)
  assert.deepEqual([noModel.status, noModel.asOf, noModel.up.length], ['no_model', '2026-12-31', 0])

  // モデルはあっても確率の行を 1 つも書けなかった日は「記録が無い」（「モデルが無い」ではない。Codex 1 周目）
  await run('2027-01-04', 10, 'complete', 0)
  assert.deepEqual([(await getTodayMl(10, FLOOR)).status, (await getTodayMl(10, FLOOR)).asOf], ['none', '2027-01-04'])

  // 表が無い DB（T5a の表が作られる前）。結果が出た日の数も伏せる（0 と書かない）
  await execRun('ALTER TABLE ml_probability_runs RENAME TO ml_probability_runs_hidden')
  const noTable = await getTodayMl(20, FLOOR)
  assert.deepEqual([noTable.status, noTable.resolvedDays], ['no_table', null])
  await execRun('ALTER TABLE ml_probability_runs_hidden RENAME TO ml_probability_runs')

  // 帯：値の日と済んだ時刻
  const items = todayStatusItems('JP', { changes: null, failed: false }, new Date('2026-12-30T12:00:00Z'), null, todayMlBand(data))
  const ml = items.find((item) => item.key === 'ml')!
  assert.equal(ml.asOf, '2026-12-30')
  // 米国株は今のまま（③ は読まない）
  assert.match(todayStatusItems('US', { changes: null, failed: false }, new Date(), null, todayMlBand(data)).find((item) => item.key === 'ml')!.text, /米国株は無し/)

  renderChecks(data, ml)

  // 上位 500 件（一度に読む数）がどれも下限に届かなくても、その先から 5 件を探す（Codex 1 周目）。501 位以降の L1〜L5 が出る
  await run('2027-01-05', 20, 'complete', 510)
  for (let index = 0; index < 505; index += 1) await probability('2027-01-05', `X${String(index).padStart(3, '0')}`, 20, 999, 1)
  for (const [index, ticker] of ['L1', 'L2', 'L3', 'L4', 'L5'].entries()) await probability('2027-01-05', ticker, 20, 500 - index, 1)
  // 500 件目と 501 件目が同じ確率（999）でまたぐので、続きはコードの順で読む。同じ銘柄を 2 回数えない
  const deep = await getTodayMl(20, FLOOR)
  assert.deepEqual([deep.up.map((stock) => stock.ticker), deep.excluded.up], [['L1', 'L2', 'L3', 'L4', 'L5'], 505])
  const source = readFileSync('lib/server/today-ml.ts', 'utf8')
  assert.doesNotMatch(source, /LIMIT \$\{CANDIDATES\} OFFSET/, '続きは最後の行の後から読む（OFFSET は使わない）')
}

function renderChecks(data: TodayMl, item: ReturnType<typeof todayStatusItems>[number]): void {
  const hrefs = todayMlHorizonHrefs('/today')
  const render = (value: TodayMl | null) => renderToStaticMarkup(createElement(TodayMlBox, { data: value, item, floor, hrefs }))
  const html = render(data)
  // 「参考」が数より先に出る
  const reference = html.indexOf('>参考<')
  assert.ok(reference > 0 && reference < html.indexOf('90.0%'), '参考が確率より先')
  assert.match(html, /精度は検証中（結果が出た日 <span class="tabular-nums">0<\/span> 日）/)
  assert.doesNotMatch(html, /的中率|Lift|基準率/, '的中率・基準率・Lift は出さない')
  // 列の見出しに何の確率か
  assert.match(html, /data-ml-side="up"[^]*上がる側[^]*20 日以内に \+10% に届く確率/)
  assert.match(html, /data-ml-side="down"[^]*下がる側[^]*20 日以内に −5% に届く確率/)
  // 両方の列に入った銘柄には印（上がる側・下がる側の 2 行とも）
  assert.equal(html.match(/data-ml-both="true"/g)?.length, 6)
  assert.match(html, /title="上がる側にも下がる側にも入っている[^"]*">両方<\/span>/)
  // 印は名前の「…」の切りの外（スマホの幅で名前が切れても印は残る、1/2 の幅 390 の撮影で見つけた）
  assert.match(html, /<\/a><\/span><span class="[^"]*shrink-0[^"]*" title="上がる側にも下がる側にも入っている/)
  // 除いた数・スクリーナーへの入口・切り替え
  assert.match(html, /下限で上位から <span class="tabular-nums">3<\/span> 銘柄を除いた/)
  assert.match(html, /href="\/explore\?sort=probUp20&amp;dir=desc"/)
  assert.match(html, /aria-current="true"[^>]*>20 日</)
  assert.match(html, /href="\/today\?mlh=10#today-ml"/)
  assert.match(html, /売買代金の下限（1億円以上・20 日平均）/)
  // 一部の銘柄だけの日・数を出さない日
  assert.match(render({ ...data, status: 'partial' }), /一部の銘柄だけで計算した日/)
  for (const [status, text] of [['no_table', '表がまだ無い'], ['none', 'まだ記録が無い'], ['no_model', 'その日のモデルが無い'], ['error', '読めなかった']] as const) {
    const empty = render({ ...data, status, up: [], down: [] })
    assert.match(empty, new RegExp(`— ${text}`))
    assert.doesNotMatch(empty, /data-ml-side/, `${status} は列を出さない`)
    assert.match(empty, />参考</, '数が無くても参考は出す')
  }
  assert.match(render(null), /— 読めなかった/)
  assert.doesNotMatch(render({ ...data, status: 'error', resolvedDays: null }), /結果が出た日/, '数えられない時は日の数を出さない')
}

function sourceChecks(): void {
  const server = readFileSync('lib/server/today-ml.ts', 'utf8')
  assert.doesNotMatch(server, /\b(INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|PRAGMA)\b/, '読むだけ')
  assert.doesNotMatch(server, /physics/, 'Classic だけ')
  const page = readFileSync('app/today/page.tsx', 'utf8')
  assert.match(page, /market === 'JP' \? getTodayMl\(mlHorizon, floor\.min\) : null/, '米国株は読まない')
  assert.match(page, /<TodayMlBox data=\{ml\} item=\{item\('ml'\)\} floor=\{floor\} hrefs=\{mlHrefs\} \/>/)
}

async function main(): Promise<void> {
  pureChecks()
  await readChecks()
  sourceChecks()
  console.log('today ml tests passed')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
