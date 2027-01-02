// 日経平均の詳しいページ（/indices/nk225）の試験。隔離した試験環境の DB（run-isolated-runtime.ts test の一時フォルダ）で動かす。
// 偽物の出どころ: 銘柄は固定の一覧（NIKKEI225_TICKERS）。ステージ・株価・寄与・業種は作りもの（見本 07b の決まり：
// 数えない銘柄 1（4452、lib/stage-distribution.ts の除外）、桁が無い銘柄、取り込みの前の日）。本番の DB は開かない。
import './lib/require-isolated-test-db'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { execRun } from '@/lib/db/client'
import { assertIsolatedRuntimeEnvironment } from '@/lib/runtime/isolation'
import { ensureIndexBreakdownTables } from '@/lib/index-breakdown/store'
import { INDEX_BREAKDOWN_BASIS } from '@/lib/index-breakdown/ddl'
import { NIKKEI225_TICKERS } from '@/lib/market-universe'
import {
  buildFlow, buildMovers, buildSectorStrength, filterLabel, matchesFilter, matchesPicks, togglePick, topCodes, topGroups, topPatterns,
  nk225Headline, nk225HeadlineInput, nk225ShareText,
  type Nk225HeadlineInput, type Nk225Member, type Nk225View,
} from '@/lib/nk225-page'
import { getNk225Page } from '@/lib/server/nk225-page'
import { layoutFlow } from '@/lib/nk225-page'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { Nk225PageView } from '@/components/indices/nk225/Nk225PageView'

if (assertIsolatedRuntimeEnvironment() !== 'test' || !process.env.STOCKBOARD_DB_PATH?.includes('stockboard-test-')) {
  throw new Error('run this test through `npm run test:nk225-page` (isolated test runtime)')
}
const root = path.resolve(__dirname, '..')

const member = (ticker: string, digits: (number | null)[], extra: Partial<Nk225Member> = {}): Nk225Member => ({
  ticker, name: `名前${ticker}`, group: '分類A', digits, previousDigits: null, excluded: false, points: null, returnPct: null, ...extra,
})
function columnSumsEqual(flow: ReturnType<typeof buildFlow>): void {
  for (const column of flow.columns) assert.equal(column.counts.reduce((a, b) => a + b, 0), flow.total, `列 ${column.digit} の合計`)
  for (const links of flow.links) assert.equal(links.reduce((sum, link) => sum + link.count, 0), flow.total)
}

// ① 今日の結論：見本 07c の計画 1-2 の表の全部の行（4 つの日と例・境目）。pos・neg・top5 は表の数、表に無い所は見本の EXAMPLES と同じ
function headlineChecks(): void {
  const day = (pct: number, up: number, down: number, flat: number, pos: number, neg: number, top5: number): Nk225HeadlineInput =>
    ({ ready: true, pct, change: pct * 400, up, down, flat, pos, neg, top5 })
  const rows: [string, Nk225HeadlineInput, number, string][] = [
    ['12/24 上げの日', day(1.02, 167, 49, 9, 477, -49, 42), 6, '広く上がった日'],
    ['12/25 下げの日', day(-0.94, 50, 162, 13, 60, -458, 35), 6, '広く下がった日'],
    ['12/28 打ち消し合う日', day(0.06, 45, 170, 10, 396, -370, 0), 2, '上げと下げが打ち消し合った日'],
    ['12/29 データ不足の日', { ...day(0, 0, 0, 0, 0, 0, 0), ready: false }, 1, '日経平均の値は準備中'],
    ['例 横ばいで金額が偏る', day(0.2, 80, 135, 10, 200, -115, 0), 3, '指数の動きが小さかった日'],
    ['境目 金額ちょうど 40%', day(0.24, 100, 115, 10, 300, -200, 0), 2, '上げと下げが打ち消し合った日'],
    ['全部が変わらず', day(0, 0, 0, 225, 0, 0, 0), 3, '指数の動きが小さかった日'],
    ['例 5・220（オーナーの例）', day(0.4, 5, 220, 0, 330, -160, 85), 4, '指数は上がったが、上げた銘柄は半分より少ない日'],
    ['例 105・105（ちょうど半々）', day(-0.5, 105, 105, 15, 150, -360, 30), 7, '半分ほどの銘柄が下がった日'],
    ['例 ウ', day(0.6, 120, 100, 5, 450, -200, 55), 5, '上位 5 銘柄が上げの半分以上を動かした日'],
    ['境目 0.25% ちょうど', day(0.25, 150, 70, 5, 250, -145, 30), 6, '広く上がった日'],
    ['境目 60% ちょうど', day(0.5, 129, 86, 10, 350, -140, 30), 6, '広く上がった日'],
    ['境目 上位 5 が 50%', day(-0.8, 60, 160, 5, 120, -455, 50), 5, '上位 5 銘柄が下げの半分以上を動かした日'],
  ]
  for (const [label, input, order, text] of rows) {
    const result = nk225Headline(input)
    assert.equal(result.order, order, label)
    assert.equal(result.text, text, label)
  }
  // 丸める前の値で比べる：0.2499% は横ばい、49.99% は 4、59.99% は 7
  assert.equal(nk225Headline(day(0.2499, 150, 70, 5, 250, -145, 30)).order, 3)
  assert.equal(nk225Headline(day(0.5, 4999, 5001, 0, 350, -140, 30)).order, 4)
  assert.equal(nk225Headline(day(0.5, 5999, 4001, 0, 350, -140, 30)).order, 7)
  assert.equal(nk225Headline(day(-0.3, 0, 0, 225, 0, 0, 0)).order, 1) // 指数が動いたのに上げも下げも 0 銘柄は、数が合わないので準備中
  assert.equal(nk225ShareText(50), '50.0%')
  assert.equal(nk225ShareText(49.6), '49.6%')
  assert.equal(nk225ShareText(77.4), '77%')
  assert.equal(nk225ShareText(40), '40.0%')
  // ページからの値：寄与を出せない銘柄は割合に入れない。前日比が無い日は「準備中」
  const member = (ticker: string, points: number | null): Nk225Member =>
    ({ ticker, name: ticker, group: 'g', digits: [1, 1, 1, 1, 1, 1], previousDigits: null, excluded: false, points, returnPct: null })
  const members = [member('1', 3), member('2', 2), member('3', -1), member('4', 0), member('5', null), member('6', null)]
  const input = nk225HeadlineInput({ breakdownReady: true, index: { close: 100, change: 4, changePct: 1.0 }, members })
  assert.deepEqual([input.ready, input.up, input.down, input.flat, input.pos, input.neg, input.top5], [true, 2, 1, 1, 5, -1, 100])
  assert.equal(nk225Headline(input).order, 5)
  // 終値 40,000 → 40,100 はちょうど +0.25%（割り算の誤差で横ばいに入れない）
  const edge = nk225HeadlineInput({ breakdownReady: true, index: { close: 40100, change: 100, changePct: (40100 / 40000 - 1) * 100 }, members })
  assert.equal(edge.pct, 0.25)
  assert.ok(nk225Headline(edge).order >= 4)
  assert.equal(nk225HeadlineInput({ breakdownReady: true, index: null, members }).ready, false)
  const flatOnly = [member('1', 0), member('2', 0)]
  assert.equal(nk225HeadlineInput({ breakdownReady: true, index: { close: 100, change: 0.3, changePct: 0.3 }, members: flatOnly }).ready, false)
  assert.equal(nk225Headline(nk225HeadlineInput({ breakdownReady: true, index: { close: 100, change: 0.1, changePct: 0.1 }, members: flatOnly })).order, 3) // 横ばいで全部が変わらずは 3
  assert.equal(nk225HeadlineInput({ breakdownReady: true, index: { close: 100, change: Number.NaN, changePct: Number.NaN }, members }).ready, false)
  assert.equal(nk225HeadlineInput({ breakdownReady: false, index: { close: 100, change: 4, changePct: 1 }, members }).ready, false)
  assert.equal(nk225HeadlineInput({ breakdownReady: true, index: { close: 100, change: 4, changePct: 1 }, members: [member('5', null)] }).ready, false)
}

function pureChecks(): void {
  headlineChecks()
  const list = [
    member('1', [1, 1, 1, 1, 1, 1]),
    member('2', [2, 1, 1, 1, 1, 1]),
    member('3', [4, 4, 4, 4, 4, 4]),
    member('4', [5, 4, null, 4, 4, 4]), // 週A が無い
    member('5', [null, null, null, null, null, null]), // 6 桁とも無い
    member('6', [1, 1, 1, 1, 1, 1], { excluded: true }), // 数えない
  ]
  // 柱の合計はどの列も同じ（数えない銘柄は外、桁が無い銘柄は「データなし」）
  for (const view of ['all', 'a', 'b'] as Nk225View[]) {
    const flow = buildFlow(list, view, () => true)
    assert.equal(flow.total, 5)
    columnSumsEqual(flow)
  }
  const all = buildFlow(list, 'all', () => true)
  assert.deepEqual(all.columns.map((column) => column.digit), [0, 1, 2, 3, 4, 5])
  assert.deepEqual(all.columns[0].counts, [1, 1, 0, 1, 1, 0, 1]) // 1・2・3・4・5・6・なし の順
  assert.deepEqual(all.columns[2].counts, [2, 0, 0, 1, 0, 0, 2])
  assert.deepEqual(buildFlow(list, 'a', () => true).columns.map((column) => column.digit), [0, 2, 4])
  assert.deepEqual(buildFlow(list, 'b', () => true).columns.map((column) => column.digit), [1, 3, 5])
  // 帯は元 → 行き先の順。データなしは 7
  assert.deepEqual(all.links[1].map((link) => [link.from, link.to, link.count]), [[1, 1, 2], [4, 4, 1], [4, 7, 1], [7, 7, 1]])

  // 絞り込み（④の読み：見えている桁の全部。月と日を組むのは 6 桁全部・A だけで日A・月A、B だけで日B・月B）
  assert.deepEqual(list.filter((m) => matchesFilter(m, 1, 'all')).map((m) => m.ticker), ['1', '6'])
  assert.deepEqual(list.filter((m) => matchesFilter(m, 1, 'b')).map((m) => m.ticker), ['1', '2', '6'])
  assert.deepEqual(list.filter((m) => matchesFilter(m, 2, 'a')).map((m) => m.ticker), ['2'])
  assert.deepEqual(list.filter((m) => matchesFilter(m, 3, 'all')).map((m) => m.ticker), ['4'])
  assert.deepEqual(list.filter((m) => matchesFilter(m, 4, 'b')).map((m) => m.ticker), ['3', '4'])
  assert.equal(filterLabel(2, 'b'), '月Bが 1・日Bが 2・3・4')
  assert.equal(filterLabel(3, 'a'), '月Aが 4・日Aが 5・6・1')
  // 柱の選び：別の列は「かつ」、同じ列は選び直し、もう一度で外れる
  let picks = togglePick(new Map(), 0, 1)
  picks = togglePick(picks, 1, 1)
  assert.deepEqual(list.filter((m) => matchesPicks(m, picks)).map((m) => m.ticker), ['1', '6'])
  picks = togglePick(picks, 0, 2)
  assert.deepEqual([...picks], [[0, 2], [1, 1]])
  picks = togglePick(picks, 0, 2)
  assert.deepEqual([...picks], [[1, 1]])
  assert.deepEqual(list.filter((m) => matchesPicks(m, new Map([[2, 0]]))).map((m) => m.ticker), ['4', '5']) // データなしの柱
  const lit = buildFlow(list, 'all', (m) => matchesPicks(m, new Map([[0, 1]])))
  assert.equal(lit.lit, 1)
  assert.equal(lit.columns[0].lit[0], 1)

  // 多い桁の並び・業種・多い 6 桁
  assert.deepEqual(topPatterns(list, [0, 2, 4], 5), [{ key: '111', count: 1 }, { key: '211', count: 1 }, { key: '444', count: 1 }])
  assert.deepEqual(topGroups(list, () => true, 5), [{ group: '分類A', count: 5, size: 5 }])
  const coded = [...list.slice(0, 3), member('7', [1, 1, 1, 1, 1, 1], { previousDigits: [1, 1, 1, 1, 1, 1] }), list[3], list[4]]
  coded[0] = { ...coded[0], previousDigits: [2, 1, 1, 1, 1, 1] }
  const codes = topCodes(coded, 10)
  assert.deepEqual(codes.codes[0], { key: '111111', count: 2, previous: 1 })
  assert.equal(codes.counted, 4)
  assert.equal(codes.skipped, 2)
  assert.equal(topCodes(list, 10).hasPrevious, false)
  assert.equal(topCodes(list, 10).codes[0].previous, null)

  // 誰が動かしたか：割合はその向きの合計で割る（打ち消し合う日も 100% をこえない）
  const movers = buildMovers([
    member('a', [], { points: 300 }), member('b', [], { points: 100 }), member('c', [], { points: -380 }), member('d', [], { points: 0 }),
  ])!
  assert.deepEqual([movers.up, movers.down, movers.flat], [2, 1, 1])
  assert.equal(movers.upSide.sum, 400)
  assert.equal(movers.net, 20)
  assert.equal(movers.upSide.top.reduce((sum, item) => sum + item.share, 0), 1)
  assert.equal(movers.downSide.top[0].share, 1)
  assert.equal(buildMovers(list), null) // 取り込みの前

  // 業種の強さ：ステージ 1 の割合 − ステージ 4 の割合、1 年平均、1 か月前（20 営業日前）、1 年に足りない日数
  const history = new Map<string, Map<string, number | null>>()
  const dates: string[] = []
  for (let i = 0; i < 30; i++) dates.push(new Date(Date.UTC(2026, 11, 1 + i)).toISOString().slice(0, 10))
  dates.forEach((date, i) => history.set(date, new Map([['x', i < 10 ? 4 : 1], ['y', 1], ['z', null]])))
  const strength = buildSectorStrength(history, new Map([['x', 'G'], ['y', 'G'], ['z', 'H']]), dates.at(-1)!)
  const g = strength.sectors.find((item) => item.group === 'G')!
  assert.equal(g.today, 100)
  assert.equal(g.days, 30)
  assert.equal(strength.days, 30)
  assert.ok(Math.abs(g.yearAvg! - (10 * 0 + 20 * 100) / 30) < 1e-9)
  assert.equal(g.monthAgo!.date, dates[9])
  assert.equal(g.monthAgo!.strength, 0)
  assert.equal(g.monthAgo!.yearAvg, 0)
  const h = strength.sectors.find((item) => item.group === 'H')!
  assert.equal(h.today, null) // 桁が無い銘柄だけの業種
  assert.equal(h.days, 0)
  assert.equal(buildSectorStrength(history, new Map([['x', 'G']]), dates[15]).sectors[0].monthAgo, null) // 20 日に足りない

  // 置き場所：本体の高さは数に比例、列の中で重ならない、0 銘柄の柱も場所を残す、帯は柱の中に収まる
  const layout = layoutFlow(all, { width: 600, height: 300, barWidth: 60, head: 16, gap: 4 })
  const unit = layout.boxes[0][0].body / layout.boxes[0][0].count
  for (const column of layout.boxes) {
    assert.equal(column.length, column.some((box) => box.slot === 6) ? 7 : 6)
    column.forEach((box, i) => {
      assert.ok(Math.abs(box.body - box.count * unit) < 1e-9)
      if (i > 0) assert.ok(box.y >= column[i - 1].y + column[i - 1].head + column[i - 1].body)
    })
  }
  assert.equal(layout.boxes[1][2].count, 0)
  assert.equal(layout.boxes[1][2].body, 0)
  assert.ok(layout.height <= 300 + 1e-9)
  for (const bands of layout.bands) for (const band of bands) {
    assert.ok(band.y0 >= band.from.y + band.from.head - 1e-9 && band.y0 + band.thick <= band.from.y + band.from.head + band.from.body + 1e-9)
    assert.ok(band.y1 >= band.to.y + band.to.head - 1e-9 && band.y1 + band.thick <= band.to.y + band.to.head + band.to.body + 1e-9)
  }
}

const DAY = '2026-12-25'
const PREV = '2026-12-24'
const TODAY = '2027-01-03' // 日を探すのは今日から 30 日前まで（試験は今日を決めて渡す）
async function dbChecks(): Promise<void> {
  const tickers = [...NIKKEI225_TICKERS]
  for (const [index, ticker] of tickers.entries()) {
    await execRun('INSERT OR REPLACE INTO ticker_universe (ticker, name, sector33_code) VALUES (?, ?, ?)', [ticker, `名前${ticker}`, '3050'])
    await execRun('INSERT OR REPLACE INTO stock_classification (ticker, major_category, sub_industry) VALUES (?, ?, ?)', [ticker, `分類${index % 7}`, 'x'])
    for (const [offset, date] of [[0, DAY], [1, PREV]] as const) {
      if (index === 3 && date === DAY) continue // 今日の行が無い銘柄（6 桁ともデータなし）
      const stage = ((index + offset) % 6) + 1
      const weekly = index === 5 ? null : stage // 週A が無い銘柄
      await execRun(`INSERT OR REPLACE INTO daily_snapshots (ticker, date, daily_a_stage, daily_b_stage, weekly_a_stage, weekly_b_stage, monthly_a_stage, monthly_b_stage)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [ticker, date, stage, stage, weekly, stage, stage, stage])
    }
    // 8 番目は前の営業日の株価が無く、その前の日だけある（前日比は出さない）
    await execRun('INSERT OR REPLACE INTO ohlcv_daily (ticker, date, open, high, low, close, volume) VALUES (?, ?, 1, 1, 1, ?, 1)', [ticker, index === 8 ? '2026-12-21' : PREV, 100])
    if (index !== 7) await execRun('INSERT OR REPLACE INTO ohlcv_daily (ticker, date, open, high, low, close, volume) VALUES (?, ?, 1, 1, 1, ?, 1)', [ticker, DAY, 100 + (index % 5)])
  }

  // 少しの銘柄だけにステージがある新しい日（日次の途中など）は選ばない
  for (const ticker of tickers.slice(0, 3)) await execRun(`INSERT OR REPLACE INTO daily_snapshots (ticker, date, daily_a_stage) VALUES (?, '2026-12-28', 1)`, [ticker])
  // 途中までしか作られていない過去の日も、業種の日数に数えない
  for (const ticker of tickers.slice(0, 3)) await execRun(`INSERT OR REPLACE INTO daily_snapshots (ticker, date, daily_a_stage) VALUES (?, '2026-12-18', 1)`, [ticker])

  // 取り込みの前（表が無い・空）：固定の一覧でステージを出す。終値・寄与は無し、前日比は J-Quants の株価
  const before = await getNk225Page(null, TODAY)
  assert.equal(before.status, 'ok')
  assert.equal(before.date, DAY)
  assert.equal(before.previousDate, PREV)
  assert.equal(before.breakdownReady, false)
  assert.equal(before.index, null)
  assert.equal(before.members.length, 225)
  assert.deepEqual(before.members.filter((m) => m.excluded).map((m) => m.ticker), ['4452'])
  assert.ok(before.members.every((m) => m.points === null))
  assert.deepEqual(before.members[3].digits, [null, null, null, null, null, null])
  assert.equal(before.members[5].digits[2], null)
  assert.ok(Math.abs(before.members[1].returnPct! - 1) < 1e-9)
  assert.equal(before.members[7].returnPct, null) // その日の株価が無い
  assert.equal(before.members[8].returnPct, null) // 前の営業日の株価が無い
  assert.equal(buildMovers(before.members), null)
  for (const view of ['all', 'a', 'b'] as Nk225View[]) {
    const flow = buildFlow(before.members, view, () => true)
    assert.equal(flow.total, 224)
    columnSumsEqual(flow)
  }
  assert.equal(buildFlow(before.members, 'all', () => true).columns[0].counts[6], 1)
  assert.equal(buildFlow(before.members, 'all', () => true).columns[2].counts[6], 2)
  assert.equal(before.sectorDays, 2)
  assert.equal(before.sectors.reduce((sum, item) => sum + item.members, 0), 224)
  assert.equal((await getNk225Page(PREV, TODAY)).date, PREV)
  const beforeHtml = renderToStaticMarkup(createElement(Nk225PageView, { page: before }))
  assert.match(beforeHtml, /終値・前日比は準備中/)
  assert.match(beforeHtml, /準備中（日経平均の終値・前日比、寄与/)
  assert.match(beforeHtml, /ほかに 1 銘柄は数えていません/)
  assert.match(beforeHtml, /桁が無い 2 銘柄は数えていません/)
  assert.match(beforeHtml, /日本経済新聞社/)
  assert.match(beforeHtml, /日経平均の値は準備中/) // ① 取り込みの前は 1
  assert.match(beforeHtml, /日A はステージ \d（[^）]+）が <b[^>]*>\d+<\/b> 銘柄で最も多い（223 のうち、前の日から/) // 日A の桁が無い 1 銘柄は入れない
  assert.match(beforeHtml, /業種の表（全 \d+ 業種。今日の強さの順）/)
  assert.equal((await getNk225Page('2026-01-01', TODAY)).status, 'no_data')
  assert.equal((await getNk225Page(null, '2027-02-10')).status, 'no_data') // 30 日より前のステージは探さない（「ステージがまだありません」）
  assert.equal((await getNk225Page(null, '2027-01-24')).date, DAY) // 30 日以内なら見つかる

  // 取り込みの後：構成銘柄は表の銘柄、寄与と公式の終値が出る。係数・除数は返さない
  await ensureIndexBreakdownTables()
  await execRun(`INSERT INTO index_official_daily (index_id, date, close) VALUES ('nk225', ?, 50000), ('nk225', ?, 50120)`, [PREV, DAY])
  for (const [index, ticker] of tickers.slice(0, 220).entries()) {
    await execRun(`INSERT INTO index_constituent_daily (index_id, date, ticker, price, base_price, adj_factor, price_status, factor, contribution_points, divisor, basis)
      VALUES ('nk225', ?, ?, ?, 100, 1, ?, 0.5, ?, 30, ?)`, [DAY, ticker, 101, index === 9 ? 'no_base' : index === 10 ? 'carried' : 'ok', index % 3 === 0 ? -2 : 1.5, INDEX_BREAKDOWN_BASIS])
  }
  const after = await getNk225Page(null, TODAY)
  assert.equal(after.breakdownReady, true)
  assert.equal(after.members.length, 220)
  assert.deepEqual(after.index, { close: 50120, change: 120, changePct: (50120 / 50000 - 1) * 100 })
  const byTicker = (ticker: string) => after.members.find((m) => m.ticker === ticker)!
  assert.equal(byTicker(tickers[9]).points, null) // 前の値が無い銘柄
  assert.equal(byTicker(tickers[0]).points, -2)
  assert.ok(Math.abs(byTicker(tickers[1]).returnPct! - 1) < 1e-9)
  const movers = buildMovers(after.members)!
  assert.equal(movers.up + movers.down + movers.flat, 218)
  assert.equal(movers.unpriced, 2) // 前の値が無い 1・その日の株価が無く前の値のまま 1（変わらずに数えない）
  assert.equal(byTicker(tickers[10]).points, null)
  assert.ok(after.cautions.some((text) => text.startsWith('係数が古い見込み'))) // 係数の取り込みの記録が無い
  const text = JSON.stringify(after)
  for (const key of ['factor', 'divisor', 'adj_factor', 'base_price']) assert.ok(!text.includes(key), `${key} を返さない`)
  for (const view of ['all', 'a', 'b'] as Nk225View[]) columnSumsEqual(buildFlow(after.members, view, () => true))
  const afterHtml = renderToStaticMarkup(createElement(Nk225PageView, { page: after }))
  assert.match(afterHtml, /50,120\.00/)
  assert.match(afterHtml, /上げた銘柄 上位 5/)
  const lead = nk225Headline(nk225HeadlineInput(after))
  assert.ok(lead.order >= 2)
  assert.ok(afterHtml.includes(lead.text)) // ① 取り込みの後は、ページの値から決めた見出し
  assert.doesNotMatch(afterHtml, /除数|株価換算係数/) // 係数・除数の値は出さない（「係数が古い」の注意だけ）
  assert.match(afterHtml, /寄与を出せない 2/)
  assert.match(afterHtml, /係数が古い見込み/)

  // 取り込みが遅れた日：新しい日のステージはそろうが寄与は前の日まで → 新しい日を出し、寄与は「準備中」（古い日を混ぜない）
  const NEXT = '2026-12-28'
  for (const [index, ticker] of tickers.entries()) {
    const stage = (index % 6) + 1
    await execRun(`INSERT OR REPLACE INTO daily_snapshots (ticker, date, daily_a_stage, daily_b_stage, weekly_a_stage, weekly_b_stage, monthly_a_stage, monthly_b_stage)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [ticker, NEXT, stage, stage, stage, stage, stage, stage])
  }
  const lagging = await getNk225Page(null, TODAY)
  assert.equal(lagging.date, NEXT)
  assert.equal(lagging.breakdownReady, false)
  assert.equal(lagging.index, null)
  assert.equal(lagging.members.length, 225)
  assert.equal(lagging.sources.breakdownAsOf, DAY)
  assert.match(renderToStaticMarkup(createElement(Nk225PageView, { page: lagging })), /取り込んだのは 12\/25（金） まで/)
  assert.equal((await getNk225Page(DAY, TODAY)).breakdownReady, true)
  assert.equal(lagging.cautions.length, 0)

  // ステージの前の日と株価の前の営業日が違う日：前日比は株価の前の営業日と比べる
  await execRun(`DELETE FROM index_constituent_daily WHERE index_id = 'nk225'`)
  await execRun(`DELETE FROM daily_snapshots WHERE date = ? AND ticker NOT IN (?, ?, ?)`, [DAY, tickers[0], tickers[1], tickers[2]])
  await execRun('INSERT OR REPLACE INTO ohlcv_daily (ticker, date, open, high, low, close, volume) VALUES (?, ?, 1, 1, 1, ?, 1)', [tickers[1], NEXT, 111.1])
  const shifted = await getNk225Page(null, TODAY)
  assert.equal(shifted.date, NEXT)
  assert.equal(shifted.previousDate, PREV)
  assert.ok(Math.abs(shifted.members[1].returnPct! - 10) < 1e-9) // 12/25 の 101 と比べる（12/24 の 100 ではない）
}

function sourceChecks(): void {
  const route = readFileSync(path.join(root, 'app/api/indices/[indexId]/breakdown/route.ts'), 'utf8')
  assert.match(route, /status: 404/)
  assert.match(route, /unknown_param/)
  assert.match(route, /no-store/)
}

async function main(): Promise<void> {
  pureChecks()
  await dbChecks()
  sourceChecks()
  console.log('test-nk225-page: PASS')
}
main().catch((error) => { console.error(error); process.exit(1) })
