// components/market/MarketMovers.tsx
// 値上がり率・値下がり率の上位 5（見本 05-market-v2 の 2 章、M5）。日本株・米国株で同じ部品。サーバーで描く。
// 行は 6 ステージ・当日の売買代金・20 日平均比を付ける。下限は 20 営業日の平均の売買代金で絞り（?floor=、保存しない）、
// 「下限を満たす ○ 銘柄から」と数を出す。値は今日の数と同じ読み出し（スクリーナーは呼ばない。オーナー 1/1）。

import Link from 'next/link'
import { MarketPending } from '@/components/market/MarketSection'
import { formatCount } from '@/components/today/today-format'
import { StageCode } from '@/components/ui/StageCode'
import { marketHref, type MarketArea } from '@/lib/market-page'
import { marketCompareReasons, marketMovers, turnoverRatio, type MarketTodayBody, type MarketTodayMover } from '@/lib/market-today'
import { changeToneClass, formatChangePct, NO_VALUE } from '@/lib/table-format'
import { formatTodayDate } from '@/lib/today-status'
import { formatTurnover } from '@/lib/turnover-bands'
import { TURNOVER_FLOOR_STEPS, turnoverFloorStepText, type TurnoverFloor } from '@/lib/turnover-floor'
import { cn } from '@/lib/util/cn'

const MUTED = 'text-[11px] text-[var(--color-text-tertiary)]'

/** 20 日平均比：1.8 倍（小数 1 桁）。無ければ「—」 */
export function formatTurnoverRatio(value: number | null): string {
  return value == null || !Number.isFinite(value) ? NO_VALUE : `${value.toFixed(1)} 倍`
}

function MoverRow({ row, area }: { row: MarketTodayMover; area: MarketArea }) {
  const href = area === 'US' ? `/us/stock/${encodeURIComponent(row.ticker)}` : `/stock/${encodeURIComponent(row.ticker)}`
  return (
    <li className="flex min-w-0 flex-col gap-0.5 border-b border-[var(--color-border-subtle)] py-1.5 text-[13px]" data-market-mover={row.ticker}>
      <div className="flex min-w-0 items-baseline gap-2">
        <Link href={href} prefetch={false} className="shrink-0 font-mono text-[12.5px] text-[var(--color-brand-700)] hover:underline">{row.ticker}</Link>
        {/* 長い名前は 1 行に収める（オーナー 1/1） */}
        <span className="min-w-0 flex-1 truncate whitespace-nowrap text-[var(--color-text-primary)]">{row.name ?? NO_VALUE}</span>
        <span className={cn('shrink-0 tabular-nums font-bold', changeToneClass(row.changePercent))}>{formatChangePct(row.changePercent)}</span>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-[11.5px] text-[var(--color-text-secondary)]">
        {row.code ? <StageCode stages={row.code} /> : <span className={MUTED}>6 ステージ {NO_VALUE}</span>}
        <span className="tabular-nums">売買代金 {row.turnover == null ? NO_VALUE : formatTurnover(area, row.turnover)}</span>
        <span className="tabular-nums">20 日平均比 {formatTurnoverRatio(turnoverRatio(row))}</span>
      </div>
    </li>
  )
}

function MoverList({ title, rows, empty, area }: { title: string; rows: readonly MarketTodayMover[]; empty: string; area: MarketArea }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <h3 className="m-0 text-[13px] font-normal text-[var(--color-text-secondary)]">{title}</h3>
      {rows.length === 0 ? (
        <span className={MUTED}>{NO_VALUE} {empty}</span>
      ) : (
        <ol className="m-0 flex list-none flex-col p-0">
          {rows.map((row) => <MoverRow key={row.ticker} row={row} area={area} />)}
        </ol>
      )}
    </div>
  )
}

/** 下限の段（「今日」と同じ段）。今の段は太字で、押せない */
function FloorSteps({ area, floor }: { area: MarketArea; floor: TurnoverFloor }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[12px]" data-market-floor={floor.min}>
      <span className="text-[var(--color-text-secondary)]">20 日平均の売買代金</span>
      {TURNOVER_FLOOR_STEPS[area].map((min) => {
        const text = `${turnoverFloorStepText(area, min)}${area === 'US' ? '' : '円'}〜`
        return min === floor.min ? (
          <span key={min} aria-current="true" className="rounded-[3px] border border-[var(--color-brand-700)] px-1.5 py-0.5 font-bold text-[var(--color-brand-700)]">{text}</span>
        ) : (
          <Link key={min} href={`${marketHref(area, min)}#market-movers`} prefetch={false} className="rounded-[3px] border border-[var(--color-border-default)] px-1.5 py-0.5 text-[var(--color-text-secondary)] hover:border-[var(--color-brand-700)]">
            {text}
          </Link>
        )
      })}
      {floor.custom && <span className="font-bold text-[var(--color-brand-700)]">{floor.label}</span>}
    </div>
  )
}

export function MarketMovers({ body, area, floor }: { body: MarketTodayBody; area: MarketArea; floor: TurnoverFloor }) {
  // 前の営業日が無い・前の営業日の終値が 1 つも比べられない日は、0 件でなく理由を出す（Codex 前の営業日の直しの確かめ）
  const { breadthReason } = marketCompareReasons(body)
  if (body.previousDate == null || breadthReason) return <MarketPending label="値上がり率・値下がり率の上位" reason={breadthReason ?? '前の日の値が無い'} />
  const movers = marketMovers(body.moverPool, floor.min)
  return (
    <div className="flex flex-col gap-2" data-market-today="movers">
      <FloorSteps area={area} floor={floor} />
      <span className={MUTED}>下限を満たす {formatCount(movers.eligible)} 銘柄から（前の日と比べられる {formatCount(body.moverPool.length)} 銘柄のうち）</span>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <MoverList title="値上がり率の上位" rows={movers.up} empty="下限を満たして値上がりした銘柄が無い" area={area} />
        <MoverList title="値下がり率の上位" rows={movers.down} empty="下限を満たして値下がりした銘柄が無い" area={area} />
      </div>
      <span className={MUTED}>
        {formatTodayDate(body.date)} の終値を前の日（{formatTodayDate(body.previousDate)}）と比べた。20 日平均比は、その日の売買代金 ÷ その日を入れた 20 営業日の平均
      </span>
    </div>
  )
}
