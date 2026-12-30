import type { FlowDiagram, FlowKind, FlowLink, FlowNode, FlowPeriod, FlowStatement, FlowValue } from '@/lib/money-flow-diagrams'
import { FLOW_ITEMS, type FlowItemKey } from '@/lib/money-flow-items'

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

/** How an amount is written: yen here; a US company would pass its own (dollars), the parts stay the same. */
export type AmountFormat = (value: number | null | undefined) => string

/** A box's label in the diagrams: its name, and its amount with its share (and 「その他を含む」 where the API says so). */
export function labelLines(node: FlowNode, base: number | null, format: AmountFormat = formatYen): [string, string] {
  const value = node.value?.value ?? node.flow
  const extra = node.value?.includesOther ? '　その他を含む' : ''
  return [node.label, `${format(value)}　${formatShare(value, base)}${extra}`]
}

/** A rough width of a label's lines in pixels (12px text): full-width characters 12.5, the rest 7. */
export function labelWidth(lines: readonly string[]): number {
  return Math.max(...lines.map((line) => [...line].reduce((sum, char) => sum + (char.charCodeAt(0) > 0xff ? 12.5 : 7), 0)))
}

/**
 * Every color and size of the money-flow diagrams, in one place (owner 2026-12-31: the finishing mock of ⑤ sets them).
 * The five tones are the owner's (via ⑤, 2026-12-31): sales and assets; costs and liabilities; income outside the main
 * business; profits and net assets; profit on the side (non-controlling interests). A rest (差し引き), a deduction
 * and an item below zero are hatched. Never the stock prices' red and blue; names and signs say the same, for those
 * who cannot tell the colors apart.
 */
export const MONEY_FLOW_THEME = {
  tone: { asset: '#475A73', cost: '#C08457', other: '#C9A227', gain: '#0F8A7E', side: '#7FBDB4' },
  hatch: { fill: '#FEF3C7', stripe: '#92400E', size: 6, line: 3 },
  chosen: '#1A4FA0',
  ink: { text: '#1F2937', amount: '#374151', leader: '#94A3B8', note: '#5B6675', halo: '#FFFFFF' },
  /** A line the statement shows but the parser did not read. */
  caution: { fill: '#FEF3C7', text: '#92400E' },
  /** Bands are their tone at this opacity; what a chosen item leaves out fades. */
  band: { opacity: 0.32, chosen: 0.35, faded: 0.1 },
  faded: 0.3,
  size: { name: 12, amount: 11, nameWeight: 600, amountWeight: 500, line: 14, height: 440, minWidth: 860 },
} as const

export type FlowTone = 'asset' | 'cost' | 'other' | 'gain' | 'side' | 'minus'
export const TONE_COLORS = MONEY_FLOW_THEME.tone
export const MINUS_COLORS = MONEY_FLOW_THEME.hatch
export const CHOSEN_COLOR = MONEY_FLOW_THEME.chosen

const ASSET_KEYS = new Set([
  'sales', 'cash', 'receivables', 'inventories', 'current_assets', 'ppe', 'intangible', 'goodwill', 'investments_other',
  'non_current_assets', 'deferred_assets', 'total_assets', 'cash_begin', 'cash_end', 'cash_available', 'fx', 'other_cash_changes',
])
const OTHER_INCOME_KEYS = new Set(['other_income', 'non_operating_income', 'extraordinary_income', 'finance_income', 'equity_method'])
const SIDE_KEYS = new Set(['nci_profit', 'nci'])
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
  return COST_KEYS.has(node.id) ? 'cost' : OTHER_INCOME_KEYS.has(node.id) ? 'other' : SIDE_KEYS.has(node.id) ? 'side' : 'gain'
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

// ── The screen (PR-C): which diagrams, for which period, and what to say when there are none ─────────────────────

export type ScreenStatement = 'pl' | 'cf' | 'bs'
export const SCREEN_STATEMENTS: Array<{ id: ScreenStatement; title: string; base: string }> = [
  { id: 'pl', title: 'P/L（損益計算書）', base: '売上高' },
  { id: 'cf', title: 'C/F（キャッシュ・フロー計算書）', base: '売上高' },
  { id: 'bs', title: 'B/S（貸借対照表）', base: '総資産' },
]

/** What the shares are of: sales on the P/L and C/F, total assets on the balance sheet. */
export function diagramBase(period: FlowPeriod | null, statement: FlowStatement): number | null {
  if (!period) return null
  return statement === 'pl' || statement === 'cf' ? period.items.sales.value : period.items.total_assets.value
}

/**
 * What the money-flow part shows for the API's answer: the diagrams, or one sentence why not. A 404 is a company whose
 * annual reports are not read yet (owner 2026-12-31: 「データを準備中」); a company left out says why (金融業 …).
 */
export type MoneyFlowScreen =
  | { kind: 'loading' }
  | { kind: 'diagrams' }
  | { kind: 'not_ready' | 'excluded' | 'error'; text: string }
export function moneyFlowScreen(
  model: { coverage: 'covered' | 'excluded' | 'no_data'; reason: string | null; periods: unknown[] } | null,
  loading: boolean,
  error: string,
): MoneyFlowScreen {
  const notReady = { kind: 'not_ready', text: 'データを準備中です。有価証券報告書（EDINET）の数値を取り込んだ後に、図を出します。' } as const
  if (error === 'HTTP 404') return notReady
  if (error) return { kind: 'error', text: 'お金の流れを取得できませんでした。' }
  if (loading || !model) return { kind: 'loading' }
  if (model.coverage === 'excluded') return { kind: 'excluded', text: model.reason ?? 'この銘柄は、お金の流れの図の対象外です。' }
  if (model.coverage === 'no_data' || model.periods.length === 0) return notReady
  return { kind: 'diagrams' }
}

/** 2026-03-31 → 2026年3月期. */
export function periodLabel(periodEnd: string): string {
  const [year, month] = periodEnd.split('-')
  return `${year}年${Number(month)}月期`
}

const STANDARD_NAMES: Record<string, string> = { IFRS: 'IFRS', JGAAP: '日本基準', USGAAP: '米国基準' }

/** The marks of a period beside its name: a corrected report, a new standard, a change of scope. */
export function periodMarks(period: {
  document: { corrected: boolean }; standardChanged: boolean; scopeChanged: boolean; standaloneOnly: boolean; accountingStandard: string
}): string[] {
  return [
    period.document.corrected ? '訂正あり' : null,
    period.standardChanged ? `この期から${STANDARD_NAMES[period.accountingStandard] ?? period.accountingStandard}` : null,
    period.scopeChanged ? '連結・単体が前の期と違う' : null,
    period.standaloneOnly ? '単体の数値' : null,
  ].filter((mark): mark is string => mark != null)
}

const CHECK_TEXTS: Record<string, string> = {
  not_checked: '本表との突き合わせが済んでいないため、図を出していません（未確認）。',
  missing_files: '本表との突き合わせに使う書類のファイルが無いため、図を出していません。',
  no_rows: '本表の行を読めなかったため、図を出していません。',
  failed: '本表との突き合わせに失敗したため、図を出していません。',
}

/** Why a period has no diagrams at all (its statement check), or why one diagram is not drawn (the API's detail). */
export function diagramProblem(diagram: FlowDiagram | null, check: string): string | null {
  if (!diagram) return CHECK_TEXTS[check] ?? CHECK_TEXTS.not_checked
  if (diagram.ok) return null
  if (diagram.reason === 'not_checked') return CHECK_TEXTS.not_checked
  return `この図は出していません：${diagram.detail}`
}

/** An item's name as the company's standard calls it. */
export function itemName(key: FlowItemKey, standard: 'ifrs' | 'japan'): string {
  const item: { label: string; ifrs?: string } = FLOW_ITEMS[key]
  return standard === 'ifrs' ? item.ifrs ?? item.label : item.label
}

/**
 * The lines under a diagram (the design of 2026-12-28, chapter 3): what the statement does not show, what it shows
 * but was not read (caution: not zero, it is in the rest), and the API's note on a rest. Rounding is said, small.
 */
export function restNotes(diagram: Extract<FlowDiagram, { ok: true }>, standard: 'ifrs' | 'japan' = 'japan', format: AmountFormat = formatYen): Array<{ text: string; caution: boolean }> {
  const names = (keys: FlowItemKey[]) => keys.map((key) => itemName(key, standard)).join('・')
  return diagram.rests.flatMap((rest) => {
    const node = diagram.nodes.find((candidate) => candidate.id === rest.id)
    const label = node?.label ?? '差し引き'
    if (rest.reason === 'rounding') return [{ text: `端数 ${format(node?.value?.value ?? node?.flow ?? null)}（${label}）`, caution: false }]
    const missing = rest.standsFor.filter((key) => !rest.unread.includes(key))
    return [
      missing.length > 0 && rest.reason === 'not_filed' ? { text: `本表に記載なし：${names(missing)}（「${label}」に入っています）`, caution: false } : null,
      missing.length > 0 && rest.reason === 'other_lines' ? { text: `「${label}」に含まれるもの：${names(missing)}`, caution: false } : null,
      rest.unread.length > 0 ? { text: `本表に行はあるが、読めていない：${names(rest.unread)}。0 ではありません。読めていない分は「${label}」に入っています。`, caution: true } : null,
      rest.note ? { text: rest.note, caution: false } : null,
    ].filter((line): line is { text: string; caution: boolean } => line != null)
  })
}
