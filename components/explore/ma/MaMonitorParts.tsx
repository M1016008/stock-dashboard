// components/explore/ma/MaMonitorParts.tsx
// 「MA 接近」の月足 MA 監視（日本株 JpMonthlyMaMonitor・米国株 UsMonthlyMaMonitor）で同じ部品。

import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { ReactNode } from 'react'

/** 対象の月足 MA。日本株・米国株で同じ 6 本 */
export const MA_PERIOD_OPTIONS = [
  ['all', 'すべて'],
  ['3', '3M'],
  ['5', '5M'],
  ['10', '10M'],
  ['15', '15M'],
  ['20', '20M'],
  ['25', '25M'],
] as const

export function formatPct(value: number | null, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return '—'
  return `${value > 0 ? '+' : ''}${value.toFixed(digits)}%`
}

export function SelectField({
  label,
  value,
  onChange,
  children,
}: {
  label: string
  value: string | number
  onChange: (value: string) => void
  children: ReactNode
}) {
  return (
    <label className="grid min-w-0 gap-1 text-[11px] font-semibold text-[var(--color-text-secondary)]">
      {label}
      <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)} className="h-9 min-w-0 px-2 text-[12px] text-[var(--color-text-primary)]">
        {children}
      </select>
    </label>
  )
}

export function ScoreBadge({ score, cluster = false }: { score: number; cluster?: boolean }) {
  return (
    <span
      className={`inline-flex h-9 min-w-11 shrink-0 items-center justify-center rounded-[4px] px-1 font-mono text-[14px] font-bold text-white ${cluster ? 'bg-yellow-700' : 'bg-[var(--color-brand-800)]'}`}
      title="接近スコア"
    >
      {score.toFixed(1)}
    </span>
  )
}

/** 前へ・次へ。offset は 0 始まり */
export function MonitorPager({
  offset,
  limit,
  total,
  onOffset,
}: {
  offset: number
  limit: number
  total: number
  onOffset: (offset: number) => void
}) {
  return (
    <nav aria-label="ページ送り" className="flex items-center justify-between gap-2 border-t border-[var(--color-border-soft)] bg-[var(--color-surface-subtle)] px-3 py-2">
      <button type="button" disabled={offset <= 0} onClick={() => onOffset(Math.max(0, offset - limit))} className="btn">
        <ChevronLeft size={14} aria-hidden /> 前へ
      </button>
      <span className="font-mono text-[12px] tabular-nums text-[var(--color-text-secondary)]">{total ? `${offset + 1}–${Math.min(offset + limit, total)} / ${total}` : '0件'}</span>
      <button type="button" disabled={offset + limit >= total} onClick={() => onOffset(offset + limit)} className="btn">
        次へ <ChevronRight size={14} aria-hidden />
      </button>
    </nav>
  )
}
