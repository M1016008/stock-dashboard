'use client'

import type { ReactNode } from 'react'
import { stockTabDefinition, type StockTabId } from '@/components/stock/tabs/stock-tabs'

// どのタブも同じ形：見出し・事実か予測かの印・いつの値か → 要点 → 部品（⑤ の見本 02 案 A）。S4a の後は変えない（S4 計画 2-1）

/** タブの見出し。予測のタブは印を黄土色にする */
function TabHeading({ tab, asOf }: { tab: StockTabId; asOf?: ReactNode }) {
  const definition = stockTabDefinition(tab)
  return (
    <header className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
      <h2 className="m-0 text-[15px] font-bold text-[var(--color-text-primary)]">{definition.label}</h2>
      <span
        className={`rounded-[4px] border px-1.5 text-[11px] ${definition.prediction
          ? 'border-[#92400e] bg-[#fef3c7] text-[#92400e]'
          : 'border-[var(--color-border-default)] text-[var(--color-text-secondary)]'}`}
        data-tab-kind={definition.prediction ? 'prediction' : 'fact'}
      >
        {definition.kind}
      </span>
      {asOf != null && <span className="text-[11px] text-[var(--color-text-tertiary)] md:ml-auto">{asOf}</span>}
    </header>
  )
}

interface KeyPoint {
  label: string
  /** null のときは「—」と reason を出す */
  value: ReactNode | null
  sub?: ReactNode
  reason?: string
}

/** 要点の段（4 つ、財務は 5 つ）。携帯は 2 列 */
function KeyPoints({ items, note }: { items: KeyPoint[]; note?: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <dl
        className={`m-0 grid grid-cols-2 overflow-hidden rounded-[var(--radius-card)] border border-[var(--color-border-soft)] bg-white ${items.length === 5 ? 'md:grid-cols-5' : items.length === 3 ? 'md:grid-cols-3' : 'md:grid-cols-4'}`}
        aria-label="要点"
      >
        {items.map((item) => {
          const sub = item.value == null ? item.reason : item.sub
          return (
            <div key={item.label} className="flex min-w-0 flex-col gap-0.5 border-[var(--color-border-soft)] px-3 py-2 max-md:even:border-l max-md:[&:nth-child(n+3)]:border-t md:not-first:border-l">
              <dt className="text-[11px] text-[var(--color-text-tertiary)]">{item.label}</dt>
              <dd className="m-0 text-[15px] font-bold text-[var(--color-text-primary)]">{item.value ?? '—'}</dd>
              {sub && <dd className="m-0 text-[11.5px] text-[var(--color-text-secondary)]">{sub}</dd>}
            </div>
          )
        })}
      </dl>
      {note && <p className="m-0 text-[11px] text-[var(--color-text-tertiary)]">{note}</p>}
    </div>
  )
}

/** たたんだ部品。閉じた 1 行＋開く（「指標の見方」と同じ <details> の形。開いたかは残さない） */
function FoldedPart({ title, summary, children }: { title: string; summary?: ReactNode; children: ReactNode }) {
  return (
    <details className="rounded-[var(--radius-card)] border border-[var(--color-border-default)] bg-white">
      <summary className="flex min-h-11 cursor-pointer select-none items-center gap-2 px-3 text-[12px] font-bold text-[var(--color-text-secondary)] sm:min-h-9">
        <svg
          aria-hidden="true"
          viewBox="0 0 8 8"
          className="h-2 w-2 shrink-0 text-[var(--color-text-tertiary)] transition-transform [details[open]_&]:rotate-90"
          fill="currentColor"
        >
          <path d="M1.5 0.5 6.5 4 1.5 7.5z" />
        </svg>
        {title}
        {summary && <span className="text-[11px] font-medium text-[var(--color-text-tertiary)]">{summary}</span>}
      </summary>
      <div className="border-t border-[var(--color-border-soft)] p-3">{children}</div>
    </details>
  )
}

/** 部品の並び（広い画面は 2 列、携帯は 1 列）。full は 2 列ぶんの幅 */
function TabParts({ children }: { children: ReactNode }) {
  return <div className="grid min-w-0 items-start gap-3 md:grid-cols-2">{children}</div>
}

function TabPart({ full = false, children }: { full?: boolean; children: ReactNode }) {
  return <div className={`min-w-0 ${full ? 'md:col-span-2' : ''}`}>{children}</div>
}

export { TabHeading, KeyPoints, FoldedPart, TabParts, TabPart }
export type { KeyPoint }
