// components/market/MarketSection.tsx
// マーケットの画面の欄の枠（見出し・小さな注記・中身）と、まだ出せない値の 1 行（「—」と理由）。サーバーで描く。
// 欄は細い上の線と余白で分ける（見本 06 の決まり。共通の .card は変えない、オーナー 12/31）。

import Link from 'next/link'
import type { ReactNode } from 'react'
import { NO_VALUE } from '@/lib/table-format'

const MUTED = 'text-[11px] text-[var(--color-text-tertiary)]'

export function MarketSection({ id, title, note, children }: { id: string; title: string; note?: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="flex min-w-0 flex-col gap-2 border-t border-[var(--color-border-default)] pt-3">
      <h2 id={`${id}-title`} className="m-0 flex flex-wrap items-baseline gap-x-2 text-[15px] font-bold text-[var(--color-text-primary)]">
        {title}
        {note && <span className={`${MUTED} font-normal`}>{note}</span>}
      </h2>
      {children}
    </section>
  )
}

/** まだ出せない値: 「名前 — 理由」。0 で埋めない */
export function MarketPending({ label, reason }: { label: string; reason: string }) {
  return (
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-[13px]" data-market-pending={label}>
      <span className="text-[var(--color-text-secondary)]">{label}</span>
      <span className="font-bold text-[var(--color-text-tertiary)]">{NO_VALUE}</span>
      <span className={MUTED}>{reason}</span>
    </div>
  )
}

/** ほかの画面への行き先（「ステージが変わった銘柄は『今日』で見る」など） */
export function MarketLinkLine({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} prefetch={false} className="text-[13px] text-[var(--color-brand-700)] hover:underline">
      {children} →
    </Link>
  )
}
