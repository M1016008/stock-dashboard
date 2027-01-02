import type { FlowPeriod } from '@/lib/money-flow-diagrams'
import { FLOW_ITEMS, type FlowItemKey } from '@/lib/money-flow-items'

/**
 * お金の流れの 2 期・2 社の割合と指標（money-flow-diagrams から移した。中身は同じ）。画面（ブラウザ）で読むので、
 * 型のほかは node: の道具を使うファイルを読まない（money-flow-diagrams は有報の照合で node:crypto まで読む）。
 */

const labelOf = (period: FlowPeriod, key: FlowItemKey, below: boolean) => {
  const item: { label: string; ifrs?: string; below?: string; ifrsBelow?: string } = FLOW_ITEMS[key]
  if (below && period.standard === 'ifrs' && item.ifrsBelow) return item.ifrsBelow
  if (below && item.below) return item.below
  return period.standard === 'ifrs' && item.ifrs ? item.ifrs : item.label
}

export const COMPARE_ROWS: Record<'pl' | 'cf' | 'bs', FlowItemKey[]> = {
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
