// components/today/TodayToolbar.tsx
// 「今日」の上の帯（見本 01-today.html の toolbar）: 市場の切り替え・取引日・対象の数・売買代金の下限。サーバーで描く。
// 市場は画面の中だけで切り替える（?area=us、/explore と同じ。Header は変えない、O4）。
// 金額の欄（TurnoverFloorInput、'use client'）は children で受ける（試験で useRouter 無しに描けるように）。

import type { ReactNode } from 'react'
import { TurnoverFloorSelect } from '@/components/ui/TurnoverFloorSelect'
import { ViewTabs } from '@/components/ui/ViewTabs'
import { formatCount } from '@/components/today/today-format'
import { formatTodayDate, type TodayStatusMarket } from '@/lib/today-status'
import type { TodayStageChangeStatus } from '@/lib/today-stage-changes'
import { TURNOVER_FLOOR_PARAM, TURNOVER_FLOOR_STEPS, type TurnoverFloor } from '@/lib/turnover-floor'

export type TodayFloors = Record<TodayStatusMarket, TurnoverFloor>

/** /today の URL。下限は市場ごとの名前で、初めの段は書かない。市場を切り替えても両方の下限を残す */
export function todayHref(market: TodayStatusMarket, mins: Record<TodayStatusMarket, number>): string {
  const params = new URLSearchParams(market === 'US' ? { area: 'us' } : {})
  for (const key of ['JP', 'US'] as const) {
    if (mins[key] !== TURNOVER_FLOOR_STEPS[key][0]) params.set(TURNOVER_FLOOR_PARAM[key], String(mins[key]))
  }
  const query = params.toString()
  return query ? `/today?${query}` : '/today'
}

export function TodayToolbar({ market, floors, valueDate, universeCount, status, children }: {
  market: TodayStatusMarket
  floors: TodayFloors
  /** 画面に出している 6 ステージの日（① の読み出しの date）。期待する取引日ではない（Codex 12/30）。無い・読めないときは null で「—」 */
  valueDate: string | null
  universeCount: number | null
  /** ① の読み出しの状態。読めなかったときは null */
  status: TodayStageChangeStatus | null
  children?: ReactNode
}) {
  const mins = { JP: floors.JP.min, US: floors.US.min }
  const count = status === 'no_snapshots' || universeCount == null ? '—' : formatCount(universeCount)
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <ViewTabs
        label="市場"
        current={market}
        items={[
          { key: 'JP', label: '日本株', href: todayHref('JP', mins) },
          { key: 'US', label: '米国株', href: todayHref('US', mins) },
        ]}
      />
      <span className="text-sm text-[var(--color-text-primary)]">
        取引日 <b className="text-[15px] tabular-nums">{valueDate ? formatTodayDate(valueDate) : '—'}</b> の値
        {market === 'US' && <span className="text-[11px] text-[var(--color-text-tertiary)]">（米国の日付）</span>}
      </span>
      <span className="text-[11px] text-[var(--color-text-tertiary)]">
        対象 <span className="tabular-nums">{count}</span> 銘柄{status === 'no_snapshots' && '（6 ステージがまだ無い）'}
      </span>
      <TurnoverFloorSelect floor={floors[market]} hrefFor={(min) => todayHref(market, { ...mins, [market]: min })}>
        {children}
      </TurnoverFloorSelect>
    </div>
  )
}
