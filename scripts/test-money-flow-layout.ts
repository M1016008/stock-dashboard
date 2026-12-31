// お金の流れ PR-C: where the diagrams' boxes, bands and labels go (lib/money-flow-layout.ts) and how the amounts are
// written (lib/money-flow-view.ts). No database, no browser.
//
// The diagrams are those of the 149 kept filings (fixtures/edinet-money-flow/flow-facts-149.json.gz, described in
// scripts/test-money-flow-diagrams.ts), made by the API's own functions, and laid out as the screen does: 860px and 1300px wide (1440 less the page's
// sides) with the desktop sizes, 304px (a 390 phone: what the page gives the diagram) with the phone's.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

import type { DetailedFinancialMetric } from '@/lib/detailed-financial-foundation'
import type { ConsolidationScope } from '@/lib/financial-foundation'
import { bsDiagram, cfDiagram, flowPeriods, plDiagram, turnoverDiagram, type FlowDiagram, type FlowPeriod } from '@/lib/money-flow-diagrams'
import { layoutNamed, layoutSankey, type Box, type DrawnDiagram, type NameSpot, type SankeyLayout } from '@/lib/money-flow-layout'
import type { StatementCheckResult } from '@/lib/money-flow-statement-check'
import {
  bandLook, diagramBase, diagramProblem, formatShare, formatYen, labelLines, moneyFlowScreen, MONEY_FLOW_LOOK, nameWidth, nodeLooks,
  periodLabel, periodMarks, restNotes, screenOrder,
} from '@/lib/money-flow-view'

type Row = {
  docID: string
  ticker: string
  scope: ConsolidationScope
  facts: Array<[DetailedFinancialMetric, number, string, string | null, string, string | null]>
  check: StatementCheckResult
}
const rows: Row[] = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(process.cwd(), 'fixtures/edinet-money-flow/flow-facts-149.json.gz'))).toString('utf8'))
const periodOf = (row: Row): FlowPeriod => flowPeriods({
  documentId: row.docID, publishedAt: '2026-06-30T00:00:00', scope: row.scope, check: row.check,
  facts: row.facts.map(([metric, value, sourceConcept, periodStart, periodEnd, derivationMethod]) => ({
    metric, value, sourceConcept, periodStart, periodEnd, derivationMethod, consolidationScope: row.scope,
  })),
})[0]
const DIAGRAMS = { pl: plDiagram, cf: cfDiagram, bs: bsDiagram, turnover: turnoverDiagram } as const
type Statement = keyof typeof DIAGRAMS
const baseOf = (period: FlowPeriod, statement: Statement) => diagramBase(period, statement)

/** As the screen lays a diagram out (使えた現金 first, lib/money-flow-view.ts screenOrder). */
function screen(diagram: DrawnDiagram, base: number | null, width = 860) {
  const size = width < 640 ? MONEY_FLOW_LOOK.phone : MONEY_FLOW_LOOK.desktop
  const quiet = new Set(diagram.rests.filter((rest) => rest.reason === 'rounding').map((rest) => rest.id))
  const named = layoutNamed(screenOrder(diagram), {
    width, height: size.flowHeight, nodeWidth: size.bar, gap: size.gap, quiet, sizes: size, sideMax: size.sideMarginMax,
    widthOf: (node, two) => nameWidth(node, two, size, base),
  })
  assert.ok(named)
  return { ...named, quiet }
}
const at = (layout: SankeyLayout, id: string) => layout.nodes.find((placed) => placed.node.id === id)!

/** What every layout keeps. */
function checkLayout(diagram: DrawnDiagram, layout: SankeyLayout, where: string) {
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-6
  // Every box, in the API's order; inside the picture.
  assert.deepEqual(layout.nodes.map((placed) => placed.node.id), diagram.nodes.map((node) => node.id), where)
  for (const placed of layout.nodes) assert.ok(placed.x >= 0 && placed.x + layout.nodeWidth <= layout.width && placed.y >= 0 && placed.y + placed.height <= layout.height, `${where} ${placed.node.id}`)
  // In a column the boxes keep the API's order from the top and do not overlap.
  const columns = new Map<number, typeof layout.nodes>()
  for (const placed of layout.nodes) columns.set(placed.column, [...(columns.get(placed.column) ?? []), placed])
  for (const list of columns.values()) {
    list.slice(1).forEach((placed, index) => assert.ok(placed.y >= list[index].y + list[index].height - 1e-6, `${where} ${list[index].node.id} / ${placed.node.id}`))
  }
  // Every band goes from left to right (the balance links are not drawn: the two sides stand against each other).
  assert.equal(layout.links.length, diagram.links.filter((link) => !link.balance).length, where)
  for (const band of layout.links) {
    assert.ok(band.x1 > band.x0, `${where} ${band.link.from}>${band.link.to}`)
    const [from, to] = [at(layout, band.link.from), at(layout, band.link.to)]
    assert.ok(band.y0 >= from.y - 1e-6 && band.y0 + band.width <= from.y + Math.max(from.height, band.width) + 1e-6, `${where} out ${band.link.from}`)
    assert.ok(band.y1 >= to.y - 1e-6 && band.y1 + band.width <= to.y + Math.max(to.height, band.width) + 1e-6, `${where} in ${band.link.to}`)
  }
  // The two sides of the balance sheet: the one set against the other starts at its top, a box's width to the right.
  for (const link of diagram.links.filter((item) => item.balance)) {
    const [from, to] = [at(layout, link.from), at(layout, link.to)]
    assert.ok(near(to.x, from.x + layout.nodeWidth), `${where} ${link.from}>${link.to}`)
  }
  // A box nothing flows into stands just left of the nearest box it flows into along with others, counting first the
  // boxes that a box with something flowing into it also flows into.
  const fed = (id: string) => diagram.links.some((link) => link.to === id)
  for (const node of diagram.nodes) {
    if (fed(node.id)) continue
    const shared = diagram.links.filter((link) => link.from === node.id && diagram.links.some((other) => other.to === link.to && other.from !== node.id))
    const inside = shared.filter((link) => diagram.links.some((other) => other.to === link.to && fed(other.from)))
    const targets = inside.length ? inside : shared
    if (targets.length) assert.equal(at(layout, node.id).column, Math.min(...targets.map((link) => at(layout, link.to).column)) - 1, `${where} ${node.id}`)
  }
  // A deduction band goes from a part above zero to one below it, on its right.
  for (const link of diagram.links.filter((item) => item.deduction)) {
    assert.ok(at(layout, link.to).node.value!.value! < 0 && at(layout, link.from).node.value!.value! > 0, `${where} ${link.from}>${link.to}`)
  }
}

/**
 * The mock's colors (owner decision 2026-12-28): a rest and an item below zero are hatched, except on the C/F, where
 * below zero is money going out (the cash lines stay assets); only the mock's colors, never the prices' red or blue.
 */
// ⑤'s chapter 2 (2026-12-31): a rest takes a partner's meaning and is hatched; a shortfall placed opposite on the P/L or
// B/S is a hatched cost (自己株式 a hatched net asset, a 持分法 loss a hatched income outside the main business); on the
// C/F only a negative 税引前利益 or 営業 CF is hatched; a deduction band is hatched; nothing is drawn in red or blue.
function checkColors(diagram: DrawnDiagram, where: string) {
  const looks = nodeLooks(diagram)
  const rests = new Set(diagram.rests.map((rest) => rest.id))
  for (const node of diagram.nodes) {
    const look = looks.get(node.id)
    assert.ok(look, `${where} ${node.id}`)
    if (rests.has(node.id) || node.value?.kind === 'difference') assert.equal(look.hatched, true, `${where} ${node.id} rest`)
    else if (node.id === 'treasury_stock') assert.deepEqual(look, { meaning: 'profit', hatched: true }, `${where} ${node.id}`)
    else if (diagram.statement === 'cf') assert.equal(look.hatched, node.opposite && ['cf_start', 'operating_cf'].includes(node.id), `${where} ${node.id}`)
    else if (node.opposite) assert.deepEqual(look, { meaning: node.id === 'equity_method' ? 'nonop' : 'cost', hatched: true }, `${where} ${node.id}`)
    else assert.equal(look.hatched, false, `${where} ${node.id}`)
  }
  for (const link of diagram.links) assert.equal(bandLook(link, looks).hatched, link.deduction === true, `${where} ${link.from}>${link.to}`)
}
assert.ok(![...Object.values(MONEY_FLOW_LOOK.color), ...Object.values(MONEY_FLOW_LOOK.band), ...Object.values(MONEY_FLOW_LOOK.hatch.bandLine)]
  .some((color) => ['#C62828', '#1565C0'].includes(color.toUpperCase())))

// 1. The 149 filings at the three widths: every drawn diagram is laid out, and keeps the above. Each name and circle,
// checked here apart from lib/money-flow-layout.ts (the bands' curves in 200 steps by de Casteljau, the bars as drawn):
// covers no bar, no band, no other name or circle, stays inside the picture, and has its own bar nearest to it unless
// a thin line leads back (owner 12/31: a name between two bars must not read as the other's, 4005 C/F at 390).
// Circles are never forced in: an item with no free place is listed only. 端数 has no name; every other item has one.
const counts: Record<number, { diagrams: number; names: number; overBand: number; circles: number; listed: number }> = {}
const problems: string[] = []
const curve = (a: number, b: number, c: number, d: number, t: number) => {
  const [ab, bc, cd] = [a + (b - a) * t, b + (c - b) * t, c + (d - c) * t]
  const [abc, bcd] = [ab + (bc - ab) * t, bc + (cd - bc) * t]
  return abc + (bcd - abc) * t
}
const meets = (a: Box, b: Box) => a[0] < b[1] && b[0] < a[1] && a[2] < b[3] && b[2] < a[3]
const apart = (a: Box, b: Box) => Math.hypot(Math.max(0, b[0] - a[1], a[0] - b[1]), Math.max(0, b[2] - a[3], a[2] - b[3]))
for (const width of [860, 1300, 304]) {
  const count = (counts[width] = { diagrams: 0, names: 0, overBand: 0, circles: 0, listed: 0 })
  for (const row of rows) {
    const period = periodOf(row)
    for (const statement of Object.keys(DIAGRAMS) as Statement[]) {
      const diagram: FlowDiagram = DIAGRAMS[statement](period)
      if (!diagram.ok) continue
      const base = baseOf(period, statement)
      const { layout, spots, quiet } = screen(diagram, base, width)
      const where = `${width} ${row.docID} ${row.ticker} ${statement}`
      checkLayout(screenOrder(diagram), layout, where)
      if (width === 860) checkColors(diagram, where)
      count.diagrams += 1
      const bars = layout.nodes.map((placed) => ({ id: placed.node.id, box: [placed.x, placed.x + layout.nodeWidth, placed.y, placed.y + placed.height] as Box }))
      const curves = layout.links.map((band) => Array.from({ length: 201 }, (_, step) => {
        const t = step / 200, middle = (band.x0 + band.x1) / 2
        const top = curve(band.y0, band.y0, band.y1, band.y1, t)
        return [curve(band.x0, middle, middle, band.x1, t), top, top + band.width] as const
      }))
      const drawn: Array<{ id: string; box: Box }> = []
      const numbers: number[] = []
      for (const placed of layout.nodes) {
        const id = placed.node.id
        const spot: NameSpot | undefined = spots.get(id)
        if (quiet.has(id)) { if (spot) problems.push(`${where} ${id}: 端数 has a name`); continue }
        if (!spot) { problems.push(`${where} ${id}: no name`); continue }
        if (spot.kind === 'listed') { count.listed += 1; continue }
        if (spot.kind === 'circle') { count.circles += 1; numbers.push(spot.number) } else count.names += 1
        const box = spot.box
        if (box[0] < 0 || box[1] > layout.width + 1e-6 || box[2] < 0) problems.push(`${where} ${id}: outside`)
        const bar = bars.find((other) => meets(box, other.box))
        if (bar) problems.push(`${where} ${id}: covers the bar ${bar.id}`)
        // Over a band: a circle never; a name only when no place off the bands was free (counted).
        if (curves.some((points) => points.some(([x, top, bottom]) => x > box[0] && x < box[1] && bottom > box[2] && top < box[3]))) {
          if (spot.kind === 'circle') problems.push(`${where} ${id}: a circle covers a band`)
          else count.overBand += 1
        }
        const own = bars.find((other) => other.id === id)!.box
        const nearer = bars.find((other) => other.id !== id && apart(box, other.box) < apart(box, own) - 0.5)
        if (nearer && !spot.leader) problems.push(`${where} ${id}: nearer to ${nearer.id}`)
        // A thin line back crosses no other bar (Codex PRC2-r1).
        const line = spot.leader
        if (line) {
          const crossed = bars.find((other) => other.id !== id && Array.from({ length: 101 }, (_, step) => [line[0] + (line[2] - line[0]) * step / 100, line[1] + (line[3] - line[1]) * step / 100])
            .some(([px, py]) => px > other.box[0] && px < other.box[1] && py > other.box[2] && py < other.box[3]))
          if (crossed) problems.push(`${where} ${id}: its line crosses ${crossed.id}`)
        }
        drawn.push({ id, box })
      }
      // No name or circle covers another's thin line (Codex PRC2-r2).
      for (const placed of layout.nodes) {
        const line = (spots.get(placed.node.id) as { leader?: Box } | undefined)?.leader
        if (!line) continue
        const over = drawn.find((other) => other.id !== placed.node.id && Array.from({ length: 101 }, (_, step) => [line[0] + (line[2] - line[0]) * step / 100, line[1] + (line[3] - line[1]) * step / 100])
          .some(([px, py]) => px > other.box[0] && px < other.box[1] && py > other.box[2] && py < other.box[3]))
        if (over) problems.push(`${where} ${placed.node.id}: its line is under ${over.id}`)
      }
      for (const [index, one] of drawn.entries()) {
        for (const other of drawn.slice(index + 1)) if (meets(one.box, other.box)) problems.push(`${where} ${one.id} / ${other.id}`)
      }
      assert.deepEqual(numbers.sort((a, b) => a - b), numbers.map((_, index) => index + 1), where)
    }
  }
}
console.log('money-flow names:', JSON.stringify(counts))
assert.deepEqual(problems.slice(0, 20), [])
assert.ok(counts[860].diagrams > 500)
// Owner 12/31: no more names off the diagram (circles and the listed) than #247 had, 447 of 10,385 (#247 drew 860px
// at every width; the 1440 screen draws 1300px now). At 860 (a narrow window) more, the rule above for names over
// bands: the owner's call (PR body). 390 draws 304px, numbers and the list (owner 12/31, ⑤'s question 3).
assert.ok(counts[1300].circles + counts[1300].listed <= 447, JSON.stringify(counts[1300]))
assert.equal(counts[860].names + counts[860].circles + counts[860].listed, 10_385)
// 4005 C/F at 390 (owner 12/31): その他の現金の増減 stood between the gold bar and a hatched one (#247 drew 860px and
// scrolled). At 304px it is a circle, or a name clear of the other columns' bars.
{
  const row = rows.filter((one) => one.ticker === '4005').sort((a, b) => b.docID.localeCompare(a.docID))[0]
  const period = periodOf(row)
  const diagram = DIAGRAMS.cf(period) as DrawnDiagram
  const { layout, spots } = screen(diagram, baseOf(period, 'cf'), 304)
  const other = layout.nodes.find((placed) => placed.node.label.startsWith('その他の現金の増減'))
  assert.ok(other, layout.nodes.map((placed) => placed.node.label).join(','))
  // A circle, or a name with no other column's bar over or under it within 24px.
  const spot = spots.get(other.node.id)!
  assert.ok(spot.kind === 'circle' || (spot.kind === 'name' && !layout.nodes.some((bar) => bar.column !== other.column
    && bar.x < spot.box[1] && spot.box[0] < bar.x + layout.nodeWidth && bar.y < spot.box[3] + 24 && spot.box[2] < bar.y + bar.height + 24)), JSON.stringify(spot))
}
// 端数: one line for a diagram, however many, the amounts only and none of 0 (owner 12/31: 「端数（四捨五入の差）：100万・
// −100万・300万」); no line when every one is 0.
{
  const drawnAll = rows.map(periodOf).flatMap((period) => (Object.keys(DIAGRAMS) as Statement[]).map((statement) => DIAGRAMS[statement](period)))
    .filter((diagram): diagram is DrawnDiagram => diagram.ok)
  const amounts = (diagram: DrawnDiagram) => diagram.rests.filter((rest) => rest.reason === 'rounding')
    .map((rest) => { const node = diagram.nodes.find((one) => one.id === rest.id); return node?.value?.value ?? node?.flow ?? null })
  let several = 0
  for (const diagram of drawnAll) {
    const shown = amounts(diagram).filter((value): value is number => value != null && value !== 0)
    const lines = restNotes(diagram).filter((note) => note.text.startsWith('端数'))
    if (shown.length === 0) { assert.deepEqual(lines, []); continue }
    if (shown.length >= 2) several += 1
    assert.deepEqual(lines.map((note) => note.text), [`端数（四捨五入の差）：${shown.map((value) => formatYen(value)).join('・')}`])
  }
  assert.ok(several > 0)
  // A 0 of 端数 is not written; with only 0s there is no line.
  const one = drawnAll.find((diagram) => amounts(diagram).length > 0)!
  const zeroed = { ...one, nodes: one.nodes.map((node) => (one.rests.some((rest) => rest.id === node.id && rest.reason === 'rounding') ? { ...node, value: node.value ? { ...node.value, value: 0 } : null, flow: 0 } : node)) }
  assert.deepEqual(restNotes(zeroed).filter((note) => note.text.startsWith('端数')), [])
  // 0 among others (Codex PRC2-c3): only the others are written.
  const two = drawnAll.find((diagram) => amounts(diagram).filter((value) => value != null && value !== 0).length >= 2)!
  const first = two.rests.find((rest) => rest.reason === 'rounding')!.id
  const mixed = { ...two, nodes: two.nodes.map((node) => (node.id === first ? { ...node, value: node.value ? { ...node.value, value: 0 } : null, flow: 0 } : node)) }
  const left = amounts(mixed).filter((value): value is number => value != null && value !== 0)
  assert.ok(left.length >= 1 && left.length === amounts(two).filter((value) => value != null && value !== 0).length - 1)
  assert.deepEqual(restNotes(mixed).filter((note) => note.text.startsWith('端数')).map((note) => note.text), [`端数（四捨五入の差）：${left.map((value) => formatYen(value)).join('・')}`])
}
// 2. The cases the owner looks at first (2026-12-28).
const of = (ticker: string, statement: Statement) => {
  const period = periodOf(rows.filter((row) => row.ticker === ticker).sort((a, b) => b.docID.localeCompare(a.docID))[0])
  const diagram = DIAGRAMS[statement](period) as DrawnDiagram
  return { diagram, ...screen(diagram, baseOf(period, statement)) }
}
// 8217 P/L: 営業収入 stands beside 売上総利益, and so 営業外収益 and 特別利益 move with 営業利益 and 経常利益 (again until
// nothing moves); 端数 of 特別利益 follows 特別利益, not the first column.
{
  const { layout } = of('8217', 'pl')
  const column = (id: string) => at(layout, id).column
  assert.deepEqual(['sales', 'gross_profit', 'operating_revenue', 'operating_income', 'non_operating_income', 'ordinary_income', 'extraordinary_income', 'profit_before_tax'].map(column), [0, 1, 1, 2, 2, 3, 3, 4])
  assert.equal(column('pl_rest_3'), 4)
}
// 8217 B/S: 自己株式, below zero, stays on the net assets' side (owner decision 2026-12-28, Q1 = B): right of 利益剰余金,
// which gives to it (a deduction band), level with it; 負債・純資産 stand against 総資産, top to top.
{
  const { layout } = of('8217', 'bs')
  assert.equal(at(layout, 'treasury_stock').column, at(layout, 'retained_earnings').column + 1)
  assert.equal(at(layout, 'treasury_stock').y, at(layout, 'retained_earnings').y)
  assert.ok(layout.links.some((band) => band.link.deduction && band.link.from === 'retained_earnings' && band.link.to === 'treasury_stock'))
  assert.equal(at(layout, 'total_liabilities').y, at(layout, 'total_assets').y)
  const sides = ['total_liabilities', 'total_equity'].map((id) => at(layout, id))
  assert.ok(Math.abs(sides[1].y - (sides[0].y + sides[0].height)) < 1e-6)
}
// 6740 B/S (債務超過): 債務超過 stands right below 総資産, and 負債 against both.
{
  const { layout, spots } = of('6740', 'bs')
  const [assets, deficit, liabilities] = ['total_assets', 'total_equity', 'total_liabilities'].map((id) => at(layout, id))
  assert.ok(deficit.node.opposite && Math.abs(deficit.y - (assets.y + assets.height)) < 1e-6)
  assert.equal(liabilities.y, assets.y)
  assert.ok(liabilities.height >= assets.height + deficit.height - 1e-6)
  // Its name stays by it: a name or a circle within 60px of its bar, or a thin line leads back.
  const spot = spots.get('total_equity')!
  assert.ok(spot.kind !== 'listed' && (spot.leader != null || apart(spot.box, [deficit.x, deficit.x + layout.nodeWidth, deficit.y, deficit.y + deficit.height]) < 60), JSON.stringify(spot))
  // 資本金など → 累積損失 stand under the liabilities, in the columns right of them (as in the mock).
  const [current, payables, stock, surplus, earnings] = ['current_liabilities', 'payables', 'capital_stock', 'capital_surplus', 'retained_earnings'].map((id) => at(layout, id))
  assert.deepEqual([stock.column, surplus.column, earnings.column], [current.column, current.column, payables.column])
  assert.ok(stock.y > current.y && earnings.y > payables.y)
}
// 2656 B/S: 資本剰余金 gives only to deductions (利益剰余金・自己株式 below zero); it stands with 資本金, not at the far left.
{
  const { layout } = of('2656', 'bs')
  const [stock, surplus, earnings, treasury] = ['capital_stock', 'capital_surplus', 'retained_earnings', 'treasury_stock'].map((id) => at(layout, id))
  assert.deepEqual([surplus.column, earnings.column, treasury.column], [stock.column, stock.column + 1, stock.column + 1])
  assert.ok(surplus.column > at(layout, 'total_assets').column)
}
// 8217 C/F: 使えた現金 stands at the top of its column, as in the mock (the API's order is kept; the screen moves it).
{
  const { diagram, layout } = of('8217', 'cf')
  assert.notEqual(diagram.nodes[0].id, 'cash_available')
  const hub = at(layout, 'cash_available')
  assert.ok(layout.nodes.every((placed) => placed.column !== hub.column || placed.y >= hub.y))
}
// 6740 P/L (net loss): 純損失 is hatched and feeds the costs; 営業損失・経常損失・税引前損失 are given as numbers.
{
  const { diagram } = of('6740', 'pl')
  const looks = nodeLooks(diagram)
  assert.deepEqual(looks.get('profit'), { meaning: 'cost', hatched: true })
  const fed = diagram.links.filter((link) => link.from === 'profit' && !looks.get(link.to)?.hatched)
  assert.deepEqual(fed.map((link) => [link.to, bandLook(link, looks)]), ['non_operating_expenses', 'extraordinary_loss', 'income_tax'].map((id) => [id, { meaning: 'cost', hatched: false }]))
  assert.deepEqual(diagram.aside.map((node) => labelLines(node, 1)[0]).slice(0, 3), ['営業損失', '経常損失', '税引前損失'])
  assert.deepEqual(diagram.aside.map((node) => formatYen(node.value?.value ?? null)).slice(0, 3), ['−187億', '−305億', '−185億'])
}
// 資産の回転: the sales graph stands against 総資産, top to top, to compare their sizes.
{
  const { layout } = of('8217', 'turnover')
  const [assets, sales] = ['total_assets', 'sales'].map((id) => at(layout, id))
  assert.deepEqual([sales.x, sales.y], [assets.x + layout.nodeWidth, assets.y])
}
// A cycle, or a link to a box that is not there, is not laid out.
{
  const node = (id: string) => ({ id, label: id, flow: 1, value: null, opposite: false })
  assert.equal(layoutSankey({ nodes: [node('a'), node('b')], links: [{ from: 'a', to: 'b', value: 1 }, { from: 'b', to: 'a', value: 1 }] }, { width: 860, height: 440 }), null)
  assert.equal(layoutSankey({ nodes: [node('a')], links: [{ from: 'a', to: 'x', value: 1 }] }, { width: 860, height: 440 }), null)
}

// 3. Amounts: 3 or 4 significant digits in 万・億・兆 (the design rules), − for below zero, — for none; shares to 0.1.
assert.deepEqual(
  [1_878_000_000, 239_549_000_000, 1_080_163_000_000, -18_692_000_000, 56_300_000_000, 19_000_000, -3_890_000, 0, null].map(formatYen),
  ['18.8億', '2,395億', '1.08兆', '−187億', '563億', '1,900万', '−389万', '0円', '—'],
)
assert.deepEqual([formatShare(-18_692, 132_328), formatShare(1, 3_000), formatShare(5, null), formatShare(5, 0)], ['−14.1%', '0.0%', '—', '—'])

// 4. The screen (2026-12-31): what it says without diagrams, the periods' names and marks, the lines under a diagram,
// the owner's five tones (via ⑤), and an amount format of another currency.
const answered = { coverage: 'covered' as const, reason: null, periods: [{}] }
assert.deepEqual(moneyFlowScreen(null, true, ''), { kind: 'loading' })
assert.equal(moneyFlowScreen(null, false, 'HTTP 404').kind, 'not_ready')
assert.match((moneyFlowScreen(null, false, 'HTTP 404') as { text: string }).text, /データを準備中/)
assert.equal(moneyFlowScreen(null, false, 'HTTP 500').kind, 'error')
assert.deepEqual(moneyFlowScreen({ coverage: 'excluded', reason: '金融業（銀行・保険・証券など）は、お金の流れの図の対象外です。', periods: [] }, false, ''),
  { kind: 'excluded', text: '金融業（銀行・保険・証券など）は、お金の流れの図の対象外です。' })
assert.equal(moneyFlowScreen({ ...answered, periods: [] }, false, '').kind, 'not_ready')
assert.deepEqual(moneyFlowScreen(answered, false, ''), { kind: 'diagrams' })
assert.deepEqual([periodLabel('2026-03-31'), periodLabel('2026-02-20')], ['2026年3月期', '2026年2月期'])
assert.deepEqual(periodMarks({ document: { corrected: true }, standardChanged: true, scopeChanged: false, standaloneOnly: true, accountingStandard: 'IFRS' }),
  ['訂正あり', 'この期からIFRS', '単体の数値'])
assert.match(diagramProblem(null, 'not_checked') ?? '', /未確認/)
assert.match(diagramProblem(null, 'missing_files') ?? '', /ファイルが無い/)
assert.equal(diagramProblem({ statement: 'pl', ok: false, reason: 'missing_total', detail: '本表に無い合計: 売上高' }, 'completed'), 'この図は出していません：本表に無い合計: 売上高')
{
  const drawn = rows.flatMap((row) => (['pl', 'cf', 'bs'] as const).map((statement) => ({ row, statement, diagram: DIAGRAMS[statement](periodOf(row)) })))
    .filter((entry): entry is typeof entry & { diagram: DrawnDiagram } => entry.diagram.ok)
  assert.equal(diagramProblem(drawn[0].diagram, 'completed'), null)
  const unread = drawn.find((entry) => entry.diagram.rests.some((rest) => rest.unread.length > 0))
  assert.ok(unread, 'one of the 149 has a line the statement shows but the parser did not read')
  const caution = restNotes(unread.diagram).find((note) => note.caution)
  assert.match(caution?.text ?? '', /^本表に行はあるが、読めていない：.+0 ではありません/)
  const notFiled = drawn.find((entry) => entry.diagram.rests.some((rest) => rest.reason === 'not_filed' && rest.standsFor.some((key) => !rest.unread.includes(key))))
  assert.ok(notFiled && restNotes(notFiled.diagram).some((note) => note.text.startsWith('本表に記載なし：')))
  const tones = drawn.flatMap((entry) => [...nodeLooks(entry.diagram)].map(([id, look]) => [id, look.meaning] as const))
  assert.ok(tones.some(([id, tone]) => id === 'non_operating_income' && tone === 'nonop'), '営業外収益 is income outside the main business')
  assert.ok(tones.some(([id, tone]) => id === 'nci_profit' && tone === 'side'), '非支配株主に帰属する利益 is profit on the side')
  assert.ok(tones.every(([id, tone]) => id !== 'sales' || tone === 'asset'))
  // A band into a gathering box (総資産) takes where it comes from; elsewhere, where it goes.
  const bs = drawn.find((entry) => entry.statement === 'bs')!.diagram
  const intoTotal = bs.links.find((link) => link.to === 'total_assets' && !link.balance)
  assert.ok(intoTotal && bandLook(intoTotal, nodeLooks(bs)).meaning === nodeLooks(bs).get(intoTotal.from)?.meaning)
}
// Owner 12/31 (7201): an item is never both 本表に記載なし and 本表に行はあるが読めていない, on any statement of the 149
// filings. 7201's C/F has three 減価償却費 rows of its own (リース車両除く・リース車両・長期前払費用), so it is "unread".
{
  for (const row of rows) for (const statement of ['pl', 'cf', 'bs'] as const) {
    const diagram = DIAGRAMS[statement](periodOf(row))
    if (!diagram.ok) continue
    const notes = restNotes(diagram)
    const named = (prefix: string) => new Set(notes.filter((note) => note.text.startsWith(prefix)).flatMap((note) => note.text.slice(prefix.length).split(/[（。]/)[0].split('・')))
    const absent = named('本表に記載なし：')
    const unread = named('本表に行はあるが、読めていない：')
    assert.ok(![...absent].some((name) => unread.has(name)), `${row.docID} ${statement}`)
  }
  const nissan = rows.find((row) => row.docID === 'S100YH2B')!
  const cf = DIAGRAMS.cf(periodOf(nissan))
  assert.ok(cf.ok)
  assert.deepEqual(restNotes(cf).filter((note) => note.text.includes('減価償却費')).map((note) => note.caution), [true])
}
// Codex PRC1-r2: a rest with no band takes the items it stands for; 資産の回転 knows the P/L's items.
{
  const lone = { id: 'equity_rest', label: 'その他', flow: 1, value: null, opposite: false }
  const looks = nodeLooks({ statement: 'bs', nodes: [lone], links: [], rests: [{ id: 'equity_rest', standsFor: ['treasury_stock'] }] })
  assert.deepEqual(looks.get('equity_rest'), { meaning: 'profit', hatched: true })
  const turn = nodeLooks({ statement: 'turnover', nodes: ['cost_of_sales', 'operating_income', 'total_assets'].map((id) => ({ id, label: id, flow: 1, value: null, opposite: false })), links: [] })
  assert.deepEqual(['cost_of_sales', 'operating_income', 'total_assets'].map((id) => turn.get(id)?.meaning), ['cost', 'profit', 'asset'])
}
assert.deepEqual(Object.values(MONEY_FLOW_LOOK.color), ['#475A73', '#C08457', '#C9A227', '#0F8A7E', '#7FBDB4'])
const dollars = (value: number | null | undefined) => (value == null ? '—' : `$${(value / 1e9).toFixed(1)}B`)
assert.deepEqual(labelLines({ id: 'sales', label: 'Revenue', flow: 2.5e9, value: null, opposite: false }, 5e9, dollars), ['Revenue', '$2.5B　50.0%'])

console.log('money-flow layout: ok')
