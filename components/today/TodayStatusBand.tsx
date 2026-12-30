// components/today/TodayStatusBand.tsx
// 「今日」の更新の帯（見本 01-today.html の statusRow）。サーバーで描く（lib/today-status は data-freshness を読むので 'use client' にしない）。
// 済み・更新待ち・「— 理由」は灰色の字、遅れと、株価・6 ステージが無い・読めない時は黄の印。右端に「N 件が平常と違う」。

import { Fragment } from 'react'
import { isUnusualTodayStatus, todayStatusSummary, type TodayStatusItem } from '@/lib/today-status'

function StatusText({ item }: { item: TodayStatusItem }) {
  if (isUnusualTodayStatus(item)) {
    return <span data-status-kind={item.kind} className="inline-block whitespace-nowrap rounded bg-amber-100 px-1.5 text-[11px] leading-[17px] text-amber-800">{item.text}</span>
  }
  return <span data-status-kind={item.kind} className="ml-0.5 text-[11px] tabular-nums text-[var(--color-text-tertiary)]">{item.text}</span>
}

export function TodayStatusBand({ items }: { items: readonly TodayStatusItem[] }) {
  const summary = todayStatusSummary(items)
  return (
    <div role="status" aria-label="更新の状況" className="card flex flex-wrap items-center gap-x-3.5 gap-y-1 px-3.5 py-[7px] text-xs max-md:gap-x-2.5 max-md:px-2.5 max-md:py-1.5">
      <b>更新</b>
      {items.map((item, index) => (
        <Fragment key={item.key}>
          {index > 0 && <span aria-hidden="true" className="text-[var(--color-border-default)] max-md:hidden">｜</span>}
          <span className="whitespace-nowrap max-md:whitespace-normal">{item.label} <StatusText item={item} /></span>
        </Fragment>
      ))}
      <span className="ml-auto text-[11px] text-[var(--color-text-tertiary)]">{summary.text}</span>
    </div>
  )
}
