// components/today/TodayStageBox.tsx
// 「今日」① ステージが変わった銘柄（見本 01-today.html の stageSide・stageFoot）。サーバーで描く。
// 改善・悪化それぞれ件数と 5 件（1・4 に入った銘柄が先、足りない分は細い見出しの下）。黒い枠＝変わった桁。
// wide は米国株の案 B（⑤ U-T1、us-01-today.html の planB）：行に「日A 2→1」の文を足す（768px 未満は文なし）。全幅で改善｜悪化を左右に並べるのは P4 で日本株も同じになった。

import { CircleHelp } from 'lucide-react'
import Link from 'next/link'
import type { ReactNode } from 'react'
import { DataPopover } from '@/components/shared/DataPopover'
import { StageCode } from '@/components/ui/StageCode'
import { boxStatusText, changeRateClass, formatChangeRate, formatCount, type TodayLoad } from '@/components/today/today-format'
import type { TodayStageChangeItem, TodayStageChangePick, TodayStageChanges } from '@/lib/today-stage-changes'
import { stageMoveText } from '@/lib/today-us-fold'
import type { TodayStatusItem, TodayStatusMarket } from '@/lib/today-status'
import type { TurnoverFloor } from '@/lib/turnover-floor'
import { cn } from '@/lib/util/cn'

const MUTED = 'text-[11px] text-[var(--color-text-tertiary)]'

export function TodayNo({ n, small = false }: { n: number; small?: boolean }) {
  return (
    <span className={cn('inline-flex shrink-0 items-center justify-center self-center rounded-full bg-[var(--color-brand-900)] font-bold text-white', small ? 'size-[15px] text-[10px]' : 'size-[18px] text-[11px]')}>
      {n}
    </span>
  )
}

/** 箱の見出し: 番号・題・右に「いつの値・済み」（遅れだけ黄の印、帯と同じ）。help は題の横の「？」（押すと出る。乗せて開く形は
 *  焦点が戻った時に開き直してキーボードで抜けられなくなるおそれがあるので使わない。別の agent の見直し 12/30）。
 *  compact は中身がまだ無い箱の 1 行（下の線なし、オーナー 12/30「準備中の箱は小さく 1 行」） */
export function TodayBoxHead({ n, title, note, item, help, compact = false }: { n: number; title: string; note?: string; item: TodayStatusItem; help?: ReactNode; compact?: boolean }) {
  return (
    <div className={cn('flex flex-wrap items-baseline gap-x-2 gap-y-0.5', compact ? 'min-w-0 flex-1' : 'border-b border-[var(--color-border-default)] pb-1.5')}>
      <TodayNo n={n} />
      <h2 className="m-0 text-sm font-bold text-[var(--color-text-primary)]">
        {title}
        {note && <span className={cn(MUTED, 'ml-1.5 font-normal')}>{note}</span>}
      </h2>
      {help && (
        <DataPopover
          trigger={<CircleHelp size={13} aria-hidden />}
          title={`${title}の見方`}
          align="start"
          triggerAriaLabel={`${title}の見方`}
          triggerTitle={`${title}の見方`}
          triggerClassName="h-5 w-5 shrink-0 self-center justify-center rounded-full text-[var(--color-text-tertiary)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-200)]"
          showPatternBadge={false}
          className="max-w-[calc(100vw-24px)] text-[11px] leading-5"
        >
          <div className="space-y-1.5 text-[11px] leading-5 text-[var(--color-text-secondary)]">{help}</div>
        </DataPopover>
      )}
      <span data-status-kind={item.kind} className={cn('ml-auto text-[11px] tabular-nums', item.kind === 'late' ? 'rounded bg-amber-100 px-1.5 text-amber-800' : 'text-[var(--color-text-tertiary)]')}>
        {boxStatusText(item)}
      </span>
    </div>
  )
}

/** 「すべて →」の先: 遷移の画面のその日の変化すべて（改善・悪化を分けない、O3）。下限はそのまま渡す */
export function todayTransitionsHref(market: TodayStatusMarket, minTurnover: number): string {
  const path = market === 'US' ? '/us/analysis/transitions' : '/hex-stage'
  return `${path}?view=scanner&from=any&to=any&period=today&minAvgTurnover=${minTurnover}`
}

function StageRow({ item, market, wide = false }: { item: TodayStageChangeItem; market: TodayStatusMarket; wide?: boolean }) {
  return (
    <div className={cn('grid items-center gap-2 border-b border-[var(--color-border-soft)] py-1 text-[12.5px] last:border-b-0 max-md:gap-1.5 max-md:text-xs', wide ? 'grid-cols-[minmax(0,1fr)_auto_58px] md:grid-cols-[minmax(0,1fr)_auto_104px_62px]' : 'grid-cols-[minmax(0,1fr)_auto_62px]')}>
      <span className="min-w-0 truncate">
        <span className="font-mono text-[11.5px] text-[var(--color-text-secondary)]">{item.ticker}</span>{' '}
        <Link href={`${market === 'US' ? '/us/stock' : '/stock'}/${encodeURIComponent(item.ticker)}`} prefetch={false}>{item.name}</Link>
      </span>
      <StageCode stages={item.toCode} changed={item.changed} />
      {wide && <span className="hidden min-w-0 truncate text-[11.5px] text-[var(--color-text-secondary)] md:block">{stageMoveText(item.fromCode, item.toCode)}</span>}
      <span className={cn('text-right tabular-nums', changeRateClass(item.changeRate))} title={item.changeRate == null ? '前の営業日の終値が無い' : undefined}>
        {formatChangeRate(item.changeRate)}
      </span>
    </div>
  )
}

function StageSide({ up, count, entered, pick, href, market, wide = false }: { up: boolean; count: number; entered: number; pick: TodayStageChangePick; href: string; market: TodayStatusMarket; wide?: boolean }) {
  return (
    <div>
      <div className={cn('flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 pt-1 text-xs font-bold', up ? 'text-[var(--color-price-up-mid)]' : 'text-[var(--color-price-down-mid)]')}>
        {up ? '良くなった（改善）' : '悪くなった（悪化）'}
        <span className="text-[15px] tabular-nums">{formatCount(count)}</span>
        <span className={cn(MUTED, 'font-normal')}>銘柄・うち {up ? 1 : 4} に入った <span className="tabular-nums">{formatCount(entered)}</span></span>
        <Link href={href} prefetch={false} className="ml-auto whitespace-nowrap text-xs font-normal">すべて →</Link>
      </div>
      <div>
        {pick.first.map((item) => <StageRow key={item.ticker} item={item} market={market} wide={wide} />)}
        {pick.fill.length > 0 && (
          <div className={cn(MUTED, 'mt-px border-t border-dashed border-[var(--color-border-default)] pt-[3px]')}>
            ほかの{up ? '改善' : '悪化'}（{up ? 1 : 4} に入った銘柄が 5 件に足りない分）
          </div>
        )}
        {pick.fill.map((item) => <StageRow key={item.ticker} item={item} market={market} wide={wide} />)}
        {count === 0 && <div className={cn(MUTED, 'py-1')}>無し（0 件）</div>}
      </div>
    </div>
  )
}

function Empty({ children }: { children: ReactNode }) {
  return <div className="rounded-[6px] border border-dashed border-[var(--color-border-default)] px-2.5 py-3.5 text-center text-[12.5px] text-[var(--color-text-secondary)]">{children}</div>
}

/** ① の見方（見出しの「？」の中）。数が 0 の注記は出さない */
export function todayStageNotes(counts: TodayStageChanges['summary']['counts'], floorText: string, filterNote: string): string {
  return [
    `前の営業日から 6桁のどれかが変わった銘柄（${floorText}）。改善は 1 に入った銘柄、悪化は 4 に入った銘柄を先に、時価総額の大きい順に 5 件。`,
    '足りない分はほかの変化で埋める。黒い枠＝変わった桁、週・月は暫定。',
    counts.mixed > 0 && `改善と悪化が混ざった ${formatCount(counts.mixed)} 銘柄は「すべて」に出る。`,
    counts.belowFloor > 0 && `下限より少ない・売買代金が無い ${formatCount(counts.belowFloor)} 銘柄は除いた。`,
    counts.missingMarketCap > 0 && `時価総額が無い ${formatCount(counts.missingMarketCap)} 銘柄は後ろに並べた。`,
    filterNote,
  ].filter(Boolean).join('')
}

export function TodayStageBox({ market, floor, load, item, wide = false }: { market: TodayStatusMarket; floor: TurnoverFloor; load: TodayLoad; item: TodayStatusItem; wide?: boolean }) {
  const { changes } = load
  const counts = changes?.summary.counts
  const floorText = `売買代金 ${floor.label}`
  // 米国株の「株だけ」の口（⑤ の U-T2）で落とした数。数だけ出し、種類ごとには出さない（Claude Code の判断）
  const filterNote = market === 'US' && changes && changes.excludedByFilter > 0 ? `株でない銘柄など ${formatCount(changes.excludedByFilter)} 件を除いた。` : ''
  let body: ReactNode
  let help: ReactNode = null
  if (load.failed || !changes || !counts) body = <Empty>— 読めなかった</Empty>
  else if (changes.status === 'no_snapshots') body = <Empty>— 6 ステージがまだ無い</Empty>
  else if (changes.status === 'no_previous') body = <Empty>— 比べる前の営業日が無い</Empty>
  else if (counts.improved + counts.worsened + counts.mixed === 0) {
    body = (
      <Empty>
        {counts.belowFloor > 0 ? `${floorText}では 0 件（除いた ${formatCount(counts.belowFloor)}）` : '変わった銘柄は無し（0 件）'}
        {filterNote && <span className={cn(MUTED, 'block')}>{filterNote}</span>}
      </Empty>
    )
  } else {
    const href = todayTransitionsHref(market, floor.min)
    const notes = todayStageNotes(counts, floorText, filterNote)
    // 長い説明は見出しの「？」にたたむ（オーナー 12/30）。箱は全幅なので、広い画面では改善｜悪化を左右に並べる
    help = (
      <>
        <p className="m-0">{notes}</p>
        <p className="m-0">遷移の画面は改善・悪化を分けずに出す</p>
      </>
    )
    body = (
      <div className="grid grid-cols-1 gap-x-4 gap-y-1.5 md:grid-cols-2">
        <StageSide up count={counts.improved} entered={counts.enteredOne} pick={changes.summary.improved} href={href} market={market} wide={wide} />
        <StageSide up={false} count={counts.worsened} entered={counts.enteredFour} pick={changes.summary.worsened} href={href} market={market} wide={wide} />
        {/* 混ざった銘柄だけの日に「0 件」と読まれないよう、この 1 行だけは「？」にたたまない（Codex 12/30） */}
        {counts.mixed > 0 && <p className={cn(MUTED, 'm-0 md:col-span-2')}>改善と悪化が混ざった {formatCount(counts.mixed)} 銘柄は「すべて」に出る</p>}
        {/* 米国株の除いた数は小さく出す（オーナー 12/30 14:1x「除いた数を小さく出す」）。「？」にもある */}
        {filterNote && <p className={cn(MUTED, 'm-0 md:col-span-2')}>{filterNote}</p>}
      </div>
    )
  }
  return (
    <section id="today-stage" aria-label="ステージが変わった銘柄" className="card flex min-w-0 flex-col gap-1.5 px-3.5 py-3">
      <TodayBoxHead n={1} title="ステージが変わった銘柄" item={item} help={help} />
      {body}
    </section>
  )
}
