// お金の流れ PR-C 3 本目: 2 期・2 社の比較 (lib/money-flow-compare.ts) on the 149 kept filings (fixtures/edinet-money-flow/flow-facts-149.json.gz) as the API reads them. No database.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

import type { DetailedFinancialMetric } from '@/lib/detailed-financial-foundation'
import type { ConsolidationScope } from '@/lib/financial-foundation'
import { flowPeriods } from '@/lib/money-flow-diagrams'
import type { StatementCheckResult } from '@/lib/money-flow-statement-check'
import { answerFor, compareTargets, comparePolicy, compareView, beyondMonths, differenceText, monthsApart, nearestPeriod, restated, valueText, type Side } from '@/lib/money-flow-compare'
import { COMPARE_ROWS } from '@/lib/money-flow-compare-flows'
import { periodMonths, type TablePeriod } from '@/lib/money-flow-tables'
import { drawnWidth } from '@/lib/money-flow-view'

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

const side = (period: TablePeriod, label: string): Side => ({ ...period, label })

// 1. Whom to compare with: earlier periods, then the rivals (no code, no figures: not chosen), then the category.
const targets = compareTargets(['2026-03-31', '2025-03-31', '2024-03-31'], '2026-03-31', {
  rivals: [{ ticker: '7203', name: 'トヨタ', hasFigures: true }, { ticker: '7267', name: 'ホンダ', hasFigures: false }, { ticker: null, name: '海外の会社', hasFigures: false }],
  sameCategory: [{ ticker: '7201', name: null, hasFigures: true }],
})
assert.deepEqual(targets.map((one) => [one.value, one.label, one.note]), [
  ['p:2025-03-31', '前期（2025年3月期）', null], ['p:2024-03-31', '2 期前（2024年3月期）', null],
  ['c:7203', 'トヨタ（7203）', null], [null, 'ホンダ（7267）', '数値なし'], [null, '海外の会社', 'コードが無い'], ['c:7201', '7201', null],
])
assert.deepEqual(compareTargets(['2026-03-31', '2025-03-31'], '2025-03-31', { rivals: [], sameCategory: [] }), [])
// Another company's period nearest to this one's end.
assert.equal(nearestPeriod([{ periodEnd: '2026-03-31' }, { periodEnd: '2025-03-31' }], '2025-12-31')?.periodEnd, '2026-03-31')
assert.equal(nearestPeriod([], '2025-12-31'), null)

// 2. Writing: differences in pt, 回, 日; 「—」 when one side is missing; 0 with no sign.
assert.equal(differenceText(51.04, 3.1, '%'), '+47.9pt')
assert.equal(differenceText(0.32, 0.7, '回'), '−0.38回')
assert.equal(differenceText(255, 255.4, '日'), '0日')
assert.equal(differenceText(null, 3, '%'), '—')
assert.equal(valueText(-2.45, '%'), '−2.5%')
assert.equal(valueText(null, '日'), '—')

// 3. Every filing against the year before (same company) and against another company, on the three statements.
let pairs = 0
let stopped = 0
for (const { current, prior, row } of all) {
  const other = all.find((one) => one.row.ticker !== row.ticker)!
  for (const statement of ['pl', 'cf', 'bs'] as const) {
    if (prior) {
      const a = side(current, 'a')
      const b = side(prior, 'b')
      const policy = comparePolicy(a, b, true)
      const view = compareView(a, b, statement, policy)!
      if (policy.stop) {
        stopped += 1
        assert.ok([...view.rows, ...view.indicators].every((one) => one.difference === '—'), 'no difference across a break')
        assert.ok(!/差が一番大きい/.test(view.summary))
      }
      pairs += 1
    }
    const a = side(current, 'a')
    const b = side(other.current, 'b')
    const policy = comparePolicy(a, b, false)
    const view = compareView(a, b, statement, policy)!
    // Two companies are compared unless their periods are over half a year apart (Codex CMP-r1).
    const far = beyondMonths(a.periodEnd, b.periodEnd, 6)
    assert.equal(policy.stop != null, far, 'two companies are compared when near')
    if (far) assert.ok([...view.rows, ...view.indicators].every((one) => one.difference === '—'))
    else assert.equal(policy.warnings.some((one) => one.startsWith('会計基準が違います')), a.flow!.standard !== b.flow!.standard)
    // A share is 「—」 when the statement lacks the line, never 0 in its place.
    for (const one of view.rows) {
      assert.equal(one.a === '—', one.aValue == null)
      if (one.aValue == null || one.bValue == null) assert.equal(one.difference, '—')
    }
    assert.equal(view.rows.length > 0, true)
  }
}
assert.ok(pairs > 0)
console.log(`pairs ${pairs / 3}, stopped ${stopped / 3}`)

// 4. One company across another standard: values, no differences, why (owner 12/31). Two companies: a warning.
const base = all.find(({ prior, current }) => prior && current.flow!.standard === 'japan' && current.months === 12 && prior.months === 12)!
const ifrs: TablePeriod = { ...base.current, flow: { ...base.current.flow!, standard: 'ifrs' } }
// Another company's year on the same end (a year apart would be over half a year: values only).
const rival: TablePeriod = { ...base.prior!, periodEnd: base.current.periodEnd }
const across = comparePolicy(side(ifrs, '今期'), side(base.prior!, '前期'), true)
assert.match(across.stop ?? '', /会計基準が違う（日本基準 → IFRS）/)
const two = comparePolicy(side(ifrs, 'A社'), side(rival, 'B社'), false)
assert.equal(two.stop, null)
assert.match(two.warnings[0], /^会計基準が違います（A社：IFRS、B社：日本基準）。日本基準ではのれんを償却し/)
// 9 months on one side: turnover and days are not compared, the rest is.
const nine = comparePolicy(side({ ...base.current, months: 9 }, 'A社'), side(rival, 'B社'), false)
assert.match(nine.noTurnover ?? '', /A社は 9 か月の決算なので、総資産回転率と現金化の日数の差は出さない/)
const nineView = compareView(side({ ...base.current, months: 9 }, 'A社'), side(rival, 'B社'), 'pl', nine)!
assert.equal(nineView.indicators.find((one) => one.key === 'asset_turnover')!.difference, '—')
assert.equal(nineView.indicators.find((one) => one.key === 'cash_conversion_days')!.difference, '—')
assert.notEqual(nineView.indicators.find((one) => one.key === 'operating_margin')!.difference, '—')
// 連結 and 単体 of two companies: said.
assert.match(comparePolicy(side({ ...base.current, scope: 'consolidated' }, 'A社'), side({ ...rival, scope: 'standalone' }, 'B社'), false).warnings.join(''), /連結と単体を比べています/)
// The summary names the operating margins and the item that differs most.
const same = compareView(side(base.current, '2026年3月期'), side(base.prior!, '2025年3月期'), 'pl', comparePolicy(side(base.current, 'x'), side(base.prior!, 'y'), true))!
assert.match(same.summary, /差が一番大きいのは「/)
// Codex CMP-r1
// 1 Not compared: the rows keep the fixed order, under a title that does not say 「差が大きい」.
{
  const stopped = compareView(side(ifrs, '今期'), side(base.prior!, '前期'), 'pl', across)!
  assert.ok(across.stop)
  // The fixed order, less the rows empty on both sides (owner 1/1).
  const kept = new Set(stopped.comparison.rows.filter((row) => row.a != null || row.b != null).map((row) => row.key))
  assert.deepEqual(stopped.rows.map((row) => row.key), COMPARE_ROWS.pl.filter((key) => kept.has(key)))
  assert.equal(stopped.rowsTitle, '項目（決まった順）')
  assert.ok(stopped.rows.every((row) => row.difference === '—'))
  assert.equal(compareView(side(base.current, 'a'), side(base.prior!, 'b'), 'pl', comparePolicy(side(base.current, 'a'), side(base.prior!, 'b'), true))!.rowsTitle, '差が大きい項目（多い順）')
}
// 2 The year before from this report (restated): the same values are not restated, one changed value is; a change of
// standard in this report (changedFrom) still stops it though the restated year is on the new standard.
{
  const prior = base.prior!.flow!
  assert.equal(restated(prior, prior), false)
  const key = (Object.keys(prior.items) as Array<keyof typeof prior.items>).find((one) => prior.items[one].value != null)!
  const own = { ...prior, items: { ...prior.items, [key]: { ...prior.items[key], value: prior.items[key].value! + 1 } } }
  assert.equal(restated(prior, own), true)
  assert.equal(restated(prior, null), false)
  const changed = comparePolicy({ ...side(base.current, '今期'), changedFrom: base.current.flow!.standard === 'japan' ? 'ifrs' : 'japan' }, side(base.prior!, '前期'), true)
  assert.match(changed.stop ?? '', /会計基準が違う/)
}
// 3 Another company's period far away: a month or more is said, over half a year gives values only.
{
  assert.equal(monthsApart('2026-03-31', '2025-12-31'), 3)
  assert.equal(monthsApart('2026-03-31', '2022-12-31'), 39)
  const near = comparePolicy(side(base.current, 'A社'), side({ ...base.prior!, periodEnd: '2025-12-31' }, 'B社'), false)
  const far = comparePolicy(side({ ...base.current, periodEnd: '2026-03-31' }, 'A社'), side({ ...base.prior!, periodEnd: '2022-12-31' }, 'B社'), false)
  assert.match(far.stop ?? '', /39 か月離れているので比べない/)
  const nearA = comparePolicy(side({ ...base.current, periodEnd: '2026-03-31' }, 'A社'), side({ ...base.prior!, periodEnd: '2025-12-31' }, 'B社'), false)
  assert.equal(nearA.stop, null)
  assert.ok(nearA.warnings.some((one) => /決算期が 3 か月ずれています/.test(one)))
  assert.ok(near)
  assert.equal(compareView(side(base.current, 'A社'), side(base.prior!, 'B社'), 'pl', far)!.summary.includes('差が一番大きい'), false)
}
// 2b Each diagram is drawn on its own report's base, not on the restated year's sales (seen in the 1/1 images: 93.8%).
{
  const screen = fs.readFileSync(path.join(process.cwd(), 'components/stock/money-flow/MoneyFlowCompare.tsx'), 'utf8')
  assert.match(screen, /base=\{diagramBase\(of\.flow\.current, statement\)\}/)
  assert.doesNotMatch(screen, /diagramBase\(one\.flow/)
}
// Codex CMP-r2: over six months before rounding stops it; the year before from this report only when it is that period.
{
  assert.equal(monthsApart('2026-03-31', '2025-09-15'), 6)
  assert.ok(monthsApart('2026-03-31', '2025-09-15', false) > 6)
  // Codex CMP-r3: six calendar months are not over six; the day after is.
  assert.equal(beyondMonths('2026-03-31', '2026-09-30', 6), false)
  assert.equal(beyondMonths('2026-09-30', '2026-03-31', 6), false)
  assert.equal(beyondMonths('2025-09-30', '2026-03-31', 6), false)
  assert.equal(beyondMonths('2026-03-31', '2026-10-01', 6), true)
  assert.equal(beyondMonths('2025-09-15', '2026-03-15', 6), false)
  assert.equal(beyondMonths('2025-09-15', '2026-03-16', 6), true)
  assert.equal(beyondMonths('2025-08-31', '2026-02-28', 6), false)
  assert.equal(beyondMonths('2025-08-31', '2026-03-01', 6), true)
  assert.equal(comparePolicy(side({ ...base.current, periodEnd: '2026-03-31' }, 'A社'), side({ ...rival, periodEnd: '2026-09-30' }, 'B社'), false).stop, null)
  assert.match(comparePolicy(side({ ...base.current, periodEnd: '2026-03-31' }, 'A社'), side({ ...rival, periodEnd: '2025-09-15' }, 'B社'), false).stop ?? '', /離れているので比べない/)
  assert.equal(comparePolicy(side({ ...base.current, periodEnd: '2026-03-31' }, 'A社'), side({ ...rival, periodEnd: '2025-10-15' }, 'B社'), false).stop, null)
  const screen = fs.readFileSync(path.join(process.cwd(), 'components/stock/money-flow/MoneyFlowCompare.tsx'), 'utf8')
  assert.match(screen, /period\.flow\.prior\.periodEnd === bPeriod\.periodEnd/)
}
// 4 The other company's answer counts only for the same as-of date.
{
  const loaded = { ticker: '7203', asOf: '2026-06-30', model: null, error: false }
  assert.equal(answerFor(loaded, '7203', '2026-06-30'), loaded)
  assert.equal(answerFor(loaded, '7203', '2025-06-30'), null)
  assert.equal(answerFor(loaded, '7203', null), null)
  assert.equal(answerFor(loaded, '6758', '2026-06-30'), null)
}

// 5 Owner 1/1 (the 390 shots). The difference is of the values as shown: 3.46% and 1.54% are written 3.5% / 1.5%,
// so +2.0pt (it was +1.9pt from the unrounded values).
assert.equal(differenceText(3.46, 1.54, '%'), '+2.0pt')
assert.equal(differenceText(1.54, 3.46, '%'), '−2.0pt')
assert.equal(differenceText(0.324, 0.676, '回'), '−0.36回')
// Rows with 「—」 on both sides are left out; one side's value keeps the row. Compared, the differences as shown go
// from the largest down.
{
  let bothEmpty = 0
  let oneSide = 0
  for (const { current, prior } of all.filter((one) => one.prior)) {
    const policy = comparePolicy(side(current, 'a'), side(prior!, 'b'), true)
    const view = compareView(side(current, 'a'), side(prior!, 'b'), 'pl', policy)
    if (!view) continue
    bothEmpty += view.comparison.rows.filter((row) => row.a == null && row.b == null).length
    assert.ok(view.rows.every((row) => row.aValue != null || row.bValue != null), current.periodEnd)
    assert.ok(view.indicators.every((row) => row.aValue != null || row.bValue != null), current.periodEnd)
    oneSide += view.rows.filter((row) => (row.aValue == null) !== (row.bValue == null)).length
    if (policy.stop) continue
    const shown = view.rows.filter((row) => row.difference !== '—').map((row) => Math.abs(Number(row.difference.replace('−', '-').replace('pt', ''))))
    shown.slice(1).forEach((size, index) => assert.ok(size <= shown[index], `${current.periodEnd} ${shown.join(',')}`))
  }
  assert.ok(bothEmpty > 0, 'the fixtures have rows empty on both sides')
  const rivalView = compareView(side(ifrs, 'A社'), side(rival, 'B社'), 'pl', two)!
  oneSide += rivalView.rows.filter((row) => (row.aValue == null) !== (row.bValue == null)).length
  assert.ok(oneSide > 0, 'a row with one side only is kept')
}
// 6 A diagram's box not shown (0 wide) keeps the width before: laid out at 0 every bar fell outside the picture
// (1/1 390 shots of 1002: both diagrams blank, every name in the list without a number).
assert.equal(drawnWidth(0, 860), 860)
assert.equal(drawnWidth(0, 304), 304)
assert.equal(drawnWidth(304.6, 860), 304)

// The compare screen runs in the browser: following the value imports (not `import type`) from the component,
// no file may read a node: module (1/1: money-flow-diagrams reached node:crypto and the stock page did not build).
{
  const root = process.cwd()
  const seen = new Set<string>()
  const walk = (relative: string) => {
    if (seen.has(relative)) return
    seen.add(relative)
    const text = fs.readFileSync(path.join(root, relative), 'utf8')
    assert.doesNotMatch(text.replace(/^import type [^\n]*$/gm, ''), /from 'node:/, `${relative} は画面で読まれるのに node: を読む`)
    for (const match of text.matchAll(/^import (?!type )[^\n]*? from '@\/([^']+)'/gm)) {
      const base = match[1]
      const file = ['.ts', '.tsx', '/index.ts'].map((ext) => `${base}${ext}`).find((one) => fs.existsSync(path.join(root, one)))
      if (file) walk(file)
    }
  }
  walk('components/stock/money-flow/MoneyFlowCompare.tsx')
  assert.ok(seen.has('lib/money-flow-compare-flows.ts') && !seen.has('lib/money-flow-diagrams.ts'), [...seen].join(' '))
}
console.log('money-flow compare: ok')
