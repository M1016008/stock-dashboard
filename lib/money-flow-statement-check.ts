import type { DetailedFinancialMetric } from '@/lib/detailed-financial-foundation'
import type { XbrlFact } from '@/lib/edinet-xbrl-facts'
import type { ConsolidationScope } from '@/lib/financial-foundation'
import { tradeTotal, tradeTurnoverDays, TRADE_PARTS, type TradeLine, type TradeSide, type TradeTotal } from '@/lib/money-flow-trade-totals'

/**
 * Whether what the money-flow diagrams take from a filing is made of the lines of its statements (お金の流れ PR-B,
 * owner decision 2026-12-27, B-1). A job run after the ingestion reads the kept presentation and label linkbases
 * (`<doc>.pre.xml.gz`, `<doc>.lab.xml.gz`) and stores the result as a checkpoint; pages and APIs read only that,
 * never the kept files. Turnover days are given only for a side whose check matched.
 */
export const MONEY_FLOW_STATEMENT_CHECK_VERSION = 'money-flow-statement-check-v1'
export const MONEY_FLOW_STATEMENT_CHECK_TYPE = 'money_flow_statement_check'

export type StatementKind = 'balance_sheet' | 'income' | 'cash_flows'

// The statement roles of the 149 kept filings (Japanese GAAP and IFRS, consolidated and standalone). A filing laid
// out under another role has no statement here, so nothing of it counts as checked.
const STATEMENT_ROLES: Record<StatementKind, RegExp> = {
  balance_sheet: /^rol_(?:Consolidated)?(?:BalanceSheet|StatementOfFinancialPositionIFRS)$/,
  income: /^rol_(?:Consolidated)?(?:StatementOfIncome|StatementOfProfitOrLossIFRS|StatementOfComprehensiveIncome(?:IFRS|SingleStatementIFRS)?)$/,
  cash_flows: /^rol_(?:Consolidated)?(?:StatementOfCashFlows-indirect|StatementOfCashFlowsIFRS)$/,
}
const KINDS = Object.keys(STATEMENT_ROLES) as StatementKind[]
// Elements of the EDINET taxonomies the parser reads; any other prefix is the company's own.
const STANDARD_ID = /^(?:jppfs_cor|jpigp_cor|jpcrp_cor)_(.+)$/

/** The lines of one scope's statements. */
export interface ScopeStatements {
  /** Standard elements (local names) on each statement. */
  standard: Record<StatementKind, Set<string>>
  /** The company's own elements on the balance sheet (ids as in the linkbase). */
  companyBalanceSheet: Set<string>
}

const emptyScope = (): ScopeStatements => ({
  standard: { balance_sheet: new Set(), income: new Set(), cash_flows: new Set() },
  companyBalanceSheet: new Set(),
})

function attribute(tag: string, name: string): string | null {
  return tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1] ?? null
}

/** The statements of a presentation linkbase, by scope; a scope without any statement role is left out. */
export function readStatementLines(preXml: string): Partial<Record<ConsolidationScope, ScopeStatements>> {
  const out: Partial<Record<ConsolidationScope, ScopeStatements>> = {}
  for (const link of preXml.split(/<link:presentationLink\b/).slice(1)) {
    const role = (attribute(link.slice(0, link.indexOf('>')), 'xlink:role') ?? '').split('/').at(-1) ?? ''
    const kind = KINDS.find((item) => STATEMENT_ROLES[item].test(role))
    if (!kind) continue
    const scope: ConsolidationScope = role.startsWith('rol_Consolidated') ? 'consolidated' : 'standalone'
    const lines = out[scope] ??= emptyScope()
    const body = link.slice(0, link.indexOf('</link:presentationLink>') >>> 0)
    for (const loc of body.match(/<link:loc\b[^>]*>/g) ?? []) {
      const id = (attribute(loc, 'xlink:href') ?? '').split('#')[1]
      if (!id) continue
      const standard = id.match(STANDARD_ID)?.[1]
      if (standard) lines.standard[kind].add(standard)
      else if (kind === 'balance_sheet') lines.companyBalanceSheet.add(id)
    }
  }
  return out
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const decode = (text: string) => text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, code: string) => (
  code[0] === '#' ? String.fromCodePoint(code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1))) : ENTITIES[code.toLowerCase()]
))

/** The Japanese standard labels of a filing's own elements (label linkbase), by element id. */
export function readCompanyLabels(labXml: string): Map<string, string> {
  const locs = new Map<string, string>()
  for (const tag of labXml.match(/<link:loc\b[^>]*>/g) ?? []) {
    const id = (attribute(tag, 'xlink:href') ?? '').split('#')[1]
    const label = attribute(tag, 'xlink:label')
    if (id && label) locs.set(label, id)
  }
  const texts = new Map<string, string>()
  for (const match of labXml.matchAll(/<link:label\b([^>]*)>([^<]*)<\/link:label>/g)) {
    const tag = ` ${match[1]}`
    if (attribute(tag, 'xlink:role') !== 'http://www.xbrl.org/2003/role/label') continue
    const lang = attribute(tag, 'xml:lang')
    const key = attribute(tag, 'xlink:label')
    if (key && (!lang || lang === 'ja')) texts.set(key, decode(match[2]).trim())
  }
  const out = new Map<string, string>()
  for (const tag of labXml.match(/<link:labelArc\b[^>]*>/g) ?? []) {
    const id = locs.get(attribute(tag, 'xlink:from') ?? '')
    const text = texts.get(attribute(tag, 'xlink:to') ?? '')
    if (id && text) out.set(id, text)
  }
  return out
}

// A company's own balance-sheet line that reads as a trade receivable or payable (as in the 149 kept filings:
// 完成工事未収入金及び契約資産, 受取手形、営業未収金及び契約資産, 売上債権及び契約資産, …).
const OWN_TRADE_LABEL: Record<TradeSide, RegExp> = {
  receivables: /(売掛|受取手形|営業未収|完成工事未収|契約資産|電子記録債権|営業債権|売上債権)/,
  payables: /(買掛|支払手形|工事未払|営業未払|電子記録債務|営業債務|仕入債務)/,
}
const WHOLE: Record<TradeSide, DetailedFinancialMetric> = { receivables: 'accounts_receivable', payables: 'accounts_payable' }

// Inventories (owner decision 2026-12-27: totals of the breakdowns too). The balance-sheet lines the parser reads,
// and what any inventory line looks like: on the 149 balance sheets also 商品, 製品, 貯蔵品, 原材料, 未成工事支出金,
// 販売用不動産, その他の棚卸資産, which it does not read. A line that looks like one and is not read leaves the
// total partial; so does an own line labelled as one (製品及び半製品, 商品), but not a provision (商品保証引当金).
const INVENTORY_READ: Record<string, DetailedFinancialMetric> = {
  InventoriesCAIFRS: 'inventories', Inventories: 'inventories', MerchandiseAndFinishedGoods: 'merchandise_and_finished_goods',
  WorkInProcess: 'work_in_process', RawMaterialsAndSupplies: 'raw_materials_and_supplies',
}
const INVENTORY_WHOLE = new Set(['InventoriesCAIFRS', 'Inventories'])
const INVENTORY_LIKE = /(Inventor|Merchandise|FinishedGoods|WorkInProcess|RawMaterial|Supplies|CostsOnUncompleted|RealEstateForSale)/
const OWN_INVENTORY_LABEL = /(棚卸資産|商品|製品|仕掛品|原材料|貯蔵品|未成工事支出金|販売用不動産)/

export interface CheckFact {
  metric: DetailedFinancialMetric
  value: number
  sourceConcept: string
  periodEnd: string
  consolidationScope: ConsolidationScope
  derivationMethod: string | null
}

export interface TradeCheck {
  /**
   * matched: every element of the whole is a balance-sheet line and no own line of the side has a value;
   * not_on_statement: an element of the whole is not on the balance sheet (a note); own_line: the balance sheet
   * has an own line of the side with a value; no_statement: there is no balance sheet for the scope;
   * nothing_read: no whole is made (no line, or partial in every period).
   */
  status: 'matched' | 'not_on_statement' | 'own_line' | 'no_statement' | 'nothing_read'
  elements: string[]
  notOnStatement: string[]
  ownLines: Array<{ id: string; label: string }>
}

export interface InventoryCheck {
  /**
   * matched: every inventory line of the balance sheet is one the parser reads; unread_line: a line that looks like
   * one is not read (standard or own); whole_and_parts: the whole line and lines of its breakdown are both there;
   * no_statement: no balance sheet for the scope; no_line: the balance sheet has no inventory line.
   */
  status: 'matched' | 'unread_line' | 'whole_and_parts' | 'no_statement' | 'no_line'
  /** The read lines on the balance sheet (elements). */
  elements: string[]
  unread: string[]
  ownLines: Array<{ id: string; label: string }>
}

export interface ScopeCheck {
  statements: Record<StatementKind, boolean>
  trade: Record<TradeSide, TradeCheck>
  inventories: InventoryCheck
  /** Values read from an element on none of the scope's statements (a note, a table of key figures). */
  notOnStatement: Array<{ metric: DetailedFinancialMetric; element: string }>
}

export interface StatementCheckResult {
  version: typeof MONEY_FLOW_STATEMENT_CHECK_VERSION
  scopes: Partial<Record<ConsolidationScope, ScopeCheck>>
}

const localName = (concept: string) => concept.split(':').at(-1) ?? concept
// A company's own element id in a linkbase: <prefix>_<EDINET code>_<name> (jpcrp030000-asr_E00109-000_X).
const ownName = (id: string) => id.replace(/^[^_]+_[^_]+_/, '')

/** Names of the elements with a value other than 0 in a context of each scope with no axis but consolidation. */
export function elementsWithValue(facts: readonly XbrlFact[]): Record<ConsolidationScope, Set<string>> {
  const out: Record<ConsolidationScope, Set<string>> = { consolidated: new Set(), standalone: new Set() }
  for (const fact of facts) {
    const context = fact.context
    if (fact.numericValue == null || fact.numericValue === 0 || !context) continue
    if (context.dimensions.some((item) => !/ConsolidatedOrNonConsolidatedAxis$/.test(item.dimension))) continue
    if (context.consolidation === 'consolidated') out.consolidated.add(fact.localName)
    else if (context.consolidation === 'non_consolidated') out.standalone.add(fact.localName)
  }
  return out
}

/**
 * The check of one document: its facts as stored, the statements of its presentation linkbase, its own labels,
 * and the names of the elements with a value other than 0 in each scope (`elementsWithValue`).
 */
export function checkMoneyFlowStatements(input: {
  facts: CheckFact[]
  statements: Partial<Record<ConsolidationScope, ScopeStatements>>
  labels: Map<string, string>
  ownElementsWithValue: Record<ConsolidationScope, Set<string>>
}): StatementCheckResult {
  const scopes: StatementCheckResult['scopes'] = {}
  for (const scope of ['consolidated', 'standalone'] as const) {
    const facts = input.facts.filter((fact) => fact.consolidationScope === scope)
    if (facts.length === 0) continue
    const lines = input.statements[scope] ?? emptyScope()
    const onAny = (concept: string) => KINDS.some((kind) => lines.standard[kind].has(localName(concept)))
    const trade = {} as Record<TradeSide, TradeCheck>
    for (const side of ['receivables', 'payables'] as const) {
      const used = new Set<string>()
      for (const periodEnd of new Set(facts.map((fact) => fact.periodEnd))) {
        const metrics = [WHOLE[side], ...TRADE_PARTS[side]]
        const read: Partial<Record<DetailedFinancialMetric, TradeLine>> = {}
        for (const fact of facts) {
          if (fact.periodEnd === periodEnd && metrics.includes(fact.metric)) read[fact.metric] = { value: fact.value, sourceConcept: fact.sourceConcept }
        }
        const total = tradeTotal(side, read)
        if (total.status !== 'complete' || !total.whole) continue
        for (const line of [total.whole, ...total.parts]) used.add(localName(line.sourceConcept))
      }
      const elements = [...used].sort()
      const notOnStatement = elements.filter((element) => !lines.standard.balance_sheet.has(element))
      const ownLines = [...lines.companyBalanceSheet]
        .filter((id) => input.ownElementsWithValue[scope].has(ownName(id)) && OWN_TRADE_LABEL[side].test(input.labels.get(id) ?? ''))
        .map((id) => ({ id, label: input.labels.get(id) ?? '' }))
      const status: TradeCheck['status'] = lines.standard.balance_sheet.size === 0 ? 'no_statement'
        : elements.length === 0 ? 'nothing_read'
          : notOnStatement.length > 0 ? 'not_on_statement'
            : ownLines.length > 0 ? 'own_line' : 'matched'
      trade[side] = { status, elements, notOnStatement, ownLines }
    }
    const balanceSheet = [...lines.standard.balance_sheet].filter((name) => INVENTORY_LIKE.test(name)).sort()
    const inventoryElements = balanceSheet.filter((name) => name in INVENTORY_READ)
    const unread = balanceSheet.filter((name) => !(name in INVENTORY_READ))
    const ownInventory = [...lines.companyBalanceSheet].map((id) => ({ id, label: input.labels.get(id) ?? '' }))
      .filter(({ id, label }) => input.ownElementsWithValue[scope].has(ownName(id)) && OWN_INVENTORY_LABEL.test(label) && !label.includes('引当金'))
    const inventories: InventoryCheck = {
      status: lines.standard.balance_sheet.size === 0 ? 'no_statement'
        : unread.length > 0 || ownInventory.length > 0 ? 'unread_line'
          : inventoryElements.length === 0 ? 'no_line'
            : inventoryElements.some((name) => INVENTORY_WHOLE.has(name)) && inventoryElements.length > 1 ? 'whole_and_parts' : 'matched',
      elements: inventoryElements, unread, ownLines: ownInventory,
    }
    const notOnStatement = new Map<string, { metric: DetailedFinancialMetric; element: string }>()
    for (const fact of facts) {
      // A value the parser adds up has its parts' elements, not one of its own.
      if (fact.derivationMethod || onAny(fact.sourceConcept)) continue
      const element = localName(fact.sourceConcept)
      notOnStatement.set(`${fact.metric}|${element}`, { metric: fact.metric, element })
    }
    scopes[scope] = {
      statements: Object.fromEntries(KINDS.map((kind) => [kind, lines.standard[kind].size > 0])) as Record<StatementKind, boolean>,
      trade,
      inventories,
      notOnStatement: [...notOnStatement.values()].sort((a, b) => a.metric.localeCompare(b.metric)),
    }
  }
  return { version: MONEY_FLOW_STATEMENT_CHECK_VERSION, scopes }
}

/** Turnover days need a complete whole and a matched check of the side in the same scope. */
export function tradeCheckAllowsTurnover(check: StatementCheckResult | null, scope: ConsolidationScope, side: TradeSide): boolean {
  return check?.version === MONEY_FLOW_STATEMENT_CHECK_VERSION && check.scopes[scope]?.trade[side].status === 'matched'
}

// The year's flow a side is measured against: the statement's sales line (read from the filing itself, v5) for
// receivables, cost of sales for payables (owner decision 2026-12-27: each period's figures from the same filing).
export const TURNOVER_FLOW: Record<TradeSide, DetailedFinancialMetric> = { receivables: 'filed_revenue', payables: 'cost_of_sales' }

export interface TurnoverFact extends CheckFact {
  periodStart: string | null
}

export interface TradeTurnover {
  periodEnd: string
  side: TradeSide
  total: TradeTotal
  /** The flow of the year ending at periodEnd, and the days of that year (a period of other length is used as filed). */
  flow: { metric: DetailedFinancialMetric; value: number; sourceConcept: string; days: number } | null
  days: number | null
  /**
   * Why there are no days: the total is not complete, the side did not match the statement check, the flow was read
   * from an element on none of the statements, or there is no positive flow of the year.
   */
  reason: 'total_not_complete' | 'not_checked' | 'flow_not_on_statement' | 'no_flow' | null
}

const DAY = 24 * 60 * 60 * 1000
const periodDays = (start: string | null, end: string) => {
  if (!start) return null
  const days = Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / DAY) + 1
  return Number.isFinite(days) && days > 0 ? days : null
}

/**
 * The trade totals and turnover days of one filing in one scope, for each period it reports: the total at the
 * period's end and the flow of the year ending then, both from this filing. Days only for a complete total whose
 * side matched the statement check, and a flow of the same accounting standard as the whole line, read from a
 * statement. The standard is told by the element, as tradeTotal does: the stored accountingStandard of an older
 * metric in the standalone statements of an IFRS filer is the filing's (IFRS) even for a Japanese GAAP line
 * (S100YD7J: jppfs_cor:CostOfSales stored as IFRS).
 */
export function filingTradeTurnover(facts: TurnoverFact[], scope: ConsolidationScope, check: StatementCheckResult | null): TradeTurnover[] {
  const own = facts.filter((fact) => fact.consolidationScope === scope)
  const out: TradeTurnover[] = []
  for (const periodEnd of [...new Set(own.map((fact) => fact.periodEnd))].sort().reverse()) {
    for (const side of ['receivables', 'payables'] as const) {
      const lines: Partial<Record<DetailedFinancialMetric, TradeLine>> = {}
      for (const fact of own) {
        if (fact.periodEnd === periodEnd && (fact.metric === WHOLE[side] || TRADE_PARTS[side].includes(fact.metric))) {
          lines[fact.metric] = { value: fact.value, sourceConcept: fact.sourceConcept }
        }
      }
      const total = tradeTotal(side, lines)
      if (total.status === 'none') continue
      const ifrs = total.whole != null && localName(total.whole.sourceConcept).endsWith('IFRS')
      const flowFact = own.find((fact) => fact.periodEnd === periodEnd && fact.metric === TURNOVER_FLOW[side]
        && localName(fact.sourceConcept).endsWith('IFRS') === ifrs)
      const days = flowFact ? periodDays(flowFact.periodStart, flowFact.periodEnd) : null
      const flow = flowFact && days ? { metric: flowFact.metric, value: flowFact.value, sourceConcept: flowFact.sourceConcept, days } : null
      const reason: TradeTurnover['reason'] = total.status !== 'complete' ? 'total_not_complete'
        : !tradeCheckAllowsTurnover(check, scope, side) ? 'not_checked'
          : !flow || flow.value <= 0 ? 'no_flow'
            : check!.scopes[scope]!.notOnStatement.some((item) => item.metric === flow.metric && item.element === localName(flow.sourceConcept))
              ? 'flow_not_on_statement' : null
      out.push({ periodEnd, side, total, flow, days: reason ? null : tradeTurnoverDays(total, flow!.value, flow!.days), reason })
    }
  }
  return out
}

export interface InventoryTotal {
  periodEnd: string
  status: 'complete' | 'partial' | 'none'
  value: number | null
  /** The balance-sheet lines added up (complete), each with its element. */
  lines: Array<{ metric: DetailedFinancialMetric; sourceConcept: string; value: number }>
  /** Read lines of the balance sheet with no value at this period end (left blank in that column). */
  blank: string[]
  /** Why partial: the statement check did not match (its status), or there is no check. */
  reason: InventoryCheck['status'] | 'not_checked' | null
}

/**
 * Inventories as a whole for each period of one filing and scope: the balance sheet's inventory lines added up,
 * only when the check found every one of them read. A line read from a note (the breakdown of 棚卸資産 beside its
 * whole line) is not on the balance sheet and is not added.
 */
export function filingInventoryTotals(facts: CheckFact[], scope: ConsolidationScope, check: StatementCheckResult | null): InventoryTotal[] {
  const own = facts.filter((fact) => fact.consolidationScope === scope)
  const inventory = check?.version === MONEY_FLOW_STATEMENT_CHECK_VERSION ? check.scopes[scope]?.inventories ?? null : null
  const periods = [...new Set(own.map((fact) => fact.periodEnd))].sort().reverse()
  return periods.flatMap((periodEnd): InventoryTotal[] => {
    if (!inventory || inventory.status !== 'matched') {
      if (inventory?.status === 'no_line') return []
      return [{ periodEnd, status: 'partial', value: null, lines: [], blank: [], reason: inventory?.status ?? 'not_checked' }]
    }
    const lines = inventory.elements.flatMap((element) => {
      const fact = own.find((item) => item.periodEnd === periodEnd && item.metric === INVENTORY_READ[element] && localName(item.sourceConcept) === element)
      return fact ? [{ metric: fact.metric, sourceConcept: fact.sourceConcept, value: fact.value }] : []
    })
    const blank = inventory.elements.filter((element) => !lines.some((line) => localName(line.sourceConcept) === element))
    if (lines.length === 0) return [{ periodEnd, status: 'none', value: null, lines: [], blank, reason: null }]
    return [{ periodEnd, status: 'complete', value: lines.reduce((sum, line) => sum + line.value, 0), lines, blank, reason: null }]
  })
}
