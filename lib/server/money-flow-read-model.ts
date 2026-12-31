import { client, ensureReady } from '@/lib/db/client'
import type { DetailedFinancialMetric } from '@/lib/detailed-financial-foundation'
import type { ConsolidationScope } from '@/lib/financial-foundation'
import {
  filingInventoryTotals, filingTradeTurnover, MONEY_FLOW_STATEMENT_CHECK_TYPE, MONEY_FLOW_STATEMENT_CHECK_VERSION, TURNOVER_FLOW,
  type InventoryTotal, type StatementCheckResult, type TradeTurnover,
} from '@/lib/money-flow-statement-check'
import { TRADE_PARTS, type TradeSide } from '@/lib/money-flow-trade-totals'
import { periodMonths } from '@/lib/money-flow-tables'
import {
  bsDiagram, cfDiagram, crossChecks, filingScope, flowPeriods, MONEY_FLOW_DIAGRAM_METRICS, plDiagram, turnoverDiagram,
  type FlowCrossCheck, type FlowDiagram, type FlowPeriod,
} from '@/lib/money-flow-diagrams'
import { INGESTION_COLUMNS, ingestionOf, sameIngestion, type DocumentIngestion } from '@/lib/server/detailed-financial-foundation-store'

/**
 * お金の流れ (PR-B): what one ticker's annual reports give, period by period, read from the database only (owner
 * decision 2026-12-27). No filing is fetched and no kept file is opened here; nothing is written. Each period is
 * the latest annual report for it (a correction included) published by the date asked, in its consolidated
 * figures, or its standalone ones when it has none; the prior figures of a period come from the same report.
 */
export const MONEY_FLOW_PERIODS = 5

const TRADE_METRICS: DetailedFinancialMetric[] = [
  'accounts_receivable', ...TRADE_PARTS.receivables, 'accounts_payable', ...TRADE_PARTS.payables,
]
const INVENTORY_METRICS: DetailedFinancialMetric[] = ['inventories', 'merchandise_and_finished_goods', 'work_in_process', 'raw_materials_and_supplies',
  'merchandise', 'finished_goods', 'raw_materials', 'supplies', 'costs_on_uncompleted_construction_contracts', 'raw_materials_and_supplies_construction',
  'real_estate_for_sale', 'real_estate_for_sale_in_process', 'real_estate_for_sale_construction', 'other_inventories']
export const MONEY_FLOW_READ_METRICS: DetailedFinancialMetric[] = [
  ...new Set([...TRADE_METRICS, ...INVENTORY_METRICS, ...Object.values(TURNOVER_FLOW), ...MONEY_FLOW_DIAGRAM_METRICS]),
]
/** Companies to compare with: 会社四季報の比較会社 first, then the same 60-way category (owner decision 2026-12-27). */
export const MONEY_FLOW_CANDIDATE_LIMIT = 100

/** The statements this model runs, kept here so a test can ask the database for their plans. */
export const MONEY_FLOW_QUERIES = {
  // detailed_financial_facts_ticker_metric_period_idx (ticker, metric, period_end, published_at).
  facts: `
    SELECT * FROM detailed_financial_facts
    WHERE ticker = ? AND metric IN (${MONEY_FLOW_READ_METRICS.map(() => '?').join(',')}) AND published_at <= ?
    ORDER BY period_end, published_at, metric`,
  // The primary key (checkpoint_type, checkpoint_key).
  tickerScope: `
    SELECT status, details_json FROM financial_foundation_backfill_checkpoints
    WHERE checkpoint_type = 'detailed_financial_periods' AND checkpoint_key = ?`,
  checks: (count: number) => `
    SELECT checkpoint_key, status, details_json FROM financial_foundation_backfill_checkpoints
    WHERE checkpoint_type = ? AND checkpoint_key IN (${Array.from({ length: count }, () => '?').join(',')})`,
  // The ingestion that stored each document's rows (the primary key): a check is used only for the rows it read.
  ingestions: (count: number) => `
    SELECT document.checkpoint_key, ${INGESTION_COLUMNS} FROM financial_foundation_backfill_checkpoints AS document
    WHERE document.checkpoint_type = 'detailed_financial' AND document.checkpoint_key IN (${Array.from({ length: count }, () => '?').join(',')})`,
  // The primary key (ticker, position).
  rivals: `SELECT position, rival_code, rival_name FROM stock_shikiho_rivals WHERE ticker = ? ORDER BY position`,
  // The primary key, then idx_classification_major.
  category: `SELECT major_category FROM stock_classification WHERE ticker = ?`,
  peers: `SELECT ticker FROM stock_classification WHERE major_category = ? AND ticker <> ? ORDER BY ticker LIMIT ${MONEY_FLOW_CANDIDATE_LIMIT}`,
  // detailed_financial_facts_ticker_metric_period_idx: which of them have money-flow figures at all.
  withFigures: (count: number) => `
    SELECT DISTINCT ticker FROM detailed_financial_facts
    WHERE ticker IN (${Array.from({ length: count }, () => '?').join(',')}) AND metric = 'total_assets'`,
} as const

export interface MoneyFlowPeriod {
  periodEnd: string
  document: { id: string; publishedAt: string; corrected: boolean }
  /** consolidated, or standalone for a report with no consolidated figures (standaloneOnly). */
  scope: ConsolidationScope
  standaloneOnly: boolean
  accountingStandard: string
  /** The standard or the scope differs from the period before it (the next older one shown). */
  standardChanged: boolean
  scopeChanged: boolean
  /**
   * The statement check of the report: completed, missing_files, no_rows, failed, or not_checked (none yet, of an
   * older version, or made on rows the ingestion has replaced since).
   */
  check: string
  trade: Record<TradeSide, { current: TradeTurnover | null; prior: TradeTurnover | null }>
  inventories: { current: InventoryTotal | null; prior: InventoryTotal | null }
  /**
   * The items of the period and of the year before, both from this report (前期比は同じ有報の前期の数字と比べる);
   * null without a statement check of the current version.
   */
  flow: { current: FlowPeriod | null; prior: FlowPeriod | null }
  /** How many months the period and the year before cover (from the P/L's dates); null when no P/L line gives them. */
  months: { current: number | null; prior: number | null }
  /** The diagrams of the period (each drawn or not on its own, with the reason). */
  diagrams: { pl: FlowDiagram; cf: FlowDiagram; bs: FlowDiagram; turnover: ReturnType<typeof turnoverDiagram> } | null
  /** 3表のつながりの照合 against the year before in the same report. */
  crossChecks: FlowCrossCheck[]
}

export interface MoneyFlowCandidate {
  ticker: string | null
  name: string | null
  /** Has figures for お金の流れ (the company may still be one the diagrams leave out: its own answer says). */
  hasFigures: boolean
}

export interface MoneyFlowReadModel {
  ticker: string
  asOf: string | null
  /** covered; excluded (a financial company, a fund, …: the reason says which); no_data. */
  coverage: 'covered' | 'excluded' | 'no_data'
  reason: string | null
  periods: MoneyFlowPeriod[]
  /** 会社四季報の比較会社 (in its order, a company without a code too), then the same 60-way category. */
  candidates: { rivals: MoneyFlowCandidate[]; sameCategory: MoneyFlowCandidate[] }
}

function parseDetails(json: unknown): Record<string, unknown> {
  try {
    const value = JSON.parse(String(json ?? '{}'))
    return value && typeof value === 'object' ? value as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

const EXCLUDED: Record<string, string> = {
  financial: '金融業（銀行・保険・証券など）は、お金の流れの図の対象外です。',
  fund_etf: 'ETF・ETN・ファンドは対象外です。',
  reit: 'REIT・投資法人は対象外です。',
  preferred: '優先株式は対象外です。',
  foreign: '外国株は対象外です。',
  other_security: '市場区分「その他」の非普通株商品は対象外です。',
}

export async function getMoneyFlowReadModel(ticker: string, requestedAsOf?: string | null): Promise<MoneyFlowReadModel> {
  await ensureReady()
  const asOf = requestedAsOf ? requestedAsOf.slice(0, 10) : null
  const scopeRow = (await client.execute({ sql: MONEY_FLOW_QUERIES.tickerScope, args: [ticker] })).rows[0]
  const tickerScope = scopeRow ? String(parseDetails(scopeRow.details_json).scope ?? '') : ''
  if (EXCLUDED[tickerScope]) return { ticker, asOf, coverage: 'excluded', reason: EXCLUDED[tickerScope], periods: [], candidates: { rivals: [], sameCategory: [] } }

  const rows = (await client.execute({
    sql: MONEY_FLOW_QUERIES.facts,
    args: [ticker, ...MONEY_FLOW_READ_METRICS, asOf ? `${asOf}T23:59:59` : '9999-12-31T23:59:59'],
  })).rows
  const facts = rows.map((row): MoneyFlowFact => ({
    metric: String(row.metric) as DetailedFinancialMetric,
    value: Number(row.value),
    sourceConcept: String(row.source_concept),
    periodStart: row.period_start == null ? null : String(row.period_start),
    periodEnd: String(row.period_end),
    publishedAt: String(row.published_at),
    consolidationScope: String(row.consolidation_scope) as ConsolidationScope,
    accountingStandard: String(row.accounting_standard),
    correctionStatus: String(row.correction_status),
    derivationMethod: row.derivation_method == null ? null : String(row.derivation_method),
    documentId: String(row.document_id ?? row.disclosure_id),
  }))

  // Each report's own period is the latest period end it gives; the latest report published for a period wins.
  const documents = new Map<string, MoneyFlowReport>()
  for (const fact of facts) {
    const document = documents.get(fact.documentId) ?? { id: fact.documentId, periodEnd: fact.periodEnd, publishedAt: fact.publishedAt, corrected: false, facts: [] }
    document.facts.push(fact)
    if (fact.periodEnd > document.periodEnd) document.periodEnd = fact.periodEnd
    if (fact.correctionStatus === 'corrected') document.corrected = true
    documents.set(fact.documentId, document)
  }
  const latest = new Map<string, MoneyFlowReport>()
  for (const document of documents.values()) {
    const current = latest.get(document.periodEnd)
    if (!current || document.publishedAt > current.publishedAt || (document.publishedAt === current.publishedAt && document.id > current.id)) {
      latest.set(document.periodEnd, document)
    }
  }
  const chosen = [...latest.values()]
    .sort((a, b) => b.periodEnd.localeCompare(a.periodEnd)).slice(0, MONEY_FLOW_PERIODS)
  if (chosen.length === 0) return { ticker, asOf, coverage: 'no_data', reason: null, periods: [], candidates: { rivals: [], sameCategory: [] } }

  const checkRows = (await client.execute({
    sql: MONEY_FLOW_QUERIES.checks(chosen.length),
    args: [MONEY_FLOW_STATEMENT_CHECK_TYPE, ...chosen.map((document) => document.id)],
  })).rows
  const checks = new Map(checkRows.map((row) => [String(row.checkpoint_key), { status: String(row.status), details: parseDetails(row.details_json) }]))
  const ingestions = new Map((await client.execute({
    sql: MONEY_FLOW_QUERIES.ingestions(chosen.length), args: chosen.map((document) => document.id),
  })).rows.map((row) => [String(row.checkpoint_key), ingestionOf(row)]))

  const periods = chosen.map((document) => moneyFlowPeriod(document, checks.get(document.id), ingestions.get(document.id)))
  for (let index = 0; index < periods.length - 1; index += 1) {
    periods[index].standardChanged = periods[index].accountingStandard !== periods[index + 1].accountingStandard
    periods[index].scopeChanged = periods[index].scope !== periods[index + 1].scope
  }
  return { ticker, asOf, coverage: 'covered', reason: null, periods, candidates: await comparisonCandidates(ticker) }
}

export interface MoneyFlowFact {
  metric: DetailedFinancialMetric
  value: number
  sourceConcept: string
  periodStart: string | null
  periodEnd: string
  publishedAt: string
  consolidationScope: ConsolidationScope
  accountingStandard: string
  correctionStatus: string
  derivationMethod: string | null
  documentId: string
}

export interface MoneyFlowReport { id: string; periodEnd: string; publishedAt: string; corrected: boolean; facts: MoneyFlowFact[] }

/**
 * One period of the answer: a report's rows, its statement check as saved and the ingestion of its rows now (the
 * check is used only when it was made on those rows). Nothing is read here.
 */
export function moneyFlowPeriod(
  document: MoneyFlowReport,
  saved: { status: string; details: Record<string, unknown> } | undefined,
  ingestion: DocumentIngestion | undefined,
): MoneyFlowPeriod {
  const own = document.facts
  const scope: ConsolidationScope = own.some((fact) => fact.consolidationScope === 'consolidated') ? 'consolidated' : 'standalone'
  // A saved record of another check version or of rows the ingestion has replaced is no record of these rows, whatever its
  // status (Codex PRB-r6 5: an old missing_files or failed was shown as the new rows' status).
  const savedIsCurrent = saved != null && saved.details.version === MONEY_FLOW_STATEMENT_CHECK_VERSION
    && sameIngestion(saved.details.ingestion as DocumentIngestion | undefined, ingestion)
  const check = savedIsCurrent && saved.status === 'completed' ? saved.details as unknown as StatementCheckResult : null
  // Both standards at one period end (4494): no trade or inventory totals here either, as in the diagrams.
  const twoStandards = filingScope({ scope, facts: own, check })?.twoStandards ?? false
  const turnover = twoStandards ? [] : filingTradeTurnover(own, scope, check)
  const inventory = twoStandards ? [] : filingInventoryTotals(own, scope, check)
  const priorEnd = [...new Set(own.map((fact) => fact.periodEnd))].sort().reverse().find((end) => end < document.periodEnd) ?? null
  const pick = <T extends { periodEnd: string }>(items: T[], end: string | null) => (end ? items.find((item) => item.periodEnd === end) ?? null : null)
  const revenue = own.find((fact) => fact.consolidationScope === scope && fact.periodEnd === document.periodEnd && fact.metric === 'filed_revenue')
  // From the P/L and C/F totals of the period only (Codex TBL-r1: a note's line of another length came first); two
  // starts for one end give no length (the period is then not compared, as one not 12 months long would not be).
  const months = (end: string | null) => {
    const starts = new Set(own.filter((one) => one.consolidationScope === scope && one.periodEnd === end && one.periodStart != null
      && PERIOD_LENGTH_METRICS.has(one.metric)).map((one) => one.periodStart!))
    return end && starts.size === 1 ? periodMonths([...starts][0], end) : null
  }
  const flows = flowPeriods({ documentId: document.id, publishedAt: document.publishedAt, scope, facts: own, check })
  const current = flows.find((period) => period.periodEnd === document.periodEnd) ?? null
  const prior = flows.find((period) => period.periodEnd < document.periodEnd) ?? null
  return {
    periodEnd: document.periodEnd,
    document: { id: document.id, publishedAt: document.publishedAt, corrected: document.corrected },
    scope,
    standaloneOnly: scope === 'standalone',
    // That of the figures the diagrams read (IFRS for a scope filed in both); without them, as stored.
    accountingStandard: current ? (current.standard === 'ifrs' ? 'IFRS' : 'JGAAP')
      : revenue?.accountingStandard ?? own.find((fact) => fact.consolidationScope === scope)?.accountingStandard ?? '',
    standardChanged: false,
    scopeChanged: false,
    check: savedIsCurrent ? saved.status : 'not_checked',
    trade: {
      receivables: { current: pick(turnover.filter((item) => item.side === 'receivables'), document.periodEnd), prior: pick(turnover.filter((item) => item.side === 'receivables'), priorEnd) },
      payables: { current: pick(turnover.filter((item) => item.side === 'payables'), document.periodEnd), prior: pick(turnover.filter((item) => item.side === 'payables'), priorEnd) },
    },
    inventories: { current: pick(inventory, document.periodEnd), prior: pick(inventory, priorEnd) },
    flow: { current, prior },
    months: { current: months(document.periodEnd), prior: months(prior?.periodEnd ?? priorEnd) },
    diagrams: current ? { pl: plDiagram(current), cf: cfDiagram(current), bs: bsDiagram(current), turnover: turnoverDiagram(current) } : null,
    crossChecks: current ? crossChecks(current, prior) : [],
  }
}

const PERIOD_LENGTH_METRICS = new Set<DetailedFinancialMetric>(['filed_revenue', 'profit_loss', 'operating_cash_flow'])

async function comparisonCandidates(ticker: string): Promise<MoneyFlowReadModel['candidates']> {
  const rivals = (await client.execute({ sql: MONEY_FLOW_QUERIES.rivals, args: [ticker] })).rows
    .map((row) => ({ ticker: row.rival_code == null ? null : String(row.rival_code), name: String(row.rival_name) }))
  const category = (await client.execute({ sql: MONEY_FLOW_QUERIES.category, args: [ticker] })).rows[0]?.major_category
  const named = new Set([ticker, ...rivals.flatMap((rival) => (rival.ticker ? [rival.ticker] : []))])
  const peers = category == null ? [] : (await client.execute({ sql: MONEY_FLOW_QUERIES.peers, args: [String(category), ticker] })).rows
    .map((row) => String(row.ticker)).filter((peer) => !named.has(peer))
  const asked = [...new Set([...rivals.flatMap((rival) => (rival.ticker ? [rival.ticker] : [])), ...peers])]
  const withFigures = asked.length === 0 ? new Set<string>() : new Set((await client.execute({ sql: MONEY_FLOW_QUERIES.withFigures(asked.length), args: asked })).rows
    .map((row) => String(row.ticker)))
  return {
    rivals: rivals.map((rival) => ({ ...rival, hasFigures: rival.ticker != null && withFigures.has(rival.ticker) })),
    sameCategory: peers.map((peer) => ({ ticker: peer, name: null, hasFigures: withFigures.has(peer) })),
  }
}
