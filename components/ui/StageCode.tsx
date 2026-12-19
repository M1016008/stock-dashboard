// components/ui/StageCode.tsx
// 6 ステージ（日A 日B 週A 週B 月A 月B）の共通の表示。
// 1 つ 1 つの四角は StageTag。並べ方だけを layout で選ぶ。

import { StageTag } from '@/components/ui/StageTag'
import { STAGE_LABELS } from '@/lib/hex-stage'
import { cn } from '@/lib/util/cn'

export type StageValues = readonly (number | null | undefined)[]

const AXIS_SHORT = ['日A', '日B', '週A', '週B', '月A', '月B'] as const
const AXIS_LONG = ['日足A', '日足B', '週足A', '週足B', '月足A', '月足B'] as const
const GROUPS = [
  { label: '日', first: 0 },
  { label: '週', first: 2 },
  { label: '月', first: 4 },
] as const

/** '123456' の文字か、6 つの数の並びを、1〜6 か null の 6 つにそろえる。 */
export function normalizeStageValues(stages: StageValues | string | null | undefined): Array<number | null> {
  const raw: readonly unknown[] = typeof stages === 'string' ? [...stages.slice(0, 6)].map(Number) : stages ?? []
  return AXIS_SHORT.map((_, index) => {
    const value = raw[index]
    return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 6 ? value : null
  })
}

export function stageCodeLabel(values: ReadonlyArray<number | null>): string {
  return `6ステージ ${values.map((value, index) => `${AXIS_SHORT[index]}${value ?? '不明'}`).join(' ')}`
}

interface StageCodeProps {
  stages: StageValues | string | null | undefined
  /** row: 6 つを横に / grouped: 「日 □□ 週 □□ 月 □□」/ stacked: 日・週・月の見出しを上に */
  layout?: 'row' | 'grouped' | 'stacked'
  size?: 'xs' | 'sm'
  /** 下に「日 1/2 週 3/4 月 5/6」の文字を足す */
  summary?: boolean
  /** row のとき、幅いっぱいに 6 等分する（見出しの並べ替えボタンと位置をそろえる表で使う） */
  fill?: boolean
  className?: string
}

export function StageCode({ stages, layout = 'row', size = 'xs', summary = false, fill = false, className }: StageCodeProps) {
  const values = normalizeStageValues(stages)
  if (values.every((value) => value == null)) {
    return <span className={cn('text-[11px] text-[var(--color-text-tertiary)]', className)} aria-label="6ステージ 未計算">—</span>
  }
  const label = stageCodeLabel(values)
  const tag = (index: number) => {
    const value = values[index]
    return (
      <StageTag
        key={index}
        stage={value}
        size={size}
        className={fill ? 'w-full' : undefined}
        title={`${AXIS_LONG[index]} ${value == null ? '不明' : `${value} ${STAGE_LABELS[value]}`}`}
      />
    )
  }
  const pair = (first: number) => <span className="inline-flex items-center gap-0.5">{tag(first)}{tag(first + 1)}</span>
  const caption = (text: string) => <span aria-hidden className="text-[9px] font-black text-[var(--color-text-tertiary)]">{text}</span>

  const body =
    layout === 'grouped' ? (
      <span className="inline-flex items-center gap-2 whitespace-nowrap">
        {GROUPS.map((group) => <span key={group.label} className="inline-flex items-center gap-1">{caption(group.label)}{pair(group.first)}</span>)}
      </span>
    ) : layout === 'stacked' ? (
      <span className="inline-grid grid-cols-3 gap-1.5">
        {GROUPS.map((group) => <span key={group.label} className="flex flex-col items-center gap-0.5">{caption(group.label)}{pair(group.first)}</span>)}
      </span>
    ) : fill ? (
      <span className="grid w-full grid-cols-6 gap-1">{values.map((_, index) => tag(index))}</span>
    ) : (
      <span className="inline-flex items-center gap-0.5 whitespace-nowrap">{values.map((_, index) => tag(index))}</span>
    )

  return (
    <span role="img" aria-label={label} className={cn(fill ? 'flex w-full flex-col gap-1' : 'inline-flex flex-col gap-1', className)}>
      {body}
      {summary && (
        <span aria-hidden className="flex gap-2 font-mono text-[9px] font-bold text-[var(--color-text-tertiary)]">
          {GROUPS.map((group) => (
            <span key={group.label}>{group.label} {values[group.first] ?? '-'}/{values[group.first + 1] ?? '-'}</span>
          ))}
        </span>
      )}
    </span>
  )
}
