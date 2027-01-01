// components/market/MarketJpToday.tsx
// 日本株の今日の数（計画 05 の M2）のうち、「今日の市場」の箱（MarketHero）の外に出す物：6 桁の改善・悪化・混在、
// 6 桁の並びの上位 14、値上がり率・値下がり率の上位。値は getMarketToday。サーバーで描く。
// どれもその日の観測で、売買のサインとしては書かない（オーナー 1/1）。

import { MarketPending } from '@/components/market/MarketSection'
import Link from 'next/link'
import { StageCode } from '@/components/ui/StageCode'
import { formatCount } from '@/components/today/today-format'
import { previousMissingText, type MarketTodayBody, type MarketTodayMover } from '@/lib/market-today'
import { changeToneClass, formatChangePct } from '@/lib/table-format'
import { formatTodayDate } from '@/lib/today-status'
import { cn } from '@/lib/util/cn'

const MUTED = 'text-[11px] text-[var(--color-text-tertiary)]'

/** 6 桁の改善・悪化・混在（前の日と比べる。「今日」① と同じ決め方） */
export function MarketJpStageChanges({ body }: { body: MarketTodayBody }) {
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

export function MarketJpTopCodes({ body }: { body: MarketTodayBody }) {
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
      <span className={MUTED}>{body.previousSnapshotDate ? '右は前の日からの増減' : `右の増減は「—」：${body.previousDate ? `前の営業日（${formatTodayDate(body.previousDate)}）の 6 ステージの値が無い` : previousMissingText(body.missingPreviousDate)}`}</span>
    </div>
  )
}

function MoverList({ title, rows, empty }: { title: string; rows: readonly MarketTodayMover[]; empty: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <h3 className="m-0 text-[13px] font-normal text-[var(--color-text-secondary)]">{title}</h3>
      {rows.length === 0 ? (
        <span className={MUTED}>— {empty}</span>
      ) : (
        <ol className="m-0 flex list-none flex-col p-0">
          {rows.map((row) => (
            <li key={row.ticker} className="flex min-w-0 items-baseline gap-2 border-b border-[var(--color-border-subtle)] py-1 text-[13px]">
              <Link href={`/stock/${encodeURIComponent(row.ticker)}`} prefetch={false} className="font-mono text-[12.5px] text-[var(--color-brand-700)] hover:underline">
                {row.ticker}
              </Link>
              <span className="min-w-0 flex-1 truncate text-[var(--color-text-primary)]">{row.name ?? '—'}</span>
              <span className={cn('tabular-nums', changeToneClass(row.changePercent))}>{formatChangePct(row.changePercent)}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

/** 値上がり率・値下がり率の上位 5（今日の数と同じ読み出し。スクリーナーは呼ばない。オーナー 1/1） */
export function MarketJpMovers({ body }: { body: MarketTodayBody }) {
  if (body.previousDate == null) return <MarketPending label="値上がり率・値下がり率の上位" reason={previousMissingText(body.missingPreviousDate)} />
  return (
    <div className="flex flex-col gap-1" data-market-today="movers">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <MoverList title="値上がり率の上位" rows={body.movers.up} empty="値上がりした銘柄が無い" />
        <MoverList title="値下がり率の上位" rows={body.movers.down} empty="値下がりした銘柄が無い" />
      </div>
      <span className={MUTED}>{formatTodayDate(body.date)} の終値を前の日（{formatTodayDate(body.previousDate)}）と比べた。数えた銘柄から（売買代金の下限なし）</span>
    </div>
  )
}
