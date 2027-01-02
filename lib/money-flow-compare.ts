import { COMPARE_ROWS, compareFlows, type FlowComparison } from '@/lib/money-flow-compare-flows'
import type { FlowPeriod } from '@/lib/money-flow-diagrams'
import { breakBetween, type TablePeriod } from '@/lib/money-flow-tables'
import { itemName, periodLabel } from '@/lib/money-flow-view'

/**
 * お金の流れの 2 期・2 社の比較 (PR-C 3 本目): whom to compare with, what is said, and when not to give differences.
 * The shares and indicators are compareFlows' (main), unchanged. Browser-safe: no DB, no React. The owner's rules of
 * 12/31 carry over: two periods of one company across another standard, scope or length give values, not differences.
 */

export interface CompareCandidate { ticker: string | null; name: string | null; hasFigures: boolean }

export interface TargetOption {
  /** 「p:2025-03-31」 for a period of this company, 「c:7203」 for another company; null when it cannot be chosen. */
  value: string | null
  label: string
  /** Why it cannot be chosen (数値なし, コードが無い). */
  note: string | null
  group: 'period' | 'rival' | 'category'
}

/** The periods before the chosen one (前期, 2 期前 …), then 会社四季報の比較会社, then the same 60-way category. */
export function compareTargets(periodEnds: string[], chosen: string, candidates: { rivals: CompareCandidate[]; sameCategory: CompareCandidate[] }): TargetOption[] {
  const older = periodEnds.slice(periodEnds.indexOf(chosen) + 1)
  const company = (group: 'rival' | 'category') => (candidate: CompareCandidate): TargetOption => {
    const label = candidate.name && candidate.ticker ? `${candidate.name}（${candidate.ticker}）` : candidate.name ?? candidate.ticker ?? '—'
    if (!candidate.ticker) return { value: null, label, note: 'コードが無い', group }
    return candidate.hasFigures ? { value: `c:${candidate.ticker}`, label, note: null, group } : { value: null, label, note: '数値なし', group }
  }
  return [
    ...older.map((end, index) => ({ value: `p:${end}`, label: `${index === 0 ? '前期' : `${index + 1} 期前`}（${periodLabel(end)}）`, note: null, group: 'period' as const })),
    ...candidates.rivals.map(company('rival')),
    ...candidates.sameCategory.map(company('category')),
  ]
}

/** The other company's period nearest to this one's end (its own latest when none is near). */
export function nearestPeriod<T extends { periodEnd: string }>(periods: T[], end: string): T | null {
  const time = (date: string) => Date.parse(`${date}T00:00:00Z`)
  return [...periods].sort((a, b) => Math.abs(time(a.periodEnd) - time(end)) - Math.abs(time(b.periodEnd) - time(end)))[0] ?? null
}

export interface Side extends TablePeriod { label: string }

export interface ComparePolicy {
  /** Two periods of one company not compared (another standard, scope or length): values shown, no differences. */
  stop: string | null
  /** Shown above the comparison (two companies on other standards or scopes). */
  warnings: string[]
  /** The turnover and the days are not compared (a period not 12 months long, or of unknown length). */
  noTurnover: string | null
}

const STANDARD_WARNING = '日本基準ではのれんを償却し、IFRS では償却しません。営業利益に含める項目も違うため、利益率の差には基準の違いが混ざります。'

/** When the differences are given, and what is said about them. a is the chosen period; b the one compared with. */
export function comparePolicy(a: Side, b: Side, sameCompany: boolean): ComparePolicy {
  // a.changedFrom: the standard of the report before (the year before is then this report's restated one, Codex CMP-r1).
  if (sameCompany) return { stop: breakBetween(a, b), warnings: [], noTurnover: null }
  const warnings: string[] = []
  // The other company's nearest period may be far from this one (no newer report): a month or more is said,
  // more than half a year gives values only (Codex CMP-r1).
  const apart = monthsApart(a.periodEnd, b.periodEnd)
  // The stop is on calendar months, not rounded (2026-03-31 and 2025-09-15 are over six, Codex CMP-r2; 2026-03-31 and
  // 2026-09-30 are six, not over, Codex CMP-r3).
  if (beyondMonths(a.periodEnd, b.periodEnd, 6)) return { stop: `決算期が ${apart} か月離れているので比べない`, warnings: [], noTurnover: null }
  if (apart >= 1) warnings.push(`決算期が ${apart} か月ずれています（${a.label}・${b.label}）。`)
  if (a.flow && b.flow && a.flow.standard !== b.flow.standard) {
    warnings.push(`会計基準が違います（${a.label}：${name(a)}、${b.label}：${name(b)}）。${STANDARD_WARNING}`)
  }
  if (a.scope && b.scope && a.scope !== b.scope) warnings.push(`連結と単体を比べています（${a.label}：${scope(a)}、${b.label}：${scope(b)}）。`)
  const odd = [a, b].find((side) => side.months !== 12)
  const noTurnover = odd
    ? `${odd.label}は${odd.months == null ? '決算の月数が分からない' : ` ${odd.months} か月の決算な`}ので、総資産回転率と現金化の日数の差は出さない`
    : null
  return { stop: null, warnings, noTurnover }
}
/** Whole months between two period ends (rounded). */
export function monthsApart(one: string, other: string, rounded = true): number {
  const months = Math.abs(Date.parse(`${one}T00:00:00Z`) - Date.parse(`${other}T00:00:00Z`)) / (86400000 * 30.44)
  return rounded ? Math.round(months) : months
}

/** The later end is more than `months` calendar months after the earlier (a month's last day moves to the last day). */
export function beyondMonths(one: string, other: string, months: number): boolean {
  const [early, late] = [one, other].sort()
  const [year, month, day] = early.split('-').map(Number)
  const last = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate()
  const target = new Date(Date.UTC(year, month - 1 + months, 1))
  const [ty, tm] = [target.getUTCFullYear(), target.getUTCMonth() + 1]
  const tday = day === last(year, month) ? last(ty, tm) : Math.min(day, last(ty, tm))
  return late > `${ty}-${String(tm).padStart(2, '0')}-${String(tday).padStart(2, '0')}`
}

/** This report's year before differs from that year's own report (restated): some item's value is not the same. */
export function restated(prior: FlowPeriod | null, own: FlowPeriod | null): boolean {
  if (!prior || !own) return false
  return (Object.keys(prior.items) as Array<keyof FlowPeriod['items']>).some((key) => {
    const x = prior.items[key]?.value ?? null
    const y = own.items[key]?.value ?? null
    return x != null && y != null && x !== y
  })
}

/** The other company's answer is the one for this ticker and this as-of date (else still loading, Codex CMP-r1). */
export function answerFor<T extends { ticker: string; asOf: string | null }>(loaded: T | null, ticker: string, asOf: string | null): T | null {
  return loaded && loaded.ticker === ticker && loaded.asOf === asOf ? loaded : null
}

const name = (side: Side) => (side.flow?.standard === 'ifrs' ? 'IFRS' : '日本基準')
const scope = (side: Side) => (side.scope === 'standalone' ? '単体' : '連結')

const TURNOVER = new Set(['asset_turnover', 'cash_conversion_days'])

const digitsOf = (unit: '%' | '回' | '日' | 'pt') => (unit === '回' ? 2 : unit === '日' ? 0 : 1)
/** The difference of the two values as shown (3.5% and 1.5% give 2.0pt, not 1.9 from 3.46 and 1.54: owner 1/1). */
const shownDifference = (a: number, b: number, digits: number) => Number(a.toFixed(digits)) - Number(b.toFixed(digits))

/** A difference as written: 「+1.2pt」「−0.05回」「+3日」, or 「—」 when not given. From the values as shown. */
export function differenceText(a: number | null, b: number | null, unit: '%' | '回' | '日' | 'pt'): string {
  if (a == null || b == null) return '—'
  const digits = digitsOf(unit)
  const difference = shownDifference(a, b, digits)
  const text = Math.abs(difference).toFixed(digits)
  const sign = Number(text) === 0 ? '' : difference > 0 ? '+' : '−'
  return `${sign}${text}${unit === '%' ? 'pt' : unit}`
}

/** A value as written: 「17.0%」「0.32回」「255日」, or 「—」. */
export function valueText(value: number | null, unit: '%' | '回' | '日'): string {
  if (value == null) return '—'
  const text = value.toFixed(unit === '回' ? 2 : unit === '日' ? 0 : 1)
  return `${text.replace('-', '−')}${unit}`
}

export interface CompareView {
  comparison: FlowComparison
  rows: Array<{ key: string; label: string; a: string; b: string; difference: string; aValue: number | null; bValue: number | null; other: boolean }>
  indicators: Array<{ key: string; label: string; a: string; b: string; difference: string; aValue: number | null; bValue: number | null }>
  /** The one line above the comparison. */
  summary: string
  /** 「差が大きい項目（多い順）」, or 「項目」 in the fixed order when the differences are not given. */
  rowsTitle: string
}

/** The comparison as the screen writes it. */
export function compareView(a: Side, b: Side, statement: 'pl' | 'cf' | 'bs', policy: ComparePolicy): CompareView | null {
  if (!a.flow || !b.flow) return null
  const comparison = compareFlows(a.flow, b.flow, statement)
  const given = (key: string) => !policy.stop && !(policy.noTurnover && TURNOVER.has(key))
  // Not compared: the fixed order, so the order does not tell the differences (Codex CMP-r1).
  const order = COMPARE_ROWS[statement] as string[]
  // Rows with no value on either side are left out (owner 1/1); compared, by the difference as shown (stable).
  const size = (row: FlowComparison['rows'][number]) => (row.a != null && row.b != null ? Math.abs(shownDifference(row.a, row.b, 1)) : -1)
  const valued = comparison.rows.filter((row) => row.a != null || row.b != null)
  const listed = policy.stop ? valued.sort((p, q) => order.indexOf(p.key) - order.indexOf(q.key)) : valued.sort((p, q) => size(q) - size(p))
  const rows = listed.map((row) => ({
    key: row.key, label: itemName(row.key, a.flow!.standard), a: valueText(row.a, '%'), b: valueText(row.b, '%'),
    difference: policy.stop ? '—' : differenceText(row.a, row.b, '%'), aValue: row.a, bValue: row.b, other: row.includesOther.a || row.includesOther.b,
  }))
  const indicators = comparison.indicators.filter((one) => one.a != null || one.b != null).map((one) => ({
    key: one.key, label: one.label, a: valueText(one.a, one.unit), b: valueText(one.b, one.unit),
    difference: given(one.key) ? differenceText(one.a, one.b, one.unit) : '—', aValue: one.a, bValue: one.b,
  }))
  const margin = indicators.find((one) => one.key === 'operating_margin')
  const parts = [margin && margin.aValue != null && margin.bValue != null ? `営業利益率は ${margin.a} 対 ${margin.b}（${a.label} 対 ${b.label}）` : null]
  const big = rows.find((row) => row.aValue != null && row.bValue != null)
  if (!policy.stop && big) parts.push(`この表で差が一番大きいのは「${big.label}」で ${big.a} 対 ${big.b}`)
  return {
    comparison, rows, indicators, summary: parts.filter(Boolean).join('。') || `${a.label} と ${b.label} を比べる`,
    rowsTitle: policy.stop ? '項目（決まった順）' : '差が大きい項目（多い順）',
  }
}
