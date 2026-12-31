import type { FlowCrossCheck, FlowPeriod } from '@/lib/money-flow-diagrams'
import type { FlowItemKey } from '@/lib/money-flow-items'
import { formatShare, formatYen, itemName, periodLabel } from '@/lib/money-flow-view'

/**
 * お金の流れの くわしい表 (PR-C 2 本目): the indicators, the one-line summary, the checks and the five periods.
 * Browser-safe: no DB, no React. Owner 12/31: a period of another standard or not 12 months long is marked and
 * not compared (no 増減, the trend line breaks there); 営業利益 the statement lacks is 「—」 with the reason, never
 * another profit; 営業 CF ÷ 純利益 is not given when the profit is 0 or less.
 */

/**
 * Months from a period's first day to its last: whole when the day after the end is the start's date some months on
 * (2025-04-01 → 2026-03-31 is 12; 2025-03-21 → 2026-03-20 is 12; a month-end start → month-end end too); otherwise
 * to one decimal (2025-04-01 → 2026-04-15 is 12.5; 2026-04-29 is 13, Codex TBL-r1), so that it is not taken for 12; within a week of
 * whole months is that many (a 52・53 週 year).
 */
export function periodMonths(start: string, end: string): number {
  const [sy, sm, sd] = start.split('-').map(Number)
  const [ey, em, ed] = end.split('-').map(Number)
  const first = Date.UTC(sy, sm - 1, sd)
  const after = new Date(Date.UTC(ey, em - 1, ed + 1))
  const whole = (after.getUTCFullYear() - sy) * 12 + (after.getUTCMonth() + 1 - sm)
  // The start's date that many months on (clamped to the month's last day: 1/31 + 1 month is 2/28 or 2/29).
  const last = new Date(Date.UTC(sy, sm - 1 + whole + 1, 0)).getUTCDate()
  if (Date.UTC(sy, sm - 1 + whole, Math.min(sd, last)) === after.getTime()) return whole
  // Within a week of whole months is that many (52・53 週の決算: 364 or 371 days is a year); else one decimal.
  const months = (after.getTime() - first) / 86400000 / 30.4375
  return Math.abs(months - Math.round(months)) <= 7 / 30.4375 ? Math.round(months) : Math.round(months * 10) / 10
}

const STANDARDS: Record<FlowPeriod['standard'], string> = { ifrs: 'IFRS', japan: '日本基準' }

/** One period as the tables see it. */
export interface TablePeriod {
  periodEnd: string
  flow: FlowPeriod | null
  months: number | null
  /** 連結 or 単体 (a change of scope breaks the trend as well, Codex TBL-r1). */
  scope?: 'consolidated' | 'standalone'
  /**
   * The standard of the report before this one when it differs (period.standardChanged): the year before in this
   * report is then restated, but the owner's rule (12/31) is not to compare across the change.
   */
  changedFrom?: FlowPeriod['standard'] | null
}

/** Why two periods are not compared (another standard, or a period not 12 months long); null when they are. */
export function breakBetween(newer: TablePeriod, older: TablePeriod): string | null {
  const was = newer.changedFrom ?? older.flow?.standard
  if (newer.flow && was && newer.flow.standard !== was) {
    return `会計基準が違う（${STANDARDS[was]} → ${STANDARDS[newer.flow.standard]}）ので比べない`
  }
  if (newer.scope && older.scope && newer.scope !== older.scope) return '連結と単体が違うので比べない'
  // A length not known (no P/L total with a start, or two starts) stops it as well (Codex TBL-r2).
  const unknown = [newer, older].find((one) => one.flow && one.months == null)
  if (unknown) return `${periodLabel(unknown.periodEnd)}は決算の月数が分からないので比べない`
  const odd = [newer, older].find((one) => one.months != null && one.months !== 12)
  return odd ? `${periodLabel(odd.periodEnd)}は ${odd.months} か月の決算なので比べない` : null
}

/** A period's own mark (another standard than the one before it, or not 12 months long); null for none. */
export function periodMark(period: TablePeriod, older: TablePeriod | null): string | null {
  const marks = [
    period.flow && (period.changedFrom ?? older?.flow?.standard ?? period.flow.standard) !== period.flow.standard ? `この期から${STANDARDS[period.flow.standard]}` : null,
    period.scope && older?.scope && period.scope !== older.scope ? (period.scope === 'consolidated' ? 'この期から連結' : 'この期から単体') : null,
    period.months != null && period.months !== 12 ? `${period.months} か月の決算` : null,
  ].filter((mark): mark is string => mark != null)
  return marks.length ? marks.join('・') : null
}

const value = (flow: FlowPeriod | null, key: FlowItemKey) => flow?.items[key].value ?? null

/** Why an item has no value: the statement has no such line, or it has one not read. */
function missing(flow: FlowPeriod | null, key: FlowItemKey): string {
  const name = flow ? itemName(key, flow.standard) : itemName(key, 'japan')
  if (flow?.items[key].kind === 'unread_line') return `本表に${name}の行はあるが、読めていない`
  return key === 'operating_income' ? `本表に${name}の行が無い（ほかの利益で代えない）` : `本表に${name}の行が無い`
}

export interface Indicator {
  label: string
  /** The value as written, or 「—」. */
  text: string
  /** Against the year before (same report), or why not. */
  change: { text: string; sign: -1 | 0 | 1 } | { reason: string }
  /** Why the value is 「—」. */
  reason: string | null
}

type Calc = { value: number | null; reason: string | null }
const ratio = (flow: FlowPeriod | null, top: FlowItemKey | number | null, bottom: FlowItemKey, topKey?: FlowItemKey): Calc => {
  const t = typeof top === 'string' ? value(flow, top) : top
  const b = value(flow, bottom)
  if (t == null) return { value: null, reason: missing(flow, typeof top === 'string' ? top : topKey!) }
  if (b == null) return { value: null, reason: missing(flow, bottom) }
  return b > 0 ? { value: t / b, reason: null } : { value: null, reason: `${itemName(bottom, flow!.standard)}が 0 以下` }
}
const free = (flow: FlowPeriod | null): Calc => {
  const cf = value(flow, 'operating_cf')
  const capex = value(flow, 'capex')
  if (cf == null) return { value: null, reason: missing(flow, 'operating_cf') }
  return capex == null ? { value: null, reason: missing(flow, 'capex') } : { value: cf + capex, reason: null }
}
const cashToProfit = (flow: FlowPeriod | null): Calc => {
  const profit = value(flow, 'profit')
  if (profit == null) return { value: null, reason: missing(flow, 'profit') }
  if (profit <= 0) return { value: null, reason: '純利益が 0 以下なので、純利益の何倍かは出さない' }
  return ratio(flow, 'operating_cf', 'profit')
}

const INDICATORS: Array<{ label: string; calc: (flow: FlowPeriod | null) => Calc; write: (n: number) => string; step: (d: number) => string }> = [
  { label: '売上高', calc: (flow) => (value(flow, 'sales') == null ? { value: null, reason: missing(flow, 'sales') } : { value: value(flow, 'sales'), reason: null }), write: formatYen, step: formatYen },
  { label: '営業利益率', calc: (flow) => ratio(flow, 'operating_income', 'sales'), write: percent, step: (d) => `${points(d)}pt` },
  { label: '純資産 ÷ 総資産', calc: (flow) => ratio(flow, 'total_equity', 'total_assets'), write: percent, step: (d) => `${points(d)}pt` },
  { label: '営業 CF ÷ 純利益', calc: cashToProfit, write: (n) => `${signed(n, 2, false)}倍`, step: (d) => `${signed(d, 2, false)}倍` },
  { label: '営業 CF − 設備投資', calc: free, write: formatYen, step: formatYen },
  { label: '総資産回転率', calc: (flow) => ratio(flow, 'sales', 'total_assets'), write: (n) => `${n.toFixed(2)}回`, step: (d) => `${signed(d, 2, false)}回` },
]

function signed(n: number, digits: number, plus = true): string {
  const text = Math.abs(n).toFixed(digits)
  const zero = Number(text) === 0
  return `${n < 0 && !zero ? '−' : n > 0 && plus && !zero ? '+' : ''}${text}`
}
function percent(n: number): string { return `${signed(n * 100, 1, false)}%` }
function points(d: number): string { return signed(d * 100, 1) }

/** The six indicators of a period, each against the year before in the same report. */
export function indicators(current: TablePeriod, prior: TablePeriod | null): Indicator[] {
  const stop = prior ? breakBetween(current, prior) : '前期の値が無い'
  return INDICATORS.map(({ label, calc, write, step }) => {
    const now = calc(current.flow)
    const before = prior ? calc(prior.flow) : null
    let change: Indicator['change']
    if (stop) change = { reason: stop }
    else if (now.value == null || before?.value == null) change = { reason: '前期と比べられない' }
    else {
      const d = now.value - before.value
      const text = step(d)
      const zero = !/[1-9]/.test(text)
      change = { text: /^[−+]/.test(text) || zero || text === '—' ? text : `+${text}`, sign: zero ? 0 : Math.sign(d) as -1 | 0 | 1 }
    }
    return { label, text: now.value == null ? '—' : write(now.value), change, reason: now.reason }
  })
}

/** The one line above the diagrams (the mock's): what the profit became in cash, and what was borrowed. */
export function summaryLine(period: TablePeriod): string | null {
  const flow = period.flow
  if (!flow) return null
  const profit = value(flow, 'profit')
  const cf = value(flow, 'operating_cf')
  const capex = value(flow, 'capex')
  const borrowed = value(flow, 'borrowings')
  const equity = value(flow, 'total_equity')
  const head = `${periodLabel(period.periodEnd)}（${STANDARDS[flow.standard]}）：`
  const parts: string[] = []
  if (profit != null && profit >= 0) {
    parts.push(cf != null ? `純利益 ${formatYen(profit)} に対して営業 CF は ${formatYen(cf)}` : `純利益 ${formatYen(profit)}`)
    if (cf != null && capex != null) parts.push(`設備投資 ${formatYen(-capex)} を引くと ${formatYen(cf + capex)}`)
    if (borrowed != null) parts.push(`借入は ${borrowed > 0 ? '+' : ''}${formatYen(borrowed)}`)
  } else if (profit != null) {
    parts.push(`純損失 ${formatYen(-profit)}`)
    if (cf != null) parts.push(`営業 CF は ${formatYen(cf)}`)
    if (equity != null) parts.push(equity < 0 ? `負債が資産を ${formatYen(-equity)} 上回る債務超過` : `純資産は ${formatYen(equity)}`)
  } else return null
  return head + parts.join('、')
}

const CHANGE_KEYS: FlowItemKey[] = [
  'cash', 'receivables', 'inventories', 'ppe', 'intangible', 'goodwill', 'investments_other',
  'payables', 'short_debt', 'long_debt', 'retained_earnings', 'total_equity',
]

/** The balance-sheet items that moved most against the year before (same report), five at most; or why none. */
export function bigChanges(current: TablePeriod, prior: TablePeriod | null): { rows: Array<{ key: FlowItemKey; label: string; change: number; share: string }>; reason: string | null } {
  if (!prior || !current.flow || !prior.flow) return { rows: [], reason: '前期の値が無い' }
  const stop = breakBetween(current, prior)
  if (stop) return { rows: [], reason: stop }
  const base = value(current.flow, 'total_assets')
  const rows = CHANGE_KEYS.flatMap((key) => {
    const now = value(current.flow, key)
    const before = value(prior.flow, key)
    return now == null || before == null || now === before ? [] : [{ key, label: itemName(key, current.flow!.standard), change: now - before, share: formatShare(now - before, base) }]
  }).sort((a, b) => Math.abs(b.change) - Math.abs(a.change)).slice(0, 5)
  return { rows, reason: null }
}

/**
 * 3表のつながりの照合: one row each, the difference never hidden. Owner 12/31: plain text, 「端数 −100万」 when it is
 * no more than rounding (the diagrams' 端数 range), 「差 295億」 otherwise.
 */
export function checkRows(checks: FlowCrossCheck[]): Array<{ label: string; computed: string; balanceSheet: string; difference: string; matches: boolean | null }> {
  return checks.map((check) => {
    const d = check.difference
    return {
      label: check.label,
      computed: formatYen(check.computed),
      balanceSheet: formatYen(check.balanceSheet),
      difference: d == null ? '—' : d === 0 ? '一致' : `${Math.abs(d) <= check.rounding ? '端数' : '差'} ${formatYen(d)}`,
      matches: d == null ? null : Math.abs(d) <= check.rounding,
    }
  })
}

/** 「増」「減」「変わらず」 of a change written to 0.1% (owner 12/31: a fall is not written 「−21.5% 増」). */
function moved(g: number): { text: string; sign: -1 | 0 | 1 } {
  const text = Math.abs(g * 100).toFixed(1)
  if (Number(text) === 0) return { text: '変わらず', sign: 0 }
  return g > 0 ? { text: `${text}% 増`, sign: 1 } : { text: `${text}% 減`, sign: -1 }
}

/**
 * An item that grew more than 5pt faster than sales (or fell less), in words for each way they moved:
 * 「売上債権は 18.5% 増。売上高の 10.4% 増を上回る」「営業債権は 2.5% 増。売上高は 10.7% 減」
 * 「売上債権は 21.5% 減。売上高の 29.6% 減より小さい」「売上債権は変わらず。売上高は 10.7% 減」.
 */
export function growthLine(name: string, g: number, sales: number): string {
  const item = moved(g)
  const base = moved(sales)
  if (item.sign > 0 && base.sign > 0) return `${name}は ${item.text}。売上高の ${base.text}を上回る`
  if (item.sign < 0 && base.sign < 0) return `${name}は ${item.text}。売上高の ${base.text}より小さい`
  return `${name}は${item.sign === 0 ? '' : ' '}${item.text}。売上高は${base.sign === 0 ? '' : ' '}${base.text}`
}

/** 確認したい点 (the mock's six conditions): facts seen, not signs to buy or sell. */
export function watchPoints(current: TablePeriod, prior: TablePeriod | null): string[] {
  const flow = current.flow
  if (!flow) return []
  const points: string[] = []
  const v = (key: FlowItemKey) => value(flow, key)
  const growth = (key: FlowItemKey) => {
    const before = value(prior?.flow ?? null, key)
    const now = v(key)
    return before != null && now != null && before > 0 ? now / before - 1 : null
  }
  if (prior && !breakBetween(current, prior)) {
    const sales = growth('sales')
    for (const key of ['receivables', 'inventories'] as const) {
      const g = growth(key)
      if (sales != null && g != null && g - sales > 0.05) points.push(growthLine(itemName(key, flow.standard), g, sales))
    }
  }
  const profit = v('profit')
  const cf = v('operating_cf')
  if (profit != null && cf != null && profit > 0 && cf < profit) points.push(`営業 CF ${formatYen(cf)} が純利益 ${formatYen(profit)} を下回る`)
  const fcf = free(flow).value
  const borrowed = v('borrowings')
  if (fcf != null && borrowed != null && fcf < 0 && borrowed > 0) points.push(`営業 CF − 設備投資が ${formatYen(fcf)} で、借入が ${formatYen(borrowed)} 増えた`)
  const operating = v('operating_income')
  if (operating != null && operating < 0) points.push(`営業損失 ${formatYen(-operating)}`)
  const equity = v('total_equity')
  if (equity != null && equity < 0) points.push(`債務超過 ${formatYen(-equity)}。負債が資産を上回る`)
  return points
}

export type TrendKind = 'days' | 'pct' | 'yen'
export interface TrendRow { label: string; kind: TrendKind; cells: Array<{ text: string; value: number | null }>; note: string | null }

/**
 * The small line of a trend row (owner 1/1 前夜): values nearly the same must not look like a steep slope. The height
 * stands for at least 10% of the row's largest absolute value (days, yen) or 2 points (%), the values centred in it;
 * a row whose written values are all the same is a flat line through the middle. No line across a break or a 「—」.
 */
export function sparkGeometry(cells: TrendRow['cells'], kind: TrendKind, broken: Set<number>, width: number, height: number, pad = 3):
  { runs: Array<Array<[number, number]>>; dots: Array<[number, number]> } {
  const known = cells.flatMap((cell) => (cell.value == null ? [] : [cell.value]))
  if (known.length === 0) return { runs: [], dots: [] }
  const low = Math.min(...known)
  const high = Math.max(...known)
  const floor = kind === 'pct' ? 0.02 : 0.1 * Math.max(...known.map(Math.abs))
  const span = Math.max(high - low, floor)
  const flat = new Set(cells.flatMap((cell) => (cell.value == null ? [] : [cell.text]))).size === 1 || span === 0
  const top = (low + high) / 2 + span / 2
  const x = (index: number) => (cells.length === 1 ? width / 2 : pad + (index * (width - 2 * pad)) / (cells.length - 1))
  const y = (value: number) => (flat ? height / 2 : pad + ((top - value) * (height - 2 * pad)) / span)
  const runs: Array<Array<[number, number]>> = []
  const dots: Array<[number, number]> = []
  cells.forEach((cell, index) => {
    if (cell.value == null) { runs.push([]); return }
    if (index === 0 || broken.has(index) || runs.length === 0) runs.push([])
    const point: [number, number] = [x(index), y(cell.value)]
    runs[runs.length - 1].push(point)
    dots.push(point)
  })
  return { runs: runs.filter((run) => run.length > 1), dots }
}
export interface Trend {
  /** Oldest first. */
  columns: Array<{ label: string; mark: string | null }>
  /** Where the line breaks: index i means no line from column i − 1 to column i, with why. */
  breaks: Array<{ at: number; reason: string }>
  rows: TrendRow[]
}

/** 5 期の推移 from the periods the API gives (newest first), oldest first. */
export function trend(periods: TablePeriod[]): Trend {
  const order = [...periods].reverse()
  const columns = order.map((period, index) => ({ label: periodLabel(period.periodEnd), mark: periodMark(period, order[index - 1] ?? null) }))
  const breaks = order.flatMap((period, index) => {
    const reason = index > 0 ? breakBetween(period, order[index - 1]) : null
    return reason ? [{ at: index, reason }] : []
  })
  const days = (pick: (d: FlowPeriod['days']) => number | null) => (flow: FlowPeriod | null) => {
    const n = flow ? pick(flow.days) : null
    return { value: n, text: n == null ? '—' : signed(n, 0, false) }
  }
  const pct = (top: FlowItemKey, bottom: FlowItemKey) => (flow: FlowPeriod | null) => {
    const n = ratio(flow, top, bottom).value
    return { value: n, text: n == null ? '—' : percent(n) }
  }
  const yen = (calc: (flow: FlowPeriod | null) => number | null) => (flow: FlowPeriod | null) => {
    const n = calc(flow)
    return { value: n, text: formatYen(n) }
  }
  const debtLessCash = (flow: FlowPeriod | null) => {
    const parts = [value(flow, 'short_debt'), value(flow, 'long_debt'), value(flow, 'cash')]
    return parts.every((part) => part != null) ? parts[0]! + parts[1]! - parts[2]! : null
  }
  const rows: Array<{ label: string; kind: TrendKind; cell: (flow: FlowPeriod | null) => { value: number | null; text: string }; note?: (flows: Array<FlowPeriod | null>) => string | null }> = [
    { label: '売上債権の回収日数', kind: 'days', cell: days((d) => d.receivables) },
    { label: '在庫の日数', kind: 'days', cell: days((d) => d.inventories) },
    { label: '仕入債務の日数', kind: 'days', cell: days((d) => d.payables) },
    { label: '現金化にかかる日数', kind: 'days', cell: days((d) => (d.receivables != null && d.inventories != null && d.payables != null ? d.receivables + d.inventories - d.payables : null)) },
    {
      label: '営業利益率', kind: 'pct', cell: pct('operating_income', 'sales'),
      note: (flows) => {
        const why = [...new Set(flows.flatMap((flow) => (flow && ratio(flow, 'operating_income', 'sales').value == null ? [ratio(flow, 'operating_income', 'sales').reason] : [])))]
        return why.length ? `営業利益率の「—」：${why.join('・')}` : null
      },
    },
    { label: '純資産 ÷ 総資産', kind: 'pct', cell: pct('total_equity', 'total_assets') },
    { label: '有利子負債 − 現金', kind: 'yen', cell: yen(debtLessCash) },
    { label: '営業 CF − 設備投資', kind: 'yen', cell: yen((flow) => free(flow).value) },
  ]
  const flows = order.map((period) => period.flow)
  return {
    columns, breaks,
    rows: rows.map(({ label, kind, cell, note }) => ({ label, kind, cells: flows.map(cell), note: note?.(flows) ?? null })),
  }
}
