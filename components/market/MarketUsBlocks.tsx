// components/market/MarketUsBlocks.tsx
// 米国株のマーケット：指数 3 つ（SPY・QQQ・IWM）、値上がり・値下がり・変わらず、日足A の内訳、値上がり率・値下がり率の上位。
// 値は /api/us/daily-close と同じ読み出し（loadUsDailyCloseReport）。サーバーで描く。

import Link from 'next/link'
import { MarketStageBand } from '@/components/market/MarketStageAxes'
import { formatCount } from '@/components/today/today-format'
import type { UsDailyCloseReport, UsDailyCloseTickerRow } from '@/lib/server/us-daily-close-report'
import { changeToneClass, formatChangePct, formatPrice } from '@/lib/table-format'
import { cn } from '@/lib/util/cn'

const MUTED = 'text-[11px] text-[var(--color-text-tertiary)]'
export const MARKET_MOVER_COUNT = 5

export function MarketUsIndices({ report }: { report: UsDailyCloseReport }) {
  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
      {report.benchmarks.map((row) => (
        <div key={row.ticker} className="flex min-w-0 items-baseline gap-2 border-l-2 border-[var(--color-border-default)] pl-2.5" data-market-index={row.ticker}>
          <span className="text-[13px] text-[var(--color-text-secondary)]">{row.label}</span>
          <span className="text-[17px] font-bold tabular-nums text-[var(--color-text-primary)]">{formatPrice(row.price)}</span>
          <span className={cn('text-[13px] tabular-nums', changeToneClass(row.changePct))}>{formatChangePct(row.changePct)}</span>
        </div>
      ))}
    </div>
  )
}

export function MarketUsBreadth({ report }: { report: UsDailyCloseReport }) {
  const { advances, declines, unchanged, unobserved } = report.market
  return (
    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[13px]">
      <span>値上がり <b className="tabular-nums text-[var(--color-price-up)]">{formatCount(advances)}</b></span>
      <span>値下がり <b className="tabular-nums text-[var(--color-price-down)]">{formatCount(declines)}</b></span>
      <span>変わらず <b className="tabular-nums">{formatCount(unchanged)}</b></span>
      {unobserved > 0 && <span className={MUTED}>値が無い {formatCount(unobserved)}</span>}
    </div>
  )
}

export function MarketUsStageBand({ report }: { report: UsDailyCloseReport }) {
  const stages = [1, 2, 3, 4, 5, 6].map((stage) => report.market.stageDistribution.find((row) => row.stage === stage)?.count ?? 0)
  if (stages.every((count) => count === 0)) return null
  return <MarketStageBand stages={stages} label="日足A" />
}

function MoverList({ title, rows }: { title: string; rows: readonly UsDailyCloseTickerRow[] }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <h3 className="m-0 text-[13px] font-normal text-[var(--color-text-secondary)]">{title}</h3>
      {rows.length === 0 ? (
        <span className={MUTED}>—</span>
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
