// 「今日」② 条件に当てはまった銘柄（lib/today-conditions.ts・lib/server/today-conditions.ts・components/today/TodayConditionsBox.tsx）を、
// 隔離した試験環境の DB（run-isolated-runtime.ts test が作る一時フォルダ）の合成の行で確かめる。本番の DB は開かない。
// 行の形は lib/db/schema.ts の表（保存した条件・条件トリガーの当てはめと銘柄、daily_snapshots、ohlcv_daily）。
import './lib/require-isolated-test-db'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { execAll, execRun } from '@/lib/db/client'
import { assertIsolatedRuntimeEnvironment } from '@/lib/runtime/isolation'
import { exploreMaViewHref, exploreTabHref } from '@/components/explore/explore-links'
import { TodayConditionsBox } from '@/components/today/TodayConditionsBox'
import { TodayTiles } from '@/components/today/TodayTiles'
import { todayStatusItems } from '@/components/today/today-format'
import { getTodayConditions } from '@/lib/server/today-conditions'
import {
  savedConditionState,
  TODAY_CONDITION_HREFS,
  todayConditionChangeRate,
  todayConditionCode,
  todayConditionsBand,
  triggerConditionState,
  type TodayConditions,
} from '@/lib/today-conditions'

if (assertIsolatedRuntimeEnvironment() !== 'test' || !process.env.STOCKBOARD_DB_PATH?.includes('stockboard-test-')) {
  throw new Error('run this test through `npm run test:today-conditions` (isolated test runtime)')
}

function pureChecks(): void {
  const saved = (evaluation: Parameters<typeof savedConditionState>[0]['evaluation'], definitionVersion = 2) => savedConditionState({ definitionVersion, evaluation })
  assert.deepEqual(saved(null), { state: 'pending', matched: null, newCount: null, stayCount: null, reason: 'まだ当てはめていない' })
  assert.equal(saved({ definitionVersion: 2, status: 'running', matched: 0, newCount: 0, stayCount: 0 }).reason, '当てはめの途中')
  assert.equal(saved({ definitionVersion: 2, status: 'error', matched: 3, newCount: 1, stayCount: 2 }).state, 'failed')
  assert.equal(saved({ definitionVersion: 2, status: 'error', matched: 3, newCount: 1, stayCount: 2 }).matched, null, '失敗の数は 0 にしない')
  assert.equal(saved({ definitionVersion: 1, status: 'completed', matched: 3, newCount: 1, stayCount: 2 }).reason, '条件を直した後、まだ当てはめていない')
  assert.deepEqual(saved({ definitionVersion: 2, status: 'completed', matched: 3, newCount: 1, stayCount: 2 }), { state: 'matched', matched: 3, newCount: 1, stayCount: 2, reason: null })
  assert.equal(saved({ definitionVersion: 2, status: 'completed', matched: 0, newCount: 0, stayCount: 0 }).state, 'zero')
  const trigger = (evaluation: Parameters<typeof triggerConditionState>[0]['evaluation']) => triggerConditionState({ evaluationVersion: 1, evaluation })
  assert.equal(trigger({ evaluationVersion: 1, status: 'RUNNING', matched: 0, newCount: 0, hasPrevious: true }).state, 'pending')
  assert.equal(trigger({ evaluationVersion: 1, status: 'FAILED', matched: 0, newCount: 0, hasPrevious: true }).state, 'failed')
  assert.equal(trigger({ evaluationVersion: 0, status: 'COMPLETED', matched: 2, newCount: 1, hasPrevious: true }).state, 'pending')
  // 前の当てはめが無い最初の回は全部「続けて」（保存した条件と同じ）
  assert.deepEqual(trigger({ evaluationVersion: 1, status: 'COMPLETED', matched: 2, newCount: 2, hasPrevious: false }), { state: 'matched', matched: 2, newCount: 0, stayCount: 2, reason: null })
  assert.equal(todayConditionCode([1, 2, 3, 4, 5, 6]), '123456')
  assert.equal(todayConditionCode([1, null, 3, 4, 5, 7]), '1-345-')
  assert.equal(todayConditionCode([null, null, null, null, null, null]), null)
  assert.equal(todayConditionChangeRate(110, 100)!.toFixed(4), '0.1000')
  for (const [close, previous] of [[null, 100], [100, null], [100, 0]] as const) assert.equal(todayConditionChangeRate(close, previous), null)
  // 帯：数えた条件のいちばん新しい日と、その日に済んだいちばん遅い時刻。条件が無い・まだ・読めないは理由
  const item = (asOf: string | null, state: 'matched' | 'zero' | 'pending' | 'failed', finishedAt: number | null) =>
    ({ id: 'x', kind: 'saved' as const, name: 'x', state, asOf, finishedAt, matched: null, newCount: null, stayCount: null, newStocks: [], reason: null })
  assert.deepEqual(todayConditionsBand({ failed: false, conditions: [item('2026-12-29', 'matched', 10), item('2026-12-30', 'zero', 20), item('2026-12-30', 'matched', 30), item('2026-12-31', 'failed', 99)] }),
    { valueDate: '2026-12-30', finishedAt: 30, noneReason: 'まだ当てはめていない' })
  assert.equal(todayConditionsBand({ failed: false, conditions: [] }).noneReason, '条件が無い')
  assert.equal(todayConditionsBand({ failed: false, conditions: [item('2026-12-30', 'pending', 1)] }).valueDate, null)
  assert.equal(todayConditionsBand({ failed: true, conditions: [] }).noneReason, '読めなかった')
  assert.equal(todayConditionsBand(null).noneReason, '読めなかった')
  // 入口は条件の画面（保存した条件・条件トリガー）の道と同じ
  assert.equal(TODAY_CONDITION_HREFS.saved, exploreTabHref('saved', 'jp'))
  assert.equal(TODAY_CONDITION_HREFS.trigger, exploreMaViewHref('jp', 'trigger'))
}

// NOT NULL で既定の無い列は 0 か '' で埋めて 1 行入れる（表の形は schema.ts のまま。試験で使う列だけ値を渡す）
async function insert(table: string, values: Record<string, unknown>): Promise<void> {
  const columns = await execAll<{ name: string; type: string; notnull: number; dflt_value: unknown; pk: number }>(`PRAGMA table_info(${table})`)
  const row: Record<string, unknown> = {}
  for (const column of columns) {
    if (column.name in values) row[column.name] = values[column.name]
    else if (column.notnull && column.dflt_value == null) row[column.name] = /INT|REAL|NUM/i.test(column.type) ? 0 : ''
  }
  const names = Object.keys(row)
  await execRun(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`, names.map((name) => row[name] as never))
}

async function readChecks(): Promise<void> {
  // 条件が 1 つも無い
  assert.deepEqual(await getTodayConditions(), { conditions: [], failed: false, distinctMatched: 0 })

  // 保存した条件 A：12/30 に NEW 7・STAY 2・OUT 1（OUT は入れない）。B：直した後まだ（版 2 で最後は版 1）。C：失敗。D：無効
  await insert('saved_screening_definitions', { id: 'A', name: '条件A', definition_version: 1, active: 1, updated_at: 300 })
  await insert('saved_screening_definitions', { id: 'B', name: '条件B', definition_version: 2, active: 1, updated_at: 200 })
  await insert('saved_screening_definitions', { id: 'C', name: '条件C', definition_version: 1, active: 1, updated_at: 100 })
  await insert('saved_screening_definitions', { id: 'D', name: '条件D', definition_version: 1, active: 0, updated_at: 400 })
  await insert('saved_screening_evaluations', { evaluation_id: 'A-1229', definition_id: 'A', definition_version: 1, as_of: '2026-12-29', snapshot_date: '2026-12-29', status: 'completed', matched_count: 1, new_count: 1, evaluated_at: 1000 })
  await insert('saved_screening_evaluations', { evaluation_id: 'A-1230', definition_id: 'A', definition_version: 1, as_of: '2026-12-30', snapshot_date: '2026-12-30', status: 'completed', matched_count: 9, new_count: 7, stay_count: 2, out_count: 1, evaluated_at: 2000 })
  const newTickers = ['1007', '1001', '1002', '1003', '1004', '1005', '1006']
  for (const ticker of newTickers) await insert('saved_screening_evaluation_members', { evaluation_id: 'A-1230', ticker, name: `銘柄${ticker}`, status: 'NEW' })
  for (const ticker of ['2001', '2002']) await insert('saved_screening_evaluation_members', { evaluation_id: 'A-1230', ticker, name: `銘柄${ticker}`, status: 'STAY' })
  await insert('saved_screening_evaluation_members', { evaluation_id: 'A-1230', ticker: '0999', name: '抜けた', status: 'OUT' })
  await insert('saved_screening_evaluations', { evaluation_id: 'B-1230', definition_id: 'B', definition_version: 1, as_of: '2026-12-30', snapshot_date: '2026-12-30', status: 'completed', matched_count: 4, new_count: 4 })
  await insert('saved_screening_evaluations', { evaluation_id: 'C-1229', definition_id: 'C', definition_version: 1, as_of: '2026-12-29', snapshot_date: '2026-12-29', status: 'completed', matched_count: 5, new_count: 5 })
  await insert('saved_screening_evaluations', { evaluation_id: 'C-1230', definition_id: 'C', definition_version: 1, as_of: '2026-12-30', snapshot_date: '2026-12-30', status: 'error' })

  // 6 桁と前日比：値の日（12/30）の行と、その前の終値（12/28 は休みの日の扱いで無く、12/27）
  await insert('daily_snapshots', { ticker: '1001', date: '2026-12-30', daily_a_stage: 1, daily_b_stage: 2, weekly_a_stage: 1, weekly_b_stage: 1, monthly_a_stage: 3, monthly_b_stage: null })
  await insert('daily_snapshots', { ticker: '1001', date: '2026-12-29', daily_a_stage: 6, daily_b_stage: 6, weekly_a_stage: 6, weekly_b_stage: 6, monthly_a_stage: 6, monthly_b_stage: 6 })
  await insert('ohlcv_daily', { ticker: '1001', date: '2026-12-30', close: 105 })
  await insert('ohlcv_daily', { ticker: '1001', date: '2026-12-27', close: 100 })
  await insert('ohlcv_daily', { ticker: '1001', date: '2026-12-31', close: 999 })

  // 条件トリガー T：12/29（1001・1002）→ 12/30（1002・1003・1004）。新しく＝1003・1004。U：初めての回。V：片付けた
  await insert('trigger_definitions', { id: 'T', market: 'JP', name: 'トリガーT', evaluation_version: 1, engine_version: 1, score_version: 1, updated_at: 50 })
  await insert('trigger_definitions', { id: 'U', market: 'JP', name: 'トリガーU', evaluation_version: 1, engine_version: 1, score_version: 1, updated_at: 40 })
  await insert('trigger_definitions', { id: 'V', market: 'JP', name: 'トリガーV', evaluation_version: 1, engine_version: 1, score_version: 1, archived_at: 10 })
  await insert('trigger_definitions', { id: 'W', market: 'US', name: 'トリガーW', evaluation_version: 1, engine_version: 1, score_version: 1 })
  const evaluation = (id: string, definition: string, date: string, status = 'COMPLETED') =>
    insert('trigger_evaluations', { id, definition_id: definition, market: 'JP', evaluation_version: 1, engine_version: 1, score_version: 1, run_signature: id, requested_as_of: date, resolved_as_of: date, status, completed_at: 3000, created_at: 1 })
  await evaluation('T-1229', 'T', '2026-12-29')
  // 版の違う前の当てはめ（点の版 2）は、値の日が近くても比べる相手にしない
  await insert('trigger_evaluations', { id: 'T-1229-v2', definition_id: 'T', market: 'JP', evaluation_version: 1, engine_version: 1, score_version: 2, run_signature: 'T-1229-v2', requested_as_of: '2026-12-29', resolved_as_of: '2026-12-29', status: 'COMPLETED', completed_at: 9000, created_at: 9 })
  await insert('trigger_evaluation_members', { evaluation_id: 'T-1229-v2', ticker: '1003', company_name: '会社1003', trigger_status: 'IN_ZONE' })
  // 打ち直し：X は 12/30 に済んだ行（created 5・started 5）と、失敗の後に打ち直し中の行（created 1・started 9）。新しいのは打ち直し中
  await insert('trigger_definitions', { id: 'X', market: 'JP', name: 'トリガーX', evaluation_version: 1, engine_version: 1, score_version: 1, updated_at: 30 })
  await insert('trigger_evaluations', { id: 'X-a', definition_id: 'X', market: 'JP', evaluation_version: 1, engine_version: 1, score_version: 1, run_signature: 'X-a', requested_as_of: '2026-12-30', resolved_as_of: '2026-12-30', status: 'COMPLETED', completed_at: 3000, created_at: 5, started_at: 5 })
  await insert('trigger_evaluations', { id: 'X-b', definition_id: 'X', market: 'JP', evaluation_version: 1, engine_version: 1, score_version: 1, run_signature: 'X-b', requested_as_of: '2026-12-30', resolved_as_of: '2026-12-30', status: 'RUNNING', created_at: 1, started_at: 9 })
  await evaluation('T-1230', 'T', '2026-12-30')
  await evaluation('U-1230', 'U', '2026-12-30')
  for (const [id, tickers] of [['T-1229', ['1001', '1002']], ['T-1230', ['1004', '1002', '1003']], ['U-1230', ['1005']]] as const) {
    for (const ticker of tickers) await insert('trigger_evaluation_members', { evaluation_id: id, ticker, company_name: `会社${ticker}`, trigger_status: 'IN_ZONE' })
  }

  const data = await getTodayConditions()
  assert.equal(data.failed, false)
  assert.deepEqual(data.conditions.map((item) => `${item.kind}:${item.id}:${item.state}`), ['saved:A:matched', 'saved:B:pending', 'saved:C:failed', 'trigger:T:matched', 'trigger:U:matched', 'trigger:X:pending'])
  const [a, b, c, t, u, x] = data.conditions
  assert.equal(x.reason, '当てはめの途中', '打ち直しは started_at で新しい方')
  // 新しく 7 のうち 5 件（コードの順）、続けて 2、OUT は入らない
  assert.deepEqual([a.matched, a.newCount, a.stayCount], [9, 7, 2])
  assert.deepEqual(a.newStocks.map((stock) => stock.ticker), ['1001', '1002', '1003', '1004', '1005'])
  assert.equal(a.asOf, '2026-12-30')
  // 6 桁と前日比は値の日（12/30）の行：12/31 の終値・12/29 のステージを使わない。前の終値は 12/30 より前でいちばん新しい日
  assert.equal(a.newStocks[0].code, '12113-')
  assert.equal(a.newStocks[0].changeRate!.toFixed(4), '0.0500')
  assert.deepEqual([a.newStocks[1].code, a.newStocks[1].changeRate], [null, null])
  assert.equal(b.reason, '条件を直した後、まだ当てはめていない')
  assert.deepEqual([c.matched, c.newCount, c.reason], [null, null, '最後の当てはめが失敗した'])
  assert.deepEqual([t.matched, t.newCount, t.stayCount], [3, 2, 1])
  assert.deepEqual(t.newStocks.map((stock) => [stock.ticker, stock.name]), [['1003', '会社1003'], ['1004', '会社1004']])
  assert.deepEqual([u.matched, u.newCount, u.stayCount, u.newStocks.length], [1, 0, 1, 0])
  assert.deepEqual(todayConditionsBand(data), { valueDate: '2026-12-30', finishedAt: 3000, noneReason: 'まだ当てはめていない' })

  // 画面：新しく当てはまった銘柄を先に、続けての数、ほか N 銘柄、まだ・失敗の理由、条件の画面への入口
  const now = new Date(Date.parse('2026-12-31T09:00:00+09:00'))
  const item = todayStatusItems('JP', { changes: null, failed: false }, now, todayConditionsBand(data))[2]
  const html = renderToStaticMarkup(createElement(TodayConditionsBox, { data, item }))
  assert.match(html, /6<\/span> 個の条件のうち <b[^>]*>3<\/b> 個に当てはまった<span[^>]*>（のべ 13 銘柄・うち新しく 9）/)
  assert.ok(html.indexOf('条件A') < html.indexOf('/stock/1001') && html.indexOf('/stock/1001') < html.indexOf('条件B'), '新しく当てはまった銘柄は、その条件の行の下')
  assert.match(html, /当てはまった <b>9<\/b><span[^>]*>（新しく 7・続けて 2）/)
  assert.match(html, /ほか <span class="tabular-nums">2<\/span> 銘柄 →/)
  assert.match(html, /— 条件を直した後、まだ当てはめていない/)
  assert.match(html, /bg-amber-100[^>]*>— 最後の当てはめが失敗した/)
  assert.ok(!html.includes('2001') && !html.includes('0999'), '続けての銘柄と抜けた銘柄は名前を出さない')
  assert.match(html, /新しく当てはまった銘柄は無い/)
  const tiles = renderToStaticMarkup(createElement(TodayTiles, { load: { changes: null, failed: false }, conditions: data }))
  // 重なりを除いた数：A の NEW・STAY 9（OUT の 0999 は入れない）と、T の 1002〜1004・U の 1005 は A と重なる → 9（のべは 13）
  assert.equal(data.distinctMatched, 9)
  assert.match(tiles, /<b class="tabular-nums">9<\/b><span[^>]*> 銘柄<\/span><\/span><span[^>]*><span class="tabular-nums">3<\/span> 条件に<\/span>/)
  assert.doesNotMatch(tiles, /のべ/)
  // 重なりを除いた数が無い形（古い形）では「のべ 13」と書く
  assert.match(renderToStaticMarkup(createElement(TodayTiles, { load: { changes: null, failed: false }, conditions: { ...data, distinctMatched: undefined } })), /のべ <\/span><b class="tabular-nums">13<\/b>/)
  // パソコンの幅では条件を 2 列に並べる（携帯は 1 列のまま）
  assert.match(html, /class="md:grid md:grid-cols-2 md:items-start md:gap-x-4" data-conditions-grid="true"/)

  // 携帯の 1 枚：0 件の条件と、まだ・失敗の条件が混ざる時は「無し」と言わない
  const zeroAndPending: TodayConditions = { failed: false, conditions: [{ ...a, state: 'zero', matched: 0, newCount: 0, stayCount: 0, newStocks: [] }, b] }
  assert.doesNotMatch(renderToStaticMarkup(createElement(TodayTiles, { load: { changes: null, failed: false }, conditions: zeroAndPending })), /無し/)
  assert.match(renderToStaticMarkup(createElement(TodayTiles, { load: { changes: null, failed: false }, conditions: { failed: false, conditions: [zeroAndPending.conditions[0]] } })), /無し/)

  // 条件トリガーの表がまだ無い DB でも、保存した条件の数え（重なりを除いた数も）は失敗しない
  const triggerTables = ['trigger_definitions', 'trigger_evaluations', 'trigger_evaluation_members']
  for (const table of triggerTables) await execRun(`ALTER TABLE ${table} RENAME TO ${table}_hidden`)
  try {
    // 保存した条件 E を足す：1001 は A と重なり、3001 は新しい → 重なりを除いて 10（種類が 1 つでも重ねて数えない）
    await insert('saved_screening_definitions', { id: 'E', name: '条件E', definition_version: 1, active: 1, updated_at: 50 })
    await insert('saved_screening_evaluations', { evaluation_id: 'E-1230', definition_id: 'E', definition_version: 1, as_of: '2026-12-30', snapshot_date: '2026-12-30', status: 'completed', matched_count: 2, new_count: 1, stay_count: 1, evaluated_at: 2000 })
    await insert('saved_screening_evaluation_members', { evaluation_id: 'E-1230', ticker: '1001', name: '銘柄1001', status: 'NEW' })
    await insert('saved_screening_evaluation_members', { evaluation_id: 'E-1230', ticker: '3001', name: '銘柄3001', status: 'STAY' })
    const savedOnly = await getTodayConditions()
    assert.equal(savedOnly.failed, false)
    assert.deepEqual(savedOnly.conditions.map((condition) => condition.kind), ['saved', 'saved', 'saved', 'saved'])
    assert.equal(savedOnly.distinctMatched, 10)
    await execRun("DELETE FROM saved_screening_evaluation_members WHERE evaluation_id = 'E-1230'")
    await execRun("DELETE FROM saved_screening_evaluations WHERE evaluation_id = 'E-1230'")
    await execRun("DELETE FROM saved_screening_definitions WHERE id = 'E'")
  } finally {
    for (const table of triggerTables) await execRun(`ALTER TABLE ${table}_hidden RENAME TO ${table}`)
  }

  // 条件の表はあって銘柄・株価の表が欠けた時は、条件を消さずに「読めなかった」
  await execRun('ALTER TABLE ohlcv_daily RENAME TO ohlcv_daily_hidden')
  try {
    assert.deepEqual(await getTodayConditions(), { conditions: [], failed: true })
  } finally {
    await execRun('ALTER TABLE ohlcv_daily_hidden RENAME TO ohlcv_daily')
  }

  // 空の箱：条件が無い・まだ当てはめていない・読めなかった
  const empty = (conditions: TodayConditions | null) => renderToStaticMarkup(createElement(TodayConditionsBox, { data: conditions, item }))
  assert.match(empty({ conditions: [], failed: false }), /保存した条件も条件トリガーもまだ無い[^]*href="\/explore\/saved"[^]*保存した条件を作る →[^]*条件トリガーを作る →/)
  assert.match(empty({ conditions: [b], failed: false }), /— まだ当てはめていない（毎日の夜の更新で当てはめる）/)
  assert.match(empty({ conditions: [], failed: true }), /— 読めなかった/)
  assert.match(empty({ conditions: [{ ...a, state: 'zero', matched: 0, newCount: 0, stayCount: 0, newStocks: [] }], failed: false }), /当てはめた 1 個の条件の、どれにも当てはまった銘柄は無い/)
}

function sourceChecks(): void {
  const server = readFileSync('lib/server/today-conditions.ts', 'utf8')
  assert.doesNotMatch(server, /\b(INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|PRAGMA)\b/, '読むだけ')
  assert.doesNotMatch(server, /evaluateSaved|runDailyTrigger|evaluateTrigger|integrated-screening/, '当てはめは呼ばない')
  const page = readFileSync('app/today/page.tsx', 'utf8')
  assert.match(page, /market === 'JP' \? getTodayConditions\(\) : null/, '米国株は読まない')
  assert.match(page, /<TodayConditionsBox data=\{conditions\} item=\{item\('conditions'\)\} \/>/)
}

async function main(): Promise<void> {
  pureChecks()
  await readChecks()
  sourceChecks()
  console.log('today conditions tests passed')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
