import type { DetailedFinancialMetric } from '@/lib/detailed-financial-foundation'
import type { ConsolidationScope } from '@/lib/financial-foundation'
import {
  durationStarts, filingInventoryTotals, filingTradeTurnover, MONEY_FLOW_STATEMENT_CHECK_VERSION,
  type StatementCheckResult, type TurnoverFact,
} from '@/lib/money-flow-statement-check'

/**
 * お金の流れ (PR-B): the items and links of the diagrams, from one annual report's figures only (owner decision
 * 2026-12-27, the mock money-flow-mock.html as reference). No database, no screen: positions are PR-C's.
 *
 * Every diagram is a set of equations (the left side adds up to the right side), so what goes in always equals what
 * comes out. A value below zero goes to the other side (an operating loss feeds the costs it did not cover). A line
 * the statement does not have is never taken as 0: it is "not filed", and the equation's rest shows as one
 * "（差し引き）" item. A diagram is not drawn, and the reason is given, when a total it rests on is missing, the
 * balance sheet does not balance, or a rest comes out with a sign the lines it stands for cannot have.
 * A missing line is 「本表に記載なし」 (not_filed) only when the statement shows nothing like it; when it shows a line
 * that looks like it, it is 「本表に行はあるが、読めていない」 (unread_line), with those lines (owner decision 2026-12-28).
 * A filing whose check has not been made gives no period: the read model calls it 未確認 (not_checked).
 *
 * Losses and net assets below zero take the mock's shapes (owner decision 2026-12-28). A P/L subtotal below zero
 * (営業損失・経常損失…) is not a band: what flows into it goes on to where it goes, so the net loss sits beside the
 * gains and feeds the costs they did not cover; it is given as a number (aside), as is who a net loss belongs to. On the
 * balance sheet a net-asset item below zero (累積損失・自己株式) stays on the right: the items above zero give it
 * what they hold beyond what their whole gives them (a deduction link, 資本金など → 累積損失). 債務超過 sits under
 * 総資産 and feeds nothing, so its items below zero are longer than what they are given.
 */

export type FlowKind = 'filed' | 'sum_of_parts' | 'difference' | 'not_filed' | 'unread_line'

export interface FlowValue {
  /** As the statement gives it (a cash outflow is below zero); null when the statement has no such line. */
  value: number | null
  /** 書類の値・内訳の合計・差し引き・記載なし. */
  kind: FlowKind
  /** The elements read (the original lines); for a rest, the items it stands for. */
  concepts: string[]
  documentId: string
  publishedAt: string
  /** IFRS 営業債権及びその他の債権 and the like hold more than trade items (「その他を含む」). */
  includesOther?: boolean
  /** For a value the parser added up from lines it does not name one by one: how (its derivation). */
  method?: string
  /** unread_line: the statement's lines that look like this item (elements, or the company's own labels). */
  lines?: string[]
}

export const FLOW_ITEMS = {
  // P/L
  sales: { label: '売上高' },
  operating_revenue: { label: '営業収入' },
  cost_of_sales: { label: '売上原価' },
  gross_profit: { label: '売上総利益', below: '売上総損失' },
  sga: { label: '販管費' },
  other_income: { label: 'その他の収益' },
  other_expenses: { label: 'その他の費用' },
  equity_method: { label: '持分法による損益' },
  operating_income: { label: '営業利益', below: '営業損失' },
  non_operating_income: { label: '営業外収益' },
  non_operating_expenses: { label: '営業外費用' },
  ordinary_income: { label: '経常利益', below: '経常損失' },
  extraordinary_income: { label: '特別利益' },
  extraordinary_loss: { label: '特別損失' },
  finance_income: { label: '金融収益' },
  finance_costs: { label: '金融費用' },
  profit_before_tax: { label: '税引前利益', below: '税引前損失' },
  income_tax: { label: '法人税等', ifrs: '法人所得税' },
  discontinued: { label: '非継続事業' },
  profit: { label: '当期純利益', ifrs: '当期利益', below: '当期純損失', ifrsBelow: '当期損失' },
  owners_profit: { label: '親会社株主に帰属する当期純利益', ifrs: '親会社の所有者に帰属する当期利益', below: '親会社株主に帰属する当期純損失', ifrsBelow: '親会社の所有者に帰属する当期損失' },
  nci_profit: { label: '非支配株主に帰属する当期純利益', ifrs: '非支配持分に帰属する当期利益', below: '非支配株主に帰属する当期純損失', ifrsBelow: '非支配持分に帰属する当期損失' },
  // C/F
  cf_start: { label: '税引前利益', below: '税引前損失' },
  depreciation: { label: '減価償却費' },
  change_receivables: { label: '売上債権の増減' },
  change_inventories: { label: '棚卸資産の増減' },
  change_payables: { label: '仕入債務の増減' },
  operating_cf: { label: '営業CF' },
  capex: { label: '設備投資' },
  investing_cf: { label: '投資CF' },
  borrowings: { label: '借入の増減' },
  dividends: { label: '配当の支払い' },
  treasury_purchase: { label: '自己株式の取得' },
  financing_cf: { label: '財務CF' },
  cash_begin: { label: '期首の現金及び現金同等物' },
  fx: { label: '為替の影響' },
  other_cash_changes: { label: '連結範囲の変更など' },
  cash_end: { label: '期末の現金及び現金同等物' },
  // B/S
  cash: { label: '現金及び預金', ifrs: '現金及び現金同等物' },
  receivables: { label: '売上債権', ifrs: '営業債権' },
  inventories: { label: '棚卸資産' },
  current_assets: { label: '流動資産' },
  ppe: { label: '有形固定資産', ifrs: '有形固定資産' },
  intangible: { label: '無形固定資産', ifrs: '無形資産' },
  goodwill: { label: 'のれん' },
  investments_other: { label: '投資その他の資産' },
  non_current_assets: { label: '固定資産', ifrs: '非流動資産' },
  deferred_assets: { label: '繰延資産' },
  total_assets: { label: '総資産' },
  payables: { label: '仕入債務', ifrs: '営業債務' },
  short_debt: { label: '借入金など（流動）' },
  current_liabilities: { label: '流動負債' },
  long_debt: { label: '借入金など（固定）' },
  non_current_liabilities: { label: '固定負債', ifrs: '非流動負債' },
  total_liabilities: { label: '負債' },
  capital_stock: { label: '資本金' },
  capital_surplus: { label: '資本剰余金' },
  retained_earnings: { label: '利益剰余金', below: '累積損失' },
  treasury_stock: { label: '自己株式', below: '自己株式（控除）' },
  shareholders_equity: { label: '株主資本', below: '株主資本（マイナス）' },
  owners_equity: { label: '親会社の所有者に帰属する持分', below: '親会社の所有者に帰属する持分（マイナス）' },
  aoci: { label: 'その他の包括利益累計額' },
  subscription_rights: { label: '新株予約権' },
  nci: { label: '非支配株主持分', ifrs: '非支配持分' },
  total_equity: { label: '純資産', ifrs: '資本', below: '債務超過' },
} as const satisfies Record<string, { label: string; ifrs?: string; below?: string; ifrsBelow?: string }>

export type FlowItemKey = keyof typeof FLOW_ITEMS
export type FlowItems = Record<FlowItemKey, FlowValue>

/** The figures of one period of one filing, in the scope shown. */
export interface FlowPeriod {
  periodEnd: string
  documentId: string
  publishedAt: string
  scope: ConsolidationScope
  standard: 'ifrs' | 'japan'
  items: FlowItems
  /** Turnover days (期末残高), only where the statement check allows them. */
  days: { receivables: number | null; inventories: number | null; payables: number | null }
  /** Where the P/L shows 持分法 against 営業利益 (statement check); null when it does not show both. */
  equityMethodOnStatement: 'above' | 'below' | null
  /** Balance-sheet asset lines below zero (貸倒引当金 and the like), from the statement check. */
  deductions: Array<{ line: string; section: 'current' | 'non_current' }>
}

const SIMPLE: Partial<Record<FlowItemKey, DetailedFinancialMetric>> = {
  sales: 'filed_revenue', operating_revenue: 'operating_revenue_other_than_sales', cost_of_sales: 'cost_of_sales', gross_profit: 'gross_profit', sga: 'selling_general_admin_expenses',
  other_income: 'other_income', other_expenses: 'other_expenses', equity_method: 'equity_method_profit_loss',
  operating_income: 'filed_operating_income', non_operating_income: 'non_operating_income', non_operating_expenses: 'non_operating_expenses',
  ordinary_income: 'filed_ordinary_income', extraordinary_income: 'extraordinary_income', extraordinary_loss: 'extraordinary_loss',
  finance_income: 'finance_income', finance_costs: 'finance_costs', profit_before_tax: 'profit_before_tax', income_tax: 'income_tax_expense',
  discontinued: 'profit_from_discontinued_operations', profit: 'profit_loss', owners_profit: 'filed_profit_attributable_to_owners',
  nci_profit: 'filed_profit_attributable_to_non_controlling_interests',
  cf_start: 'profit_before_tax', depreciation: 'depreciation_amortization', change_receivables: 'change_in_trade_receivables',
  change_inventories: 'change_in_inventories', change_payables: 'change_in_trade_payables', operating_cf: 'operating_cash_flow',
  investing_cf: 'investing_cash_flow', dividends: 'dividends_paid', treasury_purchase: 'purchase_of_treasury_stock',
  financing_cf: 'financing_cash_flow', fx: 'fx_effect_on_cash', other_cash_changes: 'other_changes_in_cash', cash_end: 'cash_flow_statement_cash',
  current_assets: 'current_assets', ppe: 'property_plant_equipment', intangible: 'intangible_assets', goodwill: 'goodwill',
  investments_other: 'investments_and_other_assets', non_current_assets: 'non_current_assets', deferred_assets: 'deferred_assets',
  total_assets: 'total_assets', short_debt: 'short_term_debt', current_liabilities: 'current_liabilities', long_debt: 'long_term_debt',
  non_current_liabilities: 'non_current_liabilities', total_liabilities: 'total_liabilities', capital_stock: 'capital_stock',
  capital_surplus: 'capital_surplus', retained_earnings: 'retained_earnings', treasury_stock: 'treasury_stock',
  shareholders_equity: 'shareholders_equity', owners_equity: 'equity_attributable_to_owners',
  aoci: 'accumulated_other_comprehensive_income', subscription_rights: 'subscription_rights_to_shares',
  nci: 'non_controlling_interests', total_equity: 'total_equity',
}
const BORROWING_PARTS: DetailedFinancialMetric[] = [
  'short_term_borrowings_net_change', 'proceeds_from_short_term_borrowings', 'repayments_of_short_term_borrowings',
  'proceeds_from_long_term_borrowings', 'repayments_of_long_term_borrowings', 'proceeds_from_bonds', 'redemption_of_bonds',
]
/** Metrics the items are read from, for the read model's query. */
export const MONEY_FLOW_DIAGRAM_METRICS: DetailedFinancialMetric[] = [...new Set<DetailedFinancialMetric>([
  ...Object.values(SIMPLE), ...BORROWING_PARTS, 'capex', 'capex_property_plant_equipment', 'capex_intangible_assets',
  'purchase_of_noncurrent_assets', 'cash_and_deposits', 'cash_and_cash_equivalents',
])]

const localName = (concept: string) => concept.split(':').at(-1) ?? concept

// Items only one standard's statements have: a line like one on the other's (持分法 within 営業外収益) is not that item.
const STANDARD_ONLY: Partial<Record<FlowItemKey, 'japan' | 'ifrs'>> = {
  other_income: 'ifrs', other_expenses: 'ifrs', equity_method: 'ifrs', finance_income: 'ifrs', finance_costs: 'ifrs', discontinued: 'ifrs',
  goodwill: 'ifrs', owners_equity: 'ifrs', operating_revenue: 'japan', non_operating_income: 'japan', non_operating_expenses: 'japan',
  ordinary_income: 'japan', extraordinary_income: 'japan', extraordinary_loss: 'japan', investments_other: 'japan', deferred_assets: 'japan',
  shareholders_equity: 'japan', aoci: 'japan', subscription_rights: 'japan',
}

/**
 * What the diagrams and the read model's totals read of a filing's scope: the facts on its statements (by a check of
 * the current version; null without one), its standard told by the elements of 総資産, and whether it carries both
 * standards at one period end (4494 files its standalone statements in Japanese GAAP and in IFRS). Then only the
 * elements of IFRS are read, so no item comes from the other; a value the parser added up (no element) cannot tell its
 * standard and is left out; and the trade and inventory totals, made from all of the scope's lines, both standards
 * together, are not given. All of it whatever the order of the lines.
 */
export function filingScope(filing: { scope: ConsolidationScope; facts: TurnoverFact[]; check: StatementCheckResult | null }) {
  const { scope, check } = filing
  if (check?.version !== MONEY_FLOW_STATEMENT_CHECK_VERSION || !check.scopes[scope]) return null
  const offStatement = new Set(check.scopes[scope]!.notOnStatement.map((item) => `${item.metric}|${item.element}`))
  const onStatement = filing.facts.filter((fact) => fact.consolidationScope === scope && !offStatement.has(`${fact.metric}|${localName(fact.sourceConcept)}`))
  const isIfrs = (fact: TurnoverFact) => localName(fact.sourceConcept).endsWith('IFRS')
  const assets = onStatement.filter((fact) => fact.metric === 'total_assets')
  const ifrs = assets.some(isIfrs)
  const twoStandards = ifrs && assets.some((fact) => !isIfrs(fact) && assets.some((other) => isIfrs(other) && other.periodEnd === fact.periodEnd))
  return { ifrs, twoStandards, own: twoStandards ? onStatement.filter((fact) => fact.sourceConcept.includes(':') && isIfrs(fact)) : onStatement }
}

/**
 * The items of each period a filing reports (its own year and the year before), from the facts of its scope.
 * Values read from an element on none of the scope's statements (a note) are not filed. Without a statement
 * check of the current version nothing is told apart, so no period is given.
 */
export function flowPeriods(filing: { documentId: string; publishedAt: string; scope: ConsolidationScope; facts: TurnoverFact[]; check: StatementCheckResult | null }): FlowPeriod[] {
  const { documentId, publishedAt, scope } = filing
  const read = filingScope(filing)
  if (!read) return []
  const check = filing.check!
  const { ifrs, twoStandards, own } = read
  const trade: ReturnType<typeof filingTradeTurnover> = twoStandards ? [] : filingTradeTurnover(filing.facts, scope, check)
  const inventory: ReturnType<typeof filingInventoryTotals> = twoStandards ? [] : filingInventoryTotals(filing.facts, scope, check)
  // A duration is taken by its period's start and end (one start for the end, one row of the metric), else not at all.
  const starts = durationStarts(own)
  const durationEnds = [...new Set(own.filter((fact) => fact.periodStart).map((fact) => fact.periodEnd))].sort().reverse()
  const instantEnds = [...new Set(own.map((fact) => fact.periodEnd))].sort()
  const none = (concepts: string[] = []): FlowValue => ({ value: null, kind: 'not_filed', concepts, documentId, publishedAt })
  // A line under the unit can be filed as -0 (6740's 自己株式): kept as 0.
  const of = (value: number, kind: FlowKind, concepts: string[], extra: Partial<FlowValue> = {}): FlowValue => ({ value: value + 0, kind, concepts, documentId, publishedAt, ...extra })

  return durationEnds.slice(0, 2).map((periodEnd): FlowPeriod => {
    const at = (metric: DetailedFinancialMetric, end = periodEnd) => {
      const found = own.filter((fact) => fact.metric === metric && fact.periodEnd === end && (fact.periodStart == null || fact.periodStart === starts.get(end)))
      return found.length === 1 ? found[0] : undefined
    }
    const read = (metric: DetailedFinancialMetric, end = periodEnd): FlowValue => {
      const fact = at(metric, end)
      if (!fact) return none()
      // A value the parser added up keeps the metric's name, not its lines' (short_term_debt).
      if (!fact.sourceConcept.includes(':')) return of(fact.value, 'sum_of_parts', [], { method: fact.derivationMethod ?? undefined })
      return of(fact.value, 'filed', [fact.sourceConcept])
    }
    const items = {} as FlowItems
    for (const key of Object.keys(FLOW_ITEMS) as FlowItemKey[]) items[key] = SIMPLE[key] ? read(SIMPLE[key]!) : none()

    // The cash flow statement starts from the period before: its end in the same filing.
    const beginEnd = instantEnds.filter((end) => end < periodEnd).at(-1)
    items.cash_begin = beginEnd ? read('cash_flow_statement_cash', beginEnd) : none()
    // The balance sheet's cash line: 現金及び預金 (Japanese GAAP), 現金及び現金同等物 (IFRS). The older metric that
    // falls back from one to the other is used only for its IFRS balance-sheet element.
    const ifrsCash = at('cash_and_cash_equivalents')
    items.cash = ifrs
      ? (ifrsCash && localName(ifrsCash.sourceConcept) === 'CashAndCashEquivalentsIFRS' ? of(ifrsCash.value, 'filed', [ifrsCash.sourceConcept]) : none())
      : read('cash_and_deposits')
    // Japanese GAAP's 無形固定資産 holds のれん; IFRS shows のれん beside 無形資産.
    if (!ifrs) items.goodwill = none()
    // 設備投資: the outflows for 有形・無形 as filed (below zero), from their own lines where the parser has them.
    const capex = at('capex')
    const capexParts = (['capex_property_plant_equipment', 'capex_intangible_assets'] as const).flatMap((metric) => (at(metric) ? [read(metric)] : []))
    const combined = at('purchase_of_noncurrent_assets')
    items.capex = capexParts.length > 0 && capexParts.every((part) => part.kind === 'filed')
      ? of(-capexParts.reduce((sum, part) => sum + part.value!, 0), capexParts.length > 1 ? 'sum_of_parts' : 'filed', capexParts.flatMap((part) => part.concepts))
      // The parser's own sum of the parts is not used: its parts are read above, or are not on a statement.
      : capex?.sourceConcept.includes(':') ? { ...read('capex'), value: 0 - capex.value } : combined ? of(combined.value, 'filed', [combined.sourceConcept]) : none()
    const parts = BORROWING_PARTS.flatMap((metric) => (at(metric) ? [at(metric)!] : []))
    items.borrowings = parts.length === 0 ? none()
      : of(parts.reduce((sum, fact) => sum + fact.value, 0), parts.length > 1 ? 'sum_of_parts' : 'filed', parts.map((fact) => fact.sourceConcept))

    const side = (name: 'receivables' | 'payables') => trade.find((item) => item.periodEnd === periodEnd && item.side === name) ?? null
    for (const name of ['receivables', 'payables'] as const) {
      const total = side(name)?.total
      const allowed = check.scopes[scope]!.trade[name].status === 'matched'
      items[name] = total?.status === 'complete' && total.value != null && allowed
        ? of(total.value, total.parts.length > 0 ? 'sum_of_parts' : 'filed', [total.whole!.sourceConcept, ...total.parts.map((part) => part.sourceConcept)], { includesOther: total.includesOther })
        : none()
    }
    const stock = inventory.find((item) => item.periodEnd === periodEnd)
    items.inventories = stock?.status === 'complete' && stock.value != null
      ? of(stock.value, stock.lines.length > 1 ? 'sum_of_parts' : 'filed', stock.lines.map((line) => line.sourceConcept))
      : none()

    // Inventory days as the payables ones are told: a cost of sales of the same standard as the lines, from a statement.
    const costOfSales = items.cost_of_sales
    const sameStandard = costOfSales.concepts.length > 0 && items.inventories.concepts.length > 0
      && localName(costOfSales.concepts[0]).endsWith('IFRS') === localName(items.inventories.concepts[0]).endsWith('IFRS')
    const yearDays = side('payables')?.flow?.days ?? side('receivables')?.flow?.days ?? null
    const inventoryDays = items.inventories.value != null && costOfSales.value != null && costOfSales.value > 0 && sameStandard && yearDays
      ? (items.inventories.value / costOfSales.value) * yearDays : null

    // 本表に記載なし, or a line the statement shows and that is not read (or not made into the item).
    const scopeCheck = check.scopes[scope]!
    const stockCheck = scopeCheck.inventories
    for (const key of Object.keys(items) as FlowItemKey[]) {
      if (items[key].value != null || (STANDARD_ONLY[key] && STANDARD_ONLY[key] !== (ifrs ? 'ifrs' : 'japan'))) continue
      const lines = key !== 'inventories' ? scopeCheck.itemLines[periodEnd]?.[key] ?? []
        : stockCheck.status === 'unread_line' ? [...stockCheck.unread, ...stockCheck.ownLines.map((line) => line.label)]
          : stockCheck.status === 'whole_and_parts' ? stockCheck.elements : []
      if (lines.length > 0) items[key] = { ...items[key], kind: 'unread_line', lines }
    }
    return {
      periodEnd, documentId, publishedAt, scope, standard: ifrs ? 'ifrs' : 'japan', items,
      days: { receivables: side('receivables')?.days ?? null, inventories: inventoryDays, payables: side('payables')?.days ?? null },
      equityMethodOnStatement: scopeCheck.equityMethod, deductions: scopeCheck.deductions[periodEnd] ?? [],
    }
  })
}

export interface FlowNode {
  id: string
  label: string
  /** The height in the diagram: what flows through it (never below zero). */
  flow: number
  /** The item's value as filed, or the rest's value; null for a node that only gathers (使えた現金). */
  value: FlowValue | null
  /** Placed on the other side because its value is below zero (an operating loss, 債務超過, a cash outflow). */
  opposite: boolean
}

export interface FlowLink {
  from: string
  to: string
  value: number
  /** Joins the assets to the liabilities and net assets (the mock draws them side by side without a link). */
  balance?: true
  /**
   * What a net-asset item gives one below zero (資本剰余金 → 累積損失): not a flow through it. The item that gives is
   * as long as what flows in plus what it gives; the item below zero is as long as its value.
   */
  deduction?: true
}

export type FlowStatement = 'pl' | 'cf' | 'bs' | 'turnover'

export type FlowDiagram =
  | {
    statement: FlowStatement; ok: true; nodes: FlowNode[]; links: FlowLink[]
    /**
     * standsFor: the missing items the rest stands for, and an item left out of the equations (持分法 whose place the
     * statement does not confirm); unread: those of them the statement shows as a line not read; note: what to say.
     */
    rests: Array<{ id: string; reason: 'not_filed' | 'other_lines' | 'rounding'; standsFor: FlowItemKey[]; unread: FlowItemKey[]; note?: string }>
    /** Filed items the diagram leaves out, to show as numbers (営業損失, who a net loss belongs to, 株主資本 below zero). */
    aside: FlowNode[]
  }
  | { statement: FlowStatement; ok: false; reason: 'missing_total' | 'not_balanced' | 'impossible_rest' | 'not_checked'; detail: string }

/** One term of an equation: an item, or (merge) a subtotal folded into its neighbours when the statement lacks it. */
type Term = { key: FlowItemKey; merge?: boolean; sign?: 'cost' | 'gain' }
/** What an asset rest below zero says: the lines that are deducted, or that the statement shows none. */
function deductionNote(lines: string[]) {
  const named = lines.map((line) => (/^AllowanceForDoubtfulAccounts/.test(line) ? '貸倒引当金' : /^AllowanceForInvestmentLoss/.test(line) ? '投資損失引当金' : line))
  return lines.length > 0 ? `資産から引く行（貸倒引当金など）を含むためマイナス: ${[...new Set(named)].join('・')}`
    : '資産から引く行（貸倒引当金など）を含むためマイナスとみられる（本表に値がマイナスの行は見当たらない）'
}

/**
 * restSide: where the lines the equation does not name belong (the breakdown's side); right unless said. also: an item
 * left out that the rest then holds; assets: the section of assets whose rest may hold lines below zero (貸倒引当金).
 */
type Equation = {
  left: Term[]; right: Term[]; hub?: 'right' | { id: string; label: string }; rest?: string; restSide?: 'left'; bridge?: boolean
  also?: FlowItemKey[]; assets?: 'current' | 'non_current'; deduct?: boolean
}

const cost = (key: FlowItemKey): Term => ({ key, sign: 'cost' })
const gain = (key: FlowItemKey): Term => ({ key, sign: 'gain' })
const sub = (key: FlowItemKey): Term => ({ key, merge: true })

/**
 * 営業収入 is added only beside 売上高 (8217・9846・2747, owner decision 2026-12-28). Where the top line read is 営業収益
 * (no 売上高) or another, it may already hold 営業収入: it is then not added again, and stays an item as filed.
 */
const operatingRevenueBesideSales = (period: FlowPeriod) => period.items.operating_revenue.value != null
  && period.items.sales.concepts.length === 1 && localName(period.items.sales.concepts[0]) === 'NetSales'

function plEquations(period: FlowPeriod): Equation[] {
  const i = period.items
  if (period.standard === 'japan') {
    // 営業収入 beside 売上高 comes in after 売上総利益.
    const revenue = operatingRevenueBesideSales(period) ? [gain('operating_revenue')] : []
    return [
      { left: [{ key: 'sales' }], right: [cost('cost_of_sales'), sub('gross_profit')] },
      { left: [sub('gross_profit'), ...revenue], right: [cost('sga'), sub('operating_income')] },
      { left: [sub('operating_income'), gain('non_operating_income')], right: [cost('non_operating_expenses'), sub('ordinary_income')] },
      { left: [sub('ordinary_income'), gain('extraordinary_income')], right: [cost('extraordinary_loss'), sub('profit_before_tax')] },
      { left: [sub('profit_before_tax')], right: [{ key: 'income_tax' }, { key: 'profit' }] },
      { left: [{ key: 'profit' }], right: [{ key: 'owners_profit' }, { key: 'nci_profit' }] },
    ]
  }
  // 持分法 sits above or below 営業利益 depending on the company. The side the amounts give (above when that is what
  // makes 営業利益 add up, or what leaves the lines the statement lacks a rest they can have) must be the side the P/L
  // shows it on. Otherwise, and without 営業利益, it is not placed and the rest of the side the statement shows it on
  // holds it; so does a 持分法 line the statement shows and that is not read (owner decision 2026-12-28).
  const known = (key: FlowItemKey) => i[key].value ?? 0
  const lines: FlowItemKey[] = ['gross_profit', 'other_income', 'sga', 'other_expenses', 'operating_income']
  const absent = lines.filter((key) => i[key].value == null)
  const tolerance = unitOf(period) * (lines.length + 1 - absent.length)
  const restBelow = known('gross_profit') + known('other_income') - known('sga') - known('other_expenses') - known('operating_income')
  const restAbove = restBelow + known('equity_method')
  const possible = (rest: number) => {
    if (Math.abs(rest) <= tolerance) return true
    if (absent.length === 0) return false
    if (absent.every((key) => key === 'sga' || key === 'other_expenses')) return rest > 0
    if (absent.every((key) => key === 'other_income')) return rest < 0
    return true
  }
  const byAmounts = i.gross_profit.value != null && possible(restAbove) && (!possible(restBelow) || Math.abs(restAbove) < Math.abs(restBelow))
    ? 'above' : 'below'
  const shown = period.equityMethodOnStatement
  const confirmed = i.equity_method.value != null && i.operating_income.value != null && shown === byAmounts
  const place = (side: 'above' | 'below'): Term[] => (confirmed && shown === side ? [{ key: 'equity_method' }] : [])
  const unplaced = (i.equity_method.value != null && !confirmed) || i.equity_method.kind === 'unread_line'
  const holds = (side: 'above' | 'below'): FlowItemKey[] => (unplaced && (shown == null || shown === side) ? ['equity_method'] : [])
  return [
    { left: [{ key: 'sales' }], right: [cost('cost_of_sales'), sub('gross_profit')] },
    { left: [sub('gross_profit'), gain('other_income'), ...place('above')], right: [cost('sga'), cost('other_expenses'), sub('operating_income')], also: holds('above') },
    { left: [sub('operating_income'), gain('finance_income'), ...place('below')], right: [cost('finance_costs'), sub('profit_before_tax')], also: holds('below') },
    { left: [sub('profit_before_tax'), { key: 'discontinued' }], right: [{ key: 'income_tax' }, { key: 'profit' }] },
    { left: [{ key: 'profit' }], right: [{ key: 'owners_profit' }, { key: 'nci_profit' }] },
  ]
}

// Each cash flow section has more lines than these (利息・法人税の受払、リース債務の返済…): its rest is "その他".
const CF_EQUATIONS: Equation[] = [
  {
    left: [{ key: 'cf_start' }, { key: 'depreciation' }, { key: 'change_receivables' }, { key: 'change_inventories' }, { key: 'change_payables' }],
    right: [{ key: 'operating_cf' }], hub: 'right', rest: 'その他の営業CF（差し引き）', restSide: 'left',
  },
  { left: [{ key: 'capex' }], right: [{ key: 'investing_cf' }], hub: 'right', rest: 'その他の投資CF（差し引き）', restSide: 'left' },
  { left: [{ key: 'borrowings' }, { key: 'dividends' }, { key: 'treasury_purchase' }], right: [{ key: 'financing_cf' }], hub: 'right', rest: 'その他の財務CF（差し引き）', restSide: 'left' },
  {
    left: [{ key: 'cash_begin' }, { key: 'operating_cf' }, { key: 'investing_cf' }, { key: 'financing_cf' }, { key: 'fx' }, { key: 'other_cash_changes' }],
    right: [{ key: 'cash_end' }], hub: { id: 'cash_available', label: '使えた現金' }, rest: 'その他の現金の増減（差し引き）', restSide: 'left',
  },
]

function assetEquations(period: FlowPeriod): Equation[] {
  return [
    { left: [{ key: 'cash' }, { key: 'receivables' }, { key: 'inventories' }], right: [sub('current_assets')], rest: 'その他の流動資産（差し引き）', restSide: 'left', assets: 'current' },
    {
      left: [{ key: 'ppe' }, { key: 'intangible' }, ...(period.standard === 'ifrs' ? [{ key: 'goodwill' } as Term] : [{ key: 'investments_other' } as Term])],
      right: [sub('non_current_assets')], rest: period.standard === 'ifrs' ? 'その他の非流動資産（差し引き）' : 'その他の固定資産（差し引き）', restSide: 'left', assets: 'non_current',
    },
    { left: [sub('current_assets'), sub('non_current_assets'), { key: 'deferred_assets' }], right: [{ key: 'total_assets' }], restSide: 'left' },
  ]
}

function bsEquations(period: FlowPeriod): Equation[] {
  const equity: Equation[] = period.standard === 'ifrs'
    ? [
        { left: [{ key: 'total_equity' }], right: [sub('owners_equity'), { key: 'nci' }], deduct: true },
        { left: [sub('owners_equity')], right: [{ key: 'capital_stock' }, { key: 'capital_surplus' }, { key: 'retained_earnings' }, { key: 'treasury_stock' }], rest: 'その他の資本の構成要素（差し引き）', deduct: true },
      ]
    : [
        { left: [{ key: 'total_equity' }], right: [sub('shareholders_equity'), { key: 'aoci' }, { key: 'subscription_rights' }, { key: 'nci' }], deduct: true },
        { left: [sub('shareholders_equity')], right: [{ key: 'capital_stock' }, { key: 'capital_surplus' }, { key: 'retained_earnings' }, { key: 'treasury_stock' }], deduct: true },
      ]
  return [
    ...assetEquations(period),
    { left: [{ key: 'total_assets' }], right: [{ key: 'total_liabilities' }, { key: 'total_equity' }], bridge: true },
    { left: [{ key: 'total_liabilities' }], right: [sub('current_liabilities'), sub('non_current_liabilities')] },
    { left: [sub('current_liabilities')], right: [{ key: 'payables' }, { key: 'short_debt' }], rest: 'その他の流動負債（差し引き）' },
    { left: [sub('non_current_liabilities')], right: [{ key: 'long_debt' }], rest: period.standard === 'ifrs' ? 'その他の非流動負債（差し引き）' : 'その他の固定負債（差し引き）' },
    ...equity,
  ]
}

const REQUIRED: Record<FlowStatement, FlowItemKey[]> = {
  pl: ['sales', 'profit'],
  cf: ['operating_cf', 'investing_cf', 'financing_cf', 'cash_begin', 'cash_end'],
  bs: ['total_assets', 'total_liabilities', 'total_equity'],
  turnover: ['total_assets', 'sales'],
}

const labelOf = (period: FlowPeriod, key: FlowItemKey, below: boolean) => {
  const item: { label: string; ifrs?: string; below?: string; ifrsBelow?: string } = FLOW_ITEMS[key]
  if (below && period.standard === 'ifrs' && item.ifrsBelow) return item.ifrsBelow
  if (below && item.below) return item.below
  return period.standard === 'ifrs' && item.ifrs ? item.ifrs : item.label
}

/** The smallest unit every value of the period is a whole number of (百万円 → 1e6), for rounding per line. */
function unitOf(period: FlowPeriod): number {
  const values = Object.values(period.items).flatMap((item) => (item.value != null && item.value !== 0 ? [Math.abs(item.value)] : []))
  for (const unit of [1e6, 1e3]) if (values.length > 0 && values.every((value) => value % unit === 0)) return unit
  return 1
}

/** Folds every missing subtotal, and those set aside, into the equations on its two sides. */
function fold(equations: Equation[], period: FlowPeriod, aside: FlowItemKey[]): Equation[] {
  let list = equations.map((equation) => ({ ...equation, left: [...equation.left], right: [...equation.right] }))
  for (;;) {
    const missing = list.flatMap((equation) => equation.right).find((term) => term.merge && (period.items[term.key].value == null || aside.includes(term.key)))
    if (!missing) return list
    const upper = list.find((equation) => equation.right.some((term) => term.key === missing.key))!
    const lower = list.find((equation) => equation.left.some((term) => term.key === missing.key))
    const at = upper.right.findIndex((term) => term.key === missing.key)
    upper.right.splice(at, 1)
    if (lower) {
      upper.left.push(...lower.left.filter((term) => term.key !== missing.key))
      // Its parts take its place (流動負債 missing: 仕入債務・借入金 before 固定負債).
      upper.right.splice(at, 0, ...lower.right)
      upper.rest = upper.rest ?? lower.rest
      upper.restSide = upper.restSide ?? lower.restSide
      upper.also = [...new Set([...(upper.also ?? []), ...(lower.also ?? [])])]
      upper.assets = upper.assets ?? lower.assets
      list = list.filter((equation) => equation !== lower)
    }
  }
}

/** Builds one diagram from equations; see the comment at the top of this file. */
/**
 * aside: filed items the diagram leaves out. A subtotal among them is folded into its neighbours (fold), or (pass) its
 * equations stay apart, each with its own rest, and what flows into it flows on to where it goes, in order.
 */
function build(statement: FlowStatement, period: FlowPeriod, equations: Equation[], aside: FlowItemKey[] = [], how: 'fold' | 'pass' = 'fold'): FlowDiagram {
  const missingTotal = REQUIRED[statement].filter((key) => period.items[key].value == null)
  if (missingTotal.length > 0) {
    return { statement, ok: false, reason: 'missing_total', detail: `本表に無い合計: ${missingTotal.map((key) => labelOf(period, key, false)).join('・')}` }
  }
  const unit = unitOf(period)
  const nodes = new Map<string, FlowNode>()
  const flowIn = new Map<string, number>()
  const flowOut = new Map<string, number>()
  const given = new Map<string, number>()
  const taken = new Map<string, number>()
  // Items below zero that no item above zero reaches (債務超過 holds all of them): drawn without a link.
  const unreached = new Set<string>()
  const links: FlowLink[] = []
  const rests: Extract<FlowDiagram, { ok: true }>['rests'] = []
  const node = (id: string, make: () => FlowNode) => nodes.get(id) ?? nodes.set(id, make()).get(id)!
  const link = (from: string, to: string, value: number, kind?: 'balance' | 'deduction') => {
    if (value <= 0) return
    links.push(kind ? { from, to, value, [kind]: true } : { from, to, value })
    const [outs, ins] = kind === 'deduction' ? [given, taken] : [flowOut, flowIn]
    outs.set(from, (outs.get(from) ?? 0) + value)
    ins.set(to, (ins.get(to) ?? 0) + value)
  }
  /** Fills the second list from the first in order (the first subtotal feeds the costs first, as in the mock). */
  type Placed = { id: string; amount: number }
  const fill = (from: Placed[], to: Placed[], kind?: 'balance' | 'deduction') => {
    for (let i = 0, j = 0; i < from.length && j < to.length;) {
      const amount = Math.min(from[i].amount, to[j].amount)
      link(from[i].id, to[j].id, amount, kind)
      from[i].amount -= amount
      to[j].amount -= amount
      if (from[i].amount === 0) i += 1
      if (to[j].amount === 0) j += 1
    }
  }

  for (const [index, equation] of fold(equations, period, how === 'fold' ? aside : []).entries()) {
    const leftSide: Placed[] = []
    const rightSide: Placed[] = []
    const place = (id: string, signed: number, onLeft: boolean) => {
      if (signed === 0) return
      ;((signed > 0) === onLeft ? leftSide : rightSide).push({ id, amount: Math.abs(signed) })
    }
    const addItem = (term: Term, onLeft: boolean) => {
      const value = period.items[term.key].value
      if (value == null) return
      const opposite = value < 0
      node(term.key, () => ({ id: term.key, label: labelOf(period, term.key, opposite), flow: 0, value: period.items[term.key], opposite }))
      place(term.key, value, onLeft)
    }
    const hubTerm = equation.hub === 'right' ? equation.right[0] : null
    const filed = (term: Term) => period.items[term.key].value != null
    // A breakdown the statement does not give at all (no 親会社株主・非支配 lines in standalone figures, no line
    // inside 投資CF) is left out: its total ends the diagram there, rather than one rest as large as the total.
    const breakdown = hubTerm ? [equation.left] : [equation.left, equation.right]
    if (breakdown.some((terms) => terms.length > 0 && !terms.some(filed))) continue
    equation.left.forEach((term) => addItem(term, true))
    equation.right.filter((term) => term !== hubTerm).forEach((term) => addItem(term, false))

    const sum = (terms: Term[]) => terms.reduce((total, term) => total + (period.items[term.key].value ?? 0), 0)
    const rest = sum(equation.left) - sum(equation.right)
    const absent = [...equation.left, ...equation.right].filter((term) => !filed(term))
    const filedCount = [...equation.left, ...equation.right].length - absent.length
    if (rest !== 0) {
      // Each line is rounded to the statement's unit on its own (百万円未満切り捨てなど).
      const rounding = Math.abs(rest) <= unit * filedCount
      if (equation.bridge && !rounding) {
        return { statement, ok: false, reason: 'not_balanced', detail: `総資産と負債・純資産の合計が ${rest} 円合わない` }
      }
      // A rest standing for costs only (原価・販管費 that the statement does not show) cannot be below zero, nor a
      // rest standing for gains only above it.
      const signs = new Set(absent.map((term) => term.sign ?? 'any'))
      const only = signs.size === 1 ? [...signs][0] : 'any'
      if (!rounding && absent.length > 0 && ((only === 'cost' && rest < 0) || (only === 'gain' && rest > 0))) {
        return { statement, ok: false, reason: 'impossible_rest', detail: `${absent.map((term) => labelOf(period, term.key, false)).join('・')}の差し引きが ${rest} 円で、符号が合わない` }
      }
      // The rest's own value: what the lines it stands for add up to on their side (other current assets above 0).
      const own = equation.restSide === 'left' ? -rest : rest
      const id = `${statement}_rest_${index}`
      const keys = new Set(absent.map((term) => term.key))
      // 売上原価・販管費を本表に出さない会社は「営業費用（差し引き）」の 1 本 (owner decision 2026-12-27).
      const costsOnly = keys.size === 2 && keys.has('cost_of_sales') && keys.has('sga') && !equation.also?.length
      const label = rounding ? '端数（差し引き）'
        : costsOnly ? '営業費用（差し引き）'
          : equation.rest ?? (absent.length === 1 ? `${labelOf(period, absent[0].key, false)}（差し引き）` : 'その他（差し引き）')
      const standsFor = [...new Set([...absent.map((term) => term.key), ...(rounding ? [] : equation.also ?? [])])]
      node(id, () => ({
        id, label, flow: 0, opposite: own < 0,
        value: { value: own, kind: 'difference', concepts: standsFor, documentId: period.documentId, publishedAt: period.publishedAt },
      }))
      place(id, own, equation.restSide === 'left')
      // What to say beside the rest: 持分法 not placed; an asset rest below zero holds lines that are deducted.
      const notes = [
        ...(standsFor.includes('equity_method') && !absent.some((term) => term.key === 'equity_method')
          ? [period.items.equity_method.value == null ? '持分法による損益（本表に行はあるが、読めていない）を含む'
            : `持分法による損益を含む（${period.items.operating_income.value == null ? '営業利益が本表に無く、置き場所を確かめられない'
              : '本表の並びと金額とで置き場所が食い違う'}ため、推測で分けていない）`] : []),
        ...(equation.assets && own < 0 ? [deductionNote(period.deductions.filter((item) => item.section === equation.assets).map((item) => item.line))] : []),
      ]
      rests.push({
        id, reason: rounding ? 'rounding' : absent.length > 0 ? 'not_filed' : 'other_lines', standsFor,
        unread: standsFor.filter((key) => period.items[key].kind === 'unread_line'), ...(notes.length > 0 ? { note: notes.join('。') } : {}),
      })
    }

    if (equation.hub) {
      const hubId = equation.hub === 'right' ? hubTerm!.key : equation.hub.id
      if (equation.hub !== 'right') {
        const label = equation.hub.label
        node(hubId, () => ({ id: hubId, label, flow: 0, value: null, opposite: false }))
      } else if (period.items[hubTerm!.key].value != null) {
        const value = period.items[hubTerm!.key].value!
        node(hubId, () => ({ id: hubId, label: labelOf(period, hubTerm!.key, false), flow: 0, value: period.items[hubTerm!.key], opposite: value < 0 }))
      }
      leftSide.forEach((term) => link(term.id, hubId, term.amount))
      rightSide.forEach((term) => link(hubId, term.id, term.amount))
    } else if (equation.deduct) {
      // The whole feeds the items above zero; what they hold beyond it goes to the items below zero. A whole below
      // zero (債務超過) feeds nothing here: it is on the left only as the balance with 総資産.
      const whole = equation.left[0]?.key
      const above = rightSide.filter((term) => term.id !== whole).map((term) => ({ ...term }))
      fill(leftSide.filter((term) => term.id === whole).map((term) => ({ ...term })), above)
      const below = leftSide.filter((term) => term.id !== whole).map((term) => ({ ...term }))
      fill(above.filter((term) => term.amount > 0), below, 'deduction')
      // One the items above zero run out before (資本金 50, 利益剰余金 −100, 自己株式 −50) is still an item: as tall as
      // its value, given nothing.
      for (const term of below) if (!taken.has(term.id)) { taken.set(term.id, 0); unreached.add(term.id) }
    } else {
      fill(leftSide.map((term) => ({ ...term })), rightSide.map((term) => ({ ...term })), equation.bridge ? 'balance' : undefined)
    }
  }

  // What goes into a node comes out of it; a node with links on one side only is where the diagram starts or ends.
  for (const item of nodes.values()) {
    const into = flowIn.get(item.id) ?? 0
    const out = flowOut.get(item.id) ?? 0
    if (into > 0 && out > 0 && into !== out) {
      return { statement, ok: false, reason: 'not_balanced', detail: `${item.label}に入る ${into} 円と出る ${out} 円が合わない` }
    }
    const gives = given.get(item.id) ?? 0
    const own = Math.abs(item.value?.value ?? 0)
    if ((gives > 0 && (out > 0 || into + gives !== own)) || (taken.get(item.id) ?? 0) > own) {
      return { statement, ok: false, reason: 'not_balanced', detail: `${item.label}の控除が値 ${own} 円と合わない` }
    }
    item.flow = gives > 0 || taken.has(item.id) ? own : Math.max(into, out)
  }
  for (const key of how === 'pass' ? aside : []) {
    const ins = links.filter((item) => item.to === key).map((item) => ({ ...item }))
    if (ins.length === 0 || !links.some((item) => item.from === key)) continue
    let i = 0
    links.splice(0, links.length, ...links.flatMap((item) => {
      if (item.to === key) return []
      if (item.from !== key) return [item]
      const through: FlowLink[] = []
      for (let left = item.value; left > 0 && i < ins.length;) {
        const amount = Math.min(left, ins[i].value)
        through.push({ from: ins[i].from, to: item.to, value: amount })
        left -= amount
        ins[i].value -= amount
        if (ins[i].value === 0) i += 1
      }
      return through
    }))
  }
  const used = new Set(links.flatMap((item) => [item.from, item.to]))
  const asideNodes = aside.flatMap((key) => {
    const value = period.items[key]
    return value.value == null || used.has(key) ? [] : [{ id: key, label: labelOf(period, key, value.value < 0), flow: 0, value, opposite: value.value < 0 }]
  })
  return { statement, ok: true, nodes: [...nodes.values()].filter((item) => used.has(item.id) || unreached.has(item.id)), links, rests, aside: asideNodes }
}

/** The P/L subtotals that are not bands when below zero (what flows into them goes on to where they go). */
const PL_SUBTOTALS: FlowItemKey[] = ['gross_profit', 'operating_income', 'ordinary_income', 'profit_before_tax']

export function plDiagram(period: FlowPeriod) {
  const i = period.items
  const loss = (i.profit.value ?? 0) < 0
  const equations = plEquations(period).filter((equation) => !(loss && equation.left[0].key === 'profit'))
  const folded = PL_SUBTOTALS.filter((key) => (i[key].value ?? 0) < 0)
  return build('pl', period, equations, [...folded, ...(loss ? ['owners_profit', 'nci_profit'] as FlowItemKey[] : [])], 'pass')
}

export const cfDiagram = (period: FlowPeriod) => build('cf', period, CF_EQUATIONS)

export function bsDiagram(period: FlowPeriod) {
  // 純資産 fills 株主資本 (IFRS: 親会社の所有者に帰属する持分) first. When it cannot fill it (an item beside it is
  // below zero by more than the others above zero hold, 債務超過), or 株主資本 is below zero, 株主資本 is folded:
  // only items without parts give to those below zero (one with parts would give more than it holds).
  const whole = period.items[period.standard === 'ifrs' ? 'owners_equity' : 'shareholders_equity']
  const total = period.items.total_equity.value
  const folded = whole.value != null && total != null && (whole.value < 0 || total < whole.value)
  return build('bs', period, bsEquations(period), folded ? [period.standard === 'ifrs' ? 'owners_equity' : 'shareholders_equity'] : [])
}

/** The assets and the sales beside each other (the mock's 資産の回転): what was held, and what it sold. */
export function turnoverDiagram(period: FlowPeriod): FlowDiagram & { ratios: Record<'totalAssets' | 'receivables' | 'inventories' | 'ppe', number | null> } {
  const i = period.items
  const diagram = build('turnover', period, [
    ...assetEquations(period),
    {
      left: [{ key: 'sales' }, ...(operatingRevenueBesideSales(period) ? [{ key: 'operating_revenue' } as Term] : [])],
      right: [cost('cost_of_sales'), cost('sga'), { key: 'operating_income' }], rest: 'その他（差し引き）',
    },
  ])
  const ratio = (a: number | null, b: number | null) => (a != null && b != null && b > 0 ? a / b : null)
  return {
    ...diagram,
    ratios: {
      totalAssets: ratio(i.sales.value, i.total_assets.value),
      receivables: ratio(i.sales.value, i.receivables.value),
      inventories: ratio(i.cost_of_sales.value, i.inventories.value),
      ppe: ratio(i.sales.value, i.ppe.value),
    },
  }
}

export interface FlowCrossCheck {
  key: 'retained' | 'cash' | 'fixed_assets' | 'debt' | 'working_capital'
  label: string
  /** From the P/L and C/F. */
  computed: number | null
  /** The movement on the balance sheet (this period's end less the period before, same filing). */
  balanceSheet: number | null
  difference: number | null
}

/** The mock's 3表のつながりの照合: the differences are shown, never hidden. */
export function crossChecks(period: FlowPeriod, before: FlowPeriod | null): FlowCrossCheck[] {
  const v = (key: FlowItemKey, from: FlowPeriod | null = period) => from?.items[key].value ?? null
  const all = (...values: Array<number | null>) => values.every((value) => value != null)
  const move = (key: FlowItemKey) => (all(v(key), v(key, before)) ? v(key)! - v(key, before)! : null)
  const add = (...values: Array<number | null>) => (all(...values) ? values.reduce<number>((sum, value) => sum + value!, 0) : null)
  const row = (key: FlowCrossCheck['key'], label: string, computed: number | null, balanceSheet: number | null): FlowCrossCheck => ({
    key, label, computed, balanceSheet, difference: computed != null && balanceSheet != null ? balanceSheet - computed : null,
  })
  const debt = (from: FlowPeriod | null) => (from ? add(from.items.short_debt.value, from.items.long_debt.value) : null)
  const debtNow = debt(period)
  const debtBefore = debt(before)
  // Standalone figures have no 親会社株主・非支配 lines: the whole profit is the company's own.
  const ownersProfit = v('owners_profit') ?? (v('nci_profit') == null ? v('profit') : null)
  return [
    row('retained', '親会社株主に帰属する当期純利益 ＋ 配当の支払い ＝ 利益剰余金の増減', add(ownersProfit, v('dividends')), move('retained_earnings')),
    row('cash', '営業CF ＋ 投資CF ＋ 財務CF ＋ 為替の影響など ＝ 現金の増減',
      add(v('operating_cf'), v('investing_cf'), v('financing_cf'), v('fx') ?? 0, v('other_cash_changes') ?? 0),
      all(v('cash_end'), v('cash_begin')) ? v('cash_end')! - v('cash_begin')! : null),
    row('fixed_assets', '設備投資 − 減価償却費 ＝ 有形・無形固定資産の増減', all(v('capex'), v('depreciation')) ? -v('capex')! - v('depreciation')! : null,
      add(move('ppe'), move('intangible'))),
    row('debt', '借入の増減 ＝ 借入金など（流動・固定）の増減', v('borrowings'), debtNow != null && debtBefore != null ? debtNow - debtBefore : null),
    row('working_capital', '運転資本の増減（C/F）＝ 債権・在庫・仕入債務の動き', add(v('change_receivables'), v('change_inventories'), v('change_payables')),
      all(move('receivables'), move('inventories'), move('payables')) ? -move('receivables')! - move('inventories')! + move('payables')! : null),
  ]
}

const COMPARE_ROWS: Record<'pl' | 'cf' | 'bs', FlowItemKey[]> = {
  pl: ['cost_of_sales', 'sga', 'operating_income', 'non_operating_income', 'non_operating_expenses', 'finance_income', 'finance_costs', 'income_tax', 'profit'],
  cf: ['operating_cf', 'depreciation', 'change_receivables', 'change_inventories', 'change_payables', 'capex', 'investing_cf', 'borrowings', 'dividends', 'treasury_purchase', 'financing_cf'],
  bs: ['cash', 'receivables', 'inventories', 'ppe', 'intangible', 'goodwill', 'payables', 'short_debt', 'long_debt', 'total_equity'],
}

export interface FlowComparison {
  statement: 'pl' | 'cf' | 'bs'
  /** Shares of sales (P/L, C/F) or total assets (B/S), in percent; null (「—」) when a statement has no such line. */
  rows: Array<{ key: FlowItemKey; a: number | null; b: number | null; difference: number | null; includesOther: { a: boolean; b: boolean } }>
  indicators: Array<{ key: string; label: string; unit: '%' | '回' | '日'; a: number | null; b: number | null }>
  /** The two use different accounting standards (のれんの償却、営業利益の範囲が違う). */
  standardsDiffer: boolean
  reason: string | null
}

/** Two periods of one company, or one period of two companies: what differs most, in shares of the base. */
export function compareFlows(a: FlowPeriod, b: FlowPeriod, statement: 'pl' | 'cf' | 'bs'): FlowComparison {
  const base: FlowItemKey = statement === 'bs' ? 'total_assets' : 'sales'
  const share = (period: FlowPeriod, key: FlowItemKey) => {
    const value = period.items[key].value
    const whole = period.items[base].value
    return value != null && whole != null && whole > 0 ? (value / whole) * 100 : null
  }
  const ratio = (period: FlowPeriod, top: number | null, bottom: FlowItemKey, scale = 100) => {
    const value = period.items[bottom].value
    return top != null && value != null && value > 0 ? (top / value) * scale : null
  }
  const metrics = (period: FlowPeriod) => {
    const i = period.items
    const days = period.days
    return [
      ratio(period, i.operating_income.value, 'sales'),
      ratio(period, i.cost_of_sales.value, 'sales'),
      ratio(period, i.sga.value, 'sales'),
      ratio(period, i.total_equity.value, 'total_assets'),
      ratio(period, i.operating_cf.value != null && i.capex.value != null ? i.operating_cf.value + i.capex.value : null, 'sales'),
      ratio(period, i.sales.value, 'total_assets', 1),
      days.receivables != null && days.inventories != null && days.payables != null ? days.inventories + days.receivables - days.payables : null,
    ]
  }
  const labels: Array<[string, string, '%' | '回' | '日']> = [
    ['operating_margin', '営業利益率', '%'], ['cost_ratio', '売上原価率', '%'], ['sga_ratio', '販管費率', '%'],
    ['net_assets_ratio', '純資産 ÷ 総資産', '%'], ['fcf_margin', '（営業CF − 設備投資）÷ 売上高', '%'],
    ['asset_turnover', '総資産回転率', '回'], ['cash_conversion_days', '現金化の日数', '日'],
  ]
  const ma = metrics(a)
  const mb = metrics(b)
  const rows = COMPARE_ROWS[statement].map((key) => {
    const x = share(a, key)
    const y = share(b, key)
    return { key, a: x, b: y, difference: x != null && y != null ? x - y : null, includesOther: { a: !!a.items[key].includesOther, b: !!b.items[key].includesOther } }
  }).sort((p, q) => {
    // Largest difference first; rows one side lacks (「—」) last.
    if (p.difference == null || q.difference == null) return (p.difference == null ? 1 : 0) - (q.difference == null ? 1 : 0)
    return Math.abs(q.difference) - Math.abs(p.difference)
  })
  return {
    statement,
    rows,
    indicators: labels.map(([key, label, unit], index) => ({ key, label, unit, a: ma[index], b: mb[index] })),
    standardsDiffer: a.standard !== b.standard,
    reason: a.items[base].value == null || b.items[base].value == null ? `${labelOf(a, base, false)}が本表に無いので割合を出せない` : null,
  }
}
