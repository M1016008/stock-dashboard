// components/today/TodayTiles.tsx
// 「今日」の携帯（768px 未満）の 3 枚（見本 01-today.html の tiles）。① は「改善 対 悪化」、② は「M 銘柄／N 条件に」、③ は「—」。押すと箱へ飛ぶ。

import type { ReactNode } from 'react'
import { TodayNo } from '@/components/today/TodayStageBox'
import { formatCount, type TodayLoad } from '@/components/today/today-format'
import type { TodayConditions } from '@/lib/today-conditions'

function Tile({ n, title, target, children }: { n: number; title: string; target: string; children: ReactNode }) {
  return (
    <a href={`#${target}`} className="card flex min-w-0 flex-col gap-0.5 p-2 text-[var(--color-text-primary)] hover:no-underline">
      <span className="flex items-center gap-1 text-[11px] font-bold text-[var(--color-text-secondary)]"><TodayNo n={n} small />{title}</span>
      <span className="flex flex-wrap items-baseline gap-1 text-[12.5px]">{children}</span>
    </a>
  )
}

// ② の 1 枚：当てはまった銘柄の数（重なりを除く）と、その条件の数。全部の条件を当てはめて全部 0 件なら「無し」。
// まだ・失敗の条件が残るなら null（「—」）。重なりを除いた数が無いときは「のべ」と書く。390px で折れないよう 2 行に分ける
function conditionsTile(data: TodayConditions | null) {
  if (!data || data.failed) return null
  const counted = data.conditions.filter((item) => item.state === 'matched' || item.state === 'zero')
  const hit = counted.filter((item) => item.state === 'matched')
  if (hit.length === 0) return counted.length > 0 && counted.length === data.conditions.length ? <span className="text-[var(--color-text-secondary)]">無し</span> : null
  const distinct = data.distinctMatched
  const total = distinct ?? hit.reduce((sum, item) => sum + (item.matched ?? 0), 0)
  return (
    <>
      <span className="whitespace-nowrap">
        {distinct == null && <span className="text-[11px] text-[var(--color-text-tertiary)]">のべ </span>}
        <b className="tabular-nums">{formatCount(total)}</b><span className="text-[11px] text-[var(--color-text-tertiary)]"> 銘柄</span>
      </span>
      <span className="w-full whitespace-nowrap text-[11px] text-[var(--color-text-tertiary)]"><span className="tabular-nums">{formatCount(hit.length)}</span> 条件に</span>
    </>
  )
}

export function TodayTiles({ load, conditions = null }: { load: TodayLoad; conditions?: TodayConditions | null }) {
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
      <Tile n={2} title="条件" target="today-conditions">{conditionsTile(conditions) ?? dash}</Tile>
      <Tile n={3} title="ML" target="today-ml">{dash}</Tile>
    </div>
  )
}
