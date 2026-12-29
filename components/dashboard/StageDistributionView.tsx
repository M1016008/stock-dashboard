'use client'

// ホームの「6ステージの分布」。日本株全体の 6 ステージの割合（棒・小さな円）と、前日・先週との違い。
// 日足・週足・月足と A・B の線を切り替える（既定は日足 A。6 本の線の数はサーバーから一度に受け取る）。
// 後で /hex-stage（「マーケット」の「全体」タブ）に詳しい版を出すときも、この部品を並べるだけで使える形にしている。

import { useState } from 'react'
import { STAGE_LABELS } from '@/lib/hex-stage'
import type { StageDistributionAxis } from '@/lib/stage-distribution'
import type { StageDistributionAxisView, StageDistributionCounts } from '@/lib/server/stage-distribution'
import { GroupLabel } from '@/components/dashboard/DashboardPrimitives'
import { StageTag } from '@/components/ui/StageTag'

type Timeframe = 'D' | 'W' | 'M'
type Line = 'A' | 'B'

const TIMEFRAMES: { key: Timeframe; label: string }[] = [
  { key: 'D', label: '日足' },
  { key: 'W', label: '週足' },
  { key: 'M', label: '月足' },
]
const LINES: Line[] = ['A', 'B']
const STAGES = [1, 2, 3, 4, 5, 6] as const

export type StageDistributionViewData = {
  date: string
  previousDayDate: string | null
  previousWeekDate: string | null
  axes: StageDistributionAxisView[]
}

/** 決まる銘柄の中の割合（%）。決まる銘柄が 0 なら null */
export function stageShares(counts: StageDistributionCounts): number[] | null {
  const determined = counts.total - counts.unknown
  if (determined <= 0) return null
  return counts.stages.map((count) => (count / determined) * 100)
}

function formatPct(value: number | null): string {
  return value == null ? '−' : `${value.toFixed(1)}%`
}

function formatPt(current: number | null, previous: number | null): string {
  if (current == null || previous == null) return '−'
  const diff = Math.round((current - previous) * 10) / 10
  if (diff === 0) return '±0.0'
  return `${diff > 0 ? '+' : '−'}${Math.abs(diff).toFixed(1)}`
}

const shortDate = (date: string | null) => (date ? `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}` : '−')

function SegmentButton({ active, onClick, children, label }: { active: boolean; onClick: () => void; children: React.ReactNode; label: string }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      aria-label={label}
      onClick={onClick}
      className={`h-7 min-w-9 rounded-[4px] px-2 text-[11px] font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--color-brand-500)] ${
        active
          ? 'bg-[var(--color-brand-800)] text-white'
          : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-subtle)] hover:text-[var(--color-brand-800)]'
      }`}
    >
      {children}
    </button>
  )
}

/** 割合のドーナツ（補助）。ステージの色は globals.css の --stage-1〜6 */
function Donut({ shares, determined }: { shares: number[] | null; determined: number }) {
  const radius = 15.915 // 円周 100
  let offset = 25 // 12 時の位置から時計回り
  return (
    <figure className="flex shrink-0 flex-col items-center gap-1">
      <svg viewBox="0 0 42 42" className="h-[112px] w-[112px]" role="img" aria-label="6ステージの割合の円グラフ">
        <circle cx="21" cy="21" r={radius} fill="none" stroke="var(--color-surface-muted)" strokeWidth="6" />
        {shares?.map((share, index) => {
          const segment = (
            <circle
              key={index}
              cx="21"
              cy="21"
              r={radius}
              fill="none"
              stroke={`var(--stage-${index + 1})`}
              strokeWidth="6"
              strokeDasharray={`${share} ${100 - share}`}
              strokeDashoffset={offset}
            />
          )
          offset -= share
          return segment
        })}
        <text x="21" y="20" textAnchor="middle" className="fill-[var(--color-text-tertiary)] text-[3.2px] font-semibold">決まる銘柄</text>
        <text x="21" y="25.5" textAnchor="middle" className="fill-[var(--color-text-primary)] font-mono text-[5px] font-bold">{determined.toLocaleString('ja-JP')}</text>
      </svg>
    </figure>
  )
}

export function StageDistributionView({
  data,
  expectedDate,
  universeLabel,
}: {
  data: StageDistributionViewData
  /** ダッシュボードの表示日。分布の日と違うとき（集計の遅れ・休日）に知らせる */
  expectedDate: string | null
  /** ダッシュボードの市場区分の絞り込み。この区切りには効かないことを知らせる */
  universeLabel: string | null
}) {
  const [timeframe, setTimeframe] = useState<Timeframe>('D')
  const [line, setLine] = useState<Line>('A')
  const axis = `${timeframe}${line}` as StageDistributionAxis
  const view = data.axes.find((item) => item.axis === axis) ?? data.axes[0]
  const current = stageShares(view.current)
  const previousDay = view.previousDay ? stageShares(view.previousDay) : null
  const previousWeek = view.previousWeek ? stageShares(view.previousWeek) : null
  const determined = view.current.total - view.current.unknown
  const scale = Math.max(10, ...(current ?? []), ...(previousDay ?? []))

  return (
    <div className="grid min-w-0 gap-4" data-stage-distribution-axis={axis}>
      <GroupLabel
        meta={
          <>
            {data.date} 時点 · 前日 {shortDate(data.previousDayDate)} · 先週末 {shortDate(data.previousWeekDate)}
          </>
        }
      >
        日本株 {view.current.total.toLocaleString('ja-JP')} 銘柄
      </GroupLabel>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex items-center gap-1" role="group" aria-label="足の長さ">
          {TIMEFRAMES.map((item) => (
            <SegmentButton key={item.key} active={timeframe === item.key} onClick={() => setTimeframe(item.key)} label={item.label}>
              {item.label}
            </SegmentButton>
          ))}
        </div>
        <div className="flex items-center gap-1" role="group" aria-label="線">
          {LINES.map((item) => (
            <SegmentButton key={item} active={line === item} onClick={() => setLine(item)} label={`${item} の線`}>
              {item}
            </SegmentButton>
          ))}
        </div>
      </div>

      {expectedDate && data.date !== expectedDate && (
        <p className="text-[11px] font-semibold text-[#b45309]">
          ダッシュボードの日付（{expectedDate}）の集計がまだ無いので、{data.date} の分布を出しています。
        </p>
      )}

      <div className="flex min-w-0 flex-col gap-5 md:flex-row md:items-start">
        <div className="min-w-0 flex-1">
          <div className="hidden grid-cols-[8.5rem_minmax(0,1fr)_3.5rem_3.5rem_3.5rem_3.5rem] gap-x-3 pb-1 text-right text-[10px] font-semibold text-[var(--color-text-tertiary)] md:grid">
            <span className="text-left">ステージ</span>
            <span />
            <span>割合</span>
            <span>銘柄</span>
            <span>前日比</span>
            <span>先週比</span>
          </div>
          <ol className="divide-y divide-[var(--color-border-soft)] border-y border-[var(--color-border-soft)]">
            {STAGES.map((stage, index) => {
              const share = current?.[index] ?? null
              const previous = previousDay?.[index] ?? null
              return (
                <li
                  key={stage}
                  className="grid grid-cols-[minmax(0,1fr)_3.5rem_3.5rem] items-center gap-x-3 gap-y-1 py-2 md:grid-cols-[8.5rem_minmax(0,1fr)_3.5rem_3.5rem_3.5rem_3.5rem]"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <StageTag stage={stage} size="sm" />
                    <span className="truncate text-[12px] font-semibold text-[var(--color-text-primary)]">{STAGE_LABELS[stage]}</span>
                  </span>
                  <span className="relative col-span-3 row-start-2 block h-[8px] rounded-[2px] bg-[var(--color-surface-muted)] md:col-span-1 md:row-start-auto">
                    <span
                      className="absolute inset-y-0 left-0 rounded-[2px]"
                      style={{ width: `${((share ?? 0) / scale) * 100}%`, background: `var(--stage-${stage})`, opacity: 0.85 }}
                    />
                    {previous != null && (
                      <span
                        title={`前日 ${formatPct(previous)}`}
                        className="absolute inset-y-[-2px] w-[2px] bg-[var(--color-text-primary)] opacity-70"
                        style={{ left: `calc(${(previous / scale) * 100}% - 1px)` }}
                      />
                    )}
                  </span>
                  <span className="text-right font-mono text-[13px] font-bold tabular-nums text-[var(--color-text-primary)]">{formatPct(share)}</span>
                  <span className="text-right font-mono text-[11px] tabular-nums text-[var(--color-text-secondary)]">
                    {view.current.stages[index].toLocaleString('ja-JP')}
                  </span>
                  <span className="hidden text-right font-mono text-[11px] tabular-nums text-[var(--color-text-secondary)] md:block">
                    {formatPt(share, previous)}
                  </span>
                  <span className="hidden text-right font-mono text-[11px] tabular-nums text-[var(--color-text-secondary)] md:block">
                    {formatPt(share, previousWeek?.[index] ?? null)}
                  </span>
                  <span className="col-span-3 flex justify-end gap-3 text-[10px] tabular-nums text-[var(--color-text-tertiary)] md:hidden">
                    <span>前日比 {formatPt(share, previous)}pt</span>
                    <span>先週比 {formatPt(share, previousWeek?.[index] ?? null)}pt</span>
                  </span>
                </li>
              )
            })}
          </ol>
        </div>
        <Donut shares={current} determined={determined} />
      </div>

      <p className="text-[10px] leading-relaxed text-[var(--color-text-tertiary)]">
        割合は、ステージが決まる銘柄の中の割合（前日比・先週比は pt）。棒の黒い印は前日の割合。
        決まらない銘柄 {view.current.unknown.toLocaleString('ja-JP')}（線の日数が足りない・2 本の線が同じ値）は割合に入れていません。
        ETF・REIT などと分割の補正漏れの疑いがある銘柄、計 {view.current.excluded.toLocaleString('ja-JP')} を除いています。
        業種は今の分類で、上場廃止した銘柄はほとんど入っていません（特に 2016 年 11 月より前）。週足・月足は、その週・その月の途中の足を含みます。
        {universeLabel ? ` 市場区分の絞り込み（${universeLabel}）は、この区切りには効きません。` : ''}
      </p>
    </div>
  )
}
