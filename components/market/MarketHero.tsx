// components/market/MarketHero.tsx
// マーケットの一番上「今日の市場」の箱（見本 05-market-v2、M3）。開いてすぐ、市場全体の向きが図で分かるようにする：
// 指数（終値・前日比・20 日の小さい線）→ 事実の数 4 つ → ① 値上がり・値下がりの帯 ③ 線より上の割合（左）と ② 6 ステージの内訳と 6 本の線（右）。
// 「強い・弱い」の言葉は出さない（売買のサインに見えないように。オーナー 1/1）。日本株・米国株で同じ部品を使う。サーバーで描く。
// 準備中の物は、画面の一番下の 1 行（MarketPendingLine）にまとめる。

import type { ReactNode } from 'react'
import { MarketStageBand } from '@/components/market/MarketStageAxes'
import { formatCount } from '@/components/today/today-format'
import { STAGE_LABELS } from '@/lib/hex-stage'
import { marketHeroAxisRows, sparklinePath, type MarketHeroMaShare, type MarketHeroStageAxis, type MarketIndexTile, type MarketPendingItem } from '@/lib/market-hero'
import { formatPoint, formatShare } from '@/lib/market-page'
import { changeToneClass, formatChangePct, formatPrice } from '@/lib/table-format'
import { formatTodayDate } from '@/lib/today-status'
import { cn } from '@/lib/util/cn'

const MUTED = 'text-[11px] text-[var(--color-text-tertiary)]'
const PANEL = 'flex min-w-0 flex-col gap-2 rounded-[var(--radius-card)] border border-[var(--color-border-subtle)] p-3'
const PANEL_TITLE = 'm-0 text-[13px] font-bold text-[var(--color-text-primary)]'

export type MarketHeroMaRow = MarketHeroMaShare

export type MarketHeroData = {
  /** 株の日 */
  date: string
  indices: MarketIndexTile[]
  breadth: { advances: number; declines: number; unchanged: number } | null
  highsLows: { newHighs: number; newLows: number } | null
  stageAxes: MarketHeroStageAxis[] | null
  weekDate: string | null
  aboveMa: MarketHeroMaRow[] | null
  baseDate: string | null
  /** 前の日と比べられないときの理由（「前の営業日（…）の値が無い」）。比べられるなら null */
  previousReason?: string | null
  /** 値上がり・値下がりを出せないときの理由（前の営業日の終値が無いときも） */
  breadthReason?: string | null
  /** 数えた銘柄と、その説明（「除いた 120：ETF・REIT など」） */
  universeNote: string
}

/** 増減の色：上がったら赤、下がったら青（値上がり・値下がり、割合の変わりだけに使う） */
function toneClass(value: number | null): string {
  if (value == null || formatPoint(value) === '0.0pt') return 'text-[var(--color-text-secondary)]'
  return value > 0 ? 'text-[var(--color-price-up)]' : 'text-[var(--color-price-down)]'
}

const diff = (now: number | null, before: number | null) => (now != null && before != null ? now - before : null)

function Sparkline({ tile }: { tile: MarketIndexTile }) {
  const path = sparklinePath(tile.series.map((point) => point.close), 96, 26)
  if (!path) return null
  return (
    <svg width="96" height="26" viewBox="-1 -1 98 28" role="img" aria-label={`${tile.label}の 20 日の動き`} className="shrink-0 text-[var(--color-text-secondary)]">
      <path d={path} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  )
}

function IndexTile({ tile, stockDate }: { tile: MarketIndexTile; stockDate: string }) {
  return (
    // 字は 4 つとも上ぞろえ（小さな線のある箱だけ字が下がらないように。④ 1/2）
    <div className="flex min-w-0 items-start gap-3 border-l-2 border-[var(--color-border-default)] pl-2.5" data-market-index={tile.code}>
      <div className="flex min-w-0 flex-col">
        <span className="text-[12px] text-[var(--color-text-secondary)]">{tile.label}</span>
        <span className="flex items-baseline gap-2 whitespace-nowrap">
          <b className="text-[17px] tabular-nums text-[var(--color-text-primary)]">{formatPrice(tile.last?.close)}</b>
          {tile.last && <span className={cn('text-[13px] tabular-nums', changeToneClass(tile.changePercent))}>{formatChangePct(tile.changePercent)}</span>}
        </span>
        {/* 値が無いときは「—」を 1 つだけにして、わけを 1 行（④ 1/2） */}
        {!tile.last && <span className={MUTED}>まだ値が無い</span>}
        {/* 指数の取り込みは毎日の更新の任意の段。株の日と違うときは指数の日を書く */}
        {tile.last && tile.last.date !== stockDate && <span className={MUTED}>{formatTodayDate(tile.last.date)} の値</span>}
        {tile.missingPreviousDate && <span className={MUTED}>前日比は「—」：前の営業日（{formatTodayDate(tile.missingPreviousDate)}）の値が無い</span>}
      </div>
      {tile.last && <span className="self-center"><Sparkline tile={tile} /></span>}
    </div>
  )
}

function Fact({ label, value, sub, name }: { label: string; value: ReactNode; sub?: ReactNode; name: string }) {
  return (
    <div className="flex min-w-0 flex-col" data-market-fact={name}>
      <span className="text-[12px] text-[var(--color-text-secondary)]">{label}</span>
      <b className="text-[18px] tabular-nums text-[var(--color-text-primary)]">{value}</b>
      {sub && <span className="text-[11.5px] tabular-nums text-[var(--color-text-secondary)]">{sub}</span>}
    </div>
  )
}

/** 値上がり・変わらず・値下がりの帯。狭い所は帯の中に書かず、下の行に数と割合を出す */
function BreadthBar({ breadth }: { breadth: NonNullable<MarketHeroData['breadth']> }) {
  const total = breadth.advances + breadth.unchanged + breadth.declines
  if (total <= 0) return <span className={MUTED}>— 比べられる銘柄が無い</span>
  const parts = [
    { key: 'up', label: '値上がり', count: breadth.advances, style: { background: 'var(--color-price-up)', color: '#fff' } },
    { key: 'flat', label: '変わらず', count: breadth.unchanged, style: { background: 'var(--color-stage-5-bg)', color: 'var(--color-stage-5-text)' } },
    { key: 'down', label: '値下がり', count: breadth.declines, style: { background: 'var(--color-price-down)', color: '#fff' } },
  ]
  return (
    <div className="flex flex-col gap-1" data-market-hero="breadth">
      <div className="flex h-[20px] w-full overflow-hidden rounded-[3px]" role="img" aria-label="値上がり・変わらず・値下がりの帯">
        {parts.map((part) => (
          <div key={part.key} className="flex items-center justify-center overflow-hidden text-[11px] tabular-nums" style={{ ...part.style, width: `${(part.count / total) * 100}%` }}>
            {part.count / total >= 0.15 ? formatShare(part.count / total) : ''}
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-x-3 text-[12px] tabular-nums text-[var(--color-text-secondary)]">
        {parts.map((part) => (
          <span key={part.key}>{part.label} {formatCount(part.count)}（{formatShare(part.count / total)}）</span>
        ))}
      </div>
    </div>
  )
}

/** 線より上の割合の横棒。細い縦の印は 21 営業日前の割合 */
function AboveMaBars({ rows, baseDate, previousReason }: { rows: MarketHeroMaRow[]; baseDate: string | null; previousReason: string | null }) {
  const anyMissing = rows.some((row) => row.today == null)
  const anyPreviousMissing = !previousReason && rows.some((row) => row.today != null && row.previousDay == null)
  return (
    // 1440 は ② と同じ高さの箱なので、5 本の行を箱いっぱいに均等に広げ、説明は一番下に置く（④ 1/2）。390 は詰めたまま
    <div className="flex flex-col gap-1.5 lg:flex-1" data-market-hero="above-ma">
      <div className="flex flex-col gap-1.5 lg:flex-1 lg:justify-evenly">
      {rows.map((row) => {
        const dayChange = diff(row.today, row.previousDay)
        return (
          <div key={row.label} className="grid grid-cols-[52px_minmax(0,1fr)_46px_58px] items-center gap-2 text-[12.5px]">
            <span className="whitespace-nowrap text-[var(--color-text-primary)]">{row.label}</span>
            <div className="relative h-[12px] rounded-[2px] bg-[var(--color-surface-subtle)] lg:h-[16px]">
              {row.today != null && <div className="h-full rounded-[2px] bg-[var(--color-stage-3-bg)]" style={{ width: `${row.today * 100}%` }} />}
              {row.base != null && (
                <div className="absolute -top-[3px] h-[18px] w-[2px] bg-[var(--color-text-primary)] lg:h-[22px]" style={{ left: `calc(${row.base * 100}% - 1px)` }} title={`21 営業日前 ${formatShare(row.base)}`} />
              )}
            </div>
            <span className="text-right tabular-nums">{formatShare(row.today)}</span>
            <span className={cn('text-right text-[11.5px] tabular-nums', toneClass(dayChange))}>{formatPoint(dayChange)}</span>
          </div>
        )
      })}
      </div>
      <span className={MUTED}>
        {/* 比べられない所は「—」と理由（オーナー 1/1） */}
        {previousReason ? `右の前の日からの差は「—」：${previousReason}` : '右は前の日から'}。
        {baseDate ? `縦の印は 21 営業日前（${formatTodayDate(baseDate)}）の割合` : '縦の印は無い：21 営業日前の値が無い'}
        {anyMissing && '。「—」の線は、その日の値が無い'}
        {anyPreviousMissing && '。右だけ「—」の線は、前の日のその線の値が無い'}
      </span>
    </div>
  )
}

/** 6 ステージの内訳（日足A）の表。前週からの増減は赤青にしない（「4 が減る」が青だと良いのか迷うため。オーナー 1/1） */
function StageTable({ axis }: { axis: MarketHeroStageAxis }) {
  const total = axis.today.reduce((sum, value) => sum + value, 0)
  const weekTotal = axis.week?.reduce((sum, value) => sum + value, 0) ?? 0
  return (
    <table className="w-full border-collapse text-[12.5px]" data-market-hero="stage-table">
      <thead>
        <tr className="border-b border-[var(--color-border-default)] text-[11.5px] text-[var(--color-text-secondary)]">
          <th scope="col" className="py-1 pr-1 text-left font-normal">ステージ</th>
          <th scope="col" className="px-1 py-1 text-right font-normal">銘柄</th>
          <th scope="col" className="px-1 py-1 text-right font-normal">割合</th>
          <th scope="col" className="py-1 pl-1 text-right font-normal leading-tight">前週から</th>
        </tr>
      </thead>
      <tbody>
        {axis.today.map((count, index) => {
          const stage = index + 1
          const share = total > 0 ? count / total : null
          const weekShare = axis.week && weekTotal > 0 ? axis.week[index] / weekTotal : null
          return (
            <tr key={stage} className="border-b border-[var(--color-border-subtle)]">
              <th scope="row" className="whitespace-nowrap py-1 pr-1 text-left font-normal">
                <span className="mr-1.5 inline-block w-[18px] rounded-[3px] text-center text-[11px]" style={{ background: `var(--color-stage-${stage}-bg)`, color: `var(--color-stage-${stage}-text)` }}>{stage}</span>
                {STAGE_LABELS[stage]}
              </th>
              <td className="px-1 py-1 text-right tabular-nums">{formatCount(count)}</td>
              <td className="px-1 py-1 text-right tabular-nums">{formatShare(share)}</td>
              <td className="py-1 pl-1 text-right tabular-nums text-[var(--color-text-secondary)]">{formatPoint(diff(share, weekShare))}</td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

/** 6 本の線の上昇（1）−下降（4）。0 から左右に伸ばす */
function AxisSpreadBars({ axes }: { axes: MarketHeroStageAxis[] }) {
  const rows = marketHeroAxisRows(axes)
  return (
    <div className="flex flex-col gap-1" data-market-hero="axis-spread">
      <span className="text-[12px] text-[var(--color-text-secondary)]">6 本の線の 上昇（1）−下降（4）</span>
      {rows.map((row) => (
        <div key={row.axis} className="grid grid-cols-[44px_minmax(0,1fr)_60px_58px] items-center gap-2 text-[12.5px]" data-market-axis={row.axis}>
          <span className="whitespace-nowrap">{row.label}</span>
          <div className="relative h-[10px]">
            <div className="absolute left-1/2 top-[-2px] h-[14px] w-px bg-[var(--color-border-strong)]" />
            {row.spread != null && (
              <div
                className="absolute top-0 h-full rounded-[2px]"
                style={{
                  background: row.spread >= 0 ? 'var(--color-price-up)' : 'var(--color-price-down)',
                  width: `${Math.min(Math.abs(row.spread), 1) * 50}%`,
                  left: row.spread >= 0 ? '50%' : `${50 - Math.min(Math.abs(row.spread), 1) * 50}%`,
                }}
              />
            )}
          </div>
          <span className="text-right tabular-nums">{formatPoint(row.spread)}</span>
          <span className="text-right text-[11.5px] tabular-nums text-[var(--color-text-secondary)]">{formatPoint(row.spreadWeekChange)}</span>
        </div>
      ))}
      <span className={MUTED}>右は前週から。割合の分母はステージが決まった銘柄</span>
    </div>
  )
}

export function MarketHero({ data }: { data: MarketHeroData }) {
  const daily = data.stageAxes?.find((row) => row.axis === 'DA') ?? null
  const dailyRow = data.stageAxes ? marketHeroAxisRows(data.stageAxes).find((row) => row.axis === 'DA') ?? null : null
  const decided = data.breadth ? data.breadth.advances + data.breadth.unchanged + data.breadth.declines : 0
  const ma25 = data.aboveMa?.find((row) => row.label.startsWith('25')) ?? null
  return (
    <section id="market-hero" aria-labelledby="market-hero-title" className="flex min-w-0 flex-col gap-3 border-t border-[var(--color-border-default)] pt-3">
      <h2 id="market-hero-title" className="m-0 flex flex-wrap items-baseline gap-x-2 text-[15px] font-bold text-[var(--color-text-primary)]">
        今日の市場
        <span className={`${MUTED} font-normal`}>{formatTodayDate(data.date)} の値。{data.universeNote}</span>
      </h2>
      {data.indices.length > 0 && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {data.indices.map((tile) => <IndexTile key={tile.code} tile={tile} stockDate={data.date} />)}
        </div>
      )}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Fact
          name="advances"
          label="値上がりの割合"
          value={data.breadth && decided > 0 ? formatShare(data.breadth.advances / decided) : '—'}
          sub={data.breadth ? `値上がり ${formatCount(data.breadth.advances)}・値下がり ${formatCount(data.breadth.declines)}` : (data.breadthReason ?? '前の日の値が無い')}
        />
        <Fact
          name="ma25"
          label="25 日線より上"
          value={formatShare(ma25?.today)}
          sub={ma25?.today == null ? 'その日の 25 日線の値が無い' : data.previousReason ? data.previousReason : ma25.previousDay == null ? '前の日の 25 日線の値が無い' : <span className={toneClass(diff(ma25?.today ?? null, ma25?.previousDay ?? null))}>前の日から {formatPoint(diff(ma25?.today ?? null, ma25?.previousDay ?? null))}</span>}
        />
        <Fact name="spread" label="上昇−下降（日足A）" value={formatPoint(dailyRow?.spread)} sub={data.weekDate ? `前週から ${formatPoint(dailyRow?.spreadWeekChange)}` : '前週の値は「—」：5 営業日前の値が無い'} />
        <Fact
          name="highs-lows"
          label="52 週の新高値・新安値"
          value={data.highsLows ? `${formatCount(data.highsLows.newHighs)} / ${formatCount(data.highsLows.newLows)}` : '—'}
          sub={data.highsLows ? undefined : '前の 52 週の取引が 200 日以上ある銘柄が無い'}
        />
      </div>
      {/* 1440：左に ①③、右に ② を並べて高さをそろえる（オーナー 1/1：①③ の下の大きな空きを無くす）。390 は縦に並べる */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-3">
          <div className={PANEL}>
            <h3 className={PANEL_TITLE}>① 値上がり・値下がり</h3>
            {data.breadth ? <BreadthBar breadth={data.breadth} /> : <span className={MUTED}>— {data.breadthReason ?? '前の日の値が無い'}</span>}
          </div>
          <div className={cn(PANEL, 'flex-1')}>
            <h3 className={PANEL_TITLE}>③ 終値が移動平均線より上の割合</h3>
            {data.aboveMa ? <AboveMaBars rows={data.aboveMa} baseDate={data.baseDate} previousReason={data.previousReason ?? null} /> : <span className={MUTED}>— 値が無い</span>}
          </div>
        </div>
        <div className={PANEL}>
          <h3 className={PANEL_TITLE}>② 6 ステージの内訳（日足A）</h3>
          {daily && daily.today.some((count) => count > 0) ? (
            <>
              <MarketStageBand stages={daily.today} label="日足A" legend={false} />
              <StageTable axis={daily} />
              {data.stageAxes && <AxisSpreadBars axes={data.stageAxes} />}
              <span className={MUTED}>{data.weekDate ? `前週は ${formatTodayDate(data.weekDate)}（5 営業日前）と比べる` : '前週の増減は「—」：5 営業日前の値が無い'}</span>
            </>
          ) : (
            <span className={MUTED}>— ステージが決まった銘柄が無い</span>
          )}
        </div>
      </div>
      {/* 指数と市場の中身の向きのずれも、観測として出すだけ（オーナー 1/1） */}
      <span className={MUTED}>値はその日の観測で、売買のサインではない。</span>
    </section>
  )
}

/** 準備中の物を 1 行にまとめる（オーナー 1/1：場所を取らない）。押すと理由が開く */
export function MarketPendingLine({ items }: { items: readonly MarketPendingItem[] }) {
  if (items.length === 0) return null
  return (
    <details className="border-t border-dashed border-[var(--color-border-default)] pt-2 text-[12.5px]" data-market-pending-line={items.length}>
      <summary className="cursor-pointer text-[var(--color-text-secondary)]">
        準備中 {items.length} 件：{items.map((item) => item.label).join('・')}
      </summary>
      <ul className="m-0 mt-1.5 flex list-none flex-col gap-1 p-0">
        {items.map((item) => (
          <li key={item.label} data-market-pending={item.label}>
            <span className="text-[var(--color-text-primary)]">{item.label}</span>
            <span className={cn(MUTED, 'ml-2')}>{item.reason}</span>
          </li>
        ))}
      </ul>
    </details>
  )
}
