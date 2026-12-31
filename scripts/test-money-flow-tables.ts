// お金の流れ PR-C 2 本目: the indicators, the summary line, the checks and the five periods (lib/money-flow-tables.ts),
// on the 149 kept filings (fixtures/edinet-money-flow/flow-facts-149.json.gz) as the API reads them. No database.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

import type { DetailedFinancialMetric } from '@/lib/detailed-financial-foundation'
import type { ConsolidationScope } from '@/lib/financial-foundation'
import { crossChecks, flowPeriods, type FlowPeriod } from '@/lib/money-flow-diagrams'
import type { StatementCheckResult } from '@/lib/money-flow-statement-check'
import {
  bigChanges, breakBetween, checkRows, growthLine, indicators, sparkGeometry, periodMark, periodMonths, summaryLine, trend, watchPoints, type TablePeriod,
} from '@/lib/money-flow-tables'

type Row = {
  docID: string
  ticker: string
  scope: ConsolidationScope
  facts: Array<[DetailedFinancialMetric, number, string, string | null, string, string | null]>
  check: StatementCheckResult
}
const rows: Row[] = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(process.cwd(), 'fixtures/edinet-money-flow/flow-facts-149.json.gz'))).toString('utf8'))
// As the read model: the period and the year before from one report, months from a P/L line's dates.
const periodsOf = (row: Row): { current: TablePeriod; prior: TablePeriod | null } => {
  const facts = row.facts.map(([metric, value, sourceConcept, periodStart, periodEnd, derivationMethod]) => ({
    metric, value, sourceConcept, periodStart, periodEnd, derivationMethod, consolidationScope: row.scope,
  }))
  const flows = flowPeriods({ documentId: row.docID, publishedAt: '2026-06-30T00:00:00', scope: row.scope, check: row.check, facts })
  const months = (end: string) => {
    const starts = new Set(facts.filter((one) => one.periodEnd === end && one.periodStart != null
      && ['filed_revenue', 'profit_loss', 'operating_cash_flow'].includes(one.metric)).map((one) => one.periodStart!))
    return starts.size === 1 ? periodMonths([...starts][0], end) : null
  }
  const [current, prior] = flows
  return {
    current: { periodEnd: current.periodEnd, flow: current, months: months(current.periodEnd) },
    prior: prior ? { periodEnd: prior.periodEnd, flow: prior, months: months(prior.periodEnd) } : null,
  }
}
// The kept facts give each report's own period only; the year before is the same company's report of a year earlier
// (what the read model takes from the report itself), when the fixture has it.
const own = rows.map((row) => ({ row, ...periodsOf(row) }))
const all = own.map((one) => {
  const year = Number(one.current.periodEnd.slice(0, 4)) - 1
  const before = own.find((other) => other.row.ticker === one.row.ticker && other.current.periodEnd.startsWith(`${year}-`) && other.row.scope === one.row.scope)
  return { ...one, prior: one.prior ?? before?.current ?? null }
})
console.log(`year before: ${all.filter((one) => one.prior).length} of ${all.length}`)
const v = (flow: FlowPeriod, key: keyof FlowPeriod['items']) => flow.items[key].value

// 1. Months.
assert.equal(periodMonths('2025-04-01', '2026-03-31'), 12)
assert.equal(periodMonths('2025-03-21', '2026-03-20'), 12)
assert.equal(periodMonths('2025-04-01', '2025-12-31'), 9)
assert.equal(periodMonths('2024-01-01', '2025-03-31'), 15)
assert.equal(periodMonths('2025-03-01', '2026-02-28'), 12)
assert.equal(periodMonths('2023-03-01', '2024-02-29'), 12)
assert.equal(periodMonths('2025-03-21', '2025-12-20'), 9)
assert.equal(periodMonths('2025-04-01', '2026-04-29'), 13)
assert.equal(periodMonths('2025-04-01', '2026-04-15'), 12.5)
assert.equal(periodMonths('2025-03-30', '2026-03-28'), 12) // 52 週（364 日）
assert.equal(periodMonths('2025-03-30', '2026-04-04'), 12) // 53 週（371 日）
assert.equal(periodMonths('2025-04-01', '2026-01-31'), 10)
const odd = all.filter(({ current }) => current.months !== 12)
console.log(`months: ${all.length - odd.length} of ${all.length} are 12; others ${JSON.stringify(odd.map(({ row, current }) => `${row.ticker} ${current.months}`))}`)

// 2. The six indicators on every filing, against values computed here.
let noOperating = 0
let lossOrZero = 0
for (const { row, current, prior } of all) {
  const flow = current.flow!
  const list = indicators(current, prior)
  assert.deepEqual(list.map((item) => item.label), ['売上高', '営業利益率', '純資産 ÷ 総資産', '営業 CF ÷ 純利益', '営業 CF − 設備投資', '総資産回転率'])
  const [, margin, , cash] = list
  const op = v(flow, 'operating_income')
  const sales = v(flow, 'sales')
  if (op == null) {
    noOperating += 1
    // 「—」 with the reason; never another profit in its place.
    assert.equal(margin.text, '—', row.docID)
    assert.match(margin.reason ?? '', /営業.*(行が無い（ほかの利益で代えない）|読めていない)/, row.docID)
  } else if (sales != null && sales > 0) {
    assert.equal(margin.text, `${(op / sales * 100 < 0 && Math.abs(op / sales * 100).toFixed(1) !== '0.0' ? '−' : '')}${Math.abs(op / sales * 100).toFixed(1)}%`, row.docID)
  }
  const profit = v(flow, 'profit')
  if (profit != null && profit <= 0) {
    lossOrZero += 1
    assert.equal(cash.text, '—', row.docID)
    assert.equal(cash.reason, '純利益が 0 以下なので、純利益の何倍かは出さない')
    assert.ok(!/倍/.test(cash.text))
  } else if (profit != null && v(flow, 'operating_cf') != null) {
    assert.ok(cash.text.endsWith('倍'), row.docID)
  }
  // A change is given only where the two periods are compared.
  const stop = prior ? breakBetween(current, prior) : '前期の値が無い'
  for (const item of list) if (stop) assert.deepEqual(item.change, { reason: stop })
}
assert.ok(noOperating > 0, 'some filings lack 営業利益')
assert.ok(lossOrZero > 0, 'some filings have a loss')
console.log(`indicators: ${all.length} filings, 営業利益 missing ${noOperating}, profit ≤ 0 ${lossOrZero}`)

// 3. A period of another standard, or not 12 months long: marked, not compared, the line breaks.
const sample = all.find(({ prior, current }) => prior && !breakBetween(current, prior) && current.flow!.standard === 'japan')!
const asIfrs: TablePeriod = { ...sample.current, flow: { ...sample.current.flow!, standard: 'ifrs' } }
assert.match(breakBetween(asIfrs, sample.prior!) ?? '', /会計基準が違う（日本基準 → IFRS）/)
assert.equal(periodMark(asIfrs, sample.prior), 'この期からIFRS')
const nine: TablePeriod = { ...sample.current, months: 9 }
assert.match(breakBetween(nine, sample.prior!) ?? '', /9 か月の決算なので比べない/)
assert.equal(periodMark(nine, sample.prior), '9 か月の決算')
for (const changed of [asIfrs, nine]) {
  assert.ok(indicators(changed, sample.prior).every((item) => 'reason' in item.change))
  assert.equal(bigChanges(changed, sample.prior).rows.length, 0)
  assert.ok(bigChanges(changed, sample.prior).reason)
  assert.ok(watchPoints(changed, sample.prior).every((point) => !/売上高(の|は)/.test(point)))
  // One reason for all six, written once under the boxes (owner 12/31).
  assert.equal(new Set(indicators(changed, sample.prior).map((item) => ('reason' in item.change ? item.change.reason : ''))).size, 1)
}
// The year before restated in the new standard (same report) is still not compared across the change (owner 12/31).
const restated: TablePeriod = { ...asIfrs, changedFrom: 'japan' }
const restatedPrior: TablePeriod = { ...sample.prior!, flow: { ...sample.prior!.flow!, standard: 'ifrs' } }
assert.match(breakBetween(restated, restatedPrior) ?? '', /日本基準 → IFRS/)
assert.ok(indicators(restated, restatedPrior).every((item) => 'reason' in item.change))
assert.equal(periodMark(restated, restatedPrior), 'この期からIFRS')
// A length not known stops it too (Codex TBL-r2).
assert.match(breakBetween({ ...sample.current, months: null }, sample.prior!) ?? '', /月数が分からないので比べない/)
assert.ok(indicators({ ...sample.current, months: null }, sample.prior).every((item) => 'reason' in item.change))
// 連結 and 単体 are not joined either.
assert.equal(breakBetween({ ...sample.current, scope: 'consolidated' }, { ...sample.prior!, scope: 'standalone' }), '連結と単体が違うので比べない')
const compared = indicators(sample.current, sample.prior)
assert.ok(compared.some((item) => 'text' in item.change), 'a compared pair gives changes')
assert.ok(bigChanges(sample.current, sample.prior).rows.length > 0)

// 7012: 2022 日本基準, then 2023 IFRS (two reports). The trend breaks between them and marks the IFRS one.
const k = all.filter(({ row }) => row.docID === 'S100O7VN' || row.docID === 'S100R4RQ').map(({ current }) => current)
  .sort((a, b) => b.periodEnd.localeCompare(a.periodEnd))
assert.equal(k.length, 2)
const t = trend(k)
assert.deepEqual(t.columns.map((column) => column.label), ['2022年3月期', '2023年3月期'])
assert.equal(t.columns[1].mark, 'この期からIFRS')
assert.deepEqual(t.breaks.map((one) => one.at), [1])
assert.match(t.breaks[0].reason, /会計基準が違う/)
assert.equal(t.rows.length, 8)
// 7012's IFRS report has no 営業利益 line: the note says why, and the cell is 「—」.
const marginRow = t.rows.find((row) => row.label === '営業利益率')!
if (marginRow.cells.some((cell) => cell.text === '—')) assert.match(marginRow.note ?? '', /営業利益率の「—」：.*(行が無い|読めていない)/)
// A 9-month period in the middle breaks both sides of it.
const three = [{ ...sample.current, periodEnd: '2026-03-31' }, { ...sample.current, periodEnd: '2025-03-31', months: 9 }, { ...sample.current, periodEnd: '2024-06-30' }]
assert.deepEqual(trend(three).breaks.map((one) => one.at), [1, 2])
assert.equal(trend(three).columns[1].mark, '9 か月の決算')

// 4. The summary line, the checks and the watch points.
let rounded = 0
let differing = 0
for (const { current, prior } of all) {
  const flow = current.flow!
  const line = summaryLine(current)
  const profit = v(flow, 'profit')
  if (profit == null) assert.equal(line, null)
  else if (profit < 0) {
    assert.match(line!, /純損失/)
    const equity = v(flow, 'total_equity')
    if (equity != null && equity < 0) assert.match(line!, /債務超過/)
  } else assert.match(line!, /純利益/)
  const raw = crossChecks(flow, prior?.flow ?? null)
  const checks = checkRows(raw)
  checks.forEach((check, index) => {
    const d = raw[index].difference
    assert.match(check.difference, /^(一致|—|端数 |差 )/)
    if (check.difference === '一致') assert.equal(check.matches, true)
    if (check.difference.startsWith('端数')) { assert.ok(Math.abs(d!) <= raw[index].rounding); assert.equal(check.matches, true); rounded += 1 }
    if (check.difference.startsWith('差')) { assert.ok(Math.abs(d!) > raw[index].rounding); assert.equal(check.matches, false); differing += 1 }
  })
  const points = watchPoints(current, prior)
  const op = v(flow, 'operating_income')
  assert.equal(points.some((point) => point.startsWith('営業損失')), op != null && op < 0)
  const equity = v(flow, 'total_equity')
  assert.equal(points.some((point) => point.startsWith('債務超過')), equity != null && equity < 0)
}
const red = all.filter(({ current }) => (v(current.flow!, 'profit') ?? 0) < 0).length
const insolvent = all.filter(({ current }) => (v(current.flow!, 'total_equity') ?? 0) < 0).map(({ row }) => row.ticker)
console.log(`summary: loss ${red}, 債務超過 ${JSON.stringify(insolvent)}; checks 端数 ${rounded}, 差 ${differing}`)
assert.ok(rounded > 0 && differing > 0, 'both kinds of difference are seen')

// 5. 確認したい点 says 増 or 減 as they moved (owner 12/31: never 「−21.5% 増」).
assert.equal(growthLine('売上債権', 0.185, 0.104), '売上債権は 18.5% 増。売上高の 10.4% 増を上回る')
assert.equal(growthLine('営業債権', 0.025, -0.107), '営業債権は 2.5% 増。売上高は 10.7% 減')
assert.equal(growthLine('売上債権', -0.215, -0.296), '売上債権は 21.5% 減。売上高の 29.6% 減より小さい')
assert.equal(growthLine('売上債権', 0.0001, -0.107), '売上債権は変わらず。売上高は 10.7% 減')
assert.equal(growthLine('棚卸資産', 0.08, -0.0004), '棚卸資産は 8.0% 増。売上高は変わらず')
for (const { current, prior } of all) for (const point of watchPoints(current, prior)) assert.ok(!/−[\d.]+% 増/.test(point), point)

// 6. A check's difference within rounding is 端数, beyond it 差 (the diagrams' range).
const fake = (difference: number | null, rounding: number) => ({ key: 'cash' as const, label: 'x', computed: 0, balanceSheet: 0, difference, rounding })
assert.deepEqual(checkRows([fake(0, 3e6), fake(-1e6, 3e6), fake(3e6, 3e6), fake(4e6, 3e6), fake(null, 3e6)]).map((row) => row.difference),
  ['一致', '端数 −100万', '端数 300万', '差 400万', '—'])

// 7. The small line (owner 1/1 前夜): no steep slope for values nearly the same.
const cellsOf = (values: Array<number | null>, text: (n: number) => string = String) => values.map((n) => ({ value: n, text: n == null ? '—' : text(n) }))
const ys = (g: ReturnType<typeof sparkGeometry>) => g.dots.map((point) => point[1])
const H = 22
// All written the same: flat through the middle (157・157・157, three 94.6%).
assert.deepEqual(ys(sparkGeometry(cellsOf([157, 157, 157]), 'days', new Set(), 88, H)), [11, 11, 11])
assert.deepEqual(ys(sparkGeometry(cellsOf([0.9461, 0.9458, 0.9463], (n) => `${(n * 100).toFixed(1)}%`), 'pct', new Set(), 88, H)), [11, 11, 11])
// Nearly the same (119・118・118 days): the height stands for 11.9 days, so the step is under a tenth of it, centred.
const near = ys(sparkGeometry(cellsOf([119, 118, 118]), 'days', new Set(), 88, H))
assert.ok(Math.abs(near[0] - near[1]) < (H - 6) * 0.1, `near ${near}`)
assert.ok(Math.abs((near[0] + near[1]) / 2 - H / 2) < 0.01)
// 2 points for %: 30.0% → 31.0% is half the height.
const pts = ys(sparkGeometry(cellsOf([0.30, 0.31], (n) => `${(n * 100).toFixed(1)}%`), 'pct', new Set(), 88, H))
assert.ok(Math.abs(pts[0] - pts[1] - (H - 6) / 2) < 1e-9, `pct ${pts}`)
// A big move uses the whole height as before.
assert.deepEqual(ys(sparkGeometry(cellsOf([100, 200]), 'yen', new Set(), 88, H)), [H - 3, 3])
// Below zero: −100・50・20 spans 150 (more than 10% of 100), top to bottom.
assert.deepEqual(ys(sparkGeometry(cellsOf([-100, 50, 20]), 'yen', new Set(), 88, H)).slice(0, 2), [H - 3, 3])
// The span exactly at the floor (90・100: 10 is 10% of 100): top to bottom, as without the floor.
assert.deepEqual(ys(sparkGeometry(cellsOf([90, 100]), 'days', new Set(), 88, H)), [H - 3, 3])
// A row with 0 in it: 0・1 against a floor of 0.1 is the whole height; 0・0 is flat.
assert.deepEqual(ys(sparkGeometry(cellsOf([0, 1]), 'yen', new Set(), 88, H)), [H - 3, 3])
assert.deepEqual(ys(sparkGeometry(cellsOf([0, 0]), 'yen', new Set(), 88, H)), [11, 11])
// Only below zero and nearly the same (−1,000・−990): the floor is 100, so a small step, centred.
const negative = ys(sparkGeometry(cellsOf([-1000, -990]), 'yen', new Set(), 88, H))
assert.ok(Math.abs(negative[0] - negative[1] - (H - 6) * 0.1) < 1e-9 && Math.abs((negative[0] + negative[1]) / 2 - H / 2) < 1e-9, `negative ${negative}`)
// A break and a 「—」: no line across either.
const cut = sparkGeometry(cellsOf([10, 20, 30, null, 40]), 'yen', new Set([2]), 88, H)
assert.deepEqual(cut.runs.map((run) => run.length), [2])
assert.equal(cut.dots.length, 4)
assert.deepEqual(sparkGeometry(cellsOf([null, null]), 'yen', new Set(), 88, H), { runs: [], dots: [] })
console.log('money-flow tables: ok')
