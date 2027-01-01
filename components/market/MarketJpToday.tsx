// components/market/MarketJpToday.tsx
// 日本株の今日の数（計画 05 の M2）のうち、「今日の市場」の箱（MarketHero）の外に出す物：6 桁の改善・悪化・混在、
// 6 桁の並びの上位 14。日本株・米国株で同じ（値は getMarketToday・getUsMarketToday）。上位 5 は MarketMovers。サーバーで描く。
// どれもその日の観測で、売買のサインとしては書かない（オーナー 1/1）。

import { MarketPending } from '@/components/market/MarketSection'
import { StageCode } from '@/components/ui/StageCode'
import { formatCount } from '@/components/today/today-format'
import { previousMissingText, type MarketTodayBody } from '@/lib/market-today'
import { formatTodayDate } from '@/lib/today-status'
import { cn } from '@/lib/util/cn'

const MUTED = 'text-[11px] text-[var(--color-text-tertiary)]'

/** 6 桁の改善・悪化・混在（前の日と比べる。「今日」① と同じ決め方） */
export function MarketStageChanges({ body }: { body: MarketTodayBody }) {
  // 比べる値が無い時は 0 と書かず「—」と理由（Codex M2 1 周目）
  if (body.previousDate == null) return <MarketPending label="ステージの改善・悪化" reason={previousMissingText(body.missingPreviousDate)} />
  if (body.previousSnapshotDate == null || body.stageChanges == null) return <MarketPending label="ステージの改善・悪化" reason="前の日の 6 ステージの値が無い" />
  const { stageChanges } = body
  return (
    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[13px]" data-market-today="stage-changes">
      <span>ステージの改善 <b className="tabular-nums text-[var(--color-price-up)]">{formatCount(stageChanges.improved)}</b></span>
      <span>悪化 <b className="tabular-nums text-[var(--color-price-down)]">{formatCount(stageChanges.worsened)}</b></span>
      <span>混在 <b className="tabular-nums">{formatCount(stageChanges.mixed)}</b></span>
      <span className={MUTED}>前の日（{formatTodayDate(body.previousDate)}）と比べた 6 桁。売買代金の下限なし</span>
    </div>
  )
}

export function MarketTopCodes({ body }: { body: MarketTodayBody }) {
  if (body.topCodes.length === 0) return <span className={MUTED}>—</span>
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <h3 className="m-0 text-[13px] font-normal text-[var(--color-text-secondary)]">多い 6 桁の並び（上位 {body.topCodes.length}）</h3>
      <ol className="m-0 grid list-none grid-cols-1 gap-x-6 p-0 sm:grid-cols-2" data-market-today="top-codes">
        {body.topCodes.map((row) => {
          const change = row.previousCount == null ? null : row.count - row.previousCount
          return (
            <li key={row.code} className="flex items-center gap-2 border-b border-[var(--color-border-subtle)] py-1 text-[13px]">
              <StageCode stages={row.code} />
              <span className="ml-auto tabular-nums">{formatCount(row.count)}</span>
              {/* 並びの数の増減は赤青にしない（「4 が増える」が赤だと良いのか迷うため。オーナー 1/1 の 6 ステージの前週比と同じ） */}
              <span className="w-14 text-right text-[12px] tabular-nums text-[var(--color-text-secondary)]">
                {change == null ? '—' : change === 0 ? '±0' : `${change > 0 ? '+' : '−'}${formatCount(Math.abs(change))}`}
              </span>
            </li>
          )
        })}
      </ol>
      <span className={MUTED}>{body.stageChanges != null ? '右は前の日からの増減' : `右の増減は「—」：${body.previousDate ? `前の営業日（${formatTodayDate(body.previousDate)}）の 6 ステージの値が無い` : previousMissingText(body.missingPreviousDate)}`}</span>
    </div>
  )
}
