'use client'

// ウォッチリストの画面の本体（WL2）。一覧はこのブラウザの localStorage、値は今の quote と GET /api/watchlist/changes。
// 60 秒ごと（画面が見えている時だけ）に両方を読み直す。更新の帯はサーバーの page.tsx が描いて band で渡す。
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { Download, RefreshCw, Star, Trash2 } from 'lucide-react'
import { PageTitle } from '@/components/layout/PageTitle'
import { StockPreviewTrigger } from '@/components/stock-preview/StockPreviewTrigger'
import { EmptyState } from '@/components/ui/EmptyState'
import { WatchlistKindsBar, WatchlistTable, watchlistEarningsReason, watchlistNoteText, type WatchlistTableContext } from '@/components/watchlist/WatchlistRows'
import { findTicker } from '@/lib/master/tickers'
import type { MarketCode } from '@/lib/markets'
import { getUniverseFilterMeta, isTickerInUniverse, parseUniverseFilter, UNIVERSE_FILTER_PARAM } from '@/lib/market-universe'
import { buildTvWatchlistText, toTvSymbol } from '@/lib/tv-format'
import { WATCHLIST_CHANGES_MAX_TICKERS, watchlistAreaMarket, type WatchlistArea, type WatchlistChangesResult } from '@/lib/watchlist-changes'
import { buildWatchlistView, parseWatchlistKind, shortWatchlistDate, type WatchlistKindFilter, type WatchlistQuote } from '@/lib/watchlist-view'
import { useWatchlistStore } from '@/lib/watchlist-store'

type ChangesResponse = WatchlistChangesResult & { requestedCount: number; truncated: boolean; invalid: string[] }

const QUOTE_BATCH = 6

function Warn({ children }: { children: ReactNode }) {
  return <p className="rounded-[6px] bg-amber-50 px-3 py-1.5 text-[12px] leading-relaxed text-amber-900">{children}</p>
}

function WatchlistNote({ market, earningsUnavailable }: { market: MarketCode; earningsUnavailable: string | null }) {
  return <p className="text-[12px] leading-relaxed text-[var(--color-text-tertiary)]" data-watchlist-note>{watchlistNoteText(market, earningsUnavailable)}</p>
}

export function WatchlistPageClient({ area, band }: { area: WatchlistArea; band: ReactNode }) {
  const market = watchlistAreaMarket(area)
  const searchParams = useSearchParams()
  const activeUniverse = parseUniverseFilter(searchParams.get(UNIVERSE_FILTER_PARAM))
  const activeUniverseMeta = market === 'JP' ? getUniverseFilterMeta(activeUniverse) : null
  const kind = parseWatchlistKind(searchParams.get('kind'), market)
  const [mounted, setMounted] = useState(false)
  const [quotes, setQuotes] = useState<Record<string, WatchlistQuote | null>>({})
  const [changes, setChanges] = useState<ChangesResponse | null>(null)
  const [changesFailed, setChangesFailed] = useState(false)
  const [loading, setLoading] = useState(false)
  // 市場を替えた・登録を変えた直後に、前の読み込みが後から届いても上書きしない
  const requestSeq = useRef(0)
  const jpTickers = useWatchlistStore((state) => state.tickers)
  const usTickers = useWatchlistStore((state) => state.usTickers)
  const clearJp = useWatchlistStore((state) => state.clear)
  const clearUs = useWatchlistStore((state) => state.clearUs)

  const registered = useMemo(
    () => (market === 'US' ? usTickers : jpTickers.filter((ticker) => isTickerInUniverse(ticker, activeUniverse))),
    [activeUniverse, jpTickers, market, usTickers],
  )
  // 101 銘柄以上は先頭の 100 だけを読む・出す（黙って落とさず、下に書く）
  const shown = useMemo(() => registered.slice(0, WATCHLIST_CHANGES_MAX_TICKERS), [registered])

  useEffect(() => {
    setMounted(true)
  }, [])

  const refresh = useCallback(async () => {
    if (!mounted) return
    const seq = ++requestSeq.current
    if (shown.length === 0) {
      setQuotes({})
      setChanges(null)
      setChangesFailed(false)
      setLoading(false)
      return
    }
    setLoading(true)
    try {
      const changesRequest = fetch(`/api/watchlist/changes?area=${area}&tickers=${shown.map(encodeURIComponent).join(',')}`, { cache: 'no-store' })
        .then(async (response) => (response.ok ? await response.json() as ChangesResponse : null))
        .catch(() => null)
      const entries: Array<readonly [string, WatchlistQuote | null]> = []
      for (let index = 0; index < shown.length; index += QUOTE_BATCH) {
        // 次の読み込みが始まった・画面を離れた時は、残りの quote を読まない（60 秒を超えても重ねない）
        if (seq !== requestSeq.current) return
        entries.push(...await Promise.all(shown.slice(index, index + QUOTE_BATCH).map(async (ticker) => {
          const endpoint = market === 'US' ? `/api/us/quote/${encodeURIComponent(ticker)}` : `/api/quote/${encodeURIComponent(ticker)}`
          try {
            const response = await fetch(endpoint, { cache: 'no-store' })
            return [ticker, response.ok ? await response.json() as WatchlistQuote : null] as const
          } catch {
            return [ticker, null] as const
          }
        })))
      }
      const nextChanges = await changesRequest
      if (seq !== requestSeq.current) return
      setQuotes(Object.fromEntries(entries))
      setChanges(nextChanges)
      setChangesFailed(nextChanges == null)
    } finally {
      if (seq === requestSeq.current) setLoading(false)
    }
  }, [area, market, mounted, shown])

  useEffect(() => {
    const refreshIfVisible = () => {
      if (document.visibilityState === 'visible') void refresh()
    }
    refreshIfVisible()
    const intervalId = window.setInterval(refreshIfVisible, 60_000)
    document.addEventListener('visibilitychange', refreshIfVisible)
    return () => {
      window.clearInterval(intervalId)
      document.removeEventListener('visibilitychange', refreshIfVisible)
      // 読み込みの途中で離れた・替わった時は、その読み込みの残りを止める
      requestSeq.current += 1
    }
  }, [refresh])

  // 市場を替えた直後は前の市場の値を出さない
  const result = changes && changes.market === market ? changes : null
  const view = useMemo(
    () => buildWatchlistView({ market, tickers: shown, quotes, result }),
    [market, quotes, result, shown],
  )

  const hrefWith = useCallback((updates: Record<string, string | null>) => {
    const params = new URLSearchParams(searchParams.toString())
    for (const [key, value] of Object.entries(updates)) {
      if (value == null) params.delete(key)
      else params.set(key, value)
    }
    const query = params.toString()
    return query ? `/watchlist?${query}` : '/watchlist'
  }, [searchParams])

  const earningsUnavailable = result && result.sources.earnings.status === 'unavailable'
    ? watchlistEarningsReason(result.sources.earnings.reason)
    : null
  const context: WatchlistTableContext = {
    market,
    tradeDate: result?.tradeDate ?? null,
    previousDate: result?.previousStageDate ?? null,
    earningsUnavailable,
    kind,
    kindHref: (next: WatchlistKindFilter) => hrefWith({ kind: next === 'all' ? null : next }),
    preview: (ticker: string) => <StockPreviewTrigger ticker={ticker} market={market} context="watchlist" />,
  }

  const downloadTvWatchlist = () => {
    const symbols = registered.map((ticker) => toTvSymbol(ticker, findTicker(ticker)?.marketSegment))
    const sectionName = `Watchlist_${new Date().toISOString().split('T')[0]}`
    const url = URL.createObjectURL(new Blob([buildTvWatchlistText(symbols, sectionName)], { type: 'text/plain;charset=utf-8' }))
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `${sectionName}.txt`
    document.body.appendChild(anchor)
    anchor.click()
    document.body.removeChild(anchor)
    URL.revokeObjectURL(url)
  }

  const marketLabel = market === 'US' ? '米国株' : '日本株'
  const tabs = (
    <div className="view-tabs" role="group" aria-label="市場">
      {([['jp', '日本株', jpTickers.length], ['us', '米国株', usTickers.length]] as const).map(([value, label, count]) => (
        <Link
          key={value}
          href={hrefWith({ area: value === 'jp' ? null : value, kind: null })}
          prefetch={false}
          scroll={false}
          className="view-tab"
          data-active={area === value}
          aria-current={area === value ? 'page' : undefined}
        >
          {label}
          <span className="view-tab__count">{mounted ? count : '—'}</span>
        </Link>
      ))}
    </div>
  )
  const meta = result?.tradeDate ? (
    <span className="text-[12px] text-[var(--color-text-secondary)]">
      取引日 <b className="font-mono">{shortWatchlistDate(result.tradeDate)}</b> の値{market === 'US' && <span className="text-[var(--color-text-tertiary)]">（米国の日付）</span>}
      <span className="ml-3">比べる元 <b>前の営業日 <span className="font-mono">{shortWatchlistDate(result.previousStageDate)}</span></b></span>
    </span>
  ) : undefined

  return (
    <div className="flex w-full min-w-0 flex-col gap-3">
      <PageTitle eyebrow="監視" title="ウォッチリスト" badge={activeUniverseMeta?.shortLabel} meta={meta}>
        {tabs}
      </PageTitle>

      {band}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[12px]">
        <span><b className="font-mono">{mounted ? registered.length : '—'}</b> 銘柄を監視中</span>
        <span className="text-[var(--color-text-tertiary)]">この一覧はこのブラウザに保存（端末ごとに別）</span>
        <span className="ml-auto flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => void refresh()} disabled={loading} className="btn">
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} aria-hidden />
            {loading ? '更新中' : '今すぐ更新'}
          </button>
          {market === 'JP' && registered.length > 0 && (
            <button type="button" onClick={downloadTvWatchlist} className="btn" title="日本株を TradingView 形式でダウンロード">
              <Download size={14} aria-hidden />
              TradingView 用に保存
            </button>
          )}
          {(market === 'US' ? usTickers : jpTickers).length > 0 && (
            <button
              type="button"
              onClick={() => {
                if (window.confirm(`${marketLabel}のウォッチリストを全て削除しますか？（${market === 'US' ? '日本株' : '米国株'}は残ります）`)) {
                  if (market === 'US') clearUs()
                  else clearJp()
                }
              }}
              className="btn"
              data-variant="ghost"
            >
              <Trash2 size={14} aria-hidden />
              {marketLabel}を全クリア
            </button>
          )}
        </span>
      </div>

      {!mounted ? (
        <EmptyState title="ウォッチリストを読み込んでいます" description="保存済み銘柄を確認中です。" icon={<RefreshCw size={20} className="animate-spin" aria-hidden />} />
      ) : registered.length === 0 ? (
        <EmptyState
          title={`${marketLabel}のウォッチリストは空です`}
          description={activeUniverseMeta ? `${activeUniverseMeta.shortLabel}に該当する日本株はありません。` : '個別銘柄ページやスクリーナーの星ボタンから追加できます。'}
          icon={<Star size={20} aria-hidden />}
        />
      ) : (
        <>
          {result && <WatchlistKindsBar view={view} total={shown.length} context={context} />}
          {changesFailed && <Warn>変わったかを読めませんでした（株価と前日比だけを出しています）。「今すぐ更新」で読み直せます</Warn>}
          {/* 出さない欄の説明は短い灰色の注記（黄色の帯は読めなかった時だけ。オーナー 1/1） */}
          <WatchlistNote market={market} earningsUnavailable={earningsUnavailable} />
          {registered.length > shown.length && <Warn>登録 {registered.length} 銘柄のうち、先頭の {shown.length} 銘柄だけを出しています</Warn>}
          {result && result.invalid.length > 0 && <Warn>読めない銘柄コード：{result.invalid.join('、')}</Warn>}
          <WatchlistTable view={view} total={shown.length} context={context} />
        </>
      )}
    </div>
  )
}
