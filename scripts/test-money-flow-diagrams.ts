// お金の流れ PR-B, C (owner decision 2026-12-27): the items and links of the diagrams, from one annual report's
// figures only. No database.
//
// fixtures/edinet-money-flow/flow-facts-149.json.gz holds, for each of the 149 kept filings (the PR-A trial,
// downloaded through the EDINET API) and the scope of its statements, what this branch's parser (v6) reads for the
// metrics the diagrams and the turnover days use, in the report's own year and the cash at its start; and the parts
// of checkMoneyFlowStatements's result (version 2, from the kept _pre.xml and _lab.xml and the filing's numbers) the
// diagrams use: for that year, the statement's lines that look like each item and its asset lines below zero. Made
// on 2026-12-28 (again after the parser's version 6) by a script outside the repository from the kept copies. The nine trimmed filings of the eight companies
// (S100*.xbrl.gz, see README.md) are read in full and checked against their own XBRL values; that each element read
// is on the statement comes from the check in the fixture (on 2026-12-28 the same was done from their whole _pre.xml
// outside the repository: 546 values, all on the statements and equal).
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

import { parseEdinetDetailedFinancialFacts, type DetailedFinancialMetric } from '@/lib/detailed-financial-foundation'
import { XbrlFactReader } from '@/lib/edinet-xbrl-facts'
import type { ConsolidationScope } from '@/lib/financial-foundation'
import {
  bsDiagram, cfDiagram, compareFlows, crossChecks, flowPeriods, plDiagram, turnoverDiagram,
  type FlowDiagram, type FlowNode, type FlowPeriod,
} from '@/lib/money-flow-diagrams'
import type { StatementCheckResult, TurnoverFact } from '@/lib/money-flow-statement-check'

const FIXTURES = path.join(process.cwd(), 'fixtures/edinet-money-flow')
const gunzip = (file: string) => zlib.gunzipSync(fs.readFileSync(path.join(FIXTURES, file))).toString('utf8')

type Row = {
  docID: string
  ticker: string
  scope: ConsolidationScope
  facts: Array<[DetailedFinancialMetric, number, string, string | null, string, string | null]>
  check: StatementCheckResult
}
const rows: Row[] = JSON.parse(gunzip('flow-facts-149.json.gz'))
const factsOf = (row: Row): TurnoverFact[] => row.facts.map(([metric, value, sourceConcept, periodStart, periodEnd, derivationMethod]) => ({
  metric, value, sourceConcept, periodStart, periodEnd, derivationMethod, consolidationScope: row.scope,
}))
const periodOf = (row: Row, facts = factsOf(row)): FlowPeriod[] => flowPeriods({ documentId: row.docID, publishedAt: '2026-06-30T00:00:00', scope: row.scope, facts, check: row.check })
const row = (docID: string) => rows.find((item) => item.docID === docID)!
const DIAGRAMS = { pl: plDiagram, cf: cfDiagram, bs: bsDiagram, turnover: turnoverDiagram } as const
type Drawn = Extract<FlowDiagram, { ok: true }>
const drawn = (diagram: FlowDiagram): Drawn => {
  assert.ok(diagram.ok, JSON.stringify(diagram))
  return diagram as Drawn
}
const nodeOf = (diagram: Drawn, id: string) => diagram.nodes.find((item) => item.id === id)
const restsOf = (diagram: Drawn) => diagram.rests.map((rest) => ({ ...rest, node: nodeOf(diagram, rest.id)! }))
// The nodes that gather (their height is the gross amount, not their value).
const HUBS = new Set(['operating_cf', 'investing_cf', 'financing_cf', 'cash_available'])

/**
 * What every drawn diagram keeps: in = out at each node, sources = sinks, each item as tall as its value. A deduction
 * (資本剰余金 → 累積損失) goes from an item without parts that gives what it holds beyond its inflow, to an item below
 * zero; the items below zero fall short of their value by 債務超過 only.
 */
function checkDiagram(diagram: Drawn, where: string) {
  const into = new Map<string, number>()
  const out = new Map<string, number>()
  const gives = new Map<string, number>()
  const takes = new Map<string, number>()
  const ids = new Set(diagram.nodes.map((item) => item.id))
  for (const link of diagram.links) {
    assert.ok(link.value > 0 && ids.has(link.from) && ids.has(link.to), `${where} ${JSON.stringify(link)}`)
    assert.ok(!(link.balance && link.deduction), `${where} ${JSON.stringify(link)}`)
    const [from, to] = link.deduction ? [gives, takes] : [out, into]
    from.set(link.from, (from.get(link.from) ?? 0) + link.value)
    to.set(link.to, (to.get(link.to) ?? 0) + link.value)
  }
  let sources = 0
  let sinks = 0
  let short = 0
  for (const item of diagram.nodes) {
    const a = into.get(item.id) ?? 0
    const b = out.get(item.id) ?? 0
    if (a > 0 && b > 0) assert.equal(a, b, `${where} ${item.id}`)
    if (a === 0) sources += b
    if (b === 0) sinks += a
    const g = gives.get(item.id) ?? 0
    const t = takes.get(item.id) ?? 0
    // An item below zero that no item above zero reaches (債務超過 holds all of it) is drawn without a link.
    const unreached = diagram.statement === 'bs' && a === 0 && b === 0 && g === 0 && t === 0 && (item.value?.value ?? 0) < 0
    if (g > 0 || t > 0 || unreached) {
      assert.ok(diagram.statement === 'bs' && b === 0 && !(g > 0 && t > 0), `${where} ${item.id}`)
      assert.ok(g > 0 ? item.value!.value! > 0 && a + g === item.value!.value! : item.value!.value! < 0 && a === 0 && t <= -item.value!.value!, `${where} ${item.id}`)
      short += t > 0 || unreached ? -item.value!.value! - t : 0
      assert.equal(item.flow, Math.abs(item.value!.value!), `${where} ${item.id}`)
    } else {
      assert.equal(item.flow, Math.max(a, b), `${where} ${item.id}`)
    }
    if (item.id === 'cash_available') {
      assert.equal(item.value, null)
      continue
    }
    assert.ok(item.value && item.value.value != null, `${where} ${item.id}`)
    if (!HUBS.has(item.id)) assert.equal(item.flow, Math.abs(item.value.value!), `${where} ${item.id}`)
    assert.equal(item.opposite, item.value.value! < 0, `${where} ${item.id}`)
    const rest = diagram.rests.some((entry) => entry.id === item.id)
    assert.ok(rest ? item.value.kind === 'difference' : item.value.kind === 'filed' || item.value.kind === 'sum_of_parts', `${where} ${item.id}`)
  }
  assert.equal(sources, sinks, where)
  const deficit = diagram.nodes.find((item) => item.id === 'total_equity')?.value?.value ?? 0
  assert.equal(short, deficit < 0 && gives.size > 0 ? -deficit : 0, where)
}

// 1. All 149 filings: what is drawn, what is not and why, and the rests by name.
{
  assert.equal(rows.length, 149)
  const counts: Record<string, number> = {}
  const notDrawn: string[] = []
  const rests: Record<string, number> = {}
  for (const item of rows) {
    const periods = periodOf(item)
    assert.equal(periods.length, 1, item.docID)
    for (const [name, make] of Object.entries(DIAGRAMS)) {
      const diagram = make(periods[0])
      const key = `${name}:${diagram.ok ? 'ok' : diagram.reason}`
      counts[key] = (counts[key] ?? 0) + 1
      if (!diagram.ok) {
        notDrawn.push(`${item.ticker} ${item.docID} ${name} ${diagram.detail}`)
        continue
      }
      checkDiagram(diagram, `${item.docID} ${name}`)
      for (const rest of restsOf(diagram)) {
        if (rest.reason === 'rounding') {
          assert.equal(rest.node.label, '端数（差し引き）')
          continue
        }
        const restKey = `${name} ${rest.node.label}`
        rests[restKey] = (rests[restKey] ?? 0) + 1
      }
    }
  }
  assert.deepEqual(counts, { 'pl:ok': 148, 'pl:missing_total': 1, 'cf:ok': 149, 'bs:ok': 149, 'turnover:ok': 148, 'turnover:missing_total': 1 })
  // 7198 (IFRS) shows no 売上収益 line on its income statement.
  assert.deepEqual(notDrawn, ['7198 S100YFMO pl 本表に無い合計: 売上高', '7198 S100YFMO turnover 本表に無い合計: 売上高'])
  assert.deepEqual(rests, {
    'pl その他（差し引き）': 31, 'pl 営業費用（差し引き）': 2, 'pl 売上原価（差し引き）': 4, 'pl 販管費（差し引き）': 1,
    'cf その他の営業CF（差し引き）': 149, 'cf その他の投資CF（差し引き）': 142, 'cf その他の財務CF（差し引き）': 141, 'cf その他の現金の増減（差し引き）': 11,
    'bs その他の流動資産（差し引き）': 148, 'bs その他の固定資産（差し引き）': 1, 'bs その他の非流動資産（差し引き）': 58,
    'bs その他の流動負債（差し引き）': 148, 'bs その他の固定負債（差し引き）': 66, 'bs その他の非流動負債（差し引き）': 37,
    'bs その他の資本の構成要素（差し引き）': 55,
    'turnover その他の流動資産（差し引き）': 148, 'turnover その他の固定資産（差し引き）': 1, 'turnover その他の非流動資産（差し引き）': 57,
    'turnover その他（差し引き）': 50, 'turnover 営業費用（差し引き）': 3,
  })
}

// 2. Rests with a sign of their own: costs the statement does not show are above zero; so are the other current
// assets, except where a 貸倒引当金 line (below zero) is larger than they are: 4935 (S100XVNJ), -12,322,000 yen, and
// 6458 (S100Y1I3, its 棚卸資産 added up from version 6): -848,000,000 yen (貸倒引当金 -1,469 against その他 619 million).
// The value is shown as it is, and the rest says why (owner decision 2026-12-28).
{
  const negative: string[] = []
  for (const item of rows) {
    const [period] = periodOf(item)
    for (const make of [plDiagram, bsDiagram]) {
      const diagram = make(period)
      if (!diagram.ok) continue
      for (const rest of restsOf(diagram)) {
        if (rest.reason === 'rounding') continue
        if (['営業費用（差し引き）', '売上原価（差し引き）', '販管費（差し引き）'].includes(rest.node.label)) assert.ok(rest.node.value!.value! > 0, item.docID)
        if (rest.node.label === 'その他の流動資産（差し引き）' && rest.node.value!.value! < 0) negative.push(`${item.ticker} ${rest.node.value!.value} ${rest.note}`)
      }
    }
  }
  assert.deepEqual(negative.sort(), [
    '4935 -12322000 資産から引く行（貸倒引当金など）を含むためマイナス: 貸倒引当金', '6458 -848000000 資産から引く行（貸倒引当金など）を含むためマイナス: 貸倒引当金',
  ])
}

// 3. Cases by name.
{
  // 9511 (Japanese GAAP) shows neither 売上原価 nor 販管費: one 営業費用（差し引き）, as large as 売上高 less 営業利益.
  const [okinawa] = periodOf(row('S100YGEA'))
  const pl = drawn(plDiagram(okinawa))
  const expenses = restsOf(pl).find((rest) => rest.node.label === '営業費用（差し引き）')!
  assert.deepEqual([expenses.reason, expenses.standsFor, expenses.node.value!.value], ['not_filed', ['cost_of_sales', 'sga'], 210_887_000_000])
  assert.equal(expenses.node.value!.value, okinawa.items.sales.value! - okinawa.items.operating_income.value!)
  assert.equal(nodeOf(pl, 'gross_profit'), undefined)

  // 9869 has operating revenue lines beyond 売上高: a rest on the side of the sales, every line filed.
  const kato = drawn(plDiagram(periodOf(row('S100ZNK3'))[0]))
  const other = restsOf(kato).find((rest) => rest.reason === 'other_lines')!
  assert.deepEqual([other.node.label, other.node.value!.value, other.node.opposite, other.standsFor], ['その他（差し引き）', -5_624_000_000, true, []])

  // 4005 (IFRS): 持分法 sits above 営業利益 (a loss in 2026-03, fed by 売上総利益 like a cost).
  const sumitomo = drawn(plDiagram(periodOf(row('S100YAUO'))[0]))
  assert.deepEqual(sumitomo.links.filter((link) => link.to === 'equity_method' || link.from === 'equity_method'),
    [{ from: 'gross_profit', to: 'equity_method', value: 43_271_000_000 }])
  assert.equal(nodeOf(sumitomo, 'equity_method')!.opposite, true)
  // 6501 (IFRS) shows no 営業利益: the two equations around it are one, and nothing is made up for it. Where 持分法
  // sits is then not known: it is not placed, and the rest holds it and says so (owner decision 2026-12-28).
  const hitachi = drawn(plDiagram(periodOf(row('S100YGBO'))[0]))
  assert.equal(nodeOf(hitachi, 'operating_income'), undefined)
  assert.ok(!nodeOf(hitachi, 'equity_method') && nodeOf(hitachi, 'profit_before_tax'))
  const held = restsOf(hitachi).find((rest) => rest.standsFor.includes('equity_method'))!
  assert.deepEqual([held.node.label, held.reason, held.unread], ['その他（差し引き）', 'other_lines', []])
  assert.equal(held.note, '持分法による損益を含む（営業利益が本表に無く、置き場所を確かめられないため、推測で分けていない）')

  // 6740 has more liabilities than assets: 債務超過 is fed from 総資産's side like a liability's opposite.
  const jdi = drawn(bsDiagram(periodOf(row('S100YH91'))[0]))
  const equity = nodeOf(jdi, 'total_equity')!
  assert.deepEqual([equity.label, equity.opposite], ['債務超過', true])
  assert.ok(jdi.links.filter((link) => link.balance).length >= 1)

  // 7741 (IFRS): 営業債権及びその他の債権 holds more than trade items, so it is marked; its equity-method line is
  // the company's own element, and what was read for it comes from the segment note: a line the statement shows and
  // that is not read (本表に行はあるが、読めていない).
  const [hoya] = periodOf(row('S100YD7J'))
  assert.deepEqual([hoya.items.receivables.kind, hoya.items.receivables.includesOther], ['filed', true])
  assert.deepEqual([hoya.items.equity_method.kind, hoya.items.equity_method.lines], ['unread_line', ['持分法による投資利益']])
  assert.equal(hoya.items.equity_method.value, null)
  // Its 現金及び現金同等物 on the statement of financial position and in the cash flow statement are two items.
  assert.equal(hoya.items.cash.concepts[0], 'jpigp_cor:CashAndCashEquivalentsIFRS')
  assert.notEqual(hoya.items.cash_end.concepts[0], undefined)
  // 7201 (Japanese GAAP): 借入金など（流動）is added up by the parser from lines it does not name one by one.
  const nissan = periodOf(row('S100YH2B'))[0].items.short_debt
  assert.deepEqual([nissan.kind, nissan.concepts, typeof nissan.method], ['sum_of_parts', [], 'string'])
  // 設備投資 is the outflows as filed (below zero), from 有形 and 無形 where the statement has both.
  const shinEtsu = periodOf(row('S100YE9I'))[0].items.capex
  assert.ok(shinEtsu.value! < 0)
}

// 4. The eight companies: the full filings give what the fixture gives, and every value read is the filing's own.
{
  const DOCUMENTS: Array<[string, string, string]> = [
    ['S100YH2B', '7201', '120'], ['S100YAHE', '6861', '120'], ['S100YE9I', '4063', '120'], ['S100YAUO', '4005', '120'], ['S100YD7J', '7741', '130'],
    ['S100YGBO', '6501', '120'], ['S100YH91', '6740', '120'], ['S100O7VN', '7012', '120'], ['S100R4RQ', '7012', '120'],
  ]
  let compared = 0
  for (const [documentId, ticker, documentType] of DOCUMENTS) {
    const reader = new XbrlFactReader(gunzip(`${documentId}.xbrl.gz`))
    const facts = parseEdinetDetailedFinancialFacts(reader, { ticker, documentId, publishedAt: '2026-06-30T00:00:00', periodEnd: '', documentType })
    const fixture = row(documentId)
    const [current, prior] = periodOf(fixture, facts)
    assert.ok(prior, documentId)
    assert.deepEqual(current, periodOf(fixture)[0], documentId)
    const consolidation = fixture.scope === 'consolidated' ? 'consolidated' : 'non_consolidated'
    const filed = (element: string, end: string) => reader.facts.find((fact) => (
      fact.localName === element && fact.numericValue != null && fact.context?.consolidation === consolidation
      && fact.context.dimensions.every((item) => /ConsolidatedOrNonConsolidatedAxis$/.test(item.dimension))
      && (fact.context.period.kind === 'instant' ? fact.context.period.instant : fact.context.period.kind === 'duration' ? fact.context.period.endDate : null) === end
    ))?.numericValue ?? null
    for (const make of Object.values(DIAGRAMS)) {
      const diagram = make(current)
      if (!diagram.ok) continue
      for (const item of [...diagram.nodes, ...diagram.aside] as FlowNode[]) {
        const value = item.value
        if (!value || value.kind === 'difference' || value.concepts.length === 0) continue
        const end = item.id === 'cash_begin' ? prior.periodEnd : current.periodEnd
        const parts = value.concepts.map((concept) => filed(concept.split(':')[1], end))
        assert.ok(parts.every((part) => part != null), `${documentId} ${item.id}`)
        // Outflows the parser keeps as amounts (設備投資) are shown below zero.
        const total = parts.reduce<number>((sum, part) => sum + part!, 0)
        assert.equal(Math.abs(value.value!), Math.abs(total), `${documentId} ${item.id}`)
        compared += 1
      }
    }
  }
  // 545: 6501's and 7012's 持分法 (2026-12-28) are no longer drawn as items (no 営業利益 to place them by); 7012's
  // receivables of 2023-03 are, as 営業債権及びその他の債権 plus 契約資産 (the balance sheet's two lines, 2026-12-28).
  assert.equal(compared, 545)
}

// 5. 3表のつながりの照合: differences are shown; the cash row's is the cash flow statement's own rest.
{
  for (const documentId of ['S100YH2B', 'S100YAHE', 'S100YAUO', 'S100YD7J', 'S100R4RQ']) {
    const fixture = row(documentId)
    const ticker = fixture.ticker
    const reader = new XbrlFactReader(gunzip(`${documentId}.xbrl.gz`))
    const facts = parseEdinetDetailedFinancialFacts(reader, { ticker, documentId, publishedAt: '2026-06-30T00:00:00', periodEnd: '', documentType: documentId === 'S100YD7J' ? '130' : '120' })
    const [current, prior] = periodOf(fixture, facts)
    const checks = crossChecks(current, prior)
    assert.deepEqual(checks.map((check) => check.key), ['retained', 'cash', 'fixed_assets', 'debt', 'working_capital'])
    const cash = checks.find((check) => check.key === 'cash')!
    const cf = drawn(cfDiagram(current))
    const rest = restsOf(cf).filter((item) => item.id === 'cf_rest_3').reduce((sum, item) => sum + item.node.value!.value!, 0)
    assert.equal(cash.difference, rest, documentId)
  }
  // In all 149 (8 of them with a 連結範囲の変更 line), the cash row's difference is what the diagram shows as the rest.
  let withOther = 0
  for (const item of rows) {
    const [period] = periodOf(item)
    if (period.items.other_cash_changes.value != null) withOther += 1
    const cash = crossChecks(period, null).find((check) => check.key === 'cash')!
    const rest = restsOf(drawn(cfDiagram(period))).filter((entry) => entry.id === 'cf_rest_3').reduce((sum, entry) => sum + entry.node.value!.value!, 0)
    assert.equal(cash.difference, rest, item.docID)
  }
  assert.equal(withOther, 8)
  // 4005: cash held for sale and the like, beyond the three sections, 為替 and 連結範囲の変更.
  const [sumitomo, before] = periodOf(row('S100YAUO'), parseEdinetDetailedFinancialFacts(new XbrlFactReader(gunzip('S100YAUO.xbrl.gz')), {
    ticker: '4005', documentId: 'S100YAUO', publishedAt: '2026-06-30T00:00:00', periodEnd: '', documentType: '120',
  }))
  assert.equal(crossChecks(sumitomo, before).find((check) => check.key === 'cash')!.difference, 22_224_000_000)
  // A filing with no year before in it gives no movement, not a movement from 0.
  assert.ok(crossChecks(sumitomo, null).every((check) => check.balanceSheet === null || check.key === 'cash'))
}

// 6. Not drawn, from real records changed on purpose (each named below).
{
  const keyence = row('S100YAHE') // 6861, Japanese GAAP
  const without = (drop: DetailedFinancialMetric[], change: Partial<Record<DetailedFinancialMetric, number>> = {}) => periodOf(keyence, factsOf(keyence)
    .filter((fact) => !drop.includes(fact.metric))
    .map((fact) => (change[fact.metric] != null && fact.periodStart != null ? { ...fact, value: change[fact.metric]! } : fact)))[0]
  const [period] = periodOf(keyence)
  // No 売上高: no P/L, no turnover; the rest are drawn.
  const noSales = without(['filed_revenue'])
  assert.deepEqual([plDiagram(noSales).ok, turnoverDiagram(noSales).ok, cfDiagram(noSales).ok, bsDiagram(noSales).ok], [false, false, true, true])
  // Neither 売上原価, 売上総利益 nor 販管費: one 営業費用（差し引き）.
  const costs = restsOf(drawn(plDiagram(without(['cost_of_sales', 'gross_profit', 'selling_general_admin_expenses']))))
    .find((rest) => rest.node.label === '営業費用（差し引き）')!
  assert.equal(costs.node.value!.value, period.items.sales.value! - period.items.operating_income.value!)
  // 販管費 not shown and 営業利益 larger than 売上総利益: the costs left would be below zero.
  const impossible = plDiagram(without(['selling_general_admin_expenses'], { filed_operating_income: period.items.gross_profit.value! + 1_000_000_000 }))
  assert.deepEqual([impossible.ok, !impossible.ok && impossible.reason], [false, 'impossible_rest'])
  // A balance sheet 10 million yen off.
  const offFacts = factsOf(keyence).map((fact) => (fact.metric === 'total_liabilities' && fact.periodEnd === period.periodEnd ? { ...fact, value: fact.value + 10_000_000 } : fact))
  const off = bsDiagram(periodOf(keyence, offFacts)[0])
  assert.deepEqual([off.ok, !off.ok && off.reason], [false, 'not_balanced'])
  // No check of the current version: no period at all.
  assert.deepEqual(flowPeriods({ documentId: 'S100YAHE', publishedAt: '', scope: 'consolidated', facts: factsOf(keyence), check: null }), [])
  assert.deepEqual(flowPeriods({
    documentId: 'S100YAHE', publishedAt: '', scope: 'consolidated', facts: factsOf(keyence),
    check: { ...keyence.check, version: 'money-flow-statement-check-v0' as StatementCheckResult['version'] },
  }), [])
  // An IFRS filing whose 現金及び現金同等物 the parser could read only from 現金及び預金 (HOYA's line renamed so):
  // not the balance sheet's line, so not taken; the statement's own line is then one not read.
  const hoya = row('S100YD7J')
  const renamed = factsOf(hoya).map((fact) => (fact.metric === 'cash_and_cash_equivalents' ? { ...fact, sourceConcept: 'jppfs_cor:CashAndDeposits' } : fact))
  assert.deepEqual([periodOf(hoya)[0].items.cash.kind, periodOf(hoya, renamed)[0].items.cash.kind], ['filed', 'unread_line'])
  assert.deepEqual(periodOf(hoya, renamed)[0].items.cash.lines, ['CashAndCashEquivalentsIFRS'])
  // One line rounded: キーエンス's P/L has one 端数.
  assert.equal(drawn(plDiagram(period)).rests.filter((rest) => rest.reason === 'rounding').length, 1)
}

// 7. Comparisons: two periods of one company (a change of standard), two companies.
{
  const kawasaki = periodOf(row('S100R4RQ'))[0] // 7012, IFRS, 2023-03
  const before = periodOf(row('S100O7VN'))[0] // 7012, Japanese GAAP, 2022-03
  const pl = compareFlows(kawasaki, before, 'pl')
  assert.equal(pl.standardsDiffer, true)
  assert.equal(pl.reason, null)
  const known = pl.rows.filter((item) => item.difference != null)
  assert.ok(known.every((item, index) => index === 0 || Math.abs(known[index - 1].difference!) >= Math.abs(item.difference!)))
  assert.ok(pl.rows.slice(known.length).every((item) => item.difference == null))
  // 営業外収益 is a Japanese GAAP line, 金融収益 an IFRS one: each is 「—」 on the other side.
  const nonOperating = pl.rows.find((item) => item.key === 'non_operating_income')!
  assert.deepEqual([nonOperating.a, nonOperating.b != null], [null, true])
  // Its IFRS income statement shows no 営業利益 (事業利益 instead): no margin, not one made up.
  const margin = pl.indicators.find((item) => item.key === 'operating_margin')!
  assert.equal(kawasaki.items.operating_income.kind, 'not_filed')
  assert.deepEqual([margin.a, margin.b], [null, (before.items.operating_income.value! / before.items.sales.value!) * 100])

  const hoya = periodOf(row('S100YD7J'))[0]
  const sumitomo = periodOf(row('S100YAUO'))[0]
  const bs = compareFlows(hoya, sumitomo, 'bs')
  assert.equal(bs.standardsDiffer, false)
  assert.equal(bs.rows.find((item) => item.key === 'receivables')!.includesOther.a, true)
  assert.equal(bs.indicators.find((item) => item.key === 'net_assets_ratio')!.a, (hoya.items.total_equity.value! / hoya.items.total_assets.value!) * 100)
  // No 売上高 on one side: no shares, and the reason says why.
  const noSales = periodOf(row('S100YFMO'))[0]
  assert.match(compareFlows(hoya, noSales, 'pl').reason ?? '', /売上高が本表に無い/)

  const turnover = turnoverDiagram(hoya)
  assert.equal(turnover.ratios.totalAssets, hoya.items.sales.value! / hoya.items.total_assets.value!)
  assert.equal(turnover.ratios.receivables, hoya.items.sales.value! / hoya.items.receivables.value!)
  // HOYA shows its expenses by nature (no 売上原価 line): no inventory turnover, and no inventory days.
  assert.deepEqual([hoya.items.cost_of_sales.kind, turnover.ratios.inventories, hoya.days.inventories], ['not_filed', null, null])
}

// 8. The owner's decisions of 2026-12-28, on the 149.
{
  // 「本表に記載なし」 or 「本表に行はあるが、読めていない」: of the items the 149 lack, those whose statement shows a line
  // like them. Inventories: the 28 filings with a line not read before the parser's version 6 are now 3.
  const unread: Record<string, string[]> = {}
  let notFiled = 0
  for (const item of rows) {
    const [period] = periodOf(item)
    for (const [key, value] of Object.entries(period.items)) {
      if (value.kind === 'unread_line') {
        assert.ok(value.value === null && value.lines!.length > 0, `${item.docID} ${key}`)
        ;(unread[key] ??= []).push(item.ticker)
      }
      if (value.kind === 'not_filed') notFiled += 1
    }
  }
  assert.equal(Object.values(unread).flat().length, 116)
  assert.deepEqual(unread.inventories.sort(), ['1972', '4494', '7819'])
  // Receivables and payables whose parts the balance sheet's lines place (2026-12-28) are drawn: 17 filings of 9
  // companies are left (company-specific lines, the note's 売掛金 of 4771 and 276A, two standards in 4494).
  assert.deepEqual([...new Set(unread.receivables)].sort(), ['1972', '1981', '276A', '3003', '4494', '4771', '6501', '7351', '9110'])
  assert.equal(unread.receivables.length, 17)
  // 4494's payables: the balance sheet's line read is its Japanese GAAP one; its IFRS statements are the ones read
  // (Codex 2026-12-29), so its IFRS line is shown as not made into the item.
  assert.deepEqual(unread.payables, ['4494'])
  const shiga = periodOf(row('S100YKNS'))[0].items.receivables
  assert.deepEqual([shiga.kind, shiga.value, shiga.concepts.map((concept) => concept.split(':')[1])],
    ['sum_of_parts', 32_997_000_000, ['AccountsReceivableTrade', 'NotesReceivableTrade', 'ContractAssets']])
  const mhi = periodOf(row('S100YHZG'))[0].items.receivables
  assert.deepEqual([mhi.kind, mhi.value, mhi.includesOther], ['sum_of_parts', 2_127_753_000_000, true])
  assert.deepEqual([...new Set(unread.equity_method)], ['7741'])
  // A line like 持分法 within a Japanese GAAP 営業外収益 is not that item (the diagrams of that standard have none).
  assert.ok(rows.every((item) => {
    const [period] = periodOf(item)
    return period.standard === 'ifrs' || period.items.equity_method.kind === 'not_filed'
  }))
  // Every other item lacking is not on its statement (2,220, the other standard's items included: of the items each
  // standard's diagrams use, 798). 4494's six Japanese GAAP items (経常利益 and the like) are among them since its IFRS
  // statements alone are read (Codex 2026-12-29).
  assert.equal(notFiled, 2220)
  // A rest names the items it stands for that the statement shows as a line not read: 9511's 営業費用（差し引き）.
  const okinawa = restsOf(drawn(plDiagram(periodOf(row('S100YGEA'))[0]))).find((rest) => rest.node.label === '営業費用（差し引き）')!
  assert.deepEqual(okinawa.unread, ['cost_of_sales', 'sga'])

  // 持分法 (IFRS): placed where the amounts and the statement's order agree; not placed without 営業利益 (6501,
  // 7012, 7011, 4151; 7741 besides has its line unread) nor where they disagree (1605: the statement shows it above,
  // the amounts gave below, as 営業利益 adds up on neither side with its 探鉱費 not read).
  const placed: Record<string, string[]> = {}
  for (const item of rows) {
    const [period] = periodOf(item)
    if (period.standard !== 'ifrs' || period.items.equity_method.value == null && period.items.equity_method.kind !== 'unread_line') continue
    const pl = plDiagram(period)
    if (!pl.ok) continue
    const where = !nodeOf(pl, 'equity_method') ? 'not placed' : period.equityMethodOnStatement ?? 'no order'
    ;(placed[where] ??= []).push(item.ticker)
  }
  assert.deepEqual([placed.above.length, placed.below.length, [...new Set(placed['not placed'])].sort()], [12, 12, ['1605', '4151', '6501', '7011', '7012', '7741']])
  // Below 営業利益 (6448, S100YECO): it runs into 税引前利益 beside 営業利益, as 4005's above runs from 売上総利益.
  assert.deepEqual(drawn(plDiagram(periodOf(row('S100YECO'))[0])).links.filter((link) => link.from === 'equity_method' || link.to === 'equity_method'),
    [{ from: 'equity_method', to: 'profit_before_tax', value: 610_000_000 }])
  const inpex = periodOf(rows.find((item) => item.ticker === '1605')!)[0]
  assert.equal(inpex.equityMethodOnStatement, 'above')
  // Its 持分法 is in the rest of the side the statement shows it on (above 営業利益), with 探鉱費 and the like.
  assert.deepEqual(restsOf(drawn(plDiagram(inpex))).filter((rest) => rest.standsFor.includes('equity_method')).map((rest) => [rest.id, rest.node.value!.value, rest.note]),
    [['pl_rest_1', -55_365_000_000, '持分法による損益を含む（本表の並びと金額とで置き場所が食い違うため、推測で分けていない）']])

  // 営業収入 (Japanese GAAP, parser version 6) comes in after 売上総利益: 8217's and 9846's 営業利益 add up with it
  // (no rest left), 2747's to 1,000 yen. 9869's operating revenue lines are not 営業収入: its rest stays.
  for (const [docID, rounding] of [['S100Y362', 0], ['S100Y4A4', 0], ['S100Y6GL', 1]] as const) {
    const pl = drawn(plDiagram(periodOf(row(docID))[0]))
    assert.ok(nodeOf(pl, 'operating_revenue')!.value!.value! > 0, docID)
    assert.ok(pl.links.some((link) => link.from === 'operating_revenue'), docID)
    const near = restsOf(pl).filter((rest) => rest.id === 'pl_rest_1')
    assert.deepEqual(near.map((rest) => rest.reason), rounding ? ['rounding'] : [], docID)
  }
  assert.equal(periodOf(row('S100ZNK3'))[0].items.operating_revenue.value, null)
}

// 9. Losses and net assets below zero take the mock's shapes (owner decision 2026-12-28).
{
  const sumOf = (diagram: Drawn, ids: string[]) => ids.reduce((total, id) => total + Math.abs(nodeOf(diagram, id)!.value!.value!), 0)
  // 6740 (2025-03): 営業損失・経常損失・税引前損失 are not bands, and who the loss belongs to is not drawn: they are
  // given as numbers. 売上総利益・営業外収益・特別利益 and the net loss feed the costs directly, as in the mock; what
  // goes in equals what goes out (one 端数 on each side, 1 million yen).
  const jdi = periodOf(row('S100YH91'))[0]
  const pl = drawn(plDiagram(jdi))
  assert.deepEqual(pl.aside.map((item) => [item.label, item.value!.value]), [
    ['営業損失', -18_692_000_000], ['経常損失', -30_462_000_000], ['税引前損失', -18_528_000_000], ['親会社株主に帰属する当期純損失', -19_810_000_000],
  ])
  for (const key of ['operating_income', 'ordinary_income', 'profit_before_tax', 'owners_profit']) assert.equal(nodeOf(pl, key), undefined, key)
  assert.deepEqual([nodeOf(pl, 'profit')!.label, pl.links.some((link) => link.to === 'profit')], ['当期純損失', false])
  const gains = ['gross_profit', 'non_operating_income', 'extraordinary_income', 'profit']
  const costs = ['sga', 'non_operating_expenses', 'extraordinary_loss', 'income_tax']
  assert.deepEqual([sumOf(pl, gains), sumOf(pl, costs)], [47_476_000_000, 47_476_000_000])
  assert.ok(pl.links.every((link) => !gains.includes(link.from) || costs.includes(link.to) || link.to.startsWith('pl_rest_')))
  assert.deepEqual(pl.links.filter((link) => link.from === 'profit').map((link) => link.to), ['non_operating_expenses', 'extraordinary_loss', 'pl_rest_3', 'income_tax'])
  // 7201 (2025-03) is in profit down to 経常利益: those stay bands, and the net loss sits beside 経常利益 and
  // 特別利益, feeding 特別損失 and 法人税等.
  const nissan = drawn(plDiagram(periodOf(row('S100W2UQ'))[0]))
  assert.ok(nodeOf(nissan, 'operating_income') && nodeOf(nissan, 'ordinary_income') && !nodeOf(nissan, 'profit_before_tax'))
  assert.deepEqual(nissan.links.filter((link) => link.to === 'extraordinary_loss').map((link) => link.from), ['ordinary_income', 'extraordinary_income', 'profit'])
  assert.deepEqual(nissan.aside.map((item) => item.label), ['税引前損失', '親会社株主に帰属する当期純損失', '非支配株主に帰属する当期純利益'])
  // 4911 (IFRS): each step keeps its own rest; the one beside 営業損失 is not taken for 非継続事業.
  const shiseido = drawn(plDiagram(periodOf(row('S100XSCU'))[0]))
  assert.deepEqual(restsOf(shiseido).map((rest) => [rest.node.label, rest.reason, rest.standsFor]), [['その他（差し引き）', 'other_lines', []], ['その他（差し引き）', 'other_lines', []]])
  assert.deepEqual(shiseido.aside.map((item) => item.label), ['営業損失', '税引前損失', '親会社の所有者に帰属する当期損失', '非支配持分に帰属する当期利益'])

  // 6740 has 債務超過: it sits under 総資産 and feeds nothing else. 株主資本 is below zero and given as a number;
  // 資本金・資本剰余金 and the other items above zero give to 累積損失, which is longer than what it is given by
  // 債務超過 (as in the mock).
  const bs = drawn(bsDiagram(jdi))
  assert.deepEqual(bs.links.filter((link) => link.from === 'total_equity' || link.to === 'total_equity').map((link) => [link.to, !!link.balance]), [['total_liabilities', true]])
  assert.deepEqual(bs.aside.map((item) => [item.label, item.value!.value]), [['株主資本（マイナス）', -23_169_000_000]])
  const deficit = bs.links.filter((link) => link.to === 'retained_earnings')
  assert.ok(deficit.every((link) => link.deduction))
  assert.deepEqual(deficit.map((link) => link.from), ['capital_stock', 'capital_surplus', 'aoci', 'subscription_rights', 'bs_rest_7'])
  assert.equal(nodeOf(bs, 'retained_earnings')!.flow - deficit.reduce((total, link) => total + link.value, 0), 7_412_000_000)
  // 8217: 利益剰余金 gives 自己株式 what 株主資本 does not hold; 株主資本 stays.
  const okuwa = drawn(bsDiagram(periodOf(row('S100Y362'))[0]))
  assert.deepEqual(okuwa.links.filter((link) => link.deduction), [{ from: 'retained_earnings', to: 'treasury_stock', value: 1_178_000_000, deduction: true }])
  assert.ok(nodeOf(okuwa, 'shareholders_equity') && okuwa.aside.length === 0)
  // 1420: その他の包括利益累計額 below zero takes more than the items beside 株主資本 hold, so 株主資本 is given as
  // a number and its parts give instead.
  const sanyo = drawn(bsDiagram(periodOf(row('S100YGLY'))[0]))
  assert.deepEqual(sanyo.aside.map((item) => item.id), ['shareholders_equity'])
  assert.deepEqual(sanyo.links.filter((link) => link.deduction).map((link) => [link.from, link.to]), [['retained_earnings', 'treasury_stock'], ['retained_earnings', 'aoci'], ['subscription_rights', 'aoci']])
}

// 10. The Codex review of 2026-12-29 (PR-B), each case from a real record changed on purpose.
{
  const okuwaRow = row('S100Y362')
  // 8217 as if its top line were 営業収益 (売上高 and 営業収入 together, no 売上高 line) and 営業総利益 the gross line:
  // 営業収入 is then not added again after it. Before the fix the step to 営業利益 had a rest of 営業収入 (13,106m).
  const sales = okuwaRow.facts.find(([metric]) => metric === 'filed_revenue')!
  const extra = okuwaRow.facts.find(([metric]) => metric === 'operating_revenue_other_than_sales')![1]
  const asTotal = factsOf(okuwaRow).map((fact) => (fact.metric === 'filed_revenue' ? { ...fact, sourceConcept: 'jppfs_cor:OperatingRevenue1', value: sales[1] + extra }
    : fact.metric === 'gross_profit' ? { ...fact, value: fact.value + extra } : fact))
  const total = periodOf(okuwaRow, asTotal)[0]
  assert.equal(total.items.operating_revenue.value, extra)
  const pl = drawn(plDiagram(total))
  checkDiagram(pl, 'S100Y362 as 営業収益')
  assert.ok(!nodeOf(pl, 'operating_revenue'))
  assert.deepEqual(restsOf(pl).filter((rest) => rest.id === 'pl_rest_1'), [])
  const turnover = drawn(turnoverDiagram(total))
  assert.ok(!nodeOf(turnover, 'operating_revenue'))
  assert.equal(turnover.rests.length, drawn(turnoverDiagram(periodOf(okuwaRow)[0])).rests.length)

  // 6740 with 自己株式 of 5,000m (and 債務超過 larger by as much): 資本金 and the others run out on 累積損失, so
  // 自己株式 is given nothing. Before the fix it was left out of the diagram.
  const jdiRow = row('S100YH91')
  const more = 5_000_000_000
  const withTreasury = factsOf(jdiRow).map((fact) => (fact.periodEnd !== '2026-03-31' ? fact
    : fact.metric === 'treasury_stock' ? { ...fact, value: -more }
      : ['shareholders_equity', 'total_equity'].includes(fact.metric) ? { ...fact, value: fact.value - more }
        : fact.metric === 'total_liabilities' ? { ...fact, value: fact.value + more } : fact))
  const bs = drawn(bsDiagram(periodOf(jdiRow, withTreasury)[0]))
  checkDiagram(bs, 'S100YH91 with 自己株式')
  assert.deepEqual([nodeOf(bs, 'treasury_stock')?.flow, bs.links.filter((link) => link.from === 'treasury_stock' || link.to === 'treasury_stock')], [more, []])

  // 4494 files its standalone statements in both standards: only the IFRS ones are read, in whatever order the
  // facts come. Before the fix the first fact of each item was taken, so the order decided the standard.
  const twoRow = rows.find((item) => item.ticker === '4494')!
  // The same period in either order, and no trade or inventory total (they would be made from both standards' lines).
  assert.deepEqual(periodOf(twoRow, factsOf(twoRow).reverse()), periodOf(twoRow))
  for (const facts of [factsOf(twoRow), factsOf(twoRow).reverse()]) {
    const [period] = periodOf(twoRow, facts)
    assert.deepEqual([period.items.receivables.value, period.items.payables.value, period.items.inventories.value, period.days.receivables, period.days.payables], [null, null, null, null, null])
  }
  // A Japanese GAAP total assets of another period end (a note of the year before, say) is not two standards: 4005's
  // IFRS period keeps its items with one added.
  const ifrsRow = row('S100YAUO')
  const noted = factsOf(ifrsRow).find((fact) => fact.metric === 'total_assets')!
  const otherEnd = { ...noted, sourceConcept: 'jppfs_cor:Assets', periodEnd: '2019-03-31' }
  assert.deepEqual(periodOf(ifrsRow, [...factsOf(ifrsRow), otherEnd]), periodOf(ifrsRow))
  for (const facts of [factsOf(twoRow), factsOf(twoRow).reverse()]) {
    const period = periodOf(twoRow, facts)[0]
    assert.equal(period.standard, 'ifrs')
    for (const [key, value] of Object.entries(period.items)) {
      for (const concept of value.concepts) assert.ok(concept.endsWith('IFRS'), `4494 ${key} ${concept}`)
    }
    assert.equal(period.items.total_assets.value, 7_791_276_000)
    assert.equal(period.items.profit.value, 377_611_000)
  }

  // 設備投資 is not the parser's sum of parts that are on no statement (its element is checked, as the parts').
  const capexRow = rows.find((item) => item.facts.some(([metric, , concept]) => metric === 'capex' && !concept.includes(':'))
    && item.facts.some(([metric]) => metric === 'capex_property_plant_equipment'))!
  const offCapex = { ...capexRow.check, scopes: { ...capexRow.check.scopes, [capexRow.scope]: { ...capexRow.check.scopes[capexRow.scope]!,
    notOnStatement: [...capexRow.check.scopes[capexRow.scope]!.notOnStatement,
      ...capexRow.facts.filter(([metric]) => metric.startsWith('capex_')).map(([metric, , concept]) => ({ metric, element: concept.split(':').at(-1)! }))] } } }
  const offPeriod = flowPeriods({ documentId: capexRow.docID, publishedAt: '2026-06-30T00:00:00', scope: capexRow.scope, facts: factsOf(capexRow), check: offCapex })[0]
  assert.notEqual(periodOf(capexRow)[0].items.capex.value, null)
  // Before the fix it was that sum, with no element (kind sum_of_parts, concepts []).
  assert.ok(offPeriod.items.capex.value == null || offPeriod.items.capex.concepts.length > 0, JSON.stringify(offPeriod.items.capex))

  // A value the parser added up whose parts the check did not find on the statements (named by its metric, Codex
  // PRB-r5 2) is left out: 日産 (S100YH2B)'s 借入金など（流動）, 短期借入金 + 1年内返済予定の長期借入金.
  const nissanRow = row('S100YH2B')
  assert.ok(nissanRow.facts.some(([metric, , concept]) => metric === 'short_term_debt' && concept === 'short_term_debt'))
  assert.equal(periodOf(nissanRow)[0].items.short_debt.kind, 'sum_of_parts')
  const nissanScope = nissanRow.check.scopes[nissanRow.scope]!
  const unconfirmed = { ...nissanRow.check, scopes: { ...nissanRow.check.scopes, [nissanRow.scope]: { ...nissanScope,
    notOnStatement: [...nissanScope.notOnStatement, { metric: 'short_term_debt' as const, element: 'short_term_debt' }] } } }
  const leftOut = flowPeriods({ documentId: nissanRow.docID, publishedAt: '2026-06-30T00:00:00', scope: nissanRow.scope, facts: factsOf(nissanRow), check: unconfirmed })[0]
  assert.equal(leftOut.items.short_debt.value, null)

  // Sales of nine months beside those of the year at one end (made up on 4005's, Codex PRB-r5 4): which row is the
  // year's is not told, so no duration of that end is taken, in either order. Before the fix the first row was.
  const sumitomo = row('S100YAUO')
  const year = factsOf(sumitomo).find((fact) => fact.metric === 'filed_revenue')!
  const nine = { ...year, periodStart: `${year.periodEnd.slice(0, 4)}-01-01`, value: Math.round(year.value * 0.7) }
  const [first, last] = [periodOf(sumitomo, [nine, ...factsOf(sumitomo)]), periodOf(sumitomo, [...factsOf(sumitomo), nine])]
  assert.deepEqual(first, last)
  assert.deepEqual([first[0].items.sales.value, first[0].items.operating_income.value, first[0].items.total_assets.value != null],
    [null, null, true])
  assert.equal(periodOf(sumitomo)[0].items.sales.value, year.value)
}

console.log('money-flow diagrams: ok')
