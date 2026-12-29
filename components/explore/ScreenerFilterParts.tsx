// components/explore/ScreenerFilterParts.tsx
// 「条件で絞る」の絞り込みの部品。日本株（JpScreenerClient）と米国株（UsScreenerClient）で共用する。
// 段の番号と見出しは lib/explore/screener-fields.ts の欄の定義から出す。

import type { CSSProperties, ReactNode } from 'react'
import {
  hasAnyStage, screenerField, STAGE_AXES, toggleStage,
  type ScreenerArea, type ScreenerFieldId, type StageAxisKey, type StageSelection,
} from '@/lib/explore/screener-fields'

export function FilterSection({
  area,
  field,
  locked,
  children,
}: {
  area: ScreenerArea
  field: ScreenerFieldId
  /** 使えないときの理由（過去日など）。指定時は見出しの横に小さく示す */
  locked?: string
  children: ReactNode
}) {
  const { step, label } = screenerField(area, field)
  return (
    <section className="min-w-0 border-t border-[var(--color-border-soft)] pt-3 first:border-t-0 first:pt-0">
      <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-[4px] bg-[var(--color-surface-muted)] px-1 font-mono text-[11px] font-semibold text-[var(--color-text-secondary)]">
          {step}
        </span>
        <h2 className={`text-[13px] font-bold ${locked ? 'text-[var(--color-text-tertiary)]' : 'text-[var(--color-text-primary)]'}`}>{label}</h2>
        {locked && (
          <span className="border border-amber-200 bg-amber-50 px-1.5 py-px text-[10px] font-bold text-[#92400e]">
            {locked}
          </span>
        )}
      </div>
      <div className="min-w-0 sm:pl-7">{children}</div>
    </section>
  )
}

export function Chip({
  active,
  disabled,
  onClick,
  title,
  style,
  children,
}: {
  active: boolean
  disabled?: boolean
  onClick: () => void
  title?: string
  /** 色分けする選択肢（短期チェック・物理状態のラベル）だけが渡す */
  style?: CSSProperties
  children: ReactNode
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      aria-pressed={active}
      title={title}
      style={style}
      className={`min-h-8 rounded-[4px] border px-2.5 py-1 text-[12px] font-semibold transition-colors ${
        active
          ? 'border-[var(--color-brand-800)] bg-[var(--color-brand-800)] text-white'
          : 'border-[var(--color-border-default)] bg-white text-[var(--color-text-secondary)] hover:border-[var(--color-border-strong)] hover:text-[var(--color-text-primary)]'
      } disabled:cursor-not-allowed disabled:opacity-40`}
    >
      {children}
    </button>
  )
}

export type ChoiceOption<T> = { value: T; label: ReactNode; title?: string; disabled?: boolean; style?: CSSProperties }

/**
 * 1 つだけ選ぶ選択肢。選んでいるものをもう一度押すと `empty`（全て）に戻る。
 * `label` は並びの頭の小さな見出し。`allLabel` があれば「全て」を出す。children は同じ並びの後ろに足す（並び替えのボタンなど）。
 */
export function ChoiceChips<T>({
  label,
  value,
  empty,
  allLabel,
  options,
  onChange,
  disabled,
  children,
}: {
  label?: ReactNode
  value: T
  empty: T
  allLabel?: ReactNode
  options: readonly ChoiceOption<T>[]
  onChange: (value: T) => void
  disabled?: boolean
  children?: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {label != null && <span className="mr-0.5 text-[11px] font-bold text-[var(--color-text-secondary)]">{label}</span>}
      {allLabel != null && <Chip active={value === empty} disabled={disabled} onClick={() => onChange(empty)}>{allLabel}</Chip>}
      {options.map((option) => (
        <Chip
          key={String(option.value)}
          active={value === option.value}
          disabled={disabled || option.disabled}
          title={option.title}
          style={option.style}
          onClick={() => onChange(value === option.value ? empty : option.value)}
        >
          {option.label}
        </Chip>
      ))}
      {children}
    </div>
  )
}

export function NumberFilter({
  label,
  value,
  onChange,
  placeholder = '例: 1.0',
}: {
  label: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
}) {
  return (
    <label className="flex items-center gap-2 text-[11px] font-bold text-[var(--color-text-secondary)]">
      {label}
      <input
        type="number"
        step="0.1"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        className="h-8 min-w-0 flex-1 px-2 font-mono text-[13px]"
      />
    </label>
  )
}

function StageAxisCard({
  axis,
  selected,
  onToggle,
  onClear,
}: {
  axis: { key: StageAxisKey; label: string; color: string }
  selected: number[]
  onToggle: (stage: number) => void
  onClear: () => void
}) {
  return (
    <div className="flex min-w-0 items-center gap-1.5 rounded-[var(--radius-card)] border border-[var(--color-border-default)] bg-white p-1.5">
      <div className="flex min-w-[58px] items-center gap-1.5">
        <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: axis.color }} />
        <span className="whitespace-nowrap text-[12px] font-bold">{axis.label}</span>
      </div>
      <div className="flex min-w-0 flex-1 gap-0.5">
        {[1, 2, 3, 4, 5, 6].map((stage) => {
          const active = selected.includes(stage)
          return (
            <button
              key={stage}
              type="button"
              onClick={() => onToggle(stage)}
              className="h-7 min-w-0 flex-1 rounded-[3px] border font-mono text-[12px] font-bold"
              style={{
                background: active ? axis.color : 'var(--color-surface-subtle)',
                color: active ? '#fff' : 'var(--color-text-secondary)',
                borderColor: active ? axis.color : 'var(--color-border-default)',
              }}
              aria-pressed={active}
              aria-label={`${axis.label} ステージ${stage}`}
            >
              {stage}
            </button>
          )
        })}
      </div>
      {selected.length > 0 && (
        <button type="button" onClick={onClear} className="h-7 rounded-[3px] border border-[var(--color-border-default)] px-1.5 text-[11px] font-semibold text-[var(--color-text-tertiary)] hover:text-[var(--color-text-primary)]" aria-label={`${axis.label}をクリア`}>
          ×
        </button>
      )}
    </div>
  )
}

/** 6 つの軸のステージを選ぶ。同じ軸の中は OR、軸どうしは AND */
export function StageAxesFilter({
  value,
  onChange,
  children,
}: {
  value: StageSelection
  onChange: (next: StageSelection) => void
  /** 選んだ条件の説明など、注意書きの下に足すもの */
  children?: ReactNode
}) {
  const any = hasAnyStage(value)
  return (
    <>
      <div className="mb-2 flex justify-end">
        <Chip active={false} disabled={!any} onClick={() => onChange({})}>× 全てクリア</Chip>
      </div>
      <div className="grid gap-1.5 sm:grid-cols-2 xl:grid-cols-3">
        {STAGE_AXES.map((axis) => (
          <StageAxisCard
            key={axis.key}
            axis={axis}
            selected={value[axis.key] ?? []}
            onToggle={(stage) => onChange(toggleStage(value, axis.key, stage))}
            onClear={() => {
              const next = { ...value }
              delete next[axis.key]
              onChange(next)
            }}
          />
        ))}
      </div>
      {any && <div className="mt-2 border border-blue-200 bg-blue-50 px-3 py-2 text-[11px] font-bold text-blue-900">同じ軸の選択はOR、異なる軸はANDで判定します。</div>}
      {children}
    </>
  )
}
