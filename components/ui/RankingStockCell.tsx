// components/ui/RankingStockCell.tsx
// 順位つきの表（RankingTable）の銘柄の欄。のぞき見（StockPreviewTrigger）はチャートを読み込むので、表の部品とは別のファイルに置く。

import Link from 'next/link'
import type { ReactNode } from 'react'
import { StockPreviewTrigger } from '@/components/stock-preview/StockPreviewTrigger'
import type { StockPreviewContext, StockPreviewMarket } from '@/lib/stock-preview'

/** 表の銘柄の欄: コードと名前（個別銘柄へのリンク）と、のぞき見（StockPreviewTrigger）。 */
export function RankingStockCell({ market, ticker, name, href, analysisDate, context, badge }: {
  market: StockPreviewMarket
  ticker: string
  name: string
  href: string
  analysisDate?: string | null
  context?: StockPreviewContext
  badge?: ReactNode
}) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <Link href={href} className="flex min-w-0 items-baseline gap-2 text-[var(--color-brand-950)] hover:text-[var(--color-brand-700)] hover:underline">
        <span className="shrink-0 font-mono text-[10px] font-bold text-[var(--color-brand-800)]">{ticker}</span>
        <span className="truncate font-black">{name}</span>
      </Link>
      <StockPreviewTrigger ticker={ticker} market={market} analysisDate={analysisDate} context={context} />
      {badge}
    </span>
  )
}
