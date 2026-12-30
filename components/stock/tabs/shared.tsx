'use client'

import type { ReactNode } from 'react'

function CurrentOnlyDataNotice({ label, compact = false }: { label: string; compact?: boolean }) {
  return (
    <div className={`rounded-[4px] border border-dashed border-[var(--color-border-default)] bg-[var(--color-surface-subtle)] px-3 py-2 text-[12px] font-medium leading-5 text-[var(--color-text-secondary)] ${compact ? 'mt-1' : ''}`}>
      {label}
    </div>
  )
}

/** 判断シートの1行。左の共通見出し軸(sm以上は固定幅)と横罫で読む。モバイルは見出しの下に内容を縦に流す */
function SheetRow({
  label,
  note,
  level = 3,
  children,
}: {
  label: string
  note?: string
  level?: 3 | 4
  children: ReactNode
}) {
  const Heading = level === 3 ? 'h3' : 'h4'
  return (
    <div className="grid min-w-0 gap-x-6 gap-y-1.5 border-t border-[var(--color-border-soft)] py-3 first:border-t-0 sm:grid-cols-[7.5rem_minmax(0,1fr)]">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 sm:block">
        <Heading
          className={level === 3
            ? 'text-[12px] font-bold leading-5 text-[var(--color-text-primary)]'
            : 'text-[11px] font-bold leading-5 text-[var(--color-text-secondary)]'}
        >
          {label}
        </Heading>
        {note && <span className="block font-mono text-[10px] font-medium leading-4 text-[var(--color-text-tertiary)]">{note}</span>}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  )
}

function ConditionList({ conditions }: { conditions: string[] }) {
  return (
    <ul className="m-0 mt-0.5 grid gap-0.5 p-0">
      {conditions.map((condition) => (
        <li key={condition} className="flex gap-1.5 text-[11px] font-medium leading-5 text-[var(--color-text-secondary)]">
          <span className="mt-2 h-1 w-1 shrink-0 bg-[var(--color-text-tertiary)]" aria-hidden="true" />
          <span className="min-w-0">{condition}</span>
        </li>
      ))}
    </ul>
  )
}

export { CurrentOnlyDataNotice, SheetRow, ConditionList }
