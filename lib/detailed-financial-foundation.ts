import { createHash } from 'node:crypto'

import {
  XbrlFactReader,
  type XbrlContext,
  type XbrlFact,
} from '@/lib/edinet-xbrl-facts'
import type {
  AccountingStandard,
  ConsolidationScope,
} from '@/lib/financial-foundation'

export type DetailedFinancialMetric =
  | 'cash_and_cash_equivalents'
  | 'accounts_receivable'
  | 'inventories'
  | 'current_assets'
  | 'property_plant_equipment'
  | 'intangible_assets'
  | 'goodwill'
  | 'current_liabilities'
  | 'short_term_debt'
  | 'long_term_debt'
  | 'bonds'
  | 'lease_liabilities'
  | 'non_controlling_interests'
  | 'gross_profit'
  | 'cost_of_sales'
  | 'selling_general_admin_expenses'
  | 'depreciation_amortization'
  | 'interest_expense'
  | 'income_tax_expense'
  | 'profit_before_tax'
  | 'capex_property_plant_equipment'
  | 'capex_intangible_assets'
  | 'capex'
  | 'interest_bearing_debt'
  // Money-flow items (PR-A). Values keep the sign the filing shows: treasury stock is negative, expenses and
  // losses are positive, and cash-flow lines are negative for cash paid out.
  | 'total_assets'
  | 'cash_and_deposits'
  | 'non_current_assets'
  | 'investments_and_other_assets'
  | 'deferred_assets'
  | 'accounts_payable'
  | 'non_current_liabilities'
  | 'total_liabilities'
  | 'total_equity'
  | 'shareholders_equity'
  | 'retained_earnings'
  | 'capital_stock'
  | 'capital_surplus'
  | 'treasury_stock'
  | 'non_operating_income'
  | 'non_operating_expenses'
  | 'extraordinary_income'
  | 'extraordinary_loss'
  | 'finance_income'
  | 'finance_costs'
  | 'profit_loss'
  | 'change_in_trade_receivables'
  | 'change_in_inventories'
  | 'change_in_trade_payables'
  | 'short_term_borrowings_net_change'
  | 'proceeds_from_long_term_borrowings'
  | 'repayments_of_long_term_borrowings'
  | 'proceeds_from_bonds'
  | 'redemption_of_bonds'
  | 'dividends_paid'
  | 'purchase_of_treasury_stock'
  // Parts of a total, each as filed (PR-B adds them up only when the statement's every line was read).
  | 'merchandise_and_finished_goods'
  | 'work_in_process'
  | 'raw_materials_and_supplies'
  | 'merchandise'
  | 'finished_goods'
  | 'raw_materials'
  | 'supplies'
  | 'costs_on_uncompleted_construction_contracts'
  | 'raw_materials_and_supplies_construction'
  | 'real_estate_for_sale'
  | 'real_estate_for_sale_in_process'
  | 'real_estate_for_sale_construction'
  | 'other_inventories'
  | 'proceeds_from_short_term_borrowings'
  | 'repayments_of_short_term_borrowings'
  | 'purchase_of_noncurrent_assets'
  | 'notes_receivable_trade'
  | 'accounts_receivable_trade'
  | 'contract_assets'
  | 'electronically_recorded_monetary_claims'
  | 'notes_payable_trade'
  | 'accounts_payable_trade'
  | 'accounts_payable_for_construction_contracts'
  | 'electronically_recorded_obligations'
  // Statement totals and lines for the money-flow diagrams (PR-A, version 5): names of their own, so that nothing
  // computed today picks them up in place of the J-Quants figures.
  | 'filed_revenue'
  | 'filed_operating_income'
  | 'filed_ordinary_income'
  | 'filed_profit_attributable_to_owners'
  | 'filed_profit_attributable_to_non_controlling_interests'
  | 'other_income'
  | 'other_expenses'
  | 'equity_method_profit_loss'
  | 'profit_from_discontinued_operations'
  | 'operating_cash_flow'
  | 'investing_cash_flow'
  | 'financing_cash_flow'
  | 'fx_effect_on_cash'
  | 'net_change_in_cash'
  | 'net_change_in_cash_before_fx'
  | 'other_changes_in_cash'
  | 'cash_flow_statement_cash'
  | 'equity_attributable_to_owners'
  | 'accumulated_other_comprehensive_income'
  | 'subscription_rights_to_shares'
  | 'operating_revenue_other_than_sales'

export type DetailedFinancialSource = 'jquants_summary' | 'jquants_details' | 'edinet_xbrl' | 'calculated'

/**
 * Version of the EDINET reading rules below. Raise it whenever CONCEPT_RULES or the derivations change:
 * the backfill records it per document, and DETAIL_FIN_REPROCESS_OLD_VERSIONS=1 parses again only the
 * documents read by another version. Documents stored before versions were recorded count as old.
 */
export const DETAILED_FINANCIAL_PARSER_VERSION = 'edinet-detailed-financial-v6'

export interface DetailedFinancialSourcePolicy {
  metric: DetailedFinancialMetric
  primary: DetailedFinancialSource
  fallback: DetailedFinancialSource[]
  note: string
}

const JQUANTS_DETAIL_NOTE = 'J-Quants /fins/details is preferred when the subscription exposes it; EDINET is the current fallback.'
const FLOW_NOTE = 'EDINET XBRL only; consolidated whole-company line as filed, no derivation, missing when not filed.'
export const MONEY_FLOW_METRICS = [
  'total_assets',
  'cash_and_deposits',
  'non_current_assets',
  'investments_and_other_assets',
  'deferred_assets',
  'accounts_payable',
  'non_current_liabilities',
  'total_liabilities',
  'total_equity',
  'shareholders_equity',
  'retained_earnings',
  'capital_stock',
  'capital_surplus',
  'treasury_stock',
  'non_operating_income',
  'non_operating_expenses',
  'extraordinary_income',
  'extraordinary_loss',
  'finance_income',
  'finance_costs',
  'profit_loss',
  'change_in_trade_receivables',
  'change_in_inventories',
  'change_in_trade_payables',
  'short_term_borrowings_net_change',
  'proceeds_from_long_term_borrowings',
  'repayments_of_long_term_borrowings',
  'proceeds_from_bonds',
  'redemption_of_bonds',
  'dividends_paid',
  'purchase_of_treasury_stock',
  'merchandise_and_finished_goods',
  'work_in_process',
  'raw_materials_and_supplies',
  'proceeds_from_short_term_borrowings',
  'repayments_of_short_term_borrowings',
  'purchase_of_noncurrent_assets',
  'notes_receivable_trade',
  'accounts_receivable_trade',
  'contract_assets',
  'electronically_recorded_monetary_claims',
  'notes_payable_trade',
  'accounts_payable_trade',
  'accounts_payable_for_construction_contracts',
  'electronically_recorded_obligations',
  'filed_revenue',
  'filed_operating_income',
  'filed_ordinary_income',
  'filed_profit_attributable_to_owners',
  'filed_profit_attributable_to_non_controlling_interests',
  'other_income',
  'other_expenses',
  'equity_method_profit_loss',
  'profit_from_discontinued_operations',
  'operating_cash_flow',
  'investing_cash_flow',
  'financing_cash_flow',
  'fx_effect_on_cash',
  'net_change_in_cash',
  'net_change_in_cash_before_fx',
  'other_changes_in_cash',
  'cash_flow_statement_cash',
  'equity_attributable_to_owners',
  'accumulated_other_comprehensive_income',
  'subscription_rights_to_shares',
  'merchandise',
  'finished_goods',
  'raw_materials',
  'supplies',
  'costs_on_uncompleted_construction_contracts',
  'raw_materials_and_supplies_construction',
  'real_estate_for_sale',
  'real_estate_for_sale_in_process',
  'real_estate_for_sale_construction',
  'other_inventories',
  'operating_revenue_other_than_sales',
] as const satisfies readonly DetailedFinancialMetric[]
const MONEY_FLOW_METRIC_SET = new Set<DetailedFinancialMetric>(MONEY_FLOW_METRICS)
const flowPolicy = (metric: DetailedFinancialMetric, note = FLOW_NOTE): DetailedFinancialSourcePolicy => (
  { metric, primary: 'edinet_xbrl', fallback: [], note }
)

export const DETAILED_FINANCIAL_SOURCE_POLICIES: Readonly<Record<DetailedFinancialMetric, DetailedFinancialSourcePolicy>> = {
  cash_and_cash_equivalents: {
    metric: 'cash_and_cash_equivalents', primary: 'jquants_summary', fallback: ['jquants_details', 'edinet_xbrl'],
    note: 'CashEq remains the standardized primary; cash and deposits are not silently substituted.',
  },
  accounts_receivable: { metric: 'accounts_receivable', primary: 'jquants_details', fallback: ['edinet_xbrl'], note: JQUANTS_DETAIL_NOTE },
  inventories: { metric: 'inventories', primary: 'jquants_details', fallback: ['edinet_xbrl'], note: JQUANTS_DETAIL_NOTE },
  current_assets: { metric: 'current_assets', primary: 'jquants_details', fallback: ['edinet_xbrl'], note: JQUANTS_DETAIL_NOTE },
  property_plant_equipment: { metric: 'property_plant_equipment', primary: 'jquants_details', fallback: ['edinet_xbrl'], note: JQUANTS_DETAIL_NOTE },
  intangible_assets: { metric: 'intangible_assets', primary: 'jquants_details', fallback: ['edinet_xbrl'], note: JQUANTS_DETAIL_NOTE },
  goodwill: { metric: 'goodwill', primary: 'jquants_details', fallback: ['edinet_xbrl'], note: JQUANTS_DETAIL_NOTE },
  current_liabilities: { metric: 'current_liabilities', primary: 'jquants_details', fallback: ['edinet_xbrl'], note: JQUANTS_DETAIL_NOTE },
  short_term_debt: { metric: 'short_term_debt', primary: 'jquants_details', fallback: ['edinet_xbrl'], note: JQUANTS_DETAIL_NOTE },
  long_term_debt: { metric: 'long_term_debt', primary: 'jquants_details', fallback: ['edinet_xbrl'], note: JQUANTS_DETAIL_NOTE },
  bonds: { metric: 'bonds', primary: 'jquants_details', fallback: ['edinet_xbrl'], note: JQUANTS_DETAIL_NOTE },
  lease_liabilities: { metric: 'lease_liabilities', primary: 'jquants_details', fallback: ['edinet_xbrl'], note: JQUANTS_DETAIL_NOTE },
  non_controlling_interests: { metric: 'non_controlling_interests', primary: 'jquants_details', fallback: ['edinet_xbrl'], note: JQUANTS_DETAIL_NOTE },
  gross_profit: { metric: 'gross_profit', primary: 'jquants_details', fallback: ['edinet_xbrl'], note: JQUANTS_DETAIL_NOTE },
  cost_of_sales: { metric: 'cost_of_sales', primary: 'jquants_details', fallback: ['edinet_xbrl'], note: JQUANTS_DETAIL_NOTE },
  selling_general_admin_expenses: { metric: 'selling_general_admin_expenses', primary: 'jquants_details', fallback: ['edinet_xbrl'], note: JQUANTS_DETAIL_NOTE },
  depreciation_amortization: {
    metric: 'depreciation_amortization', primary: 'edinet_xbrl', fallback: ['jquants_details'],
    note: 'The consolidated whole-company cash-flow add-back is preferred; segment depreciation is excluded.',
  },
  interest_expense: { metric: 'interest_expense', primary: 'jquants_details', fallback: ['edinet_xbrl'], note: JQUANTS_DETAIL_NOTE },
  income_tax_expense: { metric: 'income_tax_expense', primary: 'jquants_details', fallback: ['edinet_xbrl'], note: JQUANTS_DETAIL_NOTE },
  profit_before_tax: { metric: 'profit_before_tax', primary: 'jquants_details', fallback: ['edinet_xbrl'], note: JQUANTS_DETAIL_NOTE },
  capex_property_plant_equipment: {
    metric: 'capex_property_plant_equipment', primary: 'edinet_xbrl', fallback: ['jquants_details'],
    note: 'Cash paid to acquire PPE is used; additions in segment notes and proceeds from disposal are excluded.',
  },
  capex_intangible_assets: {
    metric: 'capex_intangible_assets', primary: 'edinet_xbrl', fallback: ['jquants_details'],
    note: 'Cash paid to acquire intangible assets is used; accounting additions are not mixed in.',
  },
  capex: { metric: 'capex', primary: 'calculated', fallback: [], note: 'PPE acquisition cash outflow plus intangible acquisition cash outflow.' },
  interest_bearing_debt: {
    metric: 'interest_bearing_debt', primary: 'calculated', fallback: [],
    note: 'Short-term debt + long-term debt + bonds + recognized lease liabilities. Deposits of financial institutions are excluded.',
  },
  total_assets: flowPolicy('total_assets'),
  cash_and_deposits: flowPolicy('cash_and_deposits', 'Japanese GAAP balance-sheet cash and deposits; kept apart from cash and cash equivalents.'),
  non_current_assets: flowPolicy('non_current_assets'),
  investments_and_other_assets: flowPolicy('investments_and_other_assets', 'Japanese GAAP subtotal; IFRS statements have no such line.'),
  deferred_assets: flowPolicy('deferred_assets', 'Japanese GAAP only: current + non-current + deferred assets = total assets.'),
  accounts_payable: flowPolicy('accounts_payable', 'Trade payables; IFRS filers often present trade and other payables together.'),
  non_current_liabilities: flowPolicy('non_current_liabilities'),
  total_liabilities: flowPolicy('total_liabilities'),
  total_equity: flowPolicy('total_equity', 'Net assets (Japanese GAAP) or total equity (IFRS), both including non-controlling interests.'),
  shareholders_equity: flowPolicy('shareholders_equity', 'Japanese GAAP shareholders\' equity; IFRS equity attributable to owners is not substituted.'),
  retained_earnings: flowPolicy('retained_earnings'),
  capital_stock: flowPolicy('capital_stock'),
  capital_surplus: flowPolicy('capital_surplus'),
  treasury_stock: flowPolicy('treasury_stock', 'Negative as filed.'),
  non_operating_income: flowPolicy('non_operating_income', 'Japanese GAAP only.'),
  non_operating_expenses: flowPolicy('non_operating_expenses', 'Japanese GAAP only; positive as filed.'),
  extraordinary_income: flowPolicy('extraordinary_income', 'Japanese GAAP only.'),
  extraordinary_loss: flowPolicy('extraordinary_loss', 'Japanese GAAP only; positive as filed.'),
  finance_income: flowPolicy('finance_income', 'IFRS only.'),
  finance_costs: flowPolicy('finance_costs', 'IFRS only; positive as filed.'),
  profit_loss: flowPolicy('profit_loss', 'Profit including non-controlling interests.'),
  change_in_trade_receivables: flowPolicy('change_in_trade_receivables', 'Cash-flow sign: negative when receivables grew.'),
  change_in_inventories: flowPolicy('change_in_inventories', 'Cash-flow sign: negative when inventories grew.'),
  change_in_trade_payables: flowPolicy('change_in_trade_payables', 'Cash-flow sign: positive when payables grew.'),
  short_term_borrowings_net_change: flowPolicy('short_term_borrowings_net_change'),
  proceeds_from_long_term_borrowings: flowPolicy('proceeds_from_long_term_borrowings'),
  repayments_of_long_term_borrowings: flowPolicy('repayments_of_long_term_borrowings', 'Negative as filed.'),
  proceeds_from_bonds: flowPolicy('proceeds_from_bonds'),
  redemption_of_bonds: flowPolicy('redemption_of_bonds', 'Negative as filed.'),
  dividends_paid: flowPolicy('dividends_paid', 'Dividends to owners of the parent only; negative as filed.'),
  purchase_of_treasury_stock: flowPolicy('purchase_of_treasury_stock', 'Gross purchases only (a net change line is not substituted); negative as filed.'),
  merchandise_and_finished_goods: flowPolicy('merchandise_and_finished_goods', 'Japanese GAAP inventory line as filed; part of inventories, not summed here.'),
  work_in_process: flowPolicy('work_in_process', 'Japanese GAAP inventory line as filed; part of inventories, not summed here.'),
  raw_materials_and_supplies: flowPolicy('raw_materials_and_supplies', 'Japanese GAAP inventory line as filed; part of inventories, not summed here.'),
  merchandise: flowPolicy('merchandise', 'Japanese GAAP inventory line as filed (merchandise); part of inventories, not summed here.'),
  finished_goods: flowPolicy('finished_goods', 'Japanese GAAP inventory line as filed (finished goods); part of inventories, not summed here.'),
  raw_materials: flowPolicy('raw_materials', 'Japanese GAAP inventory line as filed (raw materials); part of inventories, not summed here.'),
  supplies: flowPolicy('supplies', 'Japanese GAAP inventory line as filed (supplies); part of inventories, not summed here.'),
  costs_on_uncompleted_construction_contracts: flowPolicy('costs_on_uncompleted_construction_contracts', 'Japanese GAAP inventory line as filed (costs on uncompleted construction contracts); part of inventories, not summed here.'),
  raw_materials_and_supplies_construction: flowPolicy('raw_materials_and_supplies_construction', 'Japanese GAAP inventory line as filed (construction raw materials and supplies); part of inventories, not summed here.'),
  real_estate_for_sale: flowPolicy('real_estate_for_sale', 'Japanese GAAP inventory line as filed (real estate for sale); part of inventories, not summed here.'),
  real_estate_for_sale_in_process: flowPolicy('real_estate_for_sale_in_process', 'Japanese GAAP inventory line as filed (real estate for sale in process); part of inventories, not summed here.'),
  real_estate_for_sale_construction: flowPolicy('real_estate_for_sale_construction', 'Japanese GAAP inventory line as filed (construction real estate for sale); part of inventories, not summed here.'),
  other_inventories: flowPolicy('other_inventories', 'Japanese GAAP inventory line as filed (other inventories); part of inventories, not summed here.'),
  proceeds_from_short_term_borrowings: flowPolicy('proceeds_from_short_term_borrowings', 'Gross line as filed; the net change is not derived from it.'),
  repayments_of_short_term_borrowings: flowPolicy('repayments_of_short_term_borrowings', 'Gross line as filed, negative; the net change is not derived from it.'),
  purchase_of_noncurrent_assets: flowPolicy('purchase_of_noncurrent_assets', 'Japanese GAAP line for PPE and intangibles together, negative as filed; capex is not derived from it.'),
  notes_receivable_trade: flowPolicy('notes_receivable_trade', 'Trade receivables line as filed; part of accounts receivable, not summed here.'),
  accounts_receivable_trade: flowPolicy('accounts_receivable_trade', 'Trade receivables line as filed; part of accounts receivable, not summed here.'),
  contract_assets: flowPolicy('contract_assets', 'Trade receivables line as filed; part of accounts receivable, not summed here.'),
  electronically_recorded_monetary_claims: flowPolicy('electronically_recorded_monetary_claims', 'Trade receivables line as filed; part of accounts receivable, not summed here.'),
  notes_payable_trade: flowPolicy('notes_payable_trade', 'Trade payables line as filed; part of accounts payable, not summed here.'),
  accounts_payable_trade: flowPolicy('accounts_payable_trade', 'Trade payables line as filed; part of accounts payable, not summed here.'),
  accounts_payable_for_construction_contracts: flowPolicy('accounts_payable_for_construction_contracts', 'Trade payables line as filed (construction); part of accounts payable, not summed here.'),
  electronically_recorded_obligations: flowPolicy('electronically_recorded_obligations', 'Trade payables line as filed; part of accounts payable, not summed here.'),
  filed_revenue: flowPolicy('filed_revenue', "The statement's top line as filed (net sales, revenue or operating revenue); kept apart from the J-Quants sales figure."),
  operating_revenue_other_than_sales: flowPolicy('operating_revenue_other_than_sales', 'Japanese GAAP 営業収入 shown beside 売上高 as filed (version 6); never added to filed_revenue.'),
  filed_operating_income: flowPolicy('filed_operating_income', 'Operating income as filed; missing when the statement has no such line (IFRS filers may show none).'),
  filed_ordinary_income: flowPolicy('filed_ordinary_income', 'Japanese GAAP only.'),
  filed_profit_attributable_to_owners: flowPolicy('filed_profit_attributable_to_owners', 'Profit attributable to owners of the parent as filed; consolidated statements only.'),
  filed_profit_attributable_to_non_controlling_interests: flowPolicy('filed_profit_attributable_to_non_controlling_interests', 'Consolidated statements only.'),
  other_income: flowPolicy('other_income', 'IFRS only.'),
  other_expenses: flowPolicy('other_expenses', 'IFRS only; positive as filed.'),
  equity_method_profit_loss: flowPolicy('equity_method_profit_loss', 'IFRS statement line only; the Japanese GAAP line sits inside non-operating income and is not read.'),
  profit_from_discontinued_operations: flowPolicy('profit_from_discontinued_operations', 'IFRS only.'),
  operating_cash_flow: flowPolicy('operating_cash_flow', 'As filed.'),
  investing_cash_flow: flowPolicy('investing_cash_flow', 'As filed.'),
  financing_cash_flow: flowPolicy('financing_cash_flow', 'As filed.'),
  fx_effect_on_cash: flowPolicy('fx_effect_on_cash', 'As filed.'),
  net_change_in_cash: flowPolicy('net_change_in_cash', 'Net change after the exchange-rate effect, as filed.'),
  net_change_in_cash_before_fx: flowPolicy('net_change_in_cash_before_fx', 'IFRS filers that show the net change before the exchange-rate effect; not derived for the others.'),
  other_changes_in_cash: flowPolicy('other_changes_in_cash', 'Japanese GAAP lines after the net change (consolidation scope, mergers), summed when there are several; company-specific lines are not read.'),
  cash_flow_statement_cash: flowPolicy('cash_flow_statement_cash', 'Cash and cash equivalents at each date, never cash and deposits: the beginning balance is the value at the day before the period starts.'),
  equity_attributable_to_owners: flowPolicy('equity_attributable_to_owners', 'IFRS only.'),
  accumulated_other_comprehensive_income: flowPolicy('accumulated_other_comprehensive_income', 'Japanese GAAP accumulated other comprehensive income, or IFRS other components of equity.'),
  subscription_rights_to_shares: flowPolicy('subscription_rights_to_shares', 'Japanese GAAP only.'),
}

export interface DetailedFinancialFact {
  factId: string
  eventId: string
  ticker: string
  publishedAt: string
  periodStart: string | null
  periodEnd: string
  valueKind: 'instant' | 'duration'
  metric: DetailedFinancialMetric
  value: number
  unit: string
  currency: string | null
  consolidationScope: ConsolidationScope
  accountingStandard: AccountingStandard
  correctionStatus: 'original' | 'corrected'
  source: DetailedFinancialSource
  sourceConcept: string
  sourceNamespace: string | null
  contextRef: string
  dimensions: Array<{ dimension: string; member: string; typed: boolean }>
  disclosureId: string
  documentId: string | null
  sourcePriority: number
  derivationMethod: string | null
  inputFactIds: string[]
  definitionVersion: string | null
}

export interface EdinetDetailedFinancialDocument {
  ticker: string
  documentId: string
  disclosureId?: string
  publishedAt: string
  periodEnd: string
  documentType: string
  correctionStatus?: 'original' | 'corrected'
}

export type DetailedConceptGapCategory = 'cash' | 'debt' | 'depreciation_amortization' | 'capex' | 'goodwill'

export type DetailedConceptGapReport = Partial<Record<DetailedConceptGapCategory, string[]>>

type ConceptRule = {
  metric: DetailedFinancialMetric
  valueKind: 'instant' | 'duration'
  concepts: string[]
  combine?: 'sum'
  aggregateConcepts?: string[]
  absoluteValue?: boolean
}

const DEBT_AGGREGATE_CONCEPTS = new Set([
  'InterestBearingLiabilitiesCLIFRS',
  'BondsAndBorrowingsCLIFRS',
  'InterestBearingLiabilitiesNCLIFRS',
  'BondsAndBorrowingsNCLIFRS',
])

const CONCEPT_RULES: ConceptRule[] = [
  {
    metric: 'cash_and_cash_equivalents', valueKind: 'instant', concepts: [
      'CashAndCashEquivalentsIFRS', 'CashAndCashEquivalents', 'CashAndDeposits',
    ],
  },
  {
    metric: 'accounts_receivable', valueKind: 'instant', concepts: [
      'TradeAndOtherReceivablesCAIFRS', 'TradeAndOtherReceivables2CAIFRS', 'TradeReceivables2AssetsIFRS',
      'NotesAndAccountsReceivableTradeAndContractAssets',
      'NotesAndAccountsReceivableTrade', 'AccountsReceivableTrade',
      // Same meaning under other names (construction, without notes, IFRS); after the names above, which keep their values.
      'NotesReceivableAccountsReceivableFromCompletedConstructionContractsAndOtherCNS',
      'AccountsReceivableTradeAndContractAssets', 'TradeReceivablesCAIFRS', 'TradeReceivables2CAIFRS',
    ],
  },
  { metric: 'inventories', valueKind: 'instant', concepts: ['InventoriesCAIFRS', 'Inventories'] },
  { metric: 'current_assets', valueKind: 'instant', concepts: ['CurrentAssetsIFRS', 'CurrentAssets'] },
  {
    metric: 'property_plant_equipment', valueKind: 'instant', concepts: [
      'PropertyPlantAndEquipmentIFRS', 'PropertyPlantAndEquipment',
    ],
  },
  { metric: 'intangible_assets', valueKind: 'instant', concepts: ['IntangibleAssetsIFRS', 'IntangibleAssets'] },
  { metric: 'goodwill', valueKind: 'instant', concepts: ['GoodwillIFRS', 'Goodwill'] },
  { metric: 'current_liabilities', valueKind: 'instant', concepts: ['TotalCurrentLiabilitiesIFRS', 'CurrentLiabilitiesIFRS', 'CurrentLiabilities'] },
  {
    metric: 'short_term_debt', valueKind: 'instant', combine: 'sum', concepts: [
      'InterestBearingLiabilitiesCLIFRS', 'BondsAndBorrowingsCLIFRS',
      'BorrowingsCLIFRS',
      'ShortTermBorrowingsCLIFRS', 'ShortTermLoansPayable', 'CommercialPapersCLIFRS', 'CommercialPapers',
      'CurrentPortionOfLongTermBorrowingsCLIFRS', 'CurrentPortionOfLongTermLoansPayable',
    ],
    aggregateConcepts: ['InterestBearingLiabilitiesCLIFRS', 'BondsAndBorrowingsCLIFRS', 'BorrowingsCLIFRS'],
  },
  {
    metric: 'long_term_debt', valueKind: 'instant', combine: 'sum', concepts: [
      'InterestBearingLiabilitiesNCLIFRS', 'BondsAndBorrowingsNCLIFRS',
      'BorrowingsNCLIFRS',
      'LongTermBorrowingsNCLIFRS', 'LongTermLoansPayable',
    ],
    aggregateConcepts: ['InterestBearingLiabilitiesNCLIFRS', 'BondsAndBorrowingsNCLIFRS', 'BorrowingsNCLIFRS'],
  },
  {
    metric: 'bonds', valueKind: 'instant', combine: 'sum', concepts: [
      'BondsPayableNCLIFRS', 'BondsPayable', 'CurrentPortionOfBondsCLIFRS', 'CurrentPortionOfBonds',
    ],
  },
  {
    metric: 'lease_liabilities', valueKind: 'instant', combine: 'sum', concepts: [
      'LeaseLiabilitiesCLIFRS', 'LeaseLiabilitiesNCLIFRS', 'LeaseObligationsCL', 'LeaseObligationsNCL',
    ],
  },
  { metric: 'non_controlling_interests', valueKind: 'instant', concepts: ['NonControllingInterestsIFRS', 'NonControllingInterests'] },
  { metric: 'gross_profit', valueKind: 'duration', concepts: ['GrossProfitIFRS', 'GrossProfit'] },
  { metric: 'cost_of_sales', valueKind: 'duration', concepts: ['CostOfSalesIFRS', 'CostOfSales'] },
  {
    metric: 'selling_general_admin_expenses', valueKind: 'duration', concepts: [
      'SellingGeneralAndAdministrativeExpensesIFRS', 'SellingGeneralAndAdministrativeExpenses',
      // The gas-utility form's total (after the names above, which keep their values).
      'SellingGeneralAndAdministrativeExpensesGAS',
    ],
  },
  {
    metric: 'depreciation_amortization', valueKind: 'duration', concepts: [
      'DepreciationAndAmortizationOpeCFIFRS', 'DepreciationAndAmortizationOpeCF',
      'DepreciationAndOtherAmortizationOpeCF',
    ],
  },
  {
    metric: 'interest_expense', valueKind: 'duration', concepts: [
      'InterestExpensesIFRS', 'InterestExpenseIFRS', 'InterestExpensesAndInterestOnBondsNOE', 'InterestExpensesNOE',
    ],
  },
  { metric: 'income_tax_expense', valueKind: 'duration', concepts: ['IncomeTaxExpenseIFRS', 'IncomeTaxes'] },
  { metric: 'profit_before_tax', valueKind: 'duration', concepts: ['ProfitLossBeforeTaxIFRS', 'IncomeBeforeIncomeTaxes'] },
  {
    metric: 'capex_property_plant_equipment', valueKind: 'duration', combine: 'sum', absoluteValue: true, concepts: [
      'PaymentsToAcquirePropertyPlantAndEquipmentIFRS', 'PurchaseOfPropertyPlantAndEquipmentInvCFIFRS',
      'PurchaseOfPropertyPlantAndEquipmentInvCF',
      'AdditionsToFixedAssetsExcludingEquipmentLeasedToOthersInvCFIFRS',
      'AdditionsToEquipmentLeasedToOthersInvCFIFRS',
    ],
    aggregateConcepts: [
      'PaymentsToAcquirePropertyPlantAndEquipmentIFRS',
      'PurchaseOfPropertyPlantAndEquipmentInvCFIFRS',
      'PurchaseOfPropertyPlantAndEquipmentInvCF',
    ],
  },
  {
    metric: 'capex_intangible_assets', valueKind: 'duration', absoluteValue: true, concepts: [
      'PaymentsToAcquireIntangibleAssetsIFRS', 'PurchaseOfIntangibleAssetsInvCFIFRS',
      'PurchaseOfIntangibleAssetsInvCF', 'AdditionsToIntangibleAssetsInvCFIFRS',
    ],
  },
  {
    metric: 'capex', valueKind: 'duration', absoluteValue: true, concepts: [
      'PurchaseOfPropertyPlantAndEquipmentAndIntangibleAssetsInvCF',
      'PurchaseOfPropertyPlantAndEquipmentAndIntangibleAssetsInvCFIFRS',
    ],
  },
  {
    metric: 'interest_bearing_debt', valueKind: 'instant', concepts: [
      'BondsAndBorrowingsLiabilitiesIFRS',
    ],
  },
  // Money-flow items. Concept names are the ones seen in the six sample companies' annual reports
  // (2022-2026); company-specific extension names are not read.
  { metric: 'total_assets', valueKind: 'instant', concepts: ['AssetsIFRS', 'Assets'] },
  { metric: 'cash_and_deposits', valueKind: 'instant', concepts: ['CashAndDeposits'] },
  { metric: 'non_current_assets', valueKind: 'instant', concepts: ['NonCurrentAssetsIFRS', 'NoncurrentAssets'] },
  { metric: 'investments_and_other_assets', valueKind: 'instant', concepts: ['InvestmentsAndOtherAssets'] },
  { metric: 'deferred_assets', valueKind: 'instant', concepts: ['DeferredAssets'] },
  {
    metric: 'accounts_payable', valueKind: 'instant', concepts: [
      'TradeAndOtherPayablesCLIFRS', 'TradeAndOtherPayables2CLIFRS', 'TradePayables3CLIFRS',
      'NotesAndAccountsPayableTrade', 'AccountsPayableTrade',
      // Same meaning under other names (construction, shipping, IFRS); after the names above, which keep their values.
      'NotesPayableAccountsPayableForConstructionContractsAndOtherCNS', 'AccountsPayableForConstructionContractsCNS',
      'NotesAndOperatingAccountsPayableTrade', 'TradePayablesCLIFRS',
    ],
  },
  // The EDINET IFRS taxonomy spells this element "Labilities".
  { metric: 'non_current_liabilities', valueKind: 'instant', concepts: ['NonCurrentLabilitiesIFRS', 'NoncurrentLiabilities'] },
  { metric: 'total_liabilities', valueKind: 'instant', concepts: ['LiabilitiesIFRS', 'Liabilities'] },
  { metric: 'total_equity', valueKind: 'instant', concepts: ['EquityIFRS', 'NetAssets'] },
  { metric: 'shareholders_equity', valueKind: 'instant', concepts: ['ShareholdersEquity'] },
  { metric: 'retained_earnings', valueKind: 'instant', concepts: ['RetainedEarningsIFRS', 'RetainedEarnings'] },
  { metric: 'capital_stock', valueKind: 'instant', concepts: ['ShareCapitalIFRS', 'CapitalStock'] },
  { metric: 'capital_surplus', valueKind: 'instant', concepts: ['CapitalSurplusIFRS', 'CapitalSurplus'] },
  { metric: 'treasury_stock', valueKind: 'instant', concepts: ['TreasurySharesIFRS', 'TreasuryStock'] },
  { metric: 'non_operating_income', valueKind: 'duration', concepts: ['NonOperatingIncome'] },
  { metric: 'non_operating_expenses', valueKind: 'duration', concepts: ['NonOperatingExpenses'] },
  { metric: 'extraordinary_income', valueKind: 'duration', concepts: ['ExtraordinaryIncome'] },
  { metric: 'extraordinary_loss', valueKind: 'duration', concepts: ['ExtraordinaryLoss'] },
  { metric: 'finance_income', valueKind: 'duration', concepts: ['FinanceIncomeIFRS'] },
  { metric: 'finance_costs', valueKind: 'duration', concepts: ['FinanceCostsIFRS'] },
  { metric: 'profit_loss', valueKind: 'duration', concepts: ['ProfitLossIFRS', 'ProfitLoss'] },
  {
    metric: 'change_in_trade_receivables', valueKind: 'duration', concepts: [
      'DecreaseIncreaseInTradeReceivablesOpeCFIFRS', 'DecreaseIncreaseInTradeAndOtherReceivables2OpeCFIFRS',
      'DecreaseIncreaseInTradeAndOtherReceivablesOpeCFIFRS', 'DecreaseIncreaseInNotesAndAccountsReceivableTradeOpeCF', 'DecreaseIncreaseInAccountsReceivableTradeAndContractAssetsOpeCF',
      'DecreaseIncreaseInOperatingReceivablesOpeCF', 'DecreaseIncreaseInTradeReceivables2OpeCFIFRS',
    ],
  },
  { metric: 'change_in_inventories', valueKind: 'duration', concepts: ['DecreaseIncreaseInInventoriesOpeCFIFRS', 'DecreaseIncreaseInInventoriesOpeCF'] },
  {
    metric: 'change_in_trade_payables', valueKind: 'duration', concepts: [
      'IncreaseDecreaseInTradePayablesOpeCFIFRS', 'IncreaseDecreaseInTradeAndOtherPayables2OpeCFIFRS',
      'IncreaseDecreaseInTradeAndOtherPayablesOpeCFIFRS', 'IncreaseDecreaseInTradePayables3OpeCFIFRS', 'IncreaseDecreaseInNotesAndAccountsPayableTradeOpeCF',
    ],
  },
  {
    metric: 'short_term_borrowings_net_change', valueKind: 'duration', concepts: [
      'NetIncreaseDecreaseInShortTermBorrowingsFinCFIFRS', 'NetIncreaseDecreaseInShortTermLoansPayableFinCF',
      'IncreaseDecreaseInShortTermLoansPayableFinCF',
    ],
  },
  {
    metric: 'proceeds_from_long_term_borrowings', valueKind: 'duration', concepts: [
      'ProceedsFromLongTermBorrowingsFinCFIFRS', 'ProceedsFromLongTermLoansPayableFinCF',
    ],
  },
  {
    metric: 'repayments_of_long_term_borrowings', valueKind: 'duration', concepts: [
      'RepaymentsOfLongTermBorrowingsFinCFIFRS', 'RepaymentOfLongTermLoansPayableFinCF',
    ],
  },
  { metric: 'proceeds_from_bonds', valueKind: 'duration', concepts: ['ProceedsFromIssuanceOfBondsFinCFIFRS', 'ProceedsFromIssuanceOfBondsFinCF'] },
  { metric: 'redemption_of_bonds', valueKind: 'duration', concepts: ['RedemptionOfBondsFinCFIFRS', 'RedemptionOfBondsFinCF'] },
  { metric: 'dividends_paid', valueKind: 'duration', concepts: ['DividendsPaidFinCFIFRS', 'CashDividendsPaidFinCF', 'DividendsPaidToOwnersOfParentFinCFIFRS'] },
  {
    metric: 'purchase_of_treasury_stock', valueKind: 'duration', concepts: [
      'PaymentsForPurchaseOfTreasurySharesFinCFIFRS', 'PurchaseOfTreasuryStockFinCF',
    ],
  },
  // Parts, each its own line as filed; no total is made from them here.
  { metric: 'merchandise_and_finished_goods', valueKind: 'instant', concepts: ['MerchandiseAndFinishedGoods'] },
  { metric: 'work_in_process', valueKind: 'instant', concepts: ['WorkInProcess'] },
  { metric: 'raw_materials_and_supplies', valueKind: 'instant', concepts: ['RawMaterialsAndSupplies'] },
  // Version 6: the other inventory lines on the balance sheets of the 149 kept filings, each its own part (owner
  // decision 2026-12-28). The construction (CNS) names are lines of their own, not merged into the ones above.
  { metric: 'merchandise', valueKind: 'instant', concepts: ['Merchandise'] },
  { metric: 'finished_goods', valueKind: 'instant', concepts: ['FinishedGoods'] },
  { metric: 'raw_materials', valueKind: 'instant', concepts: ['RawMaterials'] },
  { metric: 'supplies', valueKind: 'instant', concepts: ['Supplies'] },
  { metric: 'costs_on_uncompleted_construction_contracts', valueKind: 'instant', concepts: ['CostsOnUncompletedConstructionContractsCNS'] },
  { metric: 'raw_materials_and_supplies_construction', valueKind: 'instant', concepts: ['RawMaterialsAndSuppliesCNS'] },
  { metric: 'real_estate_for_sale', valueKind: 'instant', concepts: ['RealEstateForSale'] },
  { metric: 'real_estate_for_sale_in_process', valueKind: 'instant', concepts: ['RealEstateForSaleInProcess'] },
  { metric: 'real_estate_for_sale_construction', valueKind: 'instant', concepts: ['RealEstateForSaleCNS'] },
  { metric: 'other_inventories', valueKind: 'instant', concepts: ['OtherInventories'] },
  { metric: 'proceeds_from_short_term_borrowings', valueKind: 'duration', concepts: ['ProceedsFromShortTermBorrowingsFinCFIFRS', 'IncreaseInShortTermLoansPayableFinCF'] },
  { metric: 'repayments_of_short_term_borrowings', valueKind: 'duration', concepts: ['RepaymentsOfShortTermBorrowingsFinCFIFRS', 'DecreaseInShortTermLoansPayableFinCF'] },
  { metric: 'purchase_of_noncurrent_assets', valueKind: 'duration', concepts: ['PurchaseOfNoncurrentAssetsInvCF'] },
  // Trade receivables and payables split over several lines: each line as filed, so that PR-B can add them up
  // only when every line is there. The whole (accounts_receivable / accounts_payable) keeps its one line.
  { metric: 'notes_receivable_trade', valueKind: 'instant', concepts: ['NotesReceivableTrade'] },
  { metric: 'accounts_receivable_trade', valueKind: 'instant', concepts: ['AccountsReceivableTrade'] },
  { metric: 'contract_assets', valueKind: 'instant', concepts: ['ContractAssetsCAIFRS', 'ContractAssets'] },
  { metric: 'electronically_recorded_monetary_claims', valueKind: 'instant', concepts: ['ElectronicallyRecordedMonetaryClaimsOperatingCA'] },
  { metric: 'notes_payable_trade', valueKind: 'instant', concepts: ['NotesPayableTrade'] },
  { metric: 'accounts_payable_trade', valueKind: 'instant', concepts: ['AccountsPayableTrade'] },
  { metric: 'accounts_payable_for_construction_contracts', valueKind: 'instant', concepts: ['AccountsPayableForConstructionContractsCNS'] },
  { metric: 'electronically_recorded_obligations', valueKind: 'instant', concepts: ['ElectronicallyRecordedObligationsOperatingCL'] },
  // Statement totals and lines (version 5). Element names are the ones on the statements of the 149 kept filings;
  // company-specific names are not read.
  {
    metric: 'filed_revenue', valueKind: 'duration', concepts: [
      'RevenueIFRS',
      'NetSalesIFRS',
      'OperatingRevenueELE',
      'ShippingBusinessRevenueAndOtherOperatingRevenueWAT',
      'NetSales',
      // 営業収益 last: the top line only where there is no 売上高. Where both are filed it is 売上高 plus other
      // operating revenue, on the statement (9869) or only in the segment note (9846).
      'OperatingRevenue1',
    ],
  },
  // 営業収入 beside 売上高 (8217, 9846, 2747 of the 149): 売上高 ＋ 営業収入 − 売上原価 − 販管費 ＝ 営業利益. Its own item,
  // never part of filed_revenue; 営業収益 (OperatingRevenue1) and その他の営業収入 (9869's OtherOperatingRevenue1RevOA)
  // are not read here (version 6).
  { metric: 'operating_revenue_other_than_sales', valueKind: 'duration', concepts: ['OperatingRevenue2'] },
  { metric: 'filed_operating_income', valueKind: 'duration', concepts: ['OperatingProfitLossIFRS', 'OperatingIncome'] },
  { metric: 'filed_ordinary_income', valueKind: 'duration', concepts: ['OrdinaryIncome'] },
  { metric: 'filed_profit_attributable_to_owners', valueKind: 'duration', concepts: ['ProfitLossAttributableToOwnersOfParentIFRS', 'ProfitLossAttributableToOwnersOfParent'] },
  { metric: 'filed_profit_attributable_to_non_controlling_interests', valueKind: 'duration', concepts: ['ProfitLossAttributableToNonControllingInterestsIFRS', 'ProfitLossAttributableToNonControllingInterests'] },
  // その他の営業収益・費用 first: a filer that puts them on the statement may file その他の収益・費用 in the note
  // that breaks them down (4005, 2914, 2501); a filer whose statement says その他の収益・費用 files only those.
  { metric: 'other_income', valueKind: 'duration', concepts: ['OtherOperatingIncomeIFRS', 'OtherIncomeIFRS'] },
  { metric: 'other_expenses', valueKind: 'duration', concepts: ['OtherOperatingExpensesIFRS', 'OtherExpensesIFRS'] },
  { metric: 'equity_method_profit_loss', valueKind: 'duration', concepts: ['ShareOfProfitLossOfInvestmentsAccountedForUsingEquityMethodIFRS'] },
  { metric: 'profit_from_discontinued_operations', valueKind: 'duration', concepts: ['ProfitLossFromDiscontinuedOperationsIFRS'] },
  { metric: 'operating_cash_flow', valueKind: 'duration', concepts: ['NetCashProvidedByUsedInOperatingActivitiesIFRS', 'NetCashProvidedByUsedInOperatingActivities'] },
  { metric: 'investing_cash_flow', valueKind: 'duration', concepts: ['NetCashProvidedByUsedInInvestingActivitiesIFRS', 'NetCashProvidedByUsedInInvestmentActivities'] },
  { metric: 'financing_cash_flow', valueKind: 'duration', concepts: ['NetCashProvidedByUsedInFinancingActivitiesIFRS', 'NetCashProvidedByUsedInFinancingActivities'] },
  { metric: 'fx_effect_on_cash', valueKind: 'duration', concepts: ['EffectOfExchangeRateChangesOnCashAndCashEquivalentsIFRS', 'EffectOfExchangeRateChangeOnCashAndCashEquivalents'] },
  { metric: 'net_change_in_cash', valueKind: 'duration', concepts: ['NetIncreaseDecreaseInCashAndCashEquivalentsIFRS', 'NetIncreaseDecreaseInCashAndCashEquivalents'] },
  { metric: 'net_change_in_cash_before_fx', valueKind: 'duration', concepts: ['NetIncreaseDecreaseInCashAndCashEquivalentsBeforeEffectOfExchangeRateChangesIFRS'] },
  {
    metric: 'other_changes_in_cash', valueKind: 'duration', combine: 'sum', concepts: [
      'IncreaseInCashAndCashEquivalentsFromNewlyConsolidatedSubsidiaryCCE',
      'DecreaseInCashAndCashEquivalentsResultingFromExclusionOfSubsidiariesFromConsolidationCCE',
      'IncreaseDecreaseInCashAndCashEquivalentsResultingFromChangeOfScopeOfConsolidationCCE',
      'IncreaseInCashAndCashEquivalentsResultingFromMergerCCE',
      'IncreaseInCashAndCashEquivalentsResultingFromMergerWithUnconsolidatedSubsidiariesCCE',
    ],
  },
  { metric: 'cash_flow_statement_cash', valueKind: 'instant', concepts: ['CashAndCashEquivalentsIFRS', 'CashAndCashEquivalents'] },
  { metric: 'equity_attributable_to_owners', valueKind: 'instant', concepts: ['EquityAttributableToOwnersOfParentIFRS'] },
  { metric: 'accumulated_other_comprehensive_income', valueKind: 'instant', concepts: ['OtherComponentsOfEquityIFRS', 'ValuationAndTranslationAdjustments'] },
  { metric: 'subscription_rights_to_shares', valueKind: 'instant', concepts: ['SubscriptionRightsToShares'] },
]

function stableId(parts: Array<string | number | null>): string {
  return createHash('sha256').update(parts.join('|')).digest('hex')
}

/** The id the parser gives a value read from one element of a filing (a sum's inputFactIds name its elements so). */
export function detailedFactIdOf(documentId: string, metric: DetailedFinancialMetric, qname: string, contextRef: string): string {
  return `detail:${stableId([documentId, metric, qname, contextRef])}`
}

function accountingStandard(reader: XbrlFactReader): AccountingStandard {
  const raw = reader.latestFact(/^(?:AccountingStandardsDEI|AccountingStandardDEI)$/)?.textValue.toUpperCase() ?? ''
  if (raw.includes('IFRS')) return 'IFRS'
  if (raw.includes('US')) return 'USGAAP'
  if (raw.includes('JAPAN') || raw.includes('J-GAAP') || raw.includes('JGAAP')) return 'JGAAP'
  return 'UNKNOWN'
}

function scope(context: XbrlContext | null): ConsolidationScope {
  return context?.consolidation === 'non_consolidated' ? 'standalone' : 'consolidated'
}

function period(context: XbrlContext | null): { start: string | null; end: string; kind: 'instant' | 'duration' } | null {
  if (context?.period.kind === 'instant') return { start: null, end: context.period.instant, kind: 'instant' }
  if (context?.period.kind === 'duration') {
    return { start: context.period.startDate, end: context.period.endDate, kind: 'duration' }
  }
  return null
}

function unit(fact: XbrlFact): { unit: string; currency: string | null } | null {
  const labels = fact.unit?.measures ?? []
  const currency = labels
    .map((label) => label.split(':').at(-1)?.toUpperCase() ?? '')
    .find((label) => /^[A-Z]{3}$/.test(label)) ?? null
  if (!currency) return null
  return { unit: currency, currency }
}

function quality(fact: XbrlFact, document: EdinetDetailedFinancialDocument, conceptRank: number): number {
  const factPeriod = period(fact.context)
  let score = 10_000 - conceptRank * 100
  if (factPeriod?.end === document.periodEnd) score += 40
  if (fact.context?.consolidation === 'consolidated') score += 20
  if ((fact.context?.dimensions.length ?? 0) === 0) score += 10
  if (fact.prefix === 'jppfs_cor' || fact.prefix === 'jpigp_cor') score += 5
  return score
}

function eligibleFacts(reader: XbrlFactReader, concept: string, valueKind: 'instant' | 'duration'): XbrlFact[] {
  return reader.findFacts(concept).filter((fact) => {
    const factPeriod = period(fact.context)
    return fact.numericValue != null
      && factPeriod?.kind === valueKind
      && reader.isPrimaryContext(fact.context)
      && unit(fact) != null
  })
}

function rawFact(
  document: EdinetDetailedFinancialDocument,
  standard: AccountingStandard,
  rule: ConceptRule,
  fact: XbrlFact,
  sourcePriority: number,
): DetailedFinancialFact | null {
  const factPeriod = period(fact.context)
  const factUnit = unit(fact)
  if (!factPeriod || !factUnit || fact.numericValue == null) return null
  const value = rule.absoluteValue ? Math.abs(fact.numericValue) : fact.numericValue
  const factId = detailedFactIdOf(document.documentId, rule.metric, fact.qname, fact.contextRef)
  return {
    factId,
    eventId: `edinet:${document.documentId}`,
    ticker: document.ticker,
    publishedAt: document.publishedAt,
    periodStart: factPeriod.start,
    periodEnd: factPeriod.end,
    valueKind: factPeriod.kind,
    metric: rule.metric,
    value,
    unit: factUnit.unit,
    currency: factUnit.currency,
    consolidationScope: scope(fact.context),
    // The filing's standard (DEI) covers the consolidated statements. Standalone statements are Japanese GAAP,
    // except an IFRS set some filers add beside them (4494): there the element's own taxonomy says which. Only the
    // money-flow items take that into account, so the existing items stay as they were.
    accountingStandard: MONEY_FLOW_METRIC_SET.has(rule.metric) && scope(fact.context) === 'standalone'
      ? (/IFRS$/.test(fact.localName) ? 'IFRS' : 'JGAAP')
      : standard,
    correctionStatus: document.correctionStatus ?? (document.documentType === '130' ? 'corrected' : 'original'),
    source: 'edinet_xbrl',
    sourceConcept: fact.qname,
    sourceNamespace: fact.namespaceUri || null,
    contextRef: fact.contextRef,
    dimensions: fact.context?.dimensions ?? [],
    disclosureId: document.disclosureId ?? document.documentId,
    documentId: document.documentId,
    sourcePriority,
    derivationMethod: rule.absoluteValue ? 'absolute_cash_outflow' : null,
    inputFactIds: [],
    definitionVersion: null,
  }
}

function dedupePreferred(facts: DetailedFinancialFact[]): DetailedFinancialFact[] {
  const preferred = new Map<string, DetailedFinancialFact>()
  for (const fact of facts) {
    const key = [fact.metric, fact.periodStart, fact.periodEnd, fact.consolidationScope, fact.accountingStandard, fact.currency].join('|')
    const current = preferred.get(key)
    if (!current || fact.sourcePriority > current.sourcePriority) preferred.set(key, fact)
  }
  return [...preferred.values()]
}

function derivedFact(
  metric: DetailedFinancialMetric,
  inputs: DetailedFinancialFact[],
  method: string,
  version: string,
): DetailedFinancialFact {
  const anchor = inputs[0]
  const value = inputs.reduce((sum, fact) => sum + fact.value, 0)
  return {
    ...anchor,
    factId: `detail:${stableId([metric, version, ...inputs.map((fact) => fact.factId).sort()])}`,
    metric,
    value,
    source: 'calculated',
    sourceConcept: metric,
    sourceNamespace: null,
    contextRef: inputs.map((fact) => fact.contextRef).join(','),
    sourcePriority: 10_000,
    derivationMethod: method,
    inputFactIds: inputs.map((fact) => fact.factId),
    definitionVersion: version,
  }
}

function matchingPeriod(facts: DetailedFinancialFact[], metric: DetailedFinancialMetric, anchor: DetailedFinancialFact): DetailedFinancialFact[] {
  return facts.filter((fact) => (
    fact.metric === metric
    && fact.periodStart === anchor.periodStart
    && fact.periodEnd === anchor.periodEnd
    && fact.consolidationScope === anchor.consolidationScope
    && fact.accountingStandard === anchor.accountingStandard
    && fact.currency === anchor.currency
  ))
}

function appendDerivedFacts(facts: DetailedFinancialFact[]): DetailedFinancialFact[] {
  const output = [...facts]
  const anchors = facts.filter((fact) => fact.metric === 'capex_property_plant_equipment')
  for (const anchor of anchors) {
    const intangible = matchingPeriod(facts, 'capex_intangible_assets', anchor)[0]
    output.push(derivedFact(
      'capex',
      intangible ? [anchor, intangible] : [anchor],
      intangible ? 'PPE acquisition cash outflow + intangible acquisition cash outflow' : 'PPE acquisition cash outflow; no separately disclosed intangible acquisition cash outflow',
      'capex-cash-acquisition-v1',
    ))
  }

  const instantAnchors = facts.filter((fact) => fact.valueKind === 'instant')
  const keys = new Set(instantAnchors.map((fact) => [
    fact.periodEnd, fact.consolidationScope, fact.accountingStandard, fact.currency,
  ].join('|')))
  for (const key of keys) {
    const group = instantAnchors.filter((fact) => [
      fact.periodEnd, fact.consolidationScope, fact.accountingStandard, fact.currency,
    ].join('|') === key)
    if (group.some((fact) => fact.metric === 'interest_bearing_debt')) continue
    const maturityBuckets = ['short_term_debt', 'long_term_debt']
      .flatMap((metric) => group.filter((fact) => fact.metric === metric))
    const hasInclusiveAggregate = maturityBuckets.some((fact) => (
      DEBT_AGGREGATE_CONCEPTS.has(fact.sourceConcept.split(':').at(-1) ?? '')
    ))
    const components = hasInclusiveAggregate
      ? maturityBuckets
      : [
          ...maturityBuckets,
          ...group.filter((fact) => fact.metric === 'bonds' || fact.metric === 'lease_liabilities'),
        ]
    if (components.length > 0) {
      output.push(derivedFact(
        'interest_bearing_debt', components,
        'Short-term debt + long-term debt + bonds + recognized lease liabilities',
        'interest-bearing-debt-including-leases-v1',
      ))
    }
  }
  return dedupePreferred(output)
}

export function parseEdinetDetailedFinancialFacts(
  reader: XbrlFactReader,
  document: EdinetDetailedFinancialDocument,
): DetailedFinancialFact[] {
  const standard = accountingStandard(reader)
  const extracted: DetailedFinancialFact[] = []
  for (const rule of CONCEPT_RULES) {
    if (rule.combine === 'sum') {
      const byPeriod = new Map<string, DetailedFinancialFact[]>()
      for (const [conceptRank, concept] of rule.concepts.entries()) {
        for (const fact of eligibleFacts(reader, concept, rule.valueKind)) {
          const normalized = rawFact(document, standard, rule, fact, quality(fact, document, conceptRank))
          if (!normalized) continue
          const key = [normalized.periodStart, normalized.periodEnd, normalized.consolidationScope, normalized.currency].join('|')
          const group = byPeriod.get(key) ?? []
          group.push(normalized)
          byPeriod.set(key, group)
        }
      }
      for (const group of byPeriod.values()) {
        const uniqueConcepts = new Map<string, DetailedFinancialFact>()
        for (const fact of group) {
          const current = uniqueConcepts.get(fact.sourceConcept)
          if (!current || fact.sourcePriority > current.sourcePriority) uniqueConcepts.set(fact.sourceConcept, fact)
        }
        const components = [...uniqueConcepts.values()]
        const aggregateConcepts = new Set(rule.aggregateConcepts ?? [])
        const aggregates = components.filter((fact) => (
          aggregateConcepts.has(fact.sourceConcept.split(':').at(-1) ?? '')
        ))
        if (aggregates.length > 0) {
          extracted.push(aggregates.sort((a, b) => b.sourcePriority - a.sourcePriority)[0])
        } else if (components.length === 1) extracted.push(components[0])
        else if (components.length > 1) {
          extracted.push(derivedFact(
            rule.metric,
            components,
            `Sum of non-overlapping ${rule.metric} components`,
            `${rule.metric}-components-v1`,
          ))
        }
      }
      continue
    }
    for (const [conceptRank, concept] of rule.concepts.entries()) {
      for (const fact of eligibleFacts(reader, concept, rule.valueKind)) {
        const normalized = rawFact(document, standard, rule, fact, quality(fact, document, conceptRank))
        if (normalized) extracted.push(normalized)
      }
    }
  }
  return appendDerivedFacts(dedupePreferred(extracted))
}

const GAP_PATTERNS: Readonly<Record<DetailedConceptGapCategory, RegExp>> = {
  cash: /cash|deposit/i,
  debt: /debt|borrowings|loanspayable|bondspayable|commercialpaper|lease.*liabil|interestbearing/i,
  depreciation_amortization: /depreciation|amortization/i,
  capex: /capitalexpenditure|acquir.*(?:property|equipment|intangible)|purchase.*(?:property|equipment|intangible)|addition.*(?:fixedasset|property|equipment|intangible)/i,
  goodwill: /goodwill/i,
}

const GAP_NORMALIZED_METRICS: Readonly<Record<DetailedConceptGapCategory, DetailedFinancialMetric[]>> = {
  cash: ['cash_and_cash_equivalents'],
  debt: ['interest_bearing_debt', 'short_term_debt', 'long_term_debt', 'bonds', 'lease_liabilities'],
  depreciation_amortization: ['depreciation_amortization'],
  capex: ['capex', 'capex_property_plant_equipment', 'capex_intangible_assets'],
  goodwill: ['goodwill'],
}

/** Records likely company-extension concepts only when the corresponding normalized value is missing. */
export function analyzeDetailedConceptGaps(
  reader: XbrlFactReader,
  normalized: DetailedFinancialFact[],
): DetailedConceptGapReport {
  const recognized = new Set(normalized.map((fact) => fact.sourceConcept))
  const output: DetailedConceptGapReport = {}
  for (const category of Object.keys(GAP_PATTERNS) as DetailedConceptGapCategory[]) {
    if (normalized.some((fact) => GAP_NORMALIZED_METRICS[category].includes(fact.metric))) continue
    const candidates = reader.facts.filter((fact) => (
      fact.numericValue != null
      && reader.isPrimaryContext(fact.context)
      && unit(fact) != null
      && GAP_PATTERNS[category].test(fact.localName)
      && !recognized.has(fact.qname)
      && !(category === 'debt' && /receivable|repayment|proceeds|increase|decrease|collection|payments|purchase/i.test(fact.localName))
      && !(category === 'depreciation_amortization' && /accumulated|segmentinformation/i.test(fact.localName))
    ))
    const names = [...new Set(candidates.map((fact) => fact.qname))].sort().slice(0, 40)
    if (names.length > 0) output[category] = names
  }
  return output
}

export interface AnnualReportIndexRow {
  docID: string
  periodEnd?: string | null
  submitDateTime?: string | null
  parentDocID?: string | null
}

/**
 * Picks the annual reports (and their corrections) to read for each ticker, ordered by ticker and filing
 * time. Without periods, only each ticker's latest fiscal period is kept (the original behaviour). With
 * periods = N, the N latest fiscal periods are kept; a correction that carries no period end of its own
 * takes the period of the original it corrects, when that original is in the list. A correction whose period
 * cannot be found that way is left out and passed to onUnresolved, so that the caller can report it.
 */
export function selectAnnualReports<T extends AnnualReportIndexRow>(
  documents: T[],
  tickerOf: (document: T) => string | null,
  periods?: number,
  onUnresolved?: (document: T) => void,
): T[] {
  const bySubmitTime = (left: T, right: T) => (left.submitDateTime ?? '').localeCompare(right.submitDateTime ?? '')
  const grouped = new Map<string, T[]>()
  for (const document of documents) {
    const ticker = tickerOf(document)
    if (!ticker) continue
    grouped.set(ticker, [...(grouped.get(ticker) ?? []), document])
  }
  const selected: T[] = []
  for (const group of grouped.values()) {
    if (periods == null) {
      const latestPeriod = group.map((document) => document.periodEnd ?? '').sort().at(-1) ?? ''
      selected.push(...group.filter((document) => (document.periodEnd ?? '') === latestPeriod))
      continue
    }
    const byId = new Map(group.map((document) => [document.docID, document]))
    const resolved = group.map((document) => ({
      ...document,
      periodEnd: document.periodEnd || (document.parentDocID ? byId.get(document.parentDocID)?.periodEnd : null) || null,
    }))
    for (const [position, document] of resolved.entries()) if (document.periodEnd == null) onUnresolved?.(group[position])
    const kept = new Set([...new Set(resolved.flatMap((document) => document.periodEnd ?? []))].sort().reverse().slice(0, periods))
    selected.push(...resolved.filter((document) => document.periodEnd != null && kept.has(document.periodEnd)))
  }
  return selected.sort((left, right) => (
    (tickerOf(left) ?? '').localeCompare(tickerOf(right) ?? '') || bySubmitTime(left, right)
  ))
}

export function selectDetailedFactsAsOf(
  facts: DetailedFinancialFact[],
  asOf: string,
): DetailedFinancialFact[] {
  const cutoff = asOf.length === 10 ? `${asOf}T23:59:59` : asOf
  return facts.filter((fact) => fact.publishedAt <= cutoff)
}

export function latestDetailedFact(
  facts: DetailedFinancialFact[],
  metric: DetailedFinancialMetric,
  valueKind?: 'instant' | 'duration',
): DetailedFinancialFact | undefined {
  const matching = facts.filter((fact) => (
    fact.metric === metric
    && (!valueKind || fact.valueKind === valueKind)
  ))
  const consolidated = matching.filter((fact) => fact.consolidationScope === 'consolidated')
  return (consolidated.length > 0 ? consolidated : matching)
    .sort((a, b) => a.periodEnd.localeCompare(b.periodEnd) || a.publishedAt.localeCompare(b.publishedAt))
    .at(-1)
}
