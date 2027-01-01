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

/** A name's width: two lines (the name bold, then amount and share), or the small one line 「名前　金額　割合」. */
export function nameWidth(node: FlowNode, two: boolean, size: { nameFont: number; amountFont: number; smallFont: number }, base: number | null, format: AmountFormat = formatYen): number {
  const [name, amount] = labelLines(node, base, format)
  return Math.ceil(two ? Math.max(labelWidth([name], size.nameFont), labelWidth([amount], size.amountFont)) : labelWidth([`${name}　${amount}`], size.smallFont))
}

/** A rough width of a label's lines in pixels: at 12px, full-width characters 12.5 and the rest 7 (bold 13px by default). */
export function labelWidth(lines: readonly string[], font: number = MONEY_FLOW_LOOK.desktop.nameFont): number {
  return Math.max(...lines.map((line) => [...line].reduce((sum, char) => sum + (char.charCodeAt(0) > 0xff ? 12.5 : 7), 0))) * (font / 12)
}

/**
 * Every color and size of the money-flow diagrams, in one place: ⑤'s finishing mock of 2026-12-31
 * (design-20261230/money-flow-20261231/money-flow-tokens.md, chapters 1 and 2), the owner's colors.
 * Five meanings: sales and assets; costs and liabilities; income outside the main business; profits and net assets;
 * profit on the side (non-controlling interests). A bar is its color; a band is the color mixed with white (opaque, so
 * bands never darken where they cross). A rest, a shortfall and a deduction are hatched in a meaning's color. Never the
 * stock prices' red and blue; names and signs say the same, for those who cannot tell the colors apart.
 */
/** The width a diagram is laid out at: the box's, or the one before while the box is not shown (0 wide). */
export const drawnWidth = (measured: number, previous: number): number => (measured > 0 ? Math.floor(measured) : previous)

export const MONEY_FLOW_LOOK = {
  color: { asset: '#475A73', cost: '#C08457', nonop: '#C9A227', profit: '#0F8A7E', side: '#7FBDB4' },
  band: { asset: '#C8CED5', cost: '#ECDACD', nonop: '#EFE3BE', profit: '#B7DCD8', side: '#D9EBE9' },
  hatch: {
    angle: 45, gap: 5, line: 1.6,
    bandLine: { asset: '#8D99A8', cost: '#D8B397', nonop: '#DEC579', profit: '#6AB6AF', side: '#B0D6D1' },
    barGround: '#FFFFFF', barOutline: 1,
  },
  dim: { band: 0.12, bar: 0.22, label: 0.32 },
  ink: { name: '#1C2430', amount: '#4A5565', small: '#5F6B7A', rule: '#E3E8EE', leader: '#AEB8C4', selected: '#1A4FA0', halo: '#FFFFFF' },
  /** The chosen bar: a dark outline (the link blue is for the chosen item's panel and the tabs only). */
  chosen: { outline: '#1C2430', width: 1.5 },
  // Sizes (chapter 1). The phone's diagram fits its width (304px at 390), never scrolled sideways (owner 12/31).
  desktop: { bar: 10, gap: 34, flowHeight: 440, nameFont: 13, nameWeight: 700, amountFont: 12, smallFont: 11.5,
    twoLineMinHeight: 26, labelPad: 6, leaderMax: 56, sideMarginMax: 230 },
  phone: { bar: 8, gap: 34, flowHeight: 460, nameFont: 12, nameWeight: 700, amountFont: 11, smallFont: 11,
    twoLineMinHeight: 30, labelPad: 4, leaderMax: 60, sideMarginMax: 104 },
  /** A line the statement shows but the parser did not read (the only place left for the caution colors). */
  caution: { fill: '#FEF3C7', text: '#92400E' },
} as const

export type FlowMeaning = keyof typeof MONEY_FLOW_LOOK.color
export interface NodeLook { meaning: FlowMeaning; hatched: boolean }

// Chapter 2's table: an item's meaning on each statement (資産の回転 reads the balance sheet's, and sales).
const MEANINGS: Record<'pl' | 'cf' | 'bs', Partial<Record<string, FlowMeaning>>> = {
  pl: {
    ...Object.fromEntries(['sales', 'operating_revenue'].map((id) => [id, 'asset'])),
    ...Object.fromEntries(['cost_of_sales', 'sga', 'other_expenses', 'non_operating_expenses', 'extraordinary_loss', 'finance_costs', 'income_tax'].map((id) => [id, 'cost'])),
    ...Object.fromEntries(['non_operating_income', 'extraordinary_income', 'other_income', 'finance_income', 'equity_method'].map((id) => [id, 'nonop'])),
    ...Object.fromEntries(['gross_profit', 'operating_income', 'ordinary_income', 'profit_before_tax', 'profit', 'owners_profit'].map((id) => [id, 'profit'])),
    nci_profit: 'side',
  },
  cf: {
    ...Object.fromEntries(['change_receivables', 'change_inventories', 'capex', 'investing_cf', 'cash_begin', 'cash_end', 'cash_available'].map((id) => [id, 'asset'])),
    ...Object.fromEntries(['change_payables', 'borrowings', 'financing_cf'].map((id) => [id, 'cost'])),
    fx: 'nonop',
    ...Object.fromEntries(['cf_start', 'depreciation', 'operating_cf', 'dividends', 'treasury_purchase'].map((id) => [id, 'profit'])),
  },
  bs: {
    ...Object.fromEntries(['cash', 'receivables', 'inventories', 'current_assets', 'ppe', 'intangible', 'goodwill', 'investments_other', 'deferred_assets', 'non_current_assets', 'total_assets', 'sales'].map((id) => [id, 'asset'])),
    ...Object.fromEntries(['total_liabilities', 'current_liabilities', 'non_current_liabilities', 'payables', 'short_debt', 'long_debt'].map((id) => [id, 'cost'])),
    ...Object.fromEntries(['total_equity', 'shareholders_equity', 'owners_equity', 'capital_stock', 'capital_surplus', 'retained_earnings', 'treasury_stock', 'aoci'].map((id) => [id, 'profit'])),
    ...Object.fromEntries(['nci', 'subscription_rights'].map((id) => [id, 'side'])),
  },
}
/** Boxes that gather: a band into one takes the color of where it comes from. */
const GATHERING = new Set([
  'operating_cf', 'cash_available', 'total_assets', 'current_assets', 'non_current_assets', 'total_liabilities', 'current_liabilities',
  'non_current_liabilities', 'total_equity', 'shareholders_equity', 'financing_cf', 'investing_cf',
])

/**
 * An item's meaning, and whether it is hatched (chapter 2): a rest takes its partner's meaning; a shortfall (an item
 * placed opposite on the P/L or B/S, 税引前損失 or a negative 営業 CF) is a hatched cost; 自己株式 is a hatched
 * deduction of net assets, a loss of 持分法 a hatched income outside the main business.
 */
export function nodeLooks(diagram: { statement: FlowStatement; nodes: FlowNode[]; links: FlowLink[]; rests?: Array<{ id: string; standsFor?: readonly string[] }> }): Map<string, NodeLook> {
  // 資産の回転 shows the balance sheet's items and the P/L's (sales, costs, profits).
  const table = diagram.statement === 'turnover' ? { ...MEANINGS.pl, ...MEANINGS.bs } : MEANINGS[diagram.statement]
  const rests = new Set([...(diagram.rests ?? []).map((rest) => rest.id), ...diagram.nodes.filter((node) => node.value?.kind === 'difference').map((node) => node.id)])
  const own = (node: FlowNode): NodeLook => {
    const meaning = table[node.id] ?? 'asset'
    if (node.id === 'treasury_stock') return { meaning: 'profit', hatched: true }
    if (diagram.statement === 'cf') return { meaning: node.opposite && (node.id === 'cf_start' || node.id === 'operating_cf') ? 'cost' : meaning, hatched: node.opposite && (node.id === 'cf_start' || node.id === 'operating_cf') }
    if (!node.opposite) return { meaning, hatched: false }
    return { meaning: node.id === 'equity_method' ? 'nonop' : 'cost', hatched: true }
  }
  const looks = new Map<string, NodeLook>()
  for (const node of diagram.nodes) if (!rests.has(node.id)) looks.set(node.id, own(node))
  for (const node of diagram.nodes) {
    if (!rests.has(node.id)) continue
    const partner = diagram.links.map((link) => (link.from === node.id ? link.to : link.to === node.id ? link.from : null)).find((id) => id != null && looks.has(id))
    // A rest with no band to a partner takes the meaning of the items it stands for (a deduction of net assets stays net assets).
    const standsFor = diagram.rests?.find((rest) => rest.id === node.id)?.standsFor?.map((key) => table[key]).find((meaning) => meaning != null)
    looks.set(node.id, { meaning: partner ? looks.get(partner)!.meaning : standsFor ?? 'asset', hatched: true })
  }
  return looks
}

/** A band: where it goes, unless that gathers (then where it comes from); a deduction is its target's hatch. */
export function bandLook(link: FlowLink, looks: ReadonlyMap<string, NodeLook>): NodeLook {
  const [from, to] = [looks.get(link.from), looks.get(link.to)]
  const target = to?.meaning ?? from?.meaning ?? 'asset'
  if (link.deduction) return { meaning: target, hatched: true }
  if (link.balance || !GATHERING.has(link.to)) return { meaning: target, hatched: false }
  return { meaning: from?.meaning ?? target, hatched: false }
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
  // 端数 in one line for the diagram, the amounts only, none of 0 (owner 12/31: 「端数（四捨五入の差）：100万・−100万・300万」).
  const rounding = diagram.rests.filter((rest) => rest.reason === 'rounding').flatMap((rest) => {
    const node = diagram.nodes.find((candidate) => candidate.id === rest.id)
    const value = node?.value?.value ?? node?.flow ?? null
    return value == null || value === 0 ? [] : [format(value)]
  })
  return [...diagram.rests.filter((rest) => rest.reason !== 'rounding').flatMap((rest) => {
    const node = diagram.nodes.find((candidate) => candidate.id === rest.id)
    const label = node?.label ?? '差し引き'
    const missing = rest.standsFor.filter((key) => !rest.unread.includes(key))
    return [
      missing.length > 0 && rest.reason === 'not_filed' ? { text: `本表に記載なし：${names(missing)}（「${label}」に入っています）`, caution: false } : null,
      missing.length > 0 && rest.reason === 'other_lines' ? { text: `「${label}」に含まれるもの：${names(missing)}`, caution: false } : null,
      rest.unread.length > 0 ? { text: `本表に行はあるが、読めていない：${names(rest.unread)}。0 ではありません。読めていない分は「${label}」に入っています。`, caution: true } : null,
      rest.note ? { text: rest.note, caution: false } : null,
    ].filter((line): line is { text: string; caution: boolean } => line != null)
  }), ...(rounding.length > 0 ? [{ text: `端数（四捨五入の差）：${rounding.join('・')}`, caution: false }] : [])]
}
