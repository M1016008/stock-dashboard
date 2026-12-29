'use client'

// 個別銘柄の最初の画面の上 2 段（③ S1、見本 stock-page.dc.html の「銘柄の概要」）。
// 1 段目：コード・名前・市場・監視、17業種 › 33業種 › 60分類、終値と前日比、四本値・出来高・売買代金・時価総額、5/20/60日騰落。
// 2 段目：四季報の特色・連結事業（過去の日は今の情報しか無いので出さない）。

import { useEffect, useId, useRef, useState } from 'react'
import { MarketBadge } from '@/components/ui/MarketBadge'
import { WatchlistButton } from '@/components/ui/WatchlistButton'
import {
  formatLargeJp,
  formatPrice,
  formatSignedPercent,
  formatSignedPrice,
  businessKindOf,
  parseConsolidatedBusiness,
  sessionReturn,
  signedTextTone,
  toneClass,
  type SummaryOhlcvRow,
} from '@/lib/stock-summary'
import type { StockQuote } from '@/types/stock'

const RETURN_DAYS = [5, 20, 60] as const
// 見本の 4 色の後に、似ない 2 色を足した（部門が 5 つ以上のとき）
const SEGMENT_COLORS = ['#334155', '#64748b', '#a8b4c4', '#dbe2ea', '#94a3b8', '#cbd5e1']
const LABEL = 'text-[11px] text-[var(--color-text-tertiary)]'

interface HistoryMeta {
  rows: SummaryOhlcvRow[]
  marketSessions: string[]
  marketAsOfDate: string | null
}

export interface StockSummaryShikiho {
  companyFeature: string | null
  consolidatedBusiness: string | null
  issueLabel: string | null
}

export function StockSummaryCard({
  code,
  ticker,
  name,
  marketSegment,
  sector17,
  sector33,
  majorCategory,
  subIndustry,
  quote,
  analysisDate,
  analysisParamsReady,
  loading,
  shikiho,
  onOutOfViewChange,
}: {
  code: string
  ticker: string
  name: string
  marketSegment?: string | null
  sector17?: string | null
  sector33?: string | null
  majorCategory?: string | null
  subIndustry?: string | null
  /** 表示する日の値（過去の日は答え合わせの API の値） */
  quote: StockQuote | null
  analysisDate: string | null
  analysisParamsReady: boolean
  loading: boolean
  shikiho: StockSummaryShikiho | null
  /** カードが上へ出て見えなくなったとき（固定の帯に細い 1 行を出す） */
  onOutOfViewChange?: (outOfView: boolean) => void
}) {
  const cardRef = useRef<HTMLElement | null>(null)
  const [history, setHistory] = useState<HistoryMeta | null>(null)
  const [historyFailed, setHistoryFailed] = useState(false)

  useEffect(() => {
    if (!analysisParamsReady) return
    const controller = new AbortController()
    setHistory(null)
    setHistoryFailed(false)
    const params = new URLSearchParams({ period: '6mo', meta: '1', calendar: '1' })
    if (analysisDate) params.set('asOfDate', analysisDate)
    fetch(`/api/history/${encodeURIComponent(code)}?${params}`, { cache: 'no-store', signal: controller.signal })
      .then((response) => response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`)))
      .then((value: HistoryMeta) => { if (!controller.signal.aborted) setHistory(value) })
      .catch(() => { if (!controller.signal.aborted) setHistoryFailed(true) })
    return () => controller.abort()
  }, [analysisDate, analysisParamsReady, code])

  useEffect(() => {
    const element = cardRef.current
    if (!element || !onOutOfViewChange || typeof IntersectionObserver === 'undefined') return
    // 上のサイトの帯（131px）の下に入ったら「見えない」
    const observer = new IntersectionObserver((entries) => {
      // 溜まったときは一番新しい entry で決める
      const entry = entries[entries.length - 1]
      if (entry) onOutOfViewChange(!entry.isIntersecting && entry.boundingClientRect.top < 0)
    }, { rootMargin: '-131px 0px 0px 0px' })
    observer.observe(element)
    return () => observer.disconnect()
  }, [onOutOfViewChange])

  const priceRow = quote?.priceDate ? history?.rows.find((row) => row.date === quote.priceDate) ?? null : null
  const anchorDate = history?.marketAsOfDate ?? quote?.priceDate ?? null
  const turnover = quote ? quote.price * quote.volume : null
  const priceDate = quote?.priceDate ?? (analysisDate && quote ? analysisDate : null)

  return (
    <section
      ref={cardRef}
      aria-label="銘柄の概要"
      data-stock-summary
      className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4 rounded-[var(--radius-card)] border border-[var(--color-border-default)] bg-white px-4 py-4 sm:px-5"
    >
      <div className="flex min-w-0 flex-col gap-2.5">
        <p className="m-0 text-[12px] font-bold leading-tight text-[var(--color-brand-700)]">個別銘柄</p>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5">
          <h1 className="m-0 flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1">
            <span className="font-mono text-[15px] font-medium tabular-nums text-[var(--color-text-secondary)]">{code}</span>
            <span className="min-w-0 break-words text-[20px] font-bold leading-tight text-[var(--color-text-primary)] sm:text-[22px]">{name}</span>
          </h1>
          <MarketBadge />
          {marketSegment?.trim() && (
            <span className="rounded-[4px] border border-[var(--color-brand-200)] px-[7px] py-px text-[11.5px] text-[var(--color-brand-700)]">
              {marketSegment}
            </span>
          )}
          <WatchlistButton ticker={ticker} size="md" withLabel />
        </div>
        <ClassificationPath
          sector17={sector17}
          sector33={sector33}
          majorCategory={majorCategory}
          subIndustry={subIndustry}
          analysisDate={analysisDate}
        />
      </div>

      <div className="flex min-w-0 flex-wrap items-end gap-x-8 gap-y-4 max-sm:w-full">
        <div className="flex flex-col gap-0.5" data-stock-summary-price>
          {quote ? (
            <>
              <span className={LABEL}>{analysisDate ? '過去終値' : '終値'}（{priceDate ? priceDate.replaceAll('-', '/') : '—'}）</span>
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="num text-[30px] font-semibold leading-[1.1] text-[var(--color-text-primary)]" data-price>{formatPrice(quote.price)}</span>
                <span className="text-[13px] text-[var(--color-text-secondary)]">円</span>
                {/* 値幅と率は、それぞれ出した字の符号で色を決める（片方だけ 0 に丸まる日も字と色が合う。Codex 12/30） */}
                <span className={`num text-[15px] font-semibold ${signedTextTone(formatSignedPrice(quote.change))}`} data-percent>
                  {formatSignedPrice(quote.change)}（<span className={signedTextTone(formatSignedPercent(quote.changePercent))}>{formatSignedPercent(quote.changePercent)}</span>）
                </span>
              </div>
            </>
          ) : (
            <span className="text-[12px] text-[var(--color-text-tertiary)]" role="status">
              {analysisParamsReady && analysisDate ? '過去終値を読み込み中' : loading || !analysisParamsReady ? '価格を読み込み中…' : '価格データがありません'}
            </span>
          )}
        </div>
        <dl className="m-0 grid grid-cols-3 gap-x-[18px] gap-y-1 sm:grid-cols-[repeat(3,minmax(0,auto))] max-sm:w-full" data-stock-summary-ohlc>
          <SummaryValue label="始値" value={formatPrice(priceRow?.open)} reason={quote && !priceRow ? missingRowReason(history, historyFailed) : null} />
          <SummaryValue label="高値" value={formatPrice(priceRow?.high)} reason={quote && !priceRow ? missingRowReason(history, historyFailed) : null} />
          <SummaryValue label="安値" value={formatPrice(priceRow?.low)} reason={quote && !priceRow ? missingRowReason(history, historyFailed) : null} />
          <SummaryValue label="出来高" value={quote ? formatLargeJp(quote.volume) : '—'} />
          <SummaryValue label="売買代金" note="終値×出来高" value={formatLargeJp(turnover)} />
          <SummaryValue
            label="時価総額"
            value={analysisDate ? '—' : formatLargeJp(quote?.marketCap)}
            reason={analysisDate ? '過去の日の株数が無いため出していません' : quote && quote.marketCap == null ? '株数がありません' : null}
          />
        </dl>
        <dl className="m-0 grid grid-cols-3 gap-x-[18px] gap-y-1 sm:grid-cols-[repeat(3,minmax(0,auto))] border-[var(--color-border-default)] sm:border-l sm:pl-5 max-sm:w-full max-sm:border-t max-sm:pt-3" data-stock-summary-returns>
          {RETURN_DAYS.map((days) => {
            const result = history ? sessionReturn(history.rows, history.marketSessions, anchorDate, days) : null
            return (
              <SummaryValue
                key={days}
                label={`${days}日騰落`}
                value={formatSignedPercent(result?.value)}
                reason={result ? result.reason : historyFailed ? '値動きを読めませんでした' : null}
                strong
                tone={toneClass(result?.value)}
              />
            )
          })}
        </dl>
      </div>

      <ShikihoRow shikiho={shikiho} loading={loading} analysisDate={analysisDate} />
    </section>
  )
}

function missingRowReason(history: HistoryMeta | null, failed: boolean): string | null {
  if (failed) return '値動きを読めませんでした'
  return history ? 'この日の四本値がありません' : null
}

function SummaryValue({
  label,
  value,
  note,
  reason,
  strong = false,
  tone,
}: {
  label: string
  value: string
  note?: string
  reason?: string | null
  strong?: boolean
  tone?: string
}) {
  return (
    <div className="flex min-w-0 flex-col justify-end">
      <dt className={LABEL}>
        <span className="whitespace-nowrap">{label}</span>
        {/* 携帯の 3 列では幅が足りないので、代用の書き添えは 2 行目へ */}
        {note && <span className="whitespace-nowrap text-[10px] max-sm:block sm:ml-1">（{note}）</span>}
      </dt>
      <dd
        className={`num m-0 whitespace-nowrap ${strong ? 'text-[15px] font-semibold' : 'text-[13px] text-[var(--color-text-primary)]'} ${tone ?? ''}`}
      >
        {value}
      </dd>
      {/* 「—」の理由は画面に出す（決まり 2.4。hover だけだと携帯で読めない。⑤の読み 12/30） */}
      {value === '—' && reason && <dd className="m-0 max-w-[11em] text-[11px] leading-snug text-[var(--color-text-tertiary)]">{reason}</dd>}
    </div>
  )
}

function ClassificationPath({
  sector17,
  sector33,
  majorCategory,
  subIndustry,
  analysisDate,
}: {
  sector17?: string | null
  sector33?: string | null
  majorCategory?: string | null
  subIndustry?: string | null
  analysisDate: string | null
}) {
  const [showSub, setShowSub] = useState(false)
  const tooltipId = useId()
  const sub = subIndustry?.trim()
  const items = [
    { label: '17業種', value: sector17?.trim() },
    { label: '33業種', value: sector33?.trim() },
    { label: '60分類', value: majorCategory?.trim() },
    // 60分類が無いときだけ、細分類をそのまま出す（前の見出しの「独自細分類」の札の代わり）
    { label: '細分類', value: majorCategory?.trim() ? undefined : sub },
  ].filter((item): item is { label: string; value: string } => Boolean(item.value))
  if (items.length === 0) return null
  return (
    <div
      className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1.5 text-[13px] text-[var(--color-text-primary)]"
      aria-label={`業種${analysisDate ? '（現在属性）' : ''}`}
      data-stock-summary-classification
    >
      {items.map((item, index) => (
        <span key={item.label} className="inline-flex min-w-0 items-baseline gap-x-2.5">
          {index > 0 && <span aria-hidden="true" className="text-[var(--color-text-tertiary)]">›</span>}
          <span className="group relative min-w-0 break-words">
            <span className={LABEL}>{item.label}</span>{' '}
            {item.label === '60分類' && sub ? (
              <>
                <button
                  type="button"
                  className="text-left text-[var(--color-brand-700)] underline decoration-dotted underline-offset-2 max-sm:inline-flex max-sm:min-h-[44px] max-sm:items-center"
                  aria-expanded={showSub}
                  aria-describedby={tooltipId}
                  onClick={() => setShowSub((value) => !value)}
                  onBlur={() => setShowSub(false)}
                  onKeyDown={(event) => { if (event.key === 'Escape') setShowSub(false) }}
                >
                  {item.value}
                </button>
                {/* カーソルを当てると出る。携帯は押して出し、もう一度押すかほかを押すと閉じる */}
                <span
                  id={tooltipId}
                  role="tooltip"
                  className={`${showSub ? 'block' : 'hidden group-hover:block'} absolute left-0 top-full z-10 mt-1 w-max max-w-[min(320px,80vw)] rounded-[4px] border border-[var(--color-border-default)] bg-white px-2 py-1 text-[12px] text-[var(--color-text-secondary)] shadow-sm`}
                >
                  細分類：{sub}
                </span>
              </>
            ) : item.value}
          </span>
        </span>
      ))}
      {analysisDate && <span className="text-[11px] font-medium text-[var(--color-text-tertiary)]">現在属性</span>}
    </div>
  )
}

function ShikihoRow({
  shikiho,
  loading,
  analysisDate,
}: {
  shikiho: StockSummaryShikiho | null
  loading: boolean
  analysisDate: string | null
}) {
  const [expanded, setExpanded] = useState(false)
  if (analysisDate) {
    return (
      <div className="basis-full border-t border-[var(--color-border-default)] pt-3.5">
        <div className="rounded-[4px] border border-dashed border-[var(--color-border-default)] bg-[var(--color-surface-subtle)] px-3 py-2 text-[12px] font-medium leading-5 text-[var(--color-text-secondary)]">
          会社四季報の特色・連結事業は現在情報のため、過去の日では表示していません。
        </div>
      </div>
    )
  }
  const feature = shikiho?.companyFeature?.trim()
  const business = shikiho?.consolidatedBusiness?.trim()
  if (!feature && !business) {
    return (
      <p className="m-0 basis-full border-t border-[var(--color-border-default)] pt-3.5 text-[12px] text-[var(--color-text-tertiary)]" role="status">
        {loading ? '会社四季報を読み込んでいます' : '会社四季報の特色・連結事業は未収録です（次回の四季報CSV同期時に更新されます）'}
      </p>
    )
  }
  const parsed = parseConsolidatedBusiness(business)
  const total = parsed?.segments.reduce((sum, segment) => sum + segment.share, 0) ?? 0
  return (
    <div className="flex basis-full flex-wrap items-start gap-x-8 gap-y-3.5 border-t border-[var(--color-border-default)] pt-3.5" data-stock-summary-shikiho>
      <div className="flex min-w-0 flex-[2_1_380px] flex-col gap-1">
        <span className={LABEL}>特色（出典：会社四季報{shikiho?.issueLabel ? ` ${shikiho.issueLabel}` : ''}・東洋経済新報社）</span>
        <p className={`m-0 whitespace-pre-wrap text-[12.5px] leading-[1.7] text-[var(--color-text-primary)] ${expanded ? '' : 'max-sm:line-clamp-2'}`}>{feature ?? '—'}</p>
        {feature && (
          <button
            type="button"
            className="min-h-[44px] self-start text-[12px] font-semibold text-[var(--color-brand-700)] sm:hidden"
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? '短くする' : '全部を読む'}
          </button>
        )}
      </div>
      <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-1.5">
        <span className={LABEL}>{parsed?.kind ?? businessKindOf(business)}事業（売上の構成）</span>
        {parsed ? (
          <>
            <div
              role="img"
              aria-label={`売上の構成：${parsed.segments.map((segment) => `${segment.name}${segment.share}%`).join('、')}`}
              className="flex h-3 overflow-hidden rounded-[3px]"
            >
              {parsed.segments.map((segment, index) => (
                <span key={`${segment.name}-${index}`} style={{ width: `${(100 * segment.share) / total}%`, background: SEGMENT_COLORS[index % SEGMENT_COLORS.length] }} />
              ))}
            </div>
            <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11.5px] text-[var(--color-text-secondary)]">
              {parsed.segments.map((segment, index) => (
                <span key={`${segment.name}-${index}`} className="inline-flex items-center gap-1">
                  <span aria-hidden="true" className="h-2.5 w-2.5 rounded-[2px]" style={{ background: SEGMENT_COLORS[index % SEGMENT_COLORS.length] }} />
                  {segment.name} {segment.share}%
                  {segment.margin != null && <span className="text-[var(--color-text-tertiary)]">（利益率 {segment.margin < 0 ? '−' : ''}{Math.abs(segment.margin)}%）</span>}
                </span>
              ))}
              {parsed.overseas != null && <span className="text-[var(--color-text-tertiary)]">{parsed.overseasLabel === '輸出' ? '輸出' : '海外売上'} {parsed.overseas}%</span>}
            </div>
          </>
        ) : (
          <p className="m-0 whitespace-pre-wrap text-[12.5px] leading-[1.7] text-[var(--color-text-primary)]">{business ?? '—'}</p>
        )}
      </div>
    </div>
  )
}
