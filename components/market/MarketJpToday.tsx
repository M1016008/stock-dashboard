// components/market/MarketJpToday.tsx
// 日本株の今日の数（計画 05 の M2）：値上がり・値下がり、52 週の新高値・新安値、6 桁の改善・悪化・混在（概況）、
// 移動平均線より上の割合（ブレッドス）、6 桁の並びの上位 14（市場の6ステージ）。値は getMarketToday。サーバーで描く。
// どれもその日の観測で、売買のサインとしては書かない（オーナー 1/1）。

import { MarketPending } from '@/components/market/MarketSection'
import Link from 'next/link'
import { StageCode } from '@/components/ui/StageCode'
import { formatCount } from '@/components/today/today-format'
import { formatPoint, formatShare } from '@/lib/market-page'
import { MARKET_TODAY_MA_KEYS, type MarketTodayBody, type MarketTodayMaKey, type MarketTodayMover } from '@/lib/market-today'
import { changeToneClass, formatChangePct } from '@/lib/table-format'
import { formatTodayDate } from '@/lib/today-status'
import { cn } from '@/lib/util/cn'

const MUTED = 'text-[11px] text-[var(--color-text-tertiary)]'
const CELL = 'px-1.5 py-1 text-right tabular-nums whitespace-nowrap sm:px-2'
const HEAD = 'px-1.5 py-1 font-normal leading-tight sm:px-2'
const MA_LABELS: Record<MarketTodayMaKey, string> = { ma_5: '5 日線', ma_25: '25 日線', ma_75: '75 日線', ma_150: '150 日線', ma_300: '300 日線' }

function pointClass(value: number | null): string {
  if (value == null || formatPoint(value) === '0.0pt') return 'text-[var(--color-text-secondary)]'
  return value > 0 ? 'text-[var(--color-price-up)]' : 'text-[var(--color-price-down)]'
}

const diff = (now: number | null, before: number | null | undefined) => (now != null && before != null ? now - before : null)

export function MarketJpTodayCounts({ body }: { body: MarketTodayBody }) {
  const { breadth, highsLows, stageChanges } = body
  // 比べる値が無い時は 0 と書かず「—」と理由（Codex M2 1 周目）
  const noPrevious = body.previousDate == null
  return (
    <div className="flex flex-col gap-1.5 text-[13px]" data-market-today="counts">
      {noPrevious ? (
        <MarketPending label="値上がり・値下がり" reason="前の日の値が無い" />
      ) : (
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <span>値上がり <b className="tabular-nums text-[var(--color-price-up)]">{formatCount(breadth.advances)}</b></span>
          <span>値下がり <b className="tabular-nums text-[var(--color-price-down)]">{formatCount(breadth.declines)}</b></span>
          <span>変わらず <b className="tabular-nums">{formatCount(breadth.unchanged)}</b></span>
          {breadth.unobserved > 0 && <span className={MUTED}>前の日と比べられない {formatCount(breadth.unobserved)}</span>}
        </div>
      )}
      {highsLows.counted === 0 ? (
        <MarketPending label="52週 新高値・新安値" reason="前の 52 週の取引が 200 日以上ある銘柄が無い" />
      ) : (
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <span>52週 新高値 <b className="tabular-nums">{formatCount(highsLows.newHighs)}</b></span>
          <span>新安値 <b className="tabular-nums">{formatCount(highsLows.newLows)}</b></span>
          <span className={MUTED}>前の 52 週の取引が 200 日以上ある {formatCount(highsLows.counted)} 銘柄から</span>
        </div>
      )}
      {noPrevious ? (
        <MarketPending label="ステージの改善・悪化" reason="前の日の値が無い" />
      ) : (
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <span>ステージの改善 <b className="tabular-nums text-[var(--color-price-up)]">{formatCount(stageChanges.improved)}</b></span>
          <span>悪化 <b className="tabular-nums text-[var(--color-price-down)]">{formatCount(stageChanges.worsened)}</b></span>
          <span>混在 <b className="tabular-nums">{formatCount(stageChanges.mixed)}</b></span>
          <span className={MUTED}>前の日（{formatTodayDate(body.previousDate!)}）と比べた 6 桁。売買代金の下限なし</span>
        </div>
      )}
      <span className={MUTED}>
        {formatTodayDate(body.date)} の値。数えた {formatCount(body.universe)} 銘柄（除いた {formatCount(body.excluded)}：ETF・REIT など、6 ステージの分布と同じ）
      </span>
    </div>
  )
}

export function MarketJpAboveMa({ body }: { body: MarketTodayBody }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-[12.5px] sm:text-[13px]" data-market-today="above-ma">
          <thead>
            <tr className="border-b border-[var(--color-border-default)] text-[11.5px] text-[var(--color-text-secondary)]">
              <th scope="col" className={cn(HEAD, 'text-left')}>終値が線より上</th>
              <th scope="col" className={cn(HEAD, 'text-right')}>今日</th>
              <th scope="col" className={cn(HEAD, 'text-right')}>前の日から</th>
              <th scope="col" className={cn(HEAD, 'text-right')}>21 営業日前から</th>
            </tr>
          </thead>
          <tbody>
            {MARKET_TODAY_MA_KEYS.map((key) => {
              const row = body.aboveMa[key]
              const dayChange = diff(row.today.share, row.previousDay?.share)
              const baseChange = diff(row.today.share, row.base?.share)
              return (
                <tr key={key} className="border-b border-[var(--color-border-subtle)]">
                  <th scope="row" className="whitespace-nowrap px-1.5 py-1 text-left font-normal text-[var(--color-text-primary)] sm:px-2">{MA_LABELS[key]}</th>
                  <td className={CELL}>{formatShare(row.today.share)}</td>
                  <td className={cn(CELL, pointClass(dayChange))}>{formatPoint(dayChange)}</td>
                  <td className={cn(CELL, pointClass(baseChange))}>{formatPoint(baseChange)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <span className={MUTED}>21 営業日前は {body.baseDate ? formatTodayDate(body.baseDate) : '—'}。分母は終値と線の両方がある銘柄</span>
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
              <span className={cn('w-14 text-right text-[12px] tabular-nums', change == null || change === 0 ? 'text-[var(--color-text-tertiary)]' : change > 0 ? 'text-[var(--color-price-up)]' : 'text-[var(--color-price-down)]')}>
                {change == null ? '—' : change === 0 ? '±0' : `${change > 0 ? '+' : '−'}${formatCount(Math.abs(change))}`}
              </span>
            </li>
          )
        })}
      </ol>
      <span className={MUTED}>右は前の日からの増減</span>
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
  if (body.previousDate == null) return <MarketPending label="値上がり率・値下がり率の上位" reason="前の日の値が無い" />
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
