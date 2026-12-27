import { client, ensureReady } from '@/lib/db/client'
import type { DetailedFinancialMetric } from '@/lib/detailed-financial-foundation'
import type { ConsolidationScope } from '@/lib/financial-foundation'
import {
  filingInventoryTotals, filingTradeTurnover, MONEY_FLOW_STATEMENT_CHECK_TYPE, MONEY_FLOW_STATEMENT_CHECK_VERSION, TURNOVER_FLOW,
  type InventoryTotal, type StatementCheckResult, type TradeTurnover,
} from '@/lib/money-flow-statement-check'
import { TRADE_PARTS, type TradeSide } from '@/lib/money-flow-trade-totals'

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
const INVENTORY_METRICS: DetailedFinancialMetric[] = ['inventories', 'merchandise_and_finished_goods', 'work_in_process', 'raw_materials_and_supplies']
export const MONEY_FLOW_READ_METRICS: DetailedFinancialMetric[] = [...TRADE_METRICS, ...INVENTORY_METRICS, ...Object.values(TURNOVER_FLOW)]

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
  /** The statement check of the report: completed, missing_files, no_rows, or not_checked (none yet, or older). */
  check: string
  trade: Record<TradeSide, { current: TradeTurnover | null; prior: TradeTurnover | null }>
  inventories: { current: InventoryTotal | null; prior: InventoryTotal | null }
}

export interface MoneyFlowReadModel {
  ticker: string
  asOf: string | null
  /** covered; excluded (a financial company, a fund, …: the reason says which); no_data. */
  coverage: 'covered' | 'excluded' | 'no_data'
  reason: string | null
  periods: MoneyFlowPeriod[]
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
  if (EXCLUDED[tickerScope]) return { ticker, asOf, coverage: 'excluded', reason: EXCLUDED[tickerScope], periods: [] }

  const rows = (await client.execute({
    sql: MONEY_FLOW_QUERIES.facts,
    args: [ticker, ...MONEY_FLOW_READ_METRICS, asOf ? `${asOf}T23:59:59` : '9999-12-31T23:59:59'],
  })).rows
  const facts = rows.map((row) => ({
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
  type Report = { id: string; periodEnd: string; publishedAt: string; corrected: boolean; facts: typeof facts }
  const documents = new Map<string, Report>()
  for (const fact of facts) {
    const document = documents.get(fact.documentId) ?? { id: fact.documentId, periodEnd: fact.periodEnd, publishedAt: fact.publishedAt, corrected: false, facts: [] }
    document.facts.push(fact)
    if (fact.periodEnd > document.periodEnd) document.periodEnd = fact.periodEnd
    if (fact.correctionStatus === 'corrected') document.corrected = true
    documents.set(fact.documentId, document)
  }
  const latest = new Map<string, Report>()
  for (const document of documents.values()) {
    const current = latest.get(document.periodEnd)
    if (!current || document.publishedAt > current.publishedAt || (document.publishedAt === current.publishedAt && document.id > current.id)) {
      latest.set(document.periodEnd, document)
    }
  }
  const chosen = [...latest.values()]
    .sort((a, b) => b.periodEnd.localeCompare(a.periodEnd)).slice(0, MONEY_FLOW_PERIODS)
  if (chosen.length === 0) return { ticker, asOf, coverage: 'no_data', reason: null, periods: [] }

  const checkRows = (await client.execute({
    sql: MONEY_FLOW_QUERIES.checks(chosen.length),
    args: [MONEY_FLOW_STATEMENT_CHECK_TYPE, ...chosen.map((document) => document.id)],
  })).rows
  const checks = new Map(checkRows.map((row) => [String(row.checkpoint_key), { status: String(row.status), details: parseDetails(row.details_json) }]))

  const periods = chosen.map((document): MoneyFlowPeriod => {
    const own = document.facts
    const scope: ConsolidationScope = own.some((fact) => fact.consolidationScope === 'consolidated') ? 'consolidated' : 'standalone'
    const saved = checks.get(document.id)
    const check = saved?.status === 'completed' && saved.details.version === MONEY_FLOW_STATEMENT_CHECK_VERSION
      ? saved.details as unknown as StatementCheckResult : null
    const turnover = filingTradeTurnover(own, scope, check)
    const inventory = filingInventoryTotals(own, scope, check)
    const priorEnd = [...new Set(own.map((fact) => fact.periodEnd))].sort().reverse().find((end) => end < document.periodEnd) ?? null
    const pick = <T extends { periodEnd: string }>(items: T[], end: string | null) => (end ? items.find((item) => item.periodEnd === end) ?? null : null)
    const revenue = own.find((fact) => fact.consolidationScope === scope && fact.periodEnd === document.periodEnd && fact.metric === 'filed_revenue')
    return {
      periodEnd: document.periodEnd,
      document: { id: document.id, publishedAt: document.publishedAt, corrected: document.corrected },
      scope,
      standaloneOnly: scope === 'standalone',
      accountingStandard: revenue?.accountingStandard ?? own.find((fact) => fact.consolidationScope === scope)?.accountingStandard ?? '',
      standardChanged: false,
      scopeChanged: false,
      check: !saved ? 'not_checked' : saved.status === 'completed' && !check ? 'not_checked' : saved.status,
      trade: {
        receivables: { current: pick(turnover.filter((item) => item.side === 'receivables'), document.periodEnd), prior: pick(turnover.filter((item) => item.side === 'receivables'), priorEnd) },
        payables: { current: pick(turnover.filter((item) => item.side === 'payables'), document.periodEnd), prior: pick(turnover.filter((item) => item.side === 'payables'), priorEnd) },
      },
      inventories: { current: pick(inventory, document.periodEnd), prior: pick(inventory, priorEnd) },
    }
  })
  for (let index = 0; index < periods.length - 1; index += 1) {
    periods[index].standardChanged = periods[index].accountingStandard !== periods[index + 1].accountingStandard
    periods[index].scopeChanged = periods[index].scope !== periods[index + 1].scope
  }
  return { ticker, asOf, coverage: 'covered', reason: null, periods }
}
