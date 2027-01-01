// components/market/MarketSectors.tsx
// 日本株の「業種の 6 ステージ」（見本 05-market-v2、M6）。33 業種ごとの日足A の上昇（1）の割合 − 下降（4）の割合。サーバーで描く。
// 1440 は色の表（濃さ＝差の大きさ。赤は上昇が多い、青は下降が多い、±0 は中立の色。オーナー 1/1）、
// 390 は上と下の 5 つと、開くと 33 業種の全部。値は今日の数と同じ行（daily_snapshots、6 ステージの分布と同じ除き方）。

import { formatCount } from '@/components/today/today-format'
import { formatPoint } from '@/lib/market-page'
import type { MarketSectorStage } from '@/lib/market-today'
import { cn } from '@/lib/util/cn'

const MUTED = 'text-[11px] text-[var(--color-text-tertiary)]'

/** ±0（0.0pt に丸まる値）と値が無い業種は中立 */
export function isNeutralSpread(spread: number | null): boolean {
  return spread == null || formatPoint(spread) === '0.0pt'
}

/** 色の表の地と字。赤・青はステージ 1・4 のチップの色（globals.css の --color-stage-1-bg・--color-stage-4-bg）を薄めて使う */
export function sectorCellStyle(spread: number | null): { background: string; color: string } {
  if (isNeutralSpread(spread)) return { background: 'var(--color-surface-subtle)', color: 'var(--color-text-secondary)' }
  const points = Math.abs(spread! * 100)
  const alpha = Math.min(0.9, 0.12 + points / 20)
  const rgb = spread! > 0 ? '194,74,66' : '47,109,176'
  return { background: `rgba(${rgb},${alpha.toFixed(2)})`, color: alpha >= 0.6 ? '#fff' : 'var(--color-text-primary)' }
}

function spreadClass(spread: number | null): string {
  if (isNeutralSpread(spread)) return 'text-[var(--color-text-secondary)]'
  return spread! > 0 ? 'text-[var(--color-price-up)]' : 'text-[var(--color-price-down)]'
}

function SectorList({ rows }: { rows: readonly MarketSectorStage[] }) {
  return (
    <ol className="m-0 flex list-none flex-col p-0">
      {rows.map((row) => (
        <li key={row.code} className="flex min-w-0 items-baseline gap-2 border-b border-[var(--color-border-subtle)] py-1 text-[12.5px]" data-market-sector={row.code}>
          <span className="min-w-0 flex-1 truncate whitespace-nowrap">{row.name}</span>
          <span className={cn('shrink-0 tabular-nums', spreadClass(row.spread))}>{formatPoint(row.spread)}</span>
        </li>
      ))}
    </ol>
  )
}

export function MarketSectors({ sectors }: { sectors: readonly MarketSectorStage[] }) {
  if (sectors.length === 0) return <span className={MUTED}>— 業種の分かる銘柄が無い</span>
  // 上と下は値のある業種から、重ならないように取る（10 業種に満たない日は半分ずつ。Codex M3〜M6 1 周目）
  const valued = sectors.filter((row) => row.spread != null)
  const half = Math.min(5, Math.floor(valued.length / 2))
  const top = valued.slice(0, Math.max(half, Math.min(5, valued.length)))
  const bottom = valued.slice(top.length).slice(-Math.min(5, valued.length - top.length)).reverse()
  return (
    <div className="flex min-w-0 flex-col gap-2" data-market-today="sectors">
      <span className={MUTED}>色の濃さ＝上昇（1）の割合 − 下降（4）の割合（日足A）。赤は上昇が多い、青は下降が多い</span>
      {/* 1440：33 業種の色の表 */}
      <div className="hidden grid-cols-11 gap-1 lg:grid" data-market-sector-heat="">
        {sectors.map((row) => (
          <div
            key={row.code}
            className="flex min-h-[44px] min-w-0 flex-col justify-between rounded-[4px] p-1 text-[10.5px] leading-tight"
            style={sectorCellStyle(row.spread)}
            title={`${row.name} ${formatPoint(row.spread)}（ステージが決まった ${formatCount(row.decided)} 銘柄）`}
          >
            <span className="truncate">{row.name}</span>
            <b className="tabular-nums">{formatPoint(row.spread)}</b>
          </div>
        ))}
      </div>
      {/* 390：上と下の 5 つ。開くと 33 業種の全部 */}
      <div className="flex flex-col gap-2 lg:hidden">
        <div className="grid grid-cols-2 gap-3">
          <SectorList rows={top} />
          <SectorList rows={bottom} />
        </div>
        <details className="text-[12.5px]">
          <summary className="cursor-pointer text-[var(--color-brand-700)]">{sectors.length} 業種を全部見る</summary>
          <SectorList rows={sectors} />
        </details>
      </div>
    </div>
  )
}
