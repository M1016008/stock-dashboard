import type { FlowKind, FlowLink, FlowNode, FlowStatement, FlowValue } from '@/lib/money-flow-diagrams'

/**
 * What the money-flow screen says about the API's values (PR-C). Browser-safe: no DB, no React.
 */

/**
 * Yen in 万・億・兆 with 3 or 4 significant digits (the design rules of 2026-12-28): 18.8億, 563億, 2,395億, 1.08兆.
 * compactNumberJa keeps 億 without decimals (19億, 3億), so the diagrams do not use it.
 */
export function formatYen(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—'
  const absolute = Math.abs(value)
  const [unit, name] = absolute >= 1e12 ? [1e12, '兆'] : absolute >= 1e8 ? [1e8, '億'] : absolute >= 1e4 ? [1e4, '万'] : [1, '円']
  const amount = absolute / unit
  const digits = unit === 1 || amount >= 100 ? 0 : amount >= 10 ? 1 : 2
  const text = amount.toLocaleString('ja-JP', { minimumFractionDigits: digits, maximumFractionDigits: digits })
  return `${value < 0 && text.replace(/[0.,]/g, '') !== '' ? '−' : ''}${text}${name}`
}

/** A share of the base (sales, or total assets on the balance sheet), one decimal: 5.3% / −14.1%. */
export function formatShare(value: number | null | undefined, base: number | null | undefined): string {
  if (value == null || base == null || !Number.isFinite(value) || !Number.isFinite(base) || base === 0) return '—'
  const share = (value / base) * 100
  const text = Math.abs(share).toFixed(1)
  return `${share < 0 && text !== '0.0' ? '−' : ''}${text}%`
}

export const FLOW_KIND_LABELS: Record<FlowKind, string> = {
  filed: '書類の値',
  sum_of_parts: '内訳の合計',
  difference: '差し引き',
  not_filed: '本表に記載なし',
  unread_line: '本表に行はあるが、読めていない',
}

/** The elements read, by local name (jppfs_cor:NotesReceivableTrade → NotesReceivableTrade). */
export function elementNames(value: Pick<FlowValue, 'concepts'>): string[] {
  return value.concepts.map((concept) => concept.slice(concept.indexOf(':') + 1))
}

/** A box's label in the diagrams: its name, and its amount with its share (and 「その他を含む」 where the API says so). */
export function labelLines(node: FlowNode, base: number | null): [string, string] {
  const value = node.value?.value ?? node.flow
  const extra = node.value?.includesOther ? '　その他を含む' : ''
  return [node.label, `${formatYen(value)}　${formatShare(value, base)}${extra}`]
}

/** A rough width of a label's lines in pixels (12px text): full-width characters 12.5, the rest 7. */
export function labelWidth(lines: readonly string[]): number {
  return Math.max(...lines.map((line) => [...line].reduce((sum, char) => sum + (char.charCodeAt(0) > 0xff ? 12.5 : 7), 0)))
}

/**
 * The mock's colors (owner decision 2026-12-28, in place of the grays): assets, sales and cash; profits and what comes
 * in; costs, liabilities and what goes out. A flow is its color, lighter. A rest (差し引き) and an item below zero are
 * hatched; on the cash flow statement an item below zero is money going out, colored as such (as in the mock). The
 * chosen item is the link color. Never the stock prices' red and blue. Names and signs say the same, for those who
 * cannot tell the colors apart.
 */
export type FlowTone = 'asset' | 'gain' | 'cost' | 'minus'
export const TONE_COLORS = { asset: '#334155', gain: '#0F766E', cost: '#A9744F' } as const
export const MINUS_COLORS = { fill: '#FEF3C7', stripe: '#92400E' } as const
export const CHOSEN_COLOR = '#1A4FA0'

const ASSET_KEYS = new Set([
  'sales', 'cash', 'receivables', 'inventories', 'current_assets', 'ppe', 'intangible', 'goodwill', 'investments_other',
  'non_current_assets', 'deferred_assets', 'total_assets', 'cash_begin', 'cash_end', 'cash_available', 'fx', 'other_cash_changes',
])
const COST_KEYS = new Set([
  'cost_of_sales', 'sga', 'other_expenses', 'non_operating_expenses', 'extraordinary_loss', 'finance_costs', 'income_tax',
  'payables', 'short_debt', 'current_liabilities', 'long_debt', 'non_current_liabilities', 'total_liabilities',
])

export function flowTone(statement: FlowStatement, node: FlowNode): FlowTone {
  const value = node.value?.value ?? null
  if (node.value?.kind === 'difference') return 'minus'
  if (ASSET_KEYS.has(node.id)) return statement === 'cf' || value == null || value >= 0 ? 'asset' : 'minus'
  if (statement === 'cf') return value != null && value < 0 ? 'cost' : 'gain'
  if (value != null && value < 0) return 'minus'
  return COST_KEYS.has(node.id) ? 'cost' : 'gain'
}

/** A band's color: what it goes to if that is a cost or an outflow, else what it comes from; a deduction is hatched's ink. */
export function linkColor(link: FlowLink, tones: ReadonlyMap<string, FlowTone>): string {
  if (link.deduction) return MINUS_COLORS.stripe
  const [from, to] = [tones.get(link.from), tones.get(link.to)]
  const tone = to === 'cost' ? to : from && from !== 'minus' ? from : to && to !== 'minus' ? to : 'minus'
  return tone === 'minus' ? MINUS_COLORS.stripe : TONE_COLORS[tone]
}

/** The order the screen lays a diagram out in: the API's, but 使えた現金 at the top of its column, as in the mock. */
export function screenOrder<T extends { nodes: FlowNode[] }>(diagram: T): T {
  const hub = diagram.nodes.findIndex((node) => node.id === 'cash_available')
  return hub <= 0 ? diagram : { ...diagram, nodes: [diagram.nodes[hub], ...diagram.nodes.filter((_, index) => index !== hub)] }
}
