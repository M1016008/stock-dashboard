// components/today/TodayConditionsBox.tsx
// 「今日」② 条件に当てはまった銘柄（見本 01-today.html の condBody・condFoot）。日本株だけ。サーバーで描く。
// 条件ごとに、新しく当てはまった銘柄を先に（6 ステージと前日比）、続けて当てはまっている銘柄は数だけ。

import Link from 'next/link'
import type { ReactNode } from 'react'
import { StageCode } from '@/components/ui/StageCode'
import { TodayBoxHead } from '@/components/today/TodayStageBox'
import { changeRateClass, formatChangeRate, formatCount } from '@/components/today/today-format'
import {
  TODAY_CONDITION_HREFS,
  TODAY_CONDITION_KIND_LABELS,
  type TodayCondition,
  type TodayConditions,
  type TodayConditionStock,
} from '@/lib/today-conditions'
import { shortDate, type TodayStatusItem } from '@/lib/today-status'
import { cn } from '@/lib/util/cn'

const MUTED = 'text-[11px] text-[var(--color-text-tertiary)]'

function Empty({ children }: { children: ReactNode }) {
  return <div className="rounded-[6px] border border-dashed border-[var(--color-border-default)] px-2.5 py-3 text-center text-[12.5px] text-[var(--color-text-secondary)]">{children}</div>
}

/** 条件を作る・直す画面への入口（保存した条件と条件トリガー） */
function MakeLinks({ verb }: { verb: string }) {
  return (
    <span className="mt-1 flex flex-wrap justify-center gap-x-3 gap-y-0.5 text-xs">
      <Link href={TODAY_CONDITION_HREFS.saved} prefetch={false}>保存した条件を{verb} →</Link>
      <Link href={TODAY_CONDITION_HREFS.trigger} prefetch={false}>条件トリガーを{verb} →</Link>
    </span>
  )
}

function StockRow({ stock }: { stock: TodayConditionStock }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto_62px] items-center gap-2 border-b border-[var(--color-border-soft)] py-1 text-[12.5px] last:border-b-0 max-md:gap-1.5 max-md:text-xs">
      <span className="min-w-0 truncate">
        <span className="font-mono text-[11.5px] text-[var(--color-text-secondary)]">{stock.ticker}</span>{' '}
        <Link href={`/stock/${encodeURIComponent(stock.ticker)}`} prefetch={false}>{stock.name}</Link>
      </span>
      <StageCode stages={stock.code} />
      <span className={cn('text-right tabular-nums', changeRateClass(stock.changeRate))} title={stock.changeRate == null ? '前の営業日の終値が無い' : undefined}>
        {formatChangeRate(stock.changeRate)}
      </span>
    </div>
  )
}

function ConditionRow({ condition, latest }: { condition: TodayCondition; latest: string | null }) {
  const href = TODAY_CONDITION_HREFS[condition.kind]
  const rest = (condition.newCount ?? 0) - condition.newStocks.length
  const counted = condition.state === 'matched' || condition.state === 'zero'
  return (
    <div className="border-b border-[var(--color-border-soft)] py-1.5 last:border-b-0" data-condition-state={condition.state}>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[12.5px]">
        <span className="min-w-0 font-semibold text-[var(--color-text-primary)]">{condition.name}</span>
        <span className={MUTED}>{TODAY_CONDITION_KIND_LABELS[condition.kind]}</span>
        {counted && condition.asOf && condition.asOf !== latest && <span className={MUTED}>{shortDate(condition.asOf)} の値</span>}
        <span className="ml-auto text-xs tabular-nums">
          {condition.state === 'matched' ? (
            <>
              当てはまった <b>{formatCount(condition.matched!)}</b>
              <span className={MUTED}>（新しく {formatCount(condition.newCount!)}・続けて {formatCount(condition.stayCount!)}）</span>
            </>
          ) : condition.state === 'zero' ? (
            <span className="text-[var(--color-text-secondary)]">無し（0 件）</span>
          ) : (
            <span className={condition.state === 'failed' ? 'rounded bg-amber-100 px-1.5 text-amber-800' : MUTED}>— {condition.reason}</span>
          )}
        </span>
      </div>
      {condition.newStocks.length > 0 && <div className="mt-0.5">{condition.newStocks.map((stock) => <StockRow key={stock.ticker} stock={stock} />)}</div>}
      {condition.state === 'matched' && (rest > 0 || condition.newCount === 0) && (
        <div className="text-right text-xs">
          {condition.newCount === 0 && <span className={cn(MUTED, 'mr-2')}>新しく当てはまった銘柄は無い</span>}
          <Link href={href} prefetch={false}>{rest > 0 ? <>ほか <span className="tabular-nums">{formatCount(rest)}</span> 銘柄 →</> : '条件の画面で見る →'}</Link>
        </div>
      )}
    </div>
  )
}

export function TodayConditionsBox({ data, item }: { data: TodayConditions | null; item: TodayStatusItem }) {
  const conditions = data?.conditions ?? []
  const counted = conditions.filter((condition) => condition.state === 'matched' || condition.state === 'zero')
  const hit = counted.filter((condition) => condition.state === 'matched')
  const pending = conditions.length - counted.length
  let top: ReactNode
  if (!data || data.failed) top = <Empty>— 読めなかった</Empty>
  else if (conditions.length === 0) top = <Empty>— 保存した条件も条件トリガーもまだ無い<MakeLinks verb="作る" /></Empty>
  else if (counted.length === 0) top = <Empty>— まだ当てはめていない（毎日の夜の更新で当てはめる）<MakeLinks verb="見る" /></Empty>
  else if (hit.length === 0) {
    top = (
      <Empty>
        当てはめた {formatCount(counted.length)} 個の条件の、どれにも当てはまった銘柄は無い
        {pending > 0 && <span className={cn(MUTED, 'block')}>まだ当てはめていない・失敗した条件が {formatCount(pending)} 個</span>}
      </Empty>
    )
  } else {
    const total = hit.reduce((sum, condition) => sum + condition.matched!, 0)
    const fresh = hit.reduce((sum, condition) => sum + condition.newCount!, 0)
    top = (
      <div className="text-[12.5px]">
        <span className="tabular-nums">{formatCount(conditions.length)}</span> 個の条件のうち <b className="tabular-nums">{formatCount(hit.length)}</b> 個に当てはまった
        <span className={MUTED}>（のべ {formatCount(total)} 銘柄・うち新しく {formatCount(fresh)}）</span>
      </div>
    )
  }
  return (
    <section id="today-conditions" aria-label="条件に当てはまった銘柄" className="card flex min-w-0 flex-col gap-1.5 px-3.5 py-2.5">
      <TodayBoxHead n={2} title="条件に当てはまった銘柄" item={item} />
      {top}
      {data && !data.failed && conditions.length > 0 && (counted.length > 0 || pending > 0) && (
        <div className="md:grid md:grid-cols-2 md:items-start md:gap-x-4" data-conditions-grid>{conditions.map((condition) => <ConditionRow key={`${condition.kind}:${condition.id}`} condition={condition} latest={item.asOf} />)}</div>
      )}
      <span className={cn(MUTED, 'mt-auto')}>
        日本株の「保存した条件」（統合スクリーナー）と「条件トリガー」のうち、毎日当てはめているもの全部。新しく当てはまった銘柄は条件ごとに 5 件まで（コードの順）、6 ステージと前日比はその当てはめの日の値。売買代金の下限は使わない（条件が自分の絞りを持つ）。
        {conditions.length > 0 && <> <Link href={TODAY_CONDITION_HREFS.saved} prefetch={false}>条件を直す →</Link></>}
      </span>
    </section>
  )
}
