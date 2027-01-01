// ウォッチリストの「変わった」の数の行と、銘柄の表（広い画面）・詰めた行（携帯）。WL2。
// 見本 design-20261230/04-watchlist.html（案 A）と us-04-watchlist.html（米国株は案 B：条件・ML の列を出さない）。
// 行の組み立ては lib/watchlist-view.ts。ここは描くだけ（銘柄の早見は画面の部品が preview で渡す。グラフの部品を試験で読み込まないため）。
import Link from 'next/link'
import type { ReactNode } from 'react'
import { StageCode } from '@/components/ui/StageCode'
import { WatchlistButton } from '@/components/ui/WatchlistButton'
import { findTicker } from '@/lib/master/tickers'
import type { MarketCode } from '@/lib/markets'
import type { WatchlistChangeKind, WatchlistEarningsTimeBucket } from '@/lib/watchlist-changes'
import {
  WATCHLIST_KIND_LABELS,
  shortWatchlistDate,
  stageChangedIndexes,
  stageMoveText,
  type WatchlistKindFilter,
  type WatchlistView,
  type WatchlistViewRow,
} from '@/lib/watchlist-view'
import { cn } from '@/lib/util/cn'

const PILL = 'inline-block whitespace-nowrap rounded-[4px] px-1.5 text-[11px] leading-[17px]'
const PILL_UP = `${PILL} bg-[var(--color-price-up-bg)] text-[var(--color-price-up-strong)]`
const PILL_DOWN = `${PILL} bg-[var(--color-price-down-bg)] text-[var(--color-price-down-strong)]`
const PILL_EVEN = `${PILL} bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)]`
const PILL_WARN = `${PILL} bg-amber-50 font-semibold text-amber-800`
const PILL_NEW = `${PILL} bg-white font-semibold text-[var(--color-brand-900)] shadow-[inset_0_0_0_1px_var(--color-brand-900)]`
const FAINT = 'text-[var(--color-text-tertiary)]'
const SMALL = 'text-[11px] text-[var(--color-text-tertiary)]'

const BUCKET_LABELS: Record<WatchlistEarningsTimeBucket, string> = {
  before_open: '寄付前', market_hours: '取引時間中', after_close: '引け後', unknown: '時刻不明',
}

const EARNINGS_REASONS: Record<string, string> = {
  stale: '予定が古い',
  range_uncovered: '予定の範囲の外',
  no_run: 'まだ取り込んでいない',
}

export interface WatchlistTableContext {
  market: MarketCode
  tradeDate: string | null
  previousDate: string | null
  /** 決算の予定を出せない時の理由（米国株の取り込みが古い、など）。出せる時は null。 */
  earningsUnavailable: string | null
  kind: WatchlistKindFilter
  /** その種類で絞る URL（'all' で戻す）。 */
  kindHref: (kind: WatchlistKindFilter) => string
  /** 銘柄コードの横の早見（StockPreviewTrigger）。 */
  preview?: (ticker: string) => ReactNode
}

export function watchlistEarningsReason(reason: string | null): string {
  return (reason && EARNINGS_REASONS[reason]) || '確かめられない'
}

/** 出さない欄の短い説明。開発の番号は書かない（オーナー 1/1） */
export function watchlistNoteText(market: MarketCode, earningsUnavailable: string | null): string {
  const parts = market === 'US'
    ? ['米国株は「条件」と「ML の確率」の欄がありません。「変わった」は 3 種類で数えます']
    : ['ML の確率は、毎日の記録がたまってから出ます']
  if (earningsUnavailable) parts.push(`決算まで：—（${earningsUnavailable}）`)
  return parts.join('。')
}

/** 米国株の株価：$ と小数 2 桁、$1 未満は小数 3 桁（決まり 2.4）。日本株は今の画面と同じ円の整数。 */
export function formatWatchlistPrice(value: number | undefined, market: MarketCode): string {
  if (value == null || !Number.isFinite(value)) return '—'
  if (market === 'US') {
    const digits = Math.abs(value) < 1 ? 3 : 2
    return `$${value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`
  }
  return `¥${Math.round(value).toLocaleString('ja-JP')}`
}

function formatPercent(value: number): string {
  return `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value).toFixed(2)}%`
}

function percentColor(value: number): string {
  if (value > 0) return 'var(--color-price-up)'
  if (value < 0) return 'var(--color-price-down)'
  return 'var(--color-text-secondary)'
}

function ChangeCell({ row }: { row: WatchlistViewRow }) {
  if (row.quote === undefined) return <span className={SMALL}>更新中</span>
  if (row.changePercent == null) return <span className={FAINT}>— <span className="text-[11px]">比べられない</span></span>
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap">
      {row.surge && <span className={row.changePercent > 0 ? PILL_UP : PILL_DOWN}>急変</span>}
      <span className={cn('font-mono tabular-nums', row.surge && 'font-bold')} style={{ color: percentColor(row.changePercent) }}>
        {formatPercent(row.changePercent)}
      </span>
    </span>
  )
}

function DirectionPill({ direction }: { direction: 'improved' | 'worsened' | 'mixed' }) {
  if (direction === 'improved') return <span className={PILL_UP}>良くなった</span>
  if (direction === 'worsened') return <span className={PILL_DOWN}>悪くなった</span>
  return <span className={PILL_EVEN} title="良くなった桁と悪くなった桁が両方ある。決まりはまだ無い">混在</span>
}

function StageCell({ row, compact = false }: { row: WatchlistViewRow; compact?: boolean }) {
  const stage = row.change?.stage
  const state = row.decision?.states.stage
  if (!stage || stage.currentCode == null) return <span className={FAINT}>— <span className="text-[11px]">6ステージが無い</span></span>
  const change = state === 'counted' ? row.decision?.stageChange : null
  const move = change && stage.previousCode ? stageMoveText(stage.previousCode, stage.currentCode) : ''
  const changed = change && stage.previousCode ? stageChangedIndexes(stage.previousCode, stage.currentCode) : undefined
  return (
    <span className={cn('flex flex-wrap items-center gap-x-1.5 gap-y-0.5', !compact && 'flex-col items-start')}>
      <span className="inline-flex items-center gap-1.5">
        <StageCode stages={stage.currentCode} changed={changed} />
        {change && change.direction !== 'unchanged' && <DirectionPill direction={change.direction} />}
        {state === 'late' && <span className={PILL_WARN}>遅れ</span>}
        {state !== 'late' && stage.previousCode == null && <span className={SMALL}>比べられない</span>}
      </span>
      {move && <span className="text-[11px] text-[var(--color-text-secondary)]">{move}</span>}
    </span>
  )
}

function ConditionCell({ row }: { row: WatchlistViewRow }) {
  const state = row.decision?.states.condition
  if (!row.decision || state === 'unavailable') return <span className={FAINT}>—</span>
  if (state === 'late') return <span className={FAINT}>— <span className="text-[11px]">遅れ</span></span>
  const summary = row.conditions
  if (!summary) return <span className={FAINT}>無し</span>
  const others = summary.others > 0 ? <span className={SMALL}> ほか {summary.others}</span> : null
  return summary.isNew
    ? <span><span className={PILL_NEW}>新しく</span> {summary.first.name}{others}</span>
    : <span>{summary.first.name} <span className={SMALL}>続けて</span>{others}</span>
}

function EarningsCell({ row, context }: { row: WatchlistViewRow; context: WatchlistTableContext }) {
  if (context.earningsUnavailable) return <span className={FAINT}>— <span className="text-[11px]">{context.earningsUnavailable}</span></span>
  // 変わったかを読めていない銘柄は「予定無し」と言わない
  if (!row.decision) return <span className={FAINT}>—</span>
  const next = row.change?.nextEarnings
  const days = row.decision?.earningsInDays
  if (!next || days == null) return <span className={FAINT}>予定無し</span>
  const bucket = context.market === 'US' && next.timeBucket ? `・${BUCKET_LABELS[next.timeBucket] ?? BUCKET_LABELS.unknown}` : ''
  if (row.kinds.includes('earnings')) {
    return (
      <span className="whitespace-nowrap">
        <span className={PILL_WARN}>あと <b className="font-mono">{days}</b> 日</span>{' '}
        <span className={cn(SMALL, 'font-mono')}>{shortWatchlistDate(next.date)}{bucket}</span>
      </span>
    )
  }
  return <span className="whitespace-nowrap"><span className="font-mono">{shortWatchlistDate(next.date)}</span> <span className={SMALL}>{bucket.slice(1)}{bucket ? '・' : ''}あと {days} 日</span></span>
}

function CheckCell({ row }: { row: WatchlistViewRow }) {
  if (row.quote === undefined) return <span className={SMALL}>更新中</span>
  if (row.check) return <span className={PILL_WARN} title={row.quote?.priceQualityWarning}>{row.check}</span>
  return <span className={FAINT}>平常</span>
}

function rowName(row: WatchlistViewRow, market: MarketCode): string {
  return row.quote?.name ?? (market === 'JP' ? findTicker(row.ticker)?.name : null) ?? '取得待ち'
}

function rowHref(row: WatchlistViewRow, market: MarketCode): string {
  return market === 'US' ? `/us/stock/${encodeURIComponent(row.ticker)}` : `/stock/${encodeURIComponent(row.ticker)}`
}

const TH = 'whitespace-nowrap px-2.5 py-2 text-left align-bottom text-[11px] font-semibold text-[var(--color-text-secondary)]'
const TD = 'whitespace-nowrap px-2.5 py-2 align-top text-[12px] text-[var(--color-text-primary)]'

function TableRow({ row, context, changed }: { row: WatchlistViewRow; context: WatchlistTableContext; changed: boolean }) {
  const jp = context.market === 'JP'
  return (
    <tr className={cn('border-b border-[var(--color-border-soft)] last:border-b-0', changed && 'bg-[#fffdf5]')}>
      <td className={TD}><WatchlistButton ticker={row.ticker} market={context.market} size="sm" /></td>
      <td className={TD}>
        <span className="inline-flex items-center gap-1">
          <Link href={rowHref(row, context.market)} prefetch={false} className="font-mono font-bold text-[var(--color-brand-800)] hover:underline">{row.ticker}</Link>
          {context.preview?.(row.ticker)}
        </span>
      </td>
      <td className={cn(TD, 'max-w-[220px] truncate')} title={rowName(row, context.market)}>{rowName(row, context.market)}</td>
      <td className={cn(TD, 'text-right font-mono tabular-nums')}>{formatWatchlistPrice(row.quote?.price, context.market)}</td>
      <td className={cn(TD, 'text-right')}><ChangeCell row={row} /></td>
      <td className={TD}><StageCell row={row} /></td>
      {jp && <td className={cn(TD, 'max-w-[220px] truncate')}><ConditionCell row={row} /></td>}
      <td className={TD}><EarningsCell row={row} context={context} /></td>
      {jp && <td className={TD}><span className={FAINT}>—</span></td>}
      <td className={TD}><CheckCell row={row} /></td>
    </tr>
  )
}

function ListRow({ row, context, changed }: { row: WatchlistViewRow; context: WatchlistTableContext; changed: boolean }) {
  const name = rowName(row, context.market)
  const tags: ReactNode[] = []
  if (changed && row.surge && row.changePercent != null) tags.push(<span key="surge" className={row.changePercent > 0 ? PILL_UP : PILL_DOWN}>急変</span>)
  if (row.conditions && context.market === 'JP' && row.decision?.states.condition !== 'late') {
    tags.push(row.conditions.isNew
      ? <span key="cond"><span className={PILL_NEW}>新しく</span> {row.conditions.first.name}</span>
      : <span key="cond" className={SMALL}>{row.conditions.first.name} 続けて</span>)
  }
  if (changed && row.kinds.includes('earnings')) tags.push(<span key="earn" className={PILL_WARN}>決算 あと <b className="font-mono">{row.decision?.earningsInDays}</b> 日</span>)
  if (row.check) tags.push(<span key="check" className={PILL_WARN}>{row.check}</span>)
  return (
    <li className={cn('px-3 py-2', changed && 'bg-[#fffdf5]')}>
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-x-2">
        <WatchlistButton ticker={row.ticker} market={context.market} size="sm" />
        <span className="flex min-w-0 items-center gap-1.5">
          <Link href={rowHref(row, context.market)} prefetch={false} className="shrink-0 font-mono text-[13px] font-bold text-[var(--color-brand-800)] hover:underline">{row.ticker}</Link>
          <span className="min-w-0 truncate text-[13px]" title={name}>{name}</span>
          {/* 早見（目とチャートの印）。前の携帯の行にもあった（Codex WL2 2 周目） */}
          <span className="shrink-0">{context.preview?.(row.ticker)}</span>
        </span>
        <span className="font-mono text-[13px] font-bold tabular-nums">{formatWatchlistPrice(row.quote?.price, context.market)}</span>
        <span className="text-[12px]"><ChangeCell row={row} /></span>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 pl-7 text-[12px]">
        <StageCell row={row} compact />
        {tags}
      </div>
    </li>
  )
}

function emptyText(context: WatchlistTableContext, total: number, unknown = 0): string {
  // 読めていない銘柄は「当たらない」に数えない
  if (unknown > 0 && unknown >= total) return '変わったかをまだ読めていない（下の一覧）'
  total -= unknown
  const kinds = context.market === 'JP' ? 'ステージ・条件・急変 ±5%・決算 7 日以内' : 'ステージ・急変 ±5%・決算 7 日以内'
  return `前の営業日 ${shortWatchlistDate(context.previousDate)} から、${total} 銘柄のどれも、${kinds}${context.earningsUnavailable ? '（決算は —）' : ''}に当たらない`
}

export function WatchlistKindsBar({ view, total, context }: { view: WatchlistView; total: number; context: WatchlistTableContext }) {
  const kinds: WatchlistChangeKind[] = context.market === 'JP' ? ['stage', 'condition', 'surge', 'earnings'] : ['stage', 'surge', 'earnings']
  const from = <span className={SMALL}>前の営業日 <span className="font-mono">{shortWatchlistDate(context.previousDate)}</span> から・<span className="font-mono">{total}</span> 銘柄のうち</span>
  const box = 'flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-[8px] border border-[var(--color-border-subtle)] bg-white px-3.5 py-2 text-[12px]'
  if (view.changed.length === 0) {
    return (
      <div className={box}>
        <b>変わった銘柄 <span className="text-[var(--color-text-secondary)]">無し</span></b>
        {from}
        <span className={SMALL}>{kinds.map((kind) => `${WATCHLIST_KIND_LABELS[kind].button} ${kind === 'earnings' && context.earningsUnavailable ? '—' : view.counts[kind]}`).join('・')}</span>
      </div>
    )
  }
  const button = (kind: WatchlistKindFilter, label: string, count: number | null) => {
    const active = context.kind === kind
    const disabled = count == null || (count === 0 && kind !== 'all')
    const className = cn(
      'inline-flex h-[26px] items-center gap-1 whitespace-nowrap rounded-[5px] border px-2 text-[12px]',
      active ? 'border-[var(--color-brand-700)] bg-[var(--color-brand-700)] text-white' : 'border-[var(--color-border-default)] bg-white text-[var(--color-text-secondary)]',
      disabled && 'cursor-not-allowed opacity-50',
    )
    const body = <>{label} <b className="font-mono">{count ?? '—'}</b></>
    return disabled
      ? <span key={kind} aria-disabled="true" className={className}>{body}</span>
      : <Link key={kind} href={context.kindHref(kind)} prefetch={false} scroll={false} aria-current={active ? 'true' : undefined} className={className}>{body}</Link>
  }
  return (
    <div className={box}>
      <b>変わった <span className="font-mono text-[16px]">{view.changed.length}</span> 銘柄</b>
      {from}
      <span role="group" aria-label="種類で絞る" className="flex flex-wrap items-center gap-1">
        {button('all', 'すべて', view.changed.length)}
        {kinds.map((kind) => button(kind, WATCHLIST_KIND_LABELS[kind].button, kind === 'earnings' && context.earningsUnavailable ? null : view.counts[kind]))}
      </span>
      <span className={cn(SMALL, 'ml-auto')}>押すと、その種類の銘柄だけを上に出す</span>
    </div>
  )
}

export function WatchlistTable({ view, total, context }: { view: WatchlistView; total: number; context: WatchlistTableContext }) {
  const jp = context.market === 'JP'
  const shown = context.kind === 'all' ? view.changed : view.changed.filter((row) => row.kinds.includes(context.kind as WatchlistChangeKind))
  const columns = jp ? 10 : 8
  const changedTitle = view.changed.length === 0
    ? <>変わった銘柄 <span className="text-[var(--color-text-secondary)]">無し</span></>
    : context.kind === 'all'
      ? <>変わった <span className="font-mono">{view.changed.length}</span> 銘柄</>
      : <>{WATCHLIST_KIND_LABELS[context.kind as WatchlistChangeKind].heading} <span className="font-mono">{shown.length}</span> 銘柄</>
  const unknownTitle = <>変わったかを読めていない <span className="font-mono">{view.unknown.length}</span> 銘柄</>
  const changedSub = view.changed.length === 0
    ? null
    : context.kind === 'all'
      ? `前の営業日 ${shortWatchlistDate(context.previousDate)} から・当たった種類の多い順`
      : <>変わった {view.changed.length} 銘柄のうち・<Link href={context.kindHref('all')} prefetch={false} scroll={false} className="text-[var(--color-brand-700)] hover:underline">すべてに戻す</Link></>
  const groupHead = (title: ReactNode, sub: ReactNode) => (
    <>
      <b>{title}</b>
      {sub && <span className={cn(SMALL, 'ml-2 font-normal')}>{sub}</span>}
    </>
  )
  return (
    <section aria-label="監視の銘柄" className="overflow-hidden rounded-[8px] border border-[var(--color-border-subtle)] bg-white">
      <div className="table-scroll hidden md:block">
        <table className="w-full min-w-[960px] border-collapse">
          <thead>
            <tr className="border-b border-[var(--color-border-soft)] bg-[var(--color-surface-subtle)]">
              <th scope="col" className={cn(TH, 'w-[34px]')}><span className="sr-only">外す</span></th>
              <th scope="col" className={TH}>{jp ? 'コード' : 'ティッカー'}</th>
              <th scope="col" className={TH}>銘柄名</th>
              <th scope="col" className={cn(TH, 'text-right')}>価格<span className={cn(SMALL, 'ml-1 font-normal')}>{jp ? '円' : '$'}</span></th>
              <th scope="col" className={cn(TH, 'text-right')}>前日比</th>
              <th scope="col" className={TH}>6ステージ<span className={cn(SMALL, 'ml-1 font-normal')}>黒い枠＝前の営業日から変わった桁</span></th>
              {jp && <th scope="col" className={TH}>条件</th>}
              <th scope="col" className={TH}>決算まで{!jp && <span className={cn(SMALL, 'ml-1 font-normal')}>ニューヨークの日付</span>}</th>
              {jp && <th scope="col" className={TH}>ML の確率<span className={cn(SMALL, 'ml-1 font-normal')}>表がまだ無い</span></th>}
              <th scope="col" className={TH}>確認</th>
            </tr>
          </thead>
          <tbody>
            <tr className="border-b border-[var(--color-border-soft)] bg-[var(--color-surface-subtle)]">
              <td colSpan={columns} className="px-2.5 py-1.5 text-[12px]">{groupHead(changedTitle, changedSub)}</td>
            </tr>
            {view.changed.length === 0 ? (
              <tr><td colSpan={columns} className="px-2.5 py-3 text-[12px] text-[var(--color-text-secondary)]"><b>無し</b><br />{emptyText(context, total, view.unknown.length)}</td></tr>
            ) : shown.map((row) => <TableRow key={row.ticker} row={row} context={context} changed />)}
            <tr className="border-b border-[var(--color-border-soft)] bg-[var(--color-surface-subtle)]">
              <td colSpan={columns} className="px-2.5 py-1.5 text-[12px]">{groupHead(<>変わらなかった <span className="font-mono">{view.unchanged.length}</span> 銘柄</>, '登録した順')}</td>
            </tr>
            {view.unchanged.map((row) => <TableRow key={row.ticker} row={row} context={context} changed={false} />)}
            {view.unknown.length > 0 && (
              <tr className="border-b border-[var(--color-border-soft)] bg-[var(--color-surface-subtle)]">
                <td colSpan={columns} className="px-2.5 py-1.5 text-[12px]">{groupHead(unknownTitle, '登録した順')}</td>
              </tr>
            )}
            {view.unknown.map((row) => <TableRow key={row.ticker} row={row} context={context} changed={false} />)}
          </tbody>
        </table>
      </div>
      <div className="md:hidden">
        <div className="border-b border-[var(--color-border-soft)] bg-[var(--color-surface-subtle)] px-3 py-1.5 text-[12px]">{groupHead(changedTitle, changedSub)}</div>
        {view.changed.length === 0
          ? <p className="px-3 py-2 text-[12px] text-[var(--color-text-secondary)]"><b>無し</b><br />{emptyText(context, total, view.unknown.length)}</p>
          : <ul className="divide-y divide-[var(--color-border-soft)]">{shown.map((row) => <ListRow key={row.ticker} row={row} context={context} changed />)}</ul>}
        <div className="border-y border-[var(--color-border-soft)] bg-[var(--color-surface-subtle)] px-3 py-1.5 text-[12px]">{groupHead(<>変わらなかった <span className="font-mono">{view.unchanged.length}</span> 銘柄</>, '登録した順')}</div>
        <ul className="divide-y divide-[var(--color-border-soft)]">{view.unchanged.map((row) => <ListRow key={row.ticker} row={row} context={context} changed={false} />)}</ul>
        {view.unknown.length > 0 && (
          <>
            <div className="border-y border-[var(--color-border-soft)] bg-[var(--color-surface-subtle)] px-3 py-1.5 text-[12px]">{groupHead(unknownTitle, '登録した順')}</div>
            <ul className="divide-y divide-[var(--color-border-soft)]">{view.unknown.map((row) => <ListRow key={row.ticker} row={row} context={context} changed={false} />)}</ul>
          </>
        )}
      </div>
      <div className="flex flex-col gap-1 border-t border-[var(--color-border-soft)] px-3.5 py-2 text-[11px] leading-relaxed text-[var(--color-text-tertiary)]">
        <span>良くなった・悪くなったは 6ステージの決まり（隣りは表、飛び越しは強さの差）。良くなった桁と悪くなった桁が両方ある時は「混在」（決まりはまだ無い）。週・月の桁は暫定。</span>
        {jp && <span>条件：「新しく」＝この取引日に新しく当てはまった（変わったに数える）。「続けて」＝前から当てはまっている（数えない）。</span>}
        {jp
          ? <span>決算まで＝発表予定日までの日数（暦日）。7 日以内に印。「予定無し」＝決算の予定の表に、まだ日付が無い。</span>
          : <span>決算まで＝発表予定日までの日数（暦日・ニューヨークの日付）。7 日以内に印。寄付前・引け後は提供元（Finnhub）の時刻。日付は提供元の予定日で、会社の発表で確かめた日ではない（未確認）。「予定無し」＝決算の予定の表に、まだ日付が無い。</span>}
        {!jp && <span>価格は分割・配当で補正した日次の終値。確認の「出来高 0」＝最新の取引日の出来高が 0 で、前日比を出さない。</span>}
      </div>
    </section>
  )
}
