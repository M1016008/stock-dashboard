// components/market/MarketUsBlocks.tsx
// 米国株のマーケットの値上がり率・値下がり率の上位。値は /api/us/daily-close と同じ読み出し（loadUsDailyCloseReport）。サーバーで描く。
// 指数・値上がり値下がり・6 ステージは M4 で「今日の市場」の箱（MarketHero）に替えた。

import Link from 'next/link'
import type { UsDailyCloseReport, UsDailyCloseTickerRow } from '@/lib/server/us-daily-close-report'
import { changeToneClass, formatChangePct } from '@/lib/table-format'
import { cn } from '@/lib/util/cn'

const MUTED = 'text-[11px] text-[var(--color-text-tertiary)]'
export const MARKET_MOVER_COUNT = 5

function MoverList({ title, rows }: { title: string; rows: readonly UsDailyCloseTickerRow[] }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <h3 className="m-0 text-[13px] font-normal text-[var(--color-text-secondary)]">{title}</h3>
      {rows.length === 0 ? (
        <span className={MUTED}>— 前日比が出せる銘柄が無い</span>
      ) : (
        <ol className="m-0 flex list-none flex-col p-0">
          {rows.slice(0, MARKET_MOVER_COUNT).map((row) => (
            <li key={row.ticker} className="flex min-w-0 items-baseline gap-2 border-b border-[var(--color-border-subtle)] py-1 text-[13px]">
              <Link href={`/us/stock/${encodeURIComponent(row.ticker)}`} prefetch={false} className="font-mono text-[12.5px] text-[var(--color-brand-700)] hover:underline">{row.ticker}</Link>
              <span className="min-w-0 flex-1 truncate text-[var(--color-text-primary)]">{row.name}</span>
              <span className={cn('tabular-nums', changeToneClass(row.dailyReturn))}>{formatChangePct(row.dailyReturn)}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

export function MarketUsMovers({ report }: { report: UsDailyCloseReport }) {
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
      <MoverList title="値上がり率の上位" rows={report.leaders.gainers} />
      <MoverList title="値下がり率の上位" rows={report.leaders.decliners} />
    </div>
  )
}
