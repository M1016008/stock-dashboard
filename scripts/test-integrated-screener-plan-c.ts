// 統合スクリーナーの案 C（③ T3b）を、隔離の試験環境の使い捨ての DB で確かめる（本番の DB は開かない）。
// - 保存の表の株価と ohlcv_daily の終値が食い違う日（分割の後に補正された日）で、表の終値・前日比・20日騰落・出来高・売買代金、
//   終値の絞り込み・並べ替え・列ごとの数・理由の欄・保存した条件の評価が、全部 ohlcv_daily の側でそろうこと（12/28 オーナー 7・8 章）
// - 株価を使わない保存した条件は、T3b の前（73ba0bf。評価の部分は main aad6b3a と同じ）と答えが 1 つも違わないこと（9 章）
// - 20日騰落・前日比が /api/screener と同じ値（日が 21 本に満たない日は 20日騰落なし）、確率は表が無い・記録なし・読めない日も一覧を出す
// `--record` は、前の版に同じ合成データを通した答えと時間だけを出す（T3b の前の版で 1 回動かし、下の BEFORE に写した）
import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'
import { assertIsolatedRuntimeEnvironment } from '@/lib/runtime/isolation'

assert.equal(assertIsolatedRuntimeEnvironment(), 'test')
const RECORD = process.argv.includes('--record')

const weekdays = (start: number[], count: number) => {
  const out: string[] = []
  for (let day = new Date(Date.UTC(start[0], start[1], start[2])); out.length < count; day = new Date(day.getTime() + 86_400_000)) {
    if (day.getUTCDay() !== 0 && day.getUTCDay() !== 6) out.push(day.toISOString().slice(0, 10))
  }
  return out
}
const DATES = weekdays([2026, 5, 1], 25)
const DAY1 = DATES[23], DAY2 = DATES[24], SHORT = DATES[10] // SHORT: その日までの日が 11 本だけ
const BENCH_DATES = weekdays([2027, 0, 4], 25)
const BENCH = BENCH_DATES.at(-1)!
const SOURCE = 'pit-v1:t3b-test'
const REGULAR = Array.from({ length: 30 }, (_, index) => `R${String(index + 1).padStart(2, '0')}`)
const TICKERS = [...REGULAR, 'SPLT', 'REVS', 'CROS', 'NOPX']
const k = (ticker: string) => TICKERS.indexOf(ticker) + 1
// ohlcv_daily の終値（補正の後）。SPLT は 1:2 分割の後に補正された（保存の表は倍の株価）、REVS は併合の後（保存の表は安い）、
// CROS は 1 日目 990 円 → 2 日目 1,010 円、NOPX は 2 日目の株価が無い
function close(ticker: string, i: number): number | null {
  if (ticker === 'SPLT') return 800 + (i % 5)
  if (ticker === 'REVS') return 1200 + (i % 3)
  if (ticker === 'CROS') return i === 24 ? 1010 : 990 - (23 - i)
  if (ticker === 'NOPX') return i === 24 ? null : 1500
  return 200 + 40 * k(ticker) + ((i * 7 + k(ticker) * 3) % 11) * (k(ticker) % 2 === 0 ? 3 : -2)
}
const volume = (ticker: string, i: number) => 1000 + 100 * k(ticker) + 10 * i
const servingPrice = (ticker: string, i: number) => ticker === 'SPLT' ? 2 * close(ticker, i)! : ticker === 'REVS' ? 900 : ticker === 'NOPX' ? 1500 : close(ticker, i)!

// 株価を使わない保存した条件（業種・時価総額・ステージ・指標の組み合わせ）
const PLAIN: Array<{ id: string; conditions: Array<Record<string, unknown>> }> = [
  { id: 'sector-cap', conditions: [{ id: 'a', metric: 'sector33', operator: 'in', value: ['電気機器', '銀行業'] }, { id: 'b', metric: 'marketCap', operator: 'gte', value: 2e9 }] },
  { id: 'stage-roe', conditions: [{ id: 'a', metric: 'weeklyAStage', operator: 'in', value: [2, 3, 4] }, { id: 'b', metric: 'roe', operator: 'gte', value: 8 }] },
  { id: 'value-structure', conditions: [{ id: 'a', metric: 'forwardPer', operator: 'lte', value: 22 }, { id: 'b', metric: 'sectorStructureScore', operator: 'gte', value: 40 }] },
  { id: 'category-growth', conditions: [{ id: 'a', metric: 'majorCategory', operator: 'in', value: ['A', 'B'] }, { id: 'b', metric: 'revenueGrowth', operator: 'between', value: 0, valueTo: 18 }] },
]

// T3b の前の版（73ba0bf）で `--record` を動かした答え（12/30。その時の時間: 一覧 23.9 ms・絞り込み 23.7 ms・評価 180 ms）
const BEFORE: string[] = [
  'sector-cap day1=11 day2=11 new= stay=CROS,R05,R12,R13,R16,R17,R20,R24,R25,R29,REVS out= set=CROS,R05,R12,R13,R16,R17,R20,R24,R25,R29,REVS',
  'sector-cap marketCap total=11 order=R20,CROS,R25,R13,R24,REVS,R12,R17,R29,R16,R05',
  'sector-cap roe total=11 order=R16,R05,R12,CROS,R29,R25,REVS,R17,R24,R13,R20',
  'stage-roe day1=12 day2=9 new=R05,R11,R18,R23,R29 stay=R01,R12,R19,R30 out=R02,R06,R08,R13,R20,R24,R26,SPLT set=R01,R05,R11,R12,R18,R19,R23,R29,R30',
  'stage-roe marketCap total=9 order=R19,R18,R30,R12,R23,R11,R29,R05,R01',
  'stage-roe roe total=9 order=R23,R05,R30,R12,R19,R01,R29,R11,R18',
  'value-structure day1=11 day2=14 new=R02,R07,R19,R25,REVS stay=CROS,R03,R09,R10,R14,R16,R21,R26,R28 out=R05,R08 set=CROS,R02,R03,R07,R09,R10,R14,R16,R19,R21,R25,R26,R28,REVS',
  'value-structure marketCap total=14 order=R26,CROS,R25,R19,REVS,R16,R10,R09,R28,R03,R21,R02,R14,R07',
  'value-structure roe total=14 order=R02,R09,R16,R19,R26,CROS,R25,R07,REVS,R14,R21,R03,R28,R10',
  'category-growth day1=9 day2=7 new=R05,R11 stay=R01,R06,R25,R30,SPLT out=R15,R20,R21,R26 set=R01,R05,R06,R11,R25,R30,SPLT',
  'category-growth marketCap total=7 order=SPLT,R25,R30,R06,R11,R05,R01',
  'category-growth roe total=7 order=R05,R30,R01,R11,R25,R06,SPLT',
]

async function main(): Promise<void> {
  const db = await import('@/lib/db/client')
  const serving = await import('@/lib/server/integrated-screener-serving')
  const saved = await import('@/lib/server/saved-screening-evaluations')
  await db.ensureReady()
  await fixture(db)

  // ─── 株価を使わない保存した条件: 入った銘柄・出た銘柄・数・並びが前の版と同じ ───
  const digest: string[] = []
  for (const scenario of PLAIN) {
    const id = `t3b-${scenario.id}`
    await saved.upsertSavedScreeningDefinition({ id, name: id, state: { conditions: scenario.conditions as never, sort: 'marketCap', direction: 'desc', columns: [] }, evaluate: false })
    const first = await saved.evaluateSavedScreeningDefinition(id, DAY1)
    const second = await saved.evaluateSavedScreeningDefinition(id, DAY2)
    const members = async (status: 'NEW' | 'STAY' | 'OUT') => (await saved.getSavedScreeningEvaluationDetail({ definitionId: id, evaluationId: second.evaluationId, status, limit: 100 }))!.members.map((member) => member.ticker).join(',')
    const set = await serving.evaluateIntegratedScreeningSet({ asOf: DAY2, conditions: scenario.conditions as never })
    digest.push(`${scenario.id} day1=${first.matchedCount} day2=${second.matchedCount} new=${await members('NEW')} stay=${await members('STAY')} out=${await members('OUT')} set=${set.rows.map((row) => row.ticker).join(',')}`)
    for (const sort of ['marketCap', 'roe'] as const) {
      const list = await serving.queryIntegratedScreener({ asOf: DAY2, conditions: scenario.conditions as never, sort, direction: 'desc', limit: 100 })
      digest.push(`${scenario.id} ${sort} total=${list.total} order=${list.rows.map((row) => row.ticker).join(',')}`)
    }
  }
  if (RECORD) {
    console.log(JSON.stringify({ digest, timings: await bench(db, serving, false) }, null, 1))
    return
  }
  assert.deepEqual(digest, BEFORE, '株価を使わない保存した条件の答えは T3b の前と同じ')
  assert.ok(digest.some((line) => /new=[A-Z]/.test(line)) && digest.some((line) => /out=[A-Z]/.test(line)), 'NEW と OUT が出る合成データ')

  // ─── 食い違う日: 表の値は全部 ohlcv_daily の同じ行から ───
  const all = await serving.queryIntegratedScreener({ asOf: DAY2, sort: 'price', direction: 'desc', limit: 500 })
  const expected = (ticker: string) => {
    const [c, p, d20] = [close(ticker, 24), close(ticker, 23)!, close(ticker, 4)!]
    return c == null
      ? { price: null, change1d: null, return20d: null, volume: null, turnover: null }
      : { price: c, change1d: 100 * (c - p) / p, return20d: 100 * (c - d20) / d20, volume: volume(ticker, 24), turnover: c * volume(ticker, 24) }
  }
  for (const row of all.rows) {
    const want = expected(row.ticker)
    for (const key of ['price', 'change1d', 'return20d', 'volume', 'turnover'] as const) {
      assert.ok(want[key] == null ? row[key] == null : Math.abs(Number(row[key]) - want[key]!) < 1e-9, `${row.ticker} ${key} ${row[key]} ≠ ${want[key]}`)
    }
  }
  const byTicker = new Map(all.rows.map((row) => [row.ticker, row]))
  assert.equal(byTicker.get('SPLT')!.marketCap, 2 * close('SPLT', 24)! * 4e6, '時価総額は保存の表のまま（その日の値）')
  // 株価を並べ替え・絞り込みに使わない時（結ばずに並べ、出す行だけ読み直す。確率も出す行の銘柄だけ読む）も、行の値は同じ
  const plain = await serving.queryIntegratedScreener({ asOf: DAY2, sort: 'marketCap', direction: 'desc', limit: 500 })
  for (const row of plain.rows) assert.deepEqual(row, byTicker.get(row.ticker), `結ばない並べ方 ${row.ticker}`)
  assert.deepEqual((await serving.queryIntegratedScreener({ asOf: DAY2, sort: 'marketCap', direction: 'desc', limit: 5, offset: 5 })).rows, plain.rows.slice(5, 10))
  const { loadScreenerProbabilities } = await import('@/lib/server/screener/ml-probability')
  const [whole, some] = [await loadScreenerProbabilities(DAY2), await loadScreenerProbabilities(DAY2, ['R01', 'R05', 'NOPX'])]
  assert.deepEqual([some.day, some.byTicker], [whole.day, new Map(['R01', 'R05'].map((ticker) => [ticker, whole.byTicker.get(ticker)!]))], '銘柄を渡しても日の状態と値は同じ')
  assert.equal((await loadScreenerProbabilities(DAY2, [])).byTicker.size, 0)
  // 並べ替え: 終値・前日比・20日騰落・出来高・売買代金とも、値の順で値なしは向きに関係なく最後（今の SQL と同じ）
  const order = (key: keyof ReturnType<typeof expected>, direction: 'asc' | 'desc') => [...TICKERS].sort((a, b) => {
    const [x, y] = [expected(a)[key], expected(b)[key]]
    if (x == null || y == null) return x == null && y == null ? (a < b ? -1 : 1) : x == null ? 1 : -1
    return x === y ? (a < b ? -1 : 1) : direction === 'desc' ? y - x : x - y
  })
  assert.deepEqual(all.rows.map((row) => row.ticker), order('price', 'desc'))
  assert.equal(all.rows.at(-1)!.ticker, 'NOPX')
  for (const key of ['price', 'change1d', 'return20d', 'volume', 'turnover'] as const) {
    for (const direction of ['asc', 'desc'] as const) {
      const sorted = await serving.queryIntegratedScreener({ asOf: DAY2, sort: key, direction, limit: 500 })
      assert.deepEqual(sorted.rows.map((row) => row.ticker), order(key, direction), `${key} ${direction}`)
    }
  }
  // 絞り込み（終値 1,000 円以上）: 保存の表の株価なら入る SPLT・NOPX は入らず、REVS は入る
  const priceCondition = [{ id: 'p', metric: 'price', operator: 'gte', value: 1000 }] as never
  const passing = TICKERS.filter((ticker) => (close(ticker, 24) ?? -1) >= 1000).sort()
  assert.ok(servingPrice('SPLT', 24) >= 1000 && servingPrice('REVS', 24) < 1000 && servingPrice('NOPX', 24) >= 1000, '保存の表の株価で判定すると答えが変わる銘柄を入れた')
  const filtered = await serving.queryIntegratedScreener({ asOf: DAY2, conditions: priceCondition, sort: 'price', direction: 'asc', limit: 500 })
  assert.equal(filtered.total, passing.length)
  assert.deepEqual(filtered.rows.map((row) => row.ticker), order('price', 'asc').filter((ticker) => passing.includes(ticker)))
  assert.ok(passing.includes('REVS') && passing.includes('CROS') && !passing.includes('SPLT') && !passing.includes('NOPX'))
  assert.equal(filtered.coverage.find((item) => item.metric === 'price')?.available, TICKERS.length - 1, '列ごとの数も結んだ終値から')
  // 保存した条件の評価（日次の定期処理が呼ぶ所）と理由の欄
  const set = await serving.evaluateIntegratedScreeningSet({ asOf: DAY2, conditions: priceCondition })
  assert.deepEqual(set.rows.map((row) => row.ticker), passing)
  await saved.upsertSavedScreeningDefinition({ id: 't3b-price', name: 't3b-price', state: { conditions: priceCondition, sort: 'price', direction: 'desc', columns: [] }, evaluate: false })
  await saved.evaluateSavedScreeningDefinition('t3b-price', DAY1)
  const priced = await saved.evaluateSavedScreeningDefinition('t3b-price', DAY2)
  const newcomers = (await saved.getSavedScreeningEvaluationDetail({ definitionId: 't3b-price', evaluationId: priced.evaluationId, status: 'NEW', limit: 100 }))!.members.map((member) => member.ticker)
  assert.deepEqual(newcomers, ['CROS'])
  const change = await saved.getSavedScreeningChangeReason({ definitionId: 't3b-price', evaluationId: priced.evaluationId, ticker: 'CROS' })
  assert.deepEqual([change?.conditionChanges[0]?.previous.value, change?.conditionChanges[0]?.current.value], [990, 1010])
  const { getScreenerReason } = await import('@/lib/server/integrated-screener-reason')
  const revs = await getScreenerReason({ ticker: 'REVS', asOf: DAY2, conditions: priceCondition })
  assert.deepEqual([revs?.matchedConditions.length, revs?.matchedConditions[0]?.actual.value, revs?.matchedConditions[0]?.source.source], [1, close('REVS', 24), 'ohlcv_daily'])
  assert.equal((await getScreenerReason({ ticker: 'SPLT', asOf: DAY2, conditions: priceCondition }))?.matchedConditions.length, 0, '理由の欄も ohlcv_daily の終値で判定')

  // ─── /api/screener と同じ前日比・20日騰落（日が 21 本に満たない日は 20日騰落なし） ───
  const { GET } = await import('@/app/api/screener/route')
  for (const date of [DAY2, SHORT]) {
    const body = await (await GET(new NextRequest(`http://local.test/api/screener?date=${date}`))).json() as { results: Array<Record<string, number | null> & { ticker: string }> }
    const legacy = new Map(body.results.map((row) => [row.ticker, row]))
    const rows = (await serving.queryIntegratedScreener({ asOf: date, limit: 500 })).rows
    assert.ok(rows.length >= 3)
    for (const row of rows) {
      const other = legacy.get(row.ticker)!
      assert.deepEqual([row.price, row.change1d, row.return20d, row.volume], [other.price, other.changePercent, other.return20d, other.volume], `${date} ${row.ticker}`)
    }
    if (date === SHORT) assert.ok(rows.every((row) => row.return20d == null && row.change1d != null))
  }

  // ─── 確率 4 列（T5b と同じ読み方。並べ替えも同じ記録から） ───
  const day2 = await serving.queryIntegratedScreener({ asOf: DAY2, sort: 'probUp20', direction: 'desc', limit: 500 })
  assert.equal(day2.mlProbability.status, 'complete')
  const up20 = (ticker: string) => 50 + (k(ticker) * 137) % 900
  const recorded = REGULAR.slice(0, 10)
  assert.deepEqual(day2.rows.map((row) => row.ticker), [...[...recorded].sort((a, b) => up20(b) - up20(a)), ...TICKERS.filter((ticker) => !recorded.includes(ticker)).sort()])
  assert.deepEqual([day2.rows[0].probUp20, day2.rows.at(-1)!.probUp20], [up20(day2.rows[0].ticker) / 10, null])
  const none = await serving.queryIntegratedScreener({ asOf: DAY1, sort: 'probUp10', limit: 500 })
  assert.deepEqual([none.mlProbability.status, none.rows.length, none.rows[0].probUp10], ['none', TICKERS.length, null], '記録の無い日も一覧は出す')

  const timings = await bench(db, serving, true)
  console.log(JSON.stringify(timings))
  for (const [label, ms] of Object.entries(timings)) assert.ok(ms < 2000, `${label} が遅い ${ms} ms`)

  // 読めない時（表はあるが列が足りない）・表が無い DB: 一覧は出し、確率の並べ替えは値なし（銘柄の順）
  const originalError = console.error
  console.error = () => {}
  try {
    await db.execRun('DROP TABLE ml_probability_daily')
    await db.execRun('CREATE TABLE ml_probability_daily (as_of_date TEXT, model_family INTEGER, horizon_days INTEGER, ticker TEXT)')
    for (const [status, limit] of [['error', 499], ['no_table', 498]] as const) {
      if (status === 'no_table') await db.execRun('DROP TABLE ml_probability_daily')
      const result = await serving.queryIntegratedScreener({ asOf: DAY2, sort: 'probDown20', limit })
      assert.deepEqual([result.mlProbability.status, result.rows.map((row) => row.ticker)], [status, [...TICKERS].sort()])
    }
  } finally {
    console.error = originalError
  }
  console.log('integrated screener plan C tests passed')
}

async function fixture(db: typeof import('@/lib/db/client')): Promise<void> {
  const statements: Array<{ sql: string; args: Array<string | number | null> }> = []
  const sectors = ['電気機器', '銀行業', '情報・通信業', '小売業']
  for (const ticker of TICKERS) {
    const n = k(ticker)
    statements.push({ sql: 'INSERT INTO ticker_universe (ticker, name, active) VALUES (?, ?, 1)', args: [ticker, `Synthetic ${ticker}`] })
    DATES.forEach((date, i) => {
      const c = close(ticker, i)
      if (c != null) statements.push({ sql: 'INSERT INTO ohlcv_daily (ticker, date, open, high, low, close, volume) VALUES (?, ?, 1, 1, 1, ?, ?)', args: [ticker, date, c, volume(ticker, i)] })
    })
    for (const [day, i] of [[DAY1, 23], [DAY2, 24], [SHORT, 10]] as const) {
      if (day === SHORT && n > 3) continue
      const d = i === 10 ? 0 : i - 22
      statements.push({ sql: 'INSERT INTO daily_snapshots (ticker, date, daily_a_stage, daily_b_stage, weekly_a_stage, weekly_b_stage, monthly_a_stage, monthly_b_stage) VALUES (?, ?, 1, 1, 1, 1, 1, 1)', args: [ticker, day] })
      statements.push({
        sql: `INSERT INTO stock_screening_serving (ticker, as_of, snapshot_date, valuation_date, name, market_segment, sector17, sector33, major_category,
                price, market_cap, roe, forward_per, revenue_growth, weekly_a_stage, stage_code, sector_structure_score, source_version, calculated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [ticker, day, day, day, `Synthetic ${ticker}`, ['プライム', 'スタンダード', 'グロース'][n % 3], sectors[n % 4], sectors[n % 4], 'ABCDE'[n % 5],
          servingPrice(ticker, i), servingPrice(ticker, i) * 1e6 * (n % 7 + 1), (n * 7 + d * 5) % 25 - 3, 5 + (n * 13 + d * 3) % 30, (n * 5 + d * 7) % 30 - 5,
          1 + (n + d) % 6, '123456', (n * 17 + d * 11) % 100, SOURCE, 1000 + i],
      })
    }
  }
  for (const [day, i, count] of [[DAY1, 23, TICKERS.length], [DAY2, 24, TICKERS.length], [SHORT, 10, 3]] as const) {
    statements.push({ sql: `INSERT INTO stock_screening_serving_dates (as_of, snapshot_date, valuation_date, row_count, source_version, status, calculated_at) VALUES (?, ?, ?, ?, ?, 'completed', ?)`, args: [day, day, day, count, SOURCE, 1000 + i] })
  }
  // 2 日目の確率の記録（Classic・10/20 日、R01〜R10）。1 日目は記録なし
  for (const horizon of [10, 20]) {
    statements.push({ sql: `INSERT INTO ml_probability_runs (as_of_date, model_family, horizon_days, status, up_model_name, down_model_name, written_rows, first_recorded_at, last_recorded_at) VALUES (?, 1, ?, 'complete', 'up', 'down', 10, 1, 1)`, args: [DAY2, horizon] })
    for (const ticker of REGULAR.slice(0, 10)) {
      statements.push({ sql: 'INSERT INTO ml_probability_daily (as_of_date, model_family, horizon_days, ticker, up_prob_pm, down_prob_pm, recorded_at) VALUES (?, 1, ?, ?, ?, ?, 1)', args: [DAY2, horizon, ticker, 50 + (k(ticker) * 137) % 900, 900 - k(ticker) * 31] })
    }
  }
  // 最新の日は後の日（1 日目・2 日目は確定した過去の日として読む）
  statements.push({ sql: "INSERT INTO daily_snapshots (ticker, date) VALUES ('R01', '2027-03-01')", args: [] })
  for (let index = 0; index < statements.length; index += 400) await db.execBatch(statements.slice(index, index + 400))
}

// 4,000 銘柄・25 営業日の合成データで、一覧（数・100 行・列ごとの数）と保存した条件の評価の時間を測る（中央値、5 回）
async function bench(db: typeof import('@/lib/db/client'), serving: typeof import('@/lib/server/integrated-screener-serving'), after: boolean): Promise<Record<string, number>> {
  const numbers = "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 3999)"
  for (const [index, date] of BENCH_DATES.entries()) {
    await db.execRun(`${numbers} INSERT INTO ohlcv_daily (ticker, date, open, high, low, close, volume) SELECT printf('B%04d', i), ?, 1, 1, 1, 100 + (i * 7 + ?) % 1900, 1000 + i FROM n`, [date, index])
  }
  await db.execRun(`${numbers} INSERT INTO stock_screening_serving (ticker, as_of, snapshot_date, valuation_date, name, sector33, price, market_cap, roe, source_version, calculated_at)
    SELECT printf('B%04d', i), ?, ?, ?, 'Bench', 'S' || (i % 33), 100 + i % 1900, 1e8 * (1 + i % 500), i % 30, ?, 7 FROM n`, [BENCH, BENCH, BENCH, SOURCE])
  await db.execRun(`INSERT INTO stock_screening_serving_dates (as_of, snapshot_date, valuation_date, row_count, source_version, status, calculated_at) VALUES (?, ?, ?, 4000, ?, 'completed', 7)`, [BENCH, BENCH, BENCH, SOURCE])
  for (const horizon of [10, 20]) {
    await db.execRun(`INSERT INTO ml_probability_runs (as_of_date, model_family, horizon_days, status, written_rows, first_recorded_at, last_recorded_at) VALUES (?, 1, ?, 'complete', 4000, 1, 1)`, [BENCH, horizon])
    await db.execRun(`${numbers} INSERT INTO ml_probability_daily (as_of_date, model_family, horizon_days, ticker, up_prob_pm, down_prob_pm, recorded_at) SELECT ?, 1, ?, printf('B%04d', i), i % 1000, 999 - i % 1000, 1 FROM n`, [BENCH, horizon])
  }
  const median = async (run: (index: number) => Promise<unknown>) => {
    const samples: number[] = []
    for (let index = 0; index < 5; index += 1) {
      const started = performance.now()
      await run(index)
      samples.push(performance.now() - started)
    }
    return Math.round(samples.sort((a, b) => a - b)[2] * 10) / 10
  }
  const roe = [{ id: 'r', metric: 'roe', operator: 'gte', value: 10 }] as never
  const price = [{ id: 'p', metric: 'price', operator: 'gte', value: 1000 }] as never
  // 一覧は同じ条件の答えを 60 秒持つので、回ごとに offset を変えて毎回読む
  const list = (input: Partial<Parameters<typeof serving.queryIntegratedScreener>[0]>) => (index: number) => serving.queryIntegratedScreener({ asOf: BENCH, direction: 'desc', limit: 100, offset: index * 100, ...input })
  const out: Record<string, number> = {
    listMarketCap: await median(list({ sort: 'marketCap' })),
    listRoeFilter: await median(list({ sort: 'marketCap', conditions: roe })),
    evaluateRoe: await median(() => serving.evaluateIntegratedScreeningSet({ asOf: BENCH, conditions: roe })),
  }
  if (!after) return out
  return {
    ...out,
    listPriceSort: await median(list({ sort: 'price' })),
    listPriceFilter: await median(list({ sort: 'marketCap', conditions: price })),
    listReturn20dSort: await median(list({ sort: 'return20d' })),
    listProbUp20Sort: await median(list({ sort: 'probUp20' })),
    evaluatePrice: await median(() => serving.evaluateIntegratedScreeningSet({ asOf: BENCH, conditions: price })),
  }
}

main().then(() => process.exit(0)).catch((error) => {
  console.error(error)
  process.exit(1)
})
