// components/ui/StageTag.tsx
// ステージの数字チップ (globals.css の --color-stage-N-bg / -text。決まり design-rules の色)。
// outline 属性で「選択中」状態を強調できる。

import { cn } from '@/lib/util/cn'

interface StageTagProps {
  stage: number | null | undefined
  size?: 'xs' | 'sm' | 'md'
  selected?: boolean
  ghost?: boolean   // 値なし表示
  className?: string
  title?: string
}

export function StageTag({ stage, size = 'sm', selected, ghost, className, title }: StageTagProps) {
  const cls =
    size === 'xs' ? 'h-4 min-w-[18px] text-[9px] px-1' :
    size === 'md' ? 'h-6 min-w-[26px] text-[12px] px-1.5' :
    'h-5 min-w-[22px] text-[10px] px-1.5'
  if (stage == null || stage < 1 || stage > 6) {
    return (
      <span
        className={cn(
          'inline-flex items-center justify-center rounded-[6px] border border-[var(--color-border-soft)] bg-[var(--color-surface-muted)] text-[var(--color-text-tertiary)] tabular-nums',
          cls,
          className,
        )}
        title={title}
      >
        −
      </span>
    )
  }
  const bg = `var(--color-stage-${stage}-bg)`
  const text = `var(--color-stage-${stage}-text)`
  return (
    <span
      className={cn(
        'inline-flex items-center justify-center rounded-[6px] tabular-nums',
        cls,
        ghost ? 'opacity-40' : '',
        selected ? 'outline outline-[1.5px] outline-[var(--color-brand-600)] outline-offset-[1px]' : '',
        className,
      )}
      style={{ backgroundColor: bg, color: text }}
      title={title}
    >
      {stage}
    </span>
  )
}
