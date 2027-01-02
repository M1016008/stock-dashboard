// components/today/TodayMlBox.tsx
// 「今日」③ ML の確率（オーナー 1/1 に案を OK）。日本株だけ。サーバーで描く。
// 「参考」を数より先に出す。上がる側｜下がる側を左右に 5 件ずつ（携帯は縦に 2 段）、列の見出しに何の確率か（届く幅・期間）。
// 両方の列に入った銘柄には「両方」の印（Classic は上がる・下がるを別々に当てるので、値動きの大きい銘柄は両方に入りうる）。

import Link from 'next/link'
import type { ReactNode } from 'react'
import { StageCode } from '@/components/ui/StageCode'
import { TodayBoxHead } from '@/components/today/TodayStageBox'
import { formatCount } from '@/components/today/today-format'
import {
  formatTodayMlProbability,
  TODAY_ML_HORIZONS,
  TODAY_ML_NONE_REASONS,
  todayMlBothTickers,
  todayMlScreenerHref,
  todayMlSideLabel,
  type TodayMl,
  type TodayMlHorizon,
  type TodayMlSide,
  type TodayMlStock,
} from '@/lib/today-ml'
import type { TodayStatusItem } from '@/lib/today-status'
import type { TurnoverFloor } from '@/lib/turnover-floor'
import { cn } from '@/lib/util/cn'

const MUTED = 'text-[11px] text-[var(--color-text-tertiary)]'
const BOTH_NOTE = '上がる側にも下がる側にも入っている（上がる・下がるは別々に当てるので、値動きの大きい銘柄は両方に入りうる）'

function Empty({ children }: { children: ReactNode }) {
  return <div className="rounded-[6px] border border-dashed border-[var(--color-border-default)] px-2.5 py-3 text-center text-[12.5px] text-[var(--color-text-secondary)]">{children}</div>
}

function StockRow({ stock, both }: { stock: TodayMlStock; both: boolean }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto_52px] items-center gap-2 border-b border-[var(--color-border-soft)] py-1 text-[12.5px] last:border-b-0 max-md:gap-1.5 max-md:text-xs" data-ml-both={both || undefined}>
      {/* 名前だけを切り、「両方」の印はスマホの幅でも切らない */}
      <span className="flex min-w-0 items-center">
        <span className="min-w-0 truncate">
          <span className="font-mono text-[11.5px] text-[var(--color-text-secondary)]">{stock.ticker}</span>{' '}
          <Link href={`/stock/${encodeURIComponent(stock.ticker)}`} prefetch={false}>{stock.name}</Link>
        </span>
        {both && <span className="ml-1 shrink-0 rounded border border-[var(--color-border-default)] px-1 text-[10px] text-[var(--color-text-secondary)]" title={BOTH_NOTE}>両方</span>}
      </span>
      <StageCode stages={stock.code} />
      <span className="text-right font-semibold tabular-nums">{formatTodayMlProbability(stock.probability)}</span>
    </div>
  )
}

function Side({ side, data, both }: { side: TodayMlSide; data: TodayMl; both: Set<string> }) {
  const stocks = side === 'up' ? data.up : data.down
  const excluded = data.excluded[side]
  return (
    <div className="min-w-0" data-ml-side={side}>
      <h3 className="m-0 flex flex-wrap items-baseline gap-x-1.5 border-b border-[var(--color-border-soft)] pb-0.5 text-[12.5px] font-bold">
        <span className={side === 'up' ? 'price-up' : 'price-down'}>{side === 'up' ? '上がる側' : '下がる側'}</span>
        <span className="font-normal text-[var(--color-text-secondary)]">{todayMlSideLabel(side, data.horizon)}</span>
      </h3>
      {stocks.length > 0
        ? stocks.map((stock) => <StockRow key={stock.ticker} stock={stock} both={both.has(stock.ticker)} />)
        : <div className={cn(MUTED, 'py-2')}>売買代金の下限を満たす銘柄が無い</div>}
      <div className="flex flex-wrap items-baseline justify-end gap-x-2 text-xs">
        {excluded > 0 && <span className={MUTED}>下限で上位から <span className="tabular-nums">{formatCount(excluded)}</span> 銘柄を除いた</span>}
        <Link href={todayMlScreenerHref(side, data.horizon)} prefetch={false}>統合スクリーナーで並べる →</Link>
      </div>
    </div>
  )
}

/** 20 日｜10 日の切り替え（初めは 20 日） */
function HorizonSwitch({ horizon, hrefs }: { horizon: TodayMlHorizon; hrefs: Record<TodayMlHorizon, string> }) {
  return (
    <span className="inline-flex overflow-hidden rounded-[3px] border border-[var(--color-border-default)] text-[11px]" aria-label="期間">
      {TODAY_ML_HORIZONS.map((value) => (
        <Link
          key={value}
          href={hrefs[value]}
          prefetch={false}
          aria-current={value === horizon ? 'true' : undefined}
          className={cn('px-1.5 py-px no-underline', value === horizon ? 'bg-[var(--color-brand-900)] font-bold text-white' : 'text-[var(--color-text-secondary)]')}
        >
          {value} 日
        </Link>
      ))}
    </span>
  )
}

export function TodayMlBox({ data, item, floor, hrefs }: { data: TodayMl | null; item: TodayStatusItem; floor: TurnoverFloor; hrefs: Record<TodayMlHorizon, string> }) {
  const shown = data && (data.status === 'complete' || data.status === 'partial')
  const both = shown ? todayMlBothTickers(data) : new Set<string>()
  return (
    <section id="today-ml" aria-label="ML の確率" className="card flex min-w-0 flex-col gap-1.5 px-3.5 py-2.5" data-ml-status={data?.status ?? 'error'}>
      <TodayBoxHead n={3} title="ML の確率" note="参考・精度検証中" item={item} />
      {/* 「参考」を数より先に（オーナー 1/1）。当たりを測った数は出さない（オーナー 12/30） */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px]" data-ml-reference>
        <span className="rounded bg-amber-100 px-1.5 font-bold text-amber-800">参考</span>
        <span className="text-[var(--color-text-secondary)]">
          精度は検証中{data?.resolvedDays != null && <>（結果が出た日 <span className="tabular-nums">{formatCount(data.resolvedDays)}</span> 日）</>}
        </span>
        {data && <span className="ml-auto"><HorizonSwitch horizon={data.horizon} hrefs={hrefs} /></span>}
      </div>
      {data?.status === 'partial' && <span className="self-start rounded bg-amber-100 px-1.5 text-[11px] text-amber-800">一部の銘柄だけで計算した日</span>}
      {!shown ? (
        <Empty>— {TODAY_ML_NONE_REASONS[data && !shown ? (data.status as keyof typeof TODAY_ML_NONE_REASONS) : 'error']}</Empty>
      ) : (
        <div className="grid grid-cols-1 gap-x-4 gap-y-2 md:grid-cols-2">
          <Side side="up" data={data} both={both} />
          <Side side="down" data={data} both={both} />
        </div>
      )}
      <span className={cn(MUTED, 'mt-auto')}>
        Classic モデルが毎日の更新で全銘柄に付けた確率（その日の最初の記録）。上がる・下がるは別々に当てるので、両方の列に入る銘柄もある（「両方」の印）。
        売買代金の下限（{floor.label}・20 日平均）を使う。10 日は切り替えで見られる。
      </span>
    </section>
  )
}
