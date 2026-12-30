// components/today/TodayTiles.tsx
// 「今日」の携帯（768px 未満）の 3 枚（見本 01-today.html の tiles）。① は「改善 対 悪化」、② ③ は「—」。押すと箱へ飛ぶ。

import type { ReactNode } from 'react'
import { TodayNo } from '@/components/today/TodayStageBox'
import { formatCount, type TodayLoad } from '@/components/today/today-format'

function Tile({ n, title, target, children }: { n: number; title: string; target: string; children: ReactNode }) {
  return (
    <a href={`#${target}`} className="card flex min-w-0 flex-col gap-0.5 p-2 text-[var(--color-text-primary)] hover:no-underline">
      <span className="flex items-center gap-1 text-[11px] font-bold text-[var(--color-text-secondary)]"><TodayNo n={n} small />{title}</span>
      <span className="flex flex-wrap items-baseline gap-1 text-[12.5px]">{children}</span>
    </a>
  )
}

export function TodayTiles({ load }: { load: TodayLoad }) {
  const counts = load.changes?.status === 'ok' ? load.changes.summary.counts : null
  const dash = <span className="text-[11px] text-[var(--color-text-tertiary)]">—</span>
  return (
    <div className="grid grid-cols-3 gap-1.5 md:hidden">
      <Tile n={1} title="ステージ" target="today-stage">
        {counts ? (
          <>
            <span className="font-bold tabular-nums text-[var(--color-price-up-mid)]">{formatCount(counts.improved)}</span>
            <span className="text-[11px] text-[var(--color-text-tertiary)]">対</span>
            <span className="font-bold tabular-nums text-[var(--color-price-down-mid)]">{formatCount(counts.worsened)}</span>
          </>
        ) : dash}
      </Tile>
      <Tile n={2} title="条件" target="today-conditions">{dash}</Tile>
      <Tile n={3} title="ML" target="today-ml">{dash}</Tile>
    </div>
  )
}
