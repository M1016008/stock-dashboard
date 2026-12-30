// components/ui/StageCode.tsx
// 6 ステージの共通の表示。並びは「日A 日B｜週A 週B｜月A 月B」（日・週・月の 2 つずつの間に細い区切り）。
// 1 つ 1 つの四角は StageTag。並べ方だけを layout で選ぶ。

import { Fragment, type ReactNode } from 'react'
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

interface StagePairsProps {
  /** 6 つ（日A 日B 週A 週B 月A 月B の順）。四角でも、見出しの文字やボタンでもよい */
  cells: readonly ReactNode[]
  /** 幅いっぱいに 3 等分する（見出しの並べ替えボタンと位置をそろえる表で使う） */
  fill?: boolean
  /** 日・週・月の見出しを左（side）か上（top）に付ける */
  captions?: 'side' | 'top'
  /** 見出しの字に足す class（例: 'md:sr-only' で広い画面では隠す） */
  captionClassName?: string
  className?: string
}

/** 6 つを「日A 日B｜週A 週B｜月A 月B」に並べる。表の見出しも同じ形にして、四角と位置をそろえる。 */
export function StagePairs({ cells, fill = false, captions, captionClassName, className }: StagePairsProps) {
  return (
    <span className={cn('gap-1', fill ? 'flex w-full' : 'inline-flex whitespace-nowrap', captions === 'top' ? 'items-stretch' : 'items-center', className)}>
      {GROUPS.map((group, index) => (
        <Fragment key={group.label}>
          {index > 0 && <span aria-hidden data-stage-separator className={cn('w-px shrink-0 bg-[var(--color-border-default)]', captions === 'top' ? 'self-stretch' : 'h-3.5')} />}
          <span className={cn(captions === 'top' ? 'flex flex-col items-center gap-0.5' : 'inline-flex items-center gap-1', fill && 'min-w-0 flex-1')}>
            {captions && <span aria-hidden className={cn('text-[9px] font-black text-[var(--color-text-tertiary)]', captionClassName)}>{group.label}</span>}
            <span className={fill ? 'grid w-full grid-cols-2 gap-0.5' : 'inline-flex items-center gap-0.5'}>{cells[group.first]}{cells[group.first + 1]}</span>
          </span>
        </Fragment>
      ))}
    </span>
  )
}

interface StageCodeProps {
  stages: StageValues | string | null | undefined
  /** row: 6 つを横に / grouped: 「日 □□｜週 □□｜月 □□」/ stacked: 日・週・月の見出しを上に */
  layout?: 'row' | 'grouped' | 'stacked'
  size?: 'xs' | 'sm' | 'md'
  /** grouped・stacked の「日・週・月」の字に足す class */
  captionClassName?: string
  /** 下に「日 1/2 週 3/4 月 5/6」の文字を足す */
  summary?: boolean
  /** row のとき、幅いっぱいに広げる（見出しを StagePairs の fill で作り、位置をそろえる表で使う） */
  fill?: boolean
  /** 比べる前の 6 桁。渡すと、違う桁に黒い枠を付ける（どちらかが不明の桁には付けない） */
  previous?: StageValues | string | null
  className?: string
}

export function StageCode({ stages, layout = 'row', size = 'xs', summary = false, fill = false, previous, captionClassName, className }: StageCodeProps) {
  const values = normalizeStageValues(stages)
  const before = previous == null ? null : normalizeStageValues(previous)
  if (values.every((value) => value == null)) {
    return <span className={cn('text-[11px] text-[var(--color-text-tertiary)]', className)} aria-label="6ステージ 未計算">—</span>
  }
  const label = stageCodeLabel(values)
  const tag = (index: number) => {
    const value = values[index]
    const changed = before != null && value != null && before[index] != null && before[index] !== value
    return (
      <StageTag
        key={index}
        stage={value}
        size={size}
        className={cn(fill && 'w-full', changed && 'outline outline-2 outline-offset-0 outline-[var(--color-text-primary)]') || undefined}
        title={`${AXIS_LONG[index]} ${value == null ? '不明' : `${value} ${STAGE_LABELS[value]}`}`}
      />
    )
  }

  return (
    <span role="img" aria-label={label} className={cn(fill ? 'flex w-full flex-col gap-1' : 'inline-flex flex-col gap-1', className)}>
      <StagePairs
        cells={values.map((_, index) => tag(index))}
        fill={fill}
        captions={layout === 'grouped' ? 'side' : layout === 'stacked' ? 'top' : undefined}
        captionClassName={captionClassName}
      />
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
