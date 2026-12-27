import type { FlowKind, FlowNode, FlowValue } from '@/lib/money-flow-diagrams'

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
