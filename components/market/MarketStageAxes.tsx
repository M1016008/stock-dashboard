// components/market/MarketStageAxes.tsx
// 日本株の「市場の6ステージ」の今日の値（計画 05 の 1-2）。6 本の線ごとに上昇（1）・下降（4）の割合、差、差の前週比と、
// 日足A の内訳の帯（1〜6）。値は /api/stage-distribution と同じ読み出し（getStageDistributionSnapshot）。サーバーで描く。

import { formatPoint, formatShare, marketAxisRows } from '@/lib/market-page'
import type { StageDistributionSnapshot } from '@/lib/server/stage-distribution'
import { STAGE_LABELS } from '@/lib/hex-stage'
import { formatCount } from '@/components/today/today-format'
import { formatTodayDate } from '@/lib/today-status'
import { cn } from '@/lib/util/cn'

const MUTED = 'text-[11px] text-[var(--color-text-tertiary)]'
const CELL = 'px-1.5 py-1 text-right tabular-nums whitespace-nowrap sm:px-2'

function pointClass(value: number | null): string {
  if (value == null || formatPoint(value) === '0.0pt') return 'text-[var(--color-text-secondary)]'
  return value > 0 ? 'text-[var(--color-price-up)]' : 'text-[var(--color-price-down)]'
}

/** 内訳の帯（1〜6、チップの地の色）。割合が 0 のステージは幅 0 で、凡例には残す */
export function MarketStageBand({ stages, label }: { stages: readonly number[]; label: string }) {
  const total = stages.reduce((sum, value) => sum + value, 0)
  if (total <= 0) return null
  return (
    <div className="flex flex-col gap-1">
      <div className="flex h-[18px] w-full overflow-hidden rounded-[3px]" role="img" aria-label={`${label}の内訳`}>
        {stages.map((count, index) => {
          const stage = index + 1
          const share = count / total
          return (
            <div
              key={stage}
              title={`${stage} ${STAGE_LABELS[stage]} ${formatShare(share)}`}
              className="flex items-center justify-center overflow-hidden text-[10.5px] tabular-nums"
              style={{ width: `${share * 100}%`, background: `var(--color-stage-${stage}-bg)`, color: `var(--color-stage-${stage}-text)` }}
            >
              {share >= 0.06 ? `${stage}　${(share * 100).toFixed(0)}%` : ''}
            </div>
          )
        })}
      </div>
      <div className={cn(MUTED, 'flex flex-wrap gap-x-3')}>
        {stages.map((count, index) => (
          <span key={index} className="tabular-nums">{index + 1} {STAGE_LABELS[index + 1]} {formatShare(count / total)}</span>
        ))}
      </div>
    </div>
  )
}

export function MarketStageAxes({ snapshot }: { snapshot: Extract<StageDistributionSnapshot, { status: 'ok' }> }) {
  const rows = marketAxisRows(snapshot)
  const daily = snapshot.axes.find((view) => view.axis === 'DA')?.current ?? null
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <p className={cn(MUTED, 'm-0')}>
        {formatTodayDate(snapshot.date)} の値。前週比は {snapshot.previousWeekDate ? formatTodayDate(snapshot.previousWeekDate) : '—'} と比べる。
        割合の分母はステージが決まった銘柄{daily ? `（日足A ${formatCount(daily.stages.reduce((sum, value) => sum + value, 0))} 銘柄、除いた銘柄 ${formatCount(daily.excluded)}：ETF・REIT など）` : ''}。
      </p>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-[12.5px] sm:text-[13px]">
          <thead>
            <tr className="border-b border-[var(--color-border-default)] text-[11.5px] text-[var(--color-text-secondary)]">
              <th scope="col" className="px-1.5 py-1 text-left font-normal leading-tight sm:px-2">線</th>
              <th scope="col" className="px-1.5 py-1 text-right font-normal leading-tight sm:px-2">上昇（1）</th>
              <th scope="col" className="px-1.5 py-1 text-right font-normal leading-tight sm:px-2">下降（4）</th>
              <th scope="col" className="px-1.5 py-1 text-right font-normal leading-tight sm:px-2">差</th>
              <th scope="col" className="px-1.5 py-1 text-right font-normal leading-tight sm:px-2">差の前週比</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.axis} className="border-b border-[var(--color-border-subtle)]" data-market-axis={row.axis}>
                <th scope="row" className="whitespace-nowrap px-1.5 py-1 text-left font-normal text-[var(--color-text-primary)] sm:px-2">{row.label}</th>
                <td className={CELL}>{formatShare(row.up)}</td>
                <td className={CELL}>{formatShare(row.down)}</td>
                <td className={cn(CELL, pointClass(row.spread))}>{formatPoint(row.spread)}</td>
                <td className={cn(CELL, pointClass(row.spreadWeekChange))}>{formatPoint(row.spreadWeekChange)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {daily && <MarketStageBand stages={daily.stages} label="日足A" />}
    </div>
  )
}
