import { detailedFactIdOf, type DetailedFinancialFact, type DetailedFinancialMetric } from '@/lib/detailed-financial-foundation'
import type { XbrlFact } from '@/lib/edinet-xbrl-facts'
import type { ConsolidationScope } from '@/lib/financial-foundation'
import { tradeTotal, tradeTurnoverDays, TRADE_PARTS, type TradeLine, type TradeSide, type TradeTotal } from '@/lib/money-flow-trade-totals'

/**
 * Whether what the money-flow diagrams take from a filing is made of the lines of its statements (お金の流れ PR-B,
 * owner decision 2026-12-27, B-1). A job run after the ingestion reads the kept presentation and label linkbases
 * (`<doc>.pre.xml.gz`, `<doc>.lab.xml.gz`) and stores the result as a checkpoint; pages and APIs read only that,
 * never the kept files. Turnover days are given only for a side whose check matched.
 */
export const MONEY_FLOW_STATEMENT_CHECK_VERSION = 'money-flow-statement-check-v2'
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
  /** The company's own elements on the other statements (ids). */
  company?: Partial<Record<'income' | 'cash_flows', Set<string>>>
  /** Each statement's lines in the order it shows them: standard local names, own ids. */
  order?: Partial<Record<StatementKind, string[]>>
}

const emptyScope = (): ScopeStatements => ({
  standard: { balance_sheet: new Set(), income: new Set(), cash_flows: new Set() },
  companyBalanceSheet: new Set(), company: { income: new Set(), cash_flows: new Set() }, order: {},
})

function attribute(tag: string, name: string): string | null {
  return tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1] ?? null
}

/**
 * The lines of one presentation link in the order shown: depth first, children by their order attribute. A filing
 * names one concept by two locators (one an arc starts from, one it ends at), so the tree is the concepts'.
 */
function shownOrder(body: string): string[] {
  const conceptOf = new Map<string, string>()
  for (const loc of body.match(/<link:loc\b[^>]*>/g) ?? []) {
    const label = attribute(loc, 'xlink:label')
    const id = (attribute(loc, 'xlink:href') ?? '').split('#')[1]
    if (label && id) conceptOf.set(label, id)
  }
  const children = new Map<string, Array<{ to: string; order: number }>>()
  const below = new Set<string>()
  for (const arc of body.match(/<link:presentationArc\b[^>]*>/g) ?? []) {
    const [from, to] = [conceptOf.get(attribute(arc, 'xlink:from') ?? ''), conceptOf.get(attribute(arc, 'xlink:to') ?? '')]
    if (!from || !to) continue
    const list = children.get(from) ?? children.set(from, []).get(from)!
    list.push({ to, order: Number(attribute(arc, 'order') ?? 0) })
    below.add(to)
  }
  const out: string[] = []
  const seen = new Set<string>()
  const visit = (id: string) => {
    if (seen.has(id)) return
    seen.add(id)
    out.push(id.match(STANDARD_ID)?.[1] ?? id)
    for (const child of [...(children.get(id) ?? [])].sort((a, b) => a.order - b.order)) visit(child.to)
  }
  const concepts = [...new Set(conceptOf.values())]
  for (const id of concepts) if (!below.has(id)) visit(id)
  for (const id of concepts) visit(id)
  return out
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
      else lines.company![kind]!.add(id)
    }
    // A statement in two links (a P/L and a statement of comprehensive income) is shown in that order.
    lines.order![kind] = [...(lines.order![kind] ?? []), ...shownOrder(body)]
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

// Inventories (owner decision 2026-12-27: totals of the breakdowns too). The balance-sheet lines the parser reads
// (version 6 added 商品, 製品, 原材料, 貯蔵品, 未成工事支出金, 販売用不動産, その他の棚卸資産: owner decision
// 2026-12-28), and what any inventory line looks like. A line that looks like one and is not read leaves the total
// partial; so does an own line labelled as one (製品及び半製品, 商品), but not a provision (商品保証引当金).
const INVENTORY_READ: Record<string, DetailedFinancialMetric> = {
  InventoriesCAIFRS: 'inventories', Inventories: 'inventories', MerchandiseAndFinishedGoods: 'merchandise_and_finished_goods',
  WorkInProcess: 'work_in_process', RawMaterialsAndSupplies: 'raw_materials_and_supplies',
  Merchandise: 'merchandise', FinishedGoods: 'finished_goods', RawMaterials: 'raw_materials', Supplies: 'supplies',
  CostsOnUncompletedConstructionContractsCNS: 'costs_on_uncompleted_construction_contracts',
  RawMaterialsAndSuppliesCNS: 'raw_materials_and_supplies_construction', RealEstateForSale: 'real_estate_for_sale',
  RealEstateForSaleInProcess: 'real_estate_for_sale_in_process', RealEstateForSaleCNS: 'real_estate_for_sale_construction',
  OtherInventories: 'other_inventories',
}
const INVENTORY_WHOLE = new Set(['InventoriesCAIFRS', 'Inventories'])
const INVENTORY_LIKE = /(Inventor|Merchandise|FinishedGoods|WorkInProcess|RawMaterial|Supplies|CostsOnUncompleted|RealEstateForSale)/
const OWN_INVENTORY_LABEL = /(棚卸資産|商品|製品|仕掛品|原材料|貯蔵品|未成工事支出金|販売用不動産)/

/**
 * What a line of each item of the diagrams looks like on its statement, to tell 「本表に記載なし」 from 「本表に行は
 * あるが、読めていない」 (owner decision 2026-12-28): standard element names; the company's own elements by name or
 * Japanese label. Made from the lines of the 149 kept filings (on 2026-12-28: 営業費用 as one line in place of 売上原価
 * and 販管費, その他の無形資産 for 無形資産, an own 持分法 line, 売上債権及び契約資産, …). Only lines with a value count.
 */
const ITEM_LINES: Record<string, [StatementKind, RegExp, RegExp]> = {
  sales: ['income', /^(NetSales|Revenue|OperatingRevenue|Sales)|OperatingRevenue[A-Z]{3}$|BusinessRevenue/, /(売上高|売上収益|営業収益|営業収入)/],
  cost_of_sales: ['income', /^CostOf|OperatingCost|OperatingExpenses[A-Z]{3}$|BusinessExpenses/, /(売上原価|営業原価|営業費用)/],
  gross_profit: ['income', /GrossProfit/, /(売上総利益|売上総損失|営業総利益)/],
  sga: ['income', /^(SellingGeneralAndAdministrative|SellingExpenses|GeneralAndAdministrativeExpenses)|OperatingExpenses[A-Z]{3}$/, /(販売費|一般管理費|営業費用)/],
  other_income: ['income', /^(OtherOperatingIncome|OtherIncome)/, /^その他の(営業)?収益/],
  other_expenses: ['income', /^(OtherOperatingExpenses|OtherExpenses)/, /^その他の(営業)?費用/],
  equity_method: ['income', /^ShareOfProfitLossOfInvestmentsAccountedForUsingEquityMethod|EquityInEarnings|EquityInLosses/, /持分法/],
  operating_income: ['income', /^(OperatingIncome|OperatingProfit)/, /^営業(利益|損失)/],
  non_operating_income: ['income', /^NonOperatingIncome|NOI$/, /営業外収益/],
  non_operating_expenses: ['income', /^NonOperatingExpenses|NOE$/, /営業外費用/],
  ordinary_income: ['income', /^OrdinaryIncome/, /^経常(利益|損失)/],
  extraordinary_income: ['income', /^ExtraordinaryIncome|EI$/, /特別利益/],
  extraordinary_loss: ['income', /^ExtraordinaryLoss|EL$/, /特別損失/],
  finance_income: ['income', /^(FinanceIncome|FinancialIncome)/, /金融収益/],
  finance_costs: ['income', /^(FinanceCosts|FinancialExpenses|FinanceExpenses)/, /金融費用/],
  profit_before_tax: ['income', /BeforeIncomeTaxes|BeforeTax/, /税(金等調整前|引前)/],
  income_tax: ['income', /^(IncomeTaxes|IncomeTaxExpense)/, /^(法人税|法人所得税)/],
  discontinued: ['income', /^ProfitLossFromDiscontinuedOperation/, /非継続/],
  profit: ['income', /^(ProfitLoss|NetIncome)(IFRS)?$/, /^当期(純)?(利益|損失)$/],
  owners_profit: ['income', /^(ProfitLoss|NetIncome)AttributableToOwnersOfParent/, /^(親会社株主|親会社の所有者)に帰属する当期/],
  nci_profit: ['income', /^(ProfitLoss|NetIncome)AttributableToNonControllingInterests/, /^非支配(株主|持分)に帰属する当期/],
  operating_revenue: ['income', /^OperatingRevenue2$/, /^営業収入/],
  cf_start: ['cash_flows', /BeforeIncomeTaxes|BeforeTax/, /税(金等調整前|引前)/],
  depreciation: ['cash_flows', /Depreciation/, /減価償却/],
  change_receivables: ['cash_flows', /(IncreaseDecrease|DecreaseIncrease)In(NotesAndAccountsReceivable|AccountsReceivableTrade|NotesReceivableTrade|TradeReceivables|TradeAndOtherReceivables|ContractAssets|ElectronicallyRecordedMonetaryClaims|.*CompletedConstruction)/,
    /(売上債権|営業債権|売掛|受取手形|営業未収|完成工事未収|契約資産).*(増減|減少|増加)/],
  change_inventories: ['cash_flows', /(IncreaseDecrease|DecreaseIncrease)In.*(Inventor|Merchandise|RealEstateForSale|CostsOnUncompleted)/, /(棚卸資産|たな卸資産|在庫|販売用不動産|未成工事).*(増減|減少|増加)/],
  change_payables: ['cash_flows', /(IncreaseDecrease|DecreaseIncrease)In(NotesAndAccountsPayableTrade|AccountsPayableTrade|NotesPayableTrade|TradePayables|TradeAndOtherPayables|.*PayableForConstruction|ElectronicallyRecordedObligations)/,
    /(仕入債務|営業債務|買掛|支払手形|工事未払|電子記録債務).*(増減|減少|増加)/],
  capex: ['cash_flows', /^PurchaseOf(PropertyPlantAndEquipment|IntangibleAssets|NoncurrentAssets|.*FixedAssets)/, /(有形|無形|固定資産|設備).*(取得|支出)/],
  borrowings: ['cash_flows', /(Borrowings|LoansPayable|Bonds|CommercialPaper)/, /(借入|社債|コマーシャル)/],
  dividends: ['cash_flows', /^(CashDividendsPaid|DividendsPaid)(?!.*NonControlling)/, /^(?!.*非支配).*配当金の支払/],
  treasury_purchase: ['cash_flows', /^PurchaseOfTreasury(?!.*Subsidiar)/, /自己株式の取得/],
  fx: ['cash_flows', /EffectOfExchangeRate/, /(換算差額|為替)/],
  other_cash_changes: ['cash_flows', /CCE$/, /(連結|合併).*現金及び現金同等物/],
  cash: ['balance_sheet', /^(CashAndDeposits|CashAndCashEquivalents)/, /^現金及び(預金|現金同等物)/],
  receivables: ['balance_sheet', /^(NotesAndAccountsReceivable|AccountsReceivableTrade|NotesReceivableTrade|NotesReceivableAccountsReceivable|AccountsReceivableFromCompletedConstruction|ElectronicallyRecordedMonetaryClaims|ContractAssets|TradeReceivables|TradeAndOtherReceivables)/, OWN_TRADE_LABEL.receivables],
  payables: ['balance_sheet', /^(NotesAndAccountsPayable|AccountsPayableTrade|NotesPayableTrade|NotesPayableAccountsPayable|AccountsPayableForConstruction|ElectronicallyRecordedObligations|TradePayables|TradeAndOtherPayables)/, OWN_TRADE_LABEL.payables],
  current_assets: ['balance_sheet', /^CurrentAssets/, /^流動資産/],
  ppe: ['balance_sheet', /PropertyPlantAndEquipment/, /有形固定資産/],
  intangible: ['balance_sheet', /Intangible/, /無形/],
  goodwill: ['balance_sheet', /^Goodwill/, /のれん/],
  investments_other: ['balance_sheet', /^InvestmentsAndOtherAssets/, /投資その他の資産/],
  non_current_assets: ['balance_sheet', /^(NoncurrentAssets|NonCurrentAssets)/, /^(固定資産|非流動資産)/],
  deferred_assets: ['balance_sheet', /^DeferredAssets/, /繰延資産/],
  short_debt: ['balance_sheet', /^(ShortTermLoansPayable|ShortTermBorrowings|CurrentPortionOf|CommercialPaper)|(Bonds|Borrowings|LoansPayable).*(?<!N)CL/, /(短期借入|1年内|一年内|コマーシャル)/],
  current_liabilities: ['balance_sheet', /^CurrentLiabilities/, /^流動負債/],
  long_debt: ['balance_sheet', /^(LongTermLoansPayable|LongTermBorrowings|BondsPayable)|(Bonds|Borrowings|LoansPayable).*NCL/, /(長期借入|社債)/],
  non_current_liabilities: ['balance_sheet', /^(NoncurrentLiabilities|NonCurrentLiabilities)/, /^(固定負債|非流動負債)/],
  capital_surplus: ['balance_sheet', /^CapitalSurplus/, /資本剰余金/],
  treasury_stock: ['balance_sheet', /^Treasury(Stock|Shares)/, /自己株式/],
  aoci: ['balance_sheet', /^(AccumulatedOtherComprehensiveIncome|ValuationAndTranslationAdjustments|OtherComponentsOfEquity)/, /(その他の包括利益累計額|評価・換算差額|その他の資本の構成要素)/],
  subscription_rights: ['balance_sheet', /^SubscriptionRightsToShares/, /新株予約権/],
  nci: ['balance_sheet', /^NonControllingInterests/, /^非支配/],
  owners_equity: ['balance_sheet', /^EquityAttributableToOwnersOfParent/, /親会社の所有者に帰属する持分/],
  shareholders_equity: ['balance_sheet', /^ShareholdersEquity/, /^株主資本/],
}

export interface CheckFact {
  metric: DetailedFinancialMetric
  value: number
  sourceConcept: string
  periodEnd: string
  consolidationScope: ConsolidationScope
  derivationMethod: string | null
  /** For a value the parser added up (no element of its own): the elements it was made of (sumParts); null: not known. */
  parts?: string[] | null
}

type SumFact = Pick<DetailedFinancialFact, 'factId' | 'metric' | 'sourceConcept' | 'contextRef' | 'documentId' | 'inputFactIds'>

/**
 * The elements a value the parser added up was made of (it keeps no element of its own: short_term_debt from
 * 短期借入金 and 1年内返済予定の長期借入金, other_changes_in_cash, …): each input is a stored row of the document, or a
 * fact of the filing whose id the parser would give it (detailedFactIdOf). null when an input is not found.
 */
export function sumParts(fact: SumFact, stored: readonly SumFact[], numbers: readonly XbrlFact[], depth = 0): string[] | null {
  if (fact.sourceConcept.includes(':')) return [fact.sourceConcept]
  if (fact.inputFactIds.length === 0 || !fact.documentId || depth > 3) return null
  const contexts = new Set(fact.contextRef.split(','))
  const out: string[] = []
  for (const id of fact.inputFactIds) {
    const input = stored.find((item) => item.factId === id)
    const found = input ? sumParts(input, stored, numbers, depth + 1)
      : numbers.filter((item) => contexts.has(item.contextRef) && detailedFactIdOf(fact.documentId!, fact.metric, item.qname, item.contextRef) === id)
        .map((item) => item.qname).slice(0, 1)
    if (!found || found.length === 0) return null
    out.push(...found)
  }
  return out
}

/** The facts of a document as checkMoneyFlowStatements takes them: a value the parser added up with its parts. */
export function withSumParts<T extends SumFact>(facts: readonly T[], numbers: readonly XbrlFact[]): Array<T & { parts?: string[] | null }> {
  return facts.map((fact) => (fact.sourceConcept.includes(':') ? fact : { ...fact, parts: sumParts(fact, facts, numbers) }))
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
  /**
   * Values read from an element on none of the scope's statements (a note, a table of key figures). A value the
   * parser added up is named by its metric (element = the metric) when one of its parts is not on them, or its parts
   * are not known.
   */
  notOnStatement: Array<{ metric: DetailedFinancialMetric; element: string }>
  /**
   * By period end: for each item of the diagrams, the statement's lines with a value at that end that look like it
   * (ITEM_LINES): elements, own labels.
   */
  itemLines: Record<string, Record<string, string[]>>
  /** Where the P/L shows the equity-method line read: above or below the operating income line read; null without both. */
  equityMethod: 'above' | 'below' | null
  /**
   * By period end: standard balance-sheet lines above 総資産 with a value below zero, outside a subtotal of their own
   * (貸倒引当金 and the like; not 減価償却累計額, which sits in 有形固定資産), and their section (…CA: current).
   */
  deductions: Record<string, Array<{ line: string; section: 'current' | 'non_current' }>>
}

export interface StatementCheckResult {
  version: typeof MONEY_FLOW_STATEMENT_CHECK_VERSION
  scopes: Partial<Record<ConsolidationScope, ScopeCheck>>
}

const localName = (concept: string) => concept.split(':').at(-1) ?? concept
// A company's own element id in a linkbase: <prefix>_<EDINET code>_<name> (jpcrp030000-asr_E00109-000_X).
const ownName = (id: string) => id.replace(/^[^_]+_[^_]+_/, '')

/** For each element of a scope: the period ends where it has a value other than 0, and those where it is below zero. */
export type ElementEnds = Record<ConsolidationScope, Map<string, { valued: Set<string>; belowZero: Set<string> }>>

/** The elements with a value other than 0 in a context of each scope with no axis but consolidation, standard and own. */
export function elementEnds(facts: readonly XbrlFact[]): ElementEnds {
  const out: ElementEnds = { consolidated: new Map(), standalone: new Map() }
  for (const fact of facts) {
    const context = fact.context
    if (fact.numericValue == null || fact.numericValue === 0 || !context) continue
    if (context.dimensions.some((item) => !/ConsolidatedOrNonConsolidatedAxis$/.test(item.dimension))) continue
    const scope = context.consolidation === 'consolidated' ? out.consolidated : context.consolidation === 'non_consolidated' ? out.standalone : null
    if (!scope) continue
    const ends = scope.get(fact.localName) ?? scope.set(fact.localName, { valued: new Set(), belowZero: new Set() }).get(fact.localName)!
    const end = context.period.kind === 'instant' ? context.period.instant : context.period.kind === 'duration' ? context.period.endDate : ''
    ends.valued.add(end)
    if (fact.numericValue < 0) ends.belowZero.add(end)
  }
  return out
}

/** Names of the elements with a value other than 0 in a context of each scope with no axis but consolidation. */
export function elementsWithValue(facts: readonly XbrlFact[]): Record<ConsolidationScope, Set<string>> {
  const ends = elementEnds(facts)
  return { consolidated: new Set(ends.consolidated.keys()), standalone: new Set(ends.standalone.keys()) }
}

/**
 * The check of one document: its facts as stored, the statements of its presentation linkbase, its own labels,
 * and the names of the elements with a value other than 0 in each scope (`elementsWithValue`).
 */
export function checkMoneyFlowStatements(input: {
  facts: CheckFact[]
  statements: Partial<Record<ConsolidationScope, ScopeStatements>>
  labels: Map<string, string>
  /** elementsWithValue: standard and own elements. */
  ownElementsWithValue: Record<ConsolidationScope, Set<string>>
  /** elementEnds of the same facts; without it no line is named for a missing item, nor any deduction. */
  ends?: ElementEnds
}): StatementCheckResult {
  const scopes: StatementCheckResult['scopes'] = {}
  for (const scope of ['consolidated', 'standalone'] as const) {
    const facts = input.facts.filter((fact) => fact.consolidationScope === scope)
    if (facts.length === 0) continue
    const lines = input.statements[scope] ?? emptyScope()
    const onAny = (concept: string) => KINDS.some((kind) => lines.standard[kind].has(localName(concept)))
    // Lines that look like each item, at each period end. A standard line is named by its element, an own line by its label.
    const ends = input.ends?.[scope] ?? new Map<string, { valued: Set<string>; belowZero: Set<string> }>()
    const allEnds = [...new Set([...ends.values()].flatMap((item) => [...item.valued]))].sort()
    const own = (kind: StatementKind) => (kind === 'balance_sheet' ? lines.companyBalanceSheet : lines.company?.[kind] ?? new Set<string>())
    const named = (id: string) => input.labels.get(id) || ownName(id)
    const nameOf = (id: string, kind: StatementKind) => (own(kind).has(id) ? ownName(id) : id)
    const itemLines: Record<string, Record<string, string[]>> = {}
    for (const end of allEnds) {
      const valued = (id: string, kind: StatementKind) => ends.get(nameOf(id, kind))?.valued.has(end) ?? false
      for (const [item, [kind, element, label]] of Object.entries(ITEM_LINES)) {
        const found = [
          ...[...lines.standard[kind]].filter((name) => valued(name, kind) && element.test(name)),
          ...[...own(kind)].filter((id) => valued(id, kind) && (element.test(ownName(id)) || label.test(input.labels.get(id) ?? ''))).map(named),
        ]
        if (found.length > 0) (itemLines[end] ??= {})[item] = [...new Set(found)].sort()
      }
    }
    const trade = {} as Record<TradeSide, TradeCheck>
    for (const side of ['receivables', 'payables'] as const) {
      const used = new Set<string>()
      for (const periodEnd of new Set(facts.map((fact) => fact.periodEnd))) {
        const metrics = [WHOLE[side], ...TRADE_PARTS[side]]
        const read: Partial<Record<DetailedFinancialMetric, TradeLine>> = {}
        for (const fact of facts) {
          if (fact.periodEnd === periodEnd && metrics.includes(fact.metric)) read[fact.metric] = { value: fact.value, sourceConcept: fact.sourceConcept }
        }
        // With the ends the statement's lines of the side are known, none at that end too.
        const total = tradeTotal(side, read, input.ends ? itemLines[periodEnd]?.[side] ?? [] : undefined)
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
    // The equity-method line and the operating income line as read, in the order the P/L shows them.
    const shown = lines.order?.income ?? []
    const position = (metric: DetailedFinancialMetric) => {
      const fact = facts.find((item) => item.metric === metric && item.sourceConcept.includes(':'))
      return fact ? shown.indexOf(localName(fact.sourceConcept)) : -1
    }
    const [equityAt, operatingAt] = [position('equity_method_profit_loss'), position('filed_operating_income')]
    const shownBalance = lines.order?.balance_sheet ?? []
    const deductions: Record<string, Array<{ line: string; section: 'current' | 'non_current' }>> = {}
    for (const name of shownBalance.slice(0, Math.max(shownBalance.findIndex((item) => /^Assets(IFRS)?$/.test(item)), 0))) {
      if (!lines.standard.balance_sheet.has(name) || /^Accumulated/.test(name)) continue
      for (const end of ends.get(name)?.belowZero ?? []) {
        const list = deductions[end] ??= []
        if (!list.some((item) => item.line === name)) list.push({ line: name, section: /CA(IFRS)?$/.test(name) ? 'current' : 'non_current' })
      }
    }
    const notOnStatement = new Map<string, { metric: DetailedFinancialMetric; element: string }>()
    for (const fact of facts) {
      // A value the parser adds up has no element of its own: it is on the statements when every one of its parts is,
      // and is not taken so when they are not known (the diagrams use only what the check finds there, B-1). One it
      // only turns positive (設備投資, absolute_cash_outflow) has its element, and is checked like any other.
      if (!fact.sourceConcept.includes(':')) {
        if (fact.parts?.length && fact.parts.every(onAny)) continue
        notOnStatement.set(`${fact.metric}|${fact.sourceConcept}`, { metric: fact.metric, element: fact.sourceConcept })
        continue
      }
      if (onAny(fact.sourceConcept)) continue
      const element = localName(fact.sourceConcept)
      notOnStatement.set(`${fact.metric}|${element}`, { metric: fact.metric, element })
    }
    scopes[scope] = {
      statements: Object.fromEntries(KINDS.map((kind) => [kind, lines.standard[kind].size > 0])) as Record<StatementKind, boolean>,
      trade,
      inventories,
      notOnStatement: [...notOnStatement.values()].sort((a, b) => a.metric.localeCompare(b.metric)),
      itemLines,
      equityMethod: equityAt < 0 || operatingAt < 0 ? null : equityAt < operatingAt ? 'above' : 'below',
      deductions,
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

/**
 * The start of the durations of each period end in one filing and scope; null when they have more than one (a period
 * of another length beside the year): no duration of that end is taken then, whatever the order of the rows.
 */
export function durationStarts(facts: ReadonlyArray<{ periodStart: string | null; periodEnd: string }>): Map<string, string | null> {
  const out = new Map<string, string | null>()
  for (const fact of facts) {
    if (fact.periodStart == null) continue
    const known = out.get(fact.periodEnd)
    out.set(fact.periodEnd, known === undefined || known === fact.periodStart ? fact.periodStart : null)
  }
  return out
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
  const starts = durationStarts(own)
  const scopeCheck = check?.version === MONEY_FLOW_STATEMENT_CHECK_VERSION ? check.scopes[scope] : undefined
  const out: TradeTurnover[] = []
  for (const periodEnd of [...new Set(own.map((fact) => fact.periodEnd))].sort().reverse()) {
    for (const side of ['receivables', 'payables'] as const) {
      const lines: Partial<Record<DetailedFinancialMetric, TradeLine>> = {}
      for (const fact of own) {
        if (fact.periodEnd === periodEnd && (fact.metric === WHOLE[side] || TRADE_PARTS[side].includes(fact.metric))) {
          lines[fact.metric] = { value: fact.value, sourceConcept: fact.sourceConcept }
        }
      }
      // With a check, its lines of the side at that end (none too): a line not read leaves the total partial.
      const total = tradeTotal(side, lines, scopeCheck ? scopeCheck.itemLines[periodEnd]?.[side] ?? [] : undefined)
      if (total.status === 'none') continue
      const ifrs = total.whole != null && localName(total.whole.sourceConcept).endsWith('IFRS')
      // The year's flow by its start and end: one row, or none is taken.
      const flowFacts = own.filter((fact) => fact.periodEnd === periodEnd && fact.metric === TURNOVER_FLOW[side] && fact.periodStart != null
        && fact.periodStart === starts.get(periodEnd) && localName(fact.sourceConcept).endsWith('IFRS') === ifrs)
      const flowFact = flowFacts.length === 1 ? flowFacts[0] : undefined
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
