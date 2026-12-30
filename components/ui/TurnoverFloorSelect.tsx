// 「今日」の上の帯の「売買代金の下限」の 5 段（見本 01-today.html の tvBar）。サーバーで描く Link だけの部品。
// 選ばれた段はほかの Link のタブと同じ aria-current で示す。
// 金額の欄（TurnoverFloorInput、'use client'）は children で受ける。useRouter を持たないので試験でそのまま描ける。

import Link from 'next/link'
import type { ReactNode } from 'react'
import { TURNOVER_FLOOR_STEPS, turnoverFloorStepText, type TurnoverFloor } from '@/lib/turnover-floor'

const STEP_CLASS =
  'inline-flex h-[26px] items-center whitespace-nowrap rounded-[5px] border px-2 text-[12px] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--color-brand-500)]'

export function TurnoverFloorSelect({
  floor,
  hrefFor,
  children,
}: {
  /** URL から読んだ今の下限（parseTurnoverFloor） */
  floor: TurnoverFloor
  /** 段の額（円・ドル）を選んだときの URL。初めの段で名前を外すかは呼ぶ側が決める */
  hrefFor: (min: number) => string
  /** 金額の欄 */
  children?: ReactNode
}) {
  return (
    <div role="group" aria-label="売買代金の下限（①と③）" className="flex flex-wrap items-center gap-[3px]">
      <span
        title="直近 20 営業日の「終値×出来高」の平均。①と③の順位に使う"
        className="mr-[3px] text-[12px] text-[var(--color-text-tertiary)]"
      >
        売買代金の下限
      </span>
      {TURNOVER_FLOOR_STEPS[floor.market].map((min, index) => {
        const active = floor.step === index
        return (
          <Link
            key={min}
            href={hrefFor(min)}
            prefetch={false}
            scroll={false}
            aria-current={active ? 'true' : undefined}
            className={`${STEP_CLASS} ${active
              ? 'border-[var(--color-brand-700)] bg-[var(--color-brand-700)] text-white'
              : 'border-[var(--color-border-default)] bg-white text-[var(--color-text-secondary)] hover:border-[var(--color-brand-500)]'}`}
          >
            {turnoverFloorStepText(floor.market, min)}
          </Link>
        )
      })}
      {children}
    </div>
  )
}
