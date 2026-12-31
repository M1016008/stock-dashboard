// app/stock/[ticker]/StockDetailClient.tsx
'use client'

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { StockSummaryCard } from '@/components/stock/StockSummaryCard'
import { StockChartStagePanels, useStockFirstScreenData } from '@/components/stock/StockChartStagePanels'
import { formatPrice as formatSummaryPrice, formatSignedPercent, formatSignedPrice, signedTextTone } from '@/lib/stock-summary'
import { Notice } from '@/components/ui/EmptyState'
import { StockMovePeriods } from '@/components/stock/StockMovePeriods'
import { ScenarioProjectionChart } from '@/components/stock/ScenarioProjectionChart'
import { TradeScenarioNotebook } from '@/components/stock/TradeScenarioNotebook'
import { StockDecisionSummary } from '@/components/stock/StockDecisionSummary'
import {
  HistoricalAnalysisModeBar,
  type StockAnalysisReview,
} from '@/components/stock/HistoricalAnalysisModeBar'
import { findTicker } from '@/lib/master/tickers'
import { recordRecentSymbol } from '@/lib/client/stock-workspace'
import type { StockQuote } from '@/types/stock'
import type { ShikihoInfo, StockTabContext } from '@/components/stock/tabs/types'
import { resolveStockTab, stockTabUrl, type FundamentalTab, type StockTabFocus, type StockTabId } from '@/components/stock/tabs/stock-tabs'
import { StockTabsNav } from '@/components/stock/tabs/StockTabsNav'
import { TabHeading } from '@/components/stock/tabs/StockTabFrame'
import { useStockTabData } from '@/components/stock/tabs/useStockTabData'
import { SmaTab } from '@/components/stock/tabs/SmaTab'
import { ChartTab } from '@/components/stock/tabs/ChartTab'
import { MlTab } from '@/components/stock/tabs/MlTab'
import { SimilarTab } from '@/components/stock/tabs/SimilarTab'
import { HoldersTab } from '@/components/stock/tabs/HoldersTab'
import { EarningsTab } from '@/components/stock/tabs/EarningsTab'
import { FundamentalTabBody } from '@/components/stock/tabs/FundamentalTab'
import { ScenarioKeyPoints, type ScenarioKeyPointsProps } from '@/components/stock/tabs/scenario/ScenarioKeyPoints'

interface StockDetailClientProps {
  ticker: string
}

interface SectorMasterRow {
  ticker: string
  name?: string | null
  sector_large?: string | null
  sector_small?: string | null
  sector33?: string | null
  major_category?: string | null
  sub_industry?: string | null
  market_segment?: string | null
  margin_type?: string | null
}

export function StockDetailClient({ ticker }: StockDetailClientProps) {
  const [quote, setQuote] = useState<StockQuote | null>(null)
  const [smaster, setSmaster] = useState<SectorMasterRow | null>(null)
  const [shikihoInfo, setShikihoInfo] = useState<ShikihoInfo | null>(null)
  const [loading, setLoading] = useState(true)
  const [analysisDate, setAnalysisDate] = useState<string | null>(null)
  const [analysisParamsReady, setAnalysisParamsReady] = useState(false)
  const [showActual, setShowActual] = useState(false)
  const [analysisReview, setAnalysisReview] = useState<StockAnalysisReview | null>(null)
  const [activeTab, setActiveTab] = useState<StockTabId>('sma')
  const [fundamentalTab, setFundamentalTab] = useState<FundamentalTab>('summary')
  // タブを押した・画面の中のリンク・戻る進むでタブが変わった後だけ、タブまで縦にも動かす（開いたときの URL のハッシュでは動かさない）
  const revealTabRef = useRef(false)
  const [summaryOutOfView, setSummaryOutOfView] = useState(false)
  // 最初の画面の「すべて見る」→ 2年足のステージの変遷、古い #company・#shikiho → 財務の会社情報・決算の四季報まで動かす（動かし終えたら null）
  const [tabFocus, setTabFocus] = useState<StockTabFocus | null>(null)
  const finishTabFocus = useCallback(() => setTabFocus(null), [])
  // タブの中身は、タブの欄が画面に入るか、タブを押すまで描かない（中の部品が API を読むのもその後）
  const [panelSeen, setPanelSeen] = useState(false)
  const panelRef = useRef<HTMLElement | null>(null)

  const hardcoded = findTicker(ticker)

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const date = params.get('date')
    const validDate = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null
    setAnalysisDate(validDate)
    setShowActual(Boolean(validDate && params.get('actual') === '1'))
    setAnalysisParamsReady(true)
  }, [ticker])

  useEffect(() => {
    let cancelled = false
    let pending = 3
    const done = () => {
      pending -= 1
      if (!cancelled && pending <= 0) setLoading(false)
    }
    async function fetchData() {
      setLoading(true)
      setShikihoInfo(null)
      fetch(`/api/quote/${encodeURIComponent(ticker)}`, { cache: 'no-store' })
        .then((res) => res.ok ? res.json() : null)
        .then((data) => { if (!cancelled && data) setQuote(data) })
        .catch((error) => console.error('Failed to fetch quote:', error))
        .finally(done)

      fetch(`/api/sector-master/${encodeURIComponent(ticker)}`, { cache: 'no-store' })
        .then((res) => res.ok ? res.json() : null)
        .then((data) => { if (!cancelled) setSmaster(data?.master ?? null) })
        .catch((error) => console.error('Failed to fetch sector master:', error))
        .finally(done)

      fetch(`/api/shikiho/${encodeURIComponent(ticker)}`, { cache: 'no-store' })
        .then((res) => res.ok ? res.json() : null)
        .then((data) => { if (!cancelled && data) setShikihoInfo(data) })
        .catch((error) => console.error('Failed to fetch Shikiho profile:', error))
        .finally(done)
    }
    fetchData()
    return () => { cancelled = true }
  }, [ticker])

  // 表示用にマージ: sector_master(JPX/CSV) → ハードコードマスタ
  const displaySectorLarge   = smaster?.sector_large   ?? hardcoded?.sectorLarge
  const displaySector33      = smaster?.sector33       ?? null
  const displayMajorCategory = smaster?.major_category ?? null
  const displaySubIndustry   = smaster?.sub_industry   ?? null
  const displayMarketSegment = smaster?.market_segment ?? hardcoded?.marketSegment
  const displayMarginType    = smaster?.margin_type    ?? hardcoded?.marginType

  const displayCode = ticker.replace('.T', '')
  const name = smaster?.name ?? hardcoded?.name ?? quote?.name ?? '---'
  // /api/history（カード・チャート）と /api/stage-history（6ステージ・帯・概要のタブ）は、ここで 1 回ずつ読む
  const firstScreen = useStockFirstScreenData(displayCode, analysisDate, analysisParamsReady)
  const latestStage = firstScreen.stage.status === 'ready' ? firstScreen.stage.entries.at(-1) ?? null : null
  // /api/physical-momentum・/api/ml/current-similars・/api/stock-margin は、要るタブを開いた時に 1 回ずつ読む
  const load = useStockTabData(ticker, analysisDate)
  const displayedQuote = useMemo<StockQuote | null>(() => {
    if (!analysisParamsReady) return null
    if (!analysisDate) return quote
    if (!analysisReview?.available) return null
    const base = analysisReview.base
    return {
      ticker,
      market: 'JP',
      name,
      currency: 'JPY',
      price: base.close,
      change: base.change ?? 0,
      changePercent: base.changePercent ?? 0,
      volume: base.volume,
      priceDate: base.date,
      fiftyTwoWeekHigh: base.fiftyTwoWeekHigh ?? undefined,
      fiftyTwoWeekLow: base.fiftyTwoWeekLow ?? undefined,
    }
  }, [analysisDate, analysisParamsReady, analysisReview, name, quote, ticker])

  useEffect(() => {
    const readTab = () => {
      const target = resolveStockTab(window.location.hash, window.location.search)
      if (!target) return
      setActiveTab(target.tab)
      setFundamentalTab(target.fundamentalTab)
      if (target.focus) setTabFocus(target.focus)
      // 古いリンク・SMA の Lab を開くリンクから来たときは、すぐ中身を描く（Lab は自分の位置まで動く）
      if (target.focus || target.rewrite != null) setPanelSeen(true)
      if (target.rewrite != null) {
        const url = new URL(window.location.href)
        url.searchParams.delete('tab')
        url.hash = target.rewrite
        window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
      }
    }
    readTab()
    recordRecentSymbol({ market: 'JP', ticker: displayCode, name: name === '---' ? null : name })
    const onHashChange = () => {
      revealTabRef.current = true
      readTab()
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [displayCode, name])

  useEffect(() => {
    const panel = panelRef.current
    if (panelSeen || !panel) return
    if (typeof IntersectionObserver === 'undefined') {
      setPanelSeen(true)
      return
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setPanelSeen(true)
    })
    observer.observe(panel)
    return () => observer.disconnect()
  }, [panelSeen])

  const selectTab = (tab: StockTabId, subTab: FundamentalTab = 'summary') => {
    revealTabRef.current = true
    setActiveTab(tab)
    setPanelSeen(true)
    if (tab === 'fundamental') setFundamentalTab(subTab)
    window.history.replaceState(null, '', stockTabUrl(window.location.href, tab, subTab))
  }

  const selectFundamentalTab = (tab: FundamentalTab) => {
    revealTabRef.current = true
    setActiveTab('fundamental')
    setFundamentalTab(tab)
    window.history.replaceState(null, '', stockTabUrl(window.location.href, 'fundamental', tab))
  }

  const updateAnalysisDate = useCallback((date: string | null) => {
    setAnalysisReview(null)
    setAnalysisDate(date)
    if (!date) {
      setShowActual(false)
      setAnalysisReview(null)
    }
    const url = new URL(window.location.href)
    if (date) {
      url.searchParams.set('date', date)
    } else {
      url.searchParams.delete('date')
      url.searchParams.delete('actual')
    }
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
  }, [])

  const updateShowActual = useCallback((show: boolean) => {
    setShowActual(show)
    const url = new URL(window.location.href)
    if (show && analysisDate) {
      url.searchParams.set('actual', '1')
    } else {
      url.searchParams.delete('actual')
    }
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
  }, [analysisDate])

  const ctx: StockTabContext = {
    ticker,
    code: displayCode,
    name: name === '---' ? null : name,
    analysisDate,
    analysisParamsReady,
    showActual,
    quote,
    displayedQuote,
    loading,
    shikihoInfo,
    marginType: displayMarginType ?? null,
    classifications: {
      marketSegment: displayMarketSegment ?? null,
      sector17: displaySectorLarge ?? null,
      sector33: displaySector33,
      majorCategory: displayMajorCategory,
      subIndustry: displaySubIndustry,
    },
    firstScreen,
    latestStage,
    load,
    fundamentalTab,
    selectTab,
    selectFundamentalTab,
    revealOnChange: revealTabRef,
    focus: tabFocus,
    onFocused: finishTabFocus,
    updateAnalysisDate,
  }
  const TabBody = STOCK_TAB_BODIES[activeTab]

  return (
    <div className="flex min-w-0 flex-col gap-4">

      {!loading && !quote && (
        <Notice tone="warning" role="status" title="価格データを取得できませんでした">
          J-Quants の日足が見つかりません。上場直後・コード変更・データ更新前の可能性があります。
        </Notice>
      )}

      <StockSummaryCard
        code={displayCode}
        ticker={ticker}
        name={name}
        marketSegment={displayMarketSegment}
        sector17={displaySectorLarge}
        sector33={displaySector33}
        majorCategory={displayMajorCategory}
        subIndustry={displaySubIndustry}
        quote={displayedQuote}
        analysisDate={analysisDate}
        analysisParamsReady={analysisParamsReady}
        loading={loading}
        shikiho={shikihoInfo?.profile ?? null}
        history={firstScreen.history}
        historyFailed={firstScreen.historyFailed}
        onOutOfViewChange={setSummaryOutOfView}
      />

      <StockChartStagePanels
        code={displayCode}
        history={firstScreen.history}
        historyFailed={firstScreen.historyFailed}
        stage={firstScreen.stage}
        analysisDate={analysisDate}
        onShowAllStages={() => {
          selectTab('chart')
          setTabFocus('stage-timeline')
        }}
      />

      {/* 業種内の位置（S3 が最初の画面へ移すまで、ここに置く。オーナー B3 12/30） */}
      <StockDecisionSummary ticker={ticker} analysisDate={analysisDate} quote={displayedQuote} variant="sector" />

      {/* 固定の帯（1440 以上で固定、今と同じ）。概要のカードが上に隠れたら、タブの左に細い 1 行（オーナー Q5） */}
      <div className="stock-detail-sticky border-b border-[var(--color-border-default)] bg-white">
        <div className="flex min-w-0 items-end gap-4">
          {summaryOutOfView && (
            <div className="hidden h-9 shrink-0 items-center gap-2 min-[1440px]:flex" data-stock-compact-identity>
              <span className="font-mono text-[13px] font-medium tabular-nums text-[var(--color-text-secondary)]">{displayCode}</span>
              <span className="max-w-[220px] truncate text-[13px] font-bold text-[var(--color-text-primary)]">{name}</span>
              {analysisDate && (
                <span className="rounded-[4px] bg-[var(--color-surface-subtle)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--color-text-secondary)]">
                  過去終値 {displayedQuote?.priceDate ?? analysisDate}
                </span>
              )}
              {displayedQuote && (
                <>
                  <span className="num text-[13px] font-semibold text-[var(--color-text-primary)]">{formatSummaryPrice(displayedQuote.price)}円</span>
                  <span className={`num text-[12px] font-semibold ${signedTextTone(formatSignedPrice(displayedQuote.change))}`}>
                    {formatSignedPrice(displayedQuote.change)}（<span className={signedTextTone(formatSignedPercent(displayedQuote.changePercent))}>{formatSignedPercent(displayedQuote.changePercent)}</span>）
                  </span>
                </>
              )}
            </div>
          )}
          <div className="min-w-0 flex-1">
            <StockTabsNav active={activeTab} onSelect={selectTab} revealOnChange={revealTabRef} />
          </div>
        </div>
      </div>

      <HistoricalAnalysisModeBar
        ticker={displayCode}
        market="JP"
        analysisDate={analysisDate}
        latestDate={quote?.priceDate}
        showActual={showActual}
        onDateChange={updateAnalysisDate}
        onShowActualChange={updateShowActual}
        onReviewChange={setAnalysisReview}
      />

      <section
        ref={panelRef}
        id="stock-tab-panel"
        role="tabpanel"
        aria-labelledby={`stock-tab-${activeTab}`}
        className="flex min-w-0 flex-col gap-3 rounded-[var(--radius-card)] border border-[var(--color-border-default)] bg-white px-2.5 pb-3.5 pt-2.5 sm:px-4 sm:pb-[18px] sm:pt-3.5"
      >
        {panelSeen ? <TabBody ctx={ctx} /> : (
          <>
            <TabHeading tab={activeTab} />
            <div className="min-h-60" aria-hidden="true" />
          </>
        )}
      </section>

    </div>
  )
}

// シナリオの 2 部品（ScenarioProjectionChart・TradeScenarioNotebook）は書き込む API を呼ぶので、新しいファイルからは読まない（S4 計画 3 章）。S4d だけがこの関数の中を変える
function ScenarioTabBody({ ctx }: { ctx: StockTabContext }) {
  const { ticker, analysisDate, showActual, displayedQuote, classifications } = ctx
  const name = ctx.name ?? '---'
  // 要点の値は下の 3 つの部品が読んだもの（方向は選んだ期間の割合、数は今の一覧の数）
  const [direction, setDirection] = useState<ScenarioKeyPointsProps['direction']>(null)
  const [moves, setMoves] = useState<ScenarioKeyPointsProps['moves']>(null)
  const [memos, setMemos] = useState<ScenarioKeyPointsProps['memos']>(null)
  return (
    <>
      <TabHeading tab="scenario" />
      <ScenarioKeyPoints direction={direction} moves={moves} memos={memos} />
      <ScenarioProjectionChart
        ticker={ticker}
        name={name}
        analysisDate={analysisDate}
        showActual={showActual}
        onUseLatest={() => ctx.updateAnalysisDate(null)}
        showSummaryPanels={false}
        onDirectionSummary={setDirection}
      />
      <StockMovePeriods ticker={ticker} analysisDate={analysisDate} onCount={setMoves} />
      <TradeScenarioNotebook
        ticker={ticker}
        name={name}
        quote={displayedQuote}
        selectedRange={null}
        // 保存するメモの context_json に、値が無い項目を null で入れない（キーごと外す。前の画面も多くはキーが無かった）
        context={{
          marketSegment: classifications.marketSegment ?? undefined,
          marginType: ctx.marginType ?? undefined,
          sector17: classifications.sector17 ?? undefined,
          sector33: classifications.sector33 ?? undefined,
        }}
        onCount={setMemos}
      />
    </>
  )
}

const STOCK_TAB_BODIES: Record<StockTabId, (props: { ctx: StockTabContext }) => ReactNode> = {
  sma: SmaTab,
  chart: ChartTab,
  ml: MlTab,
  similar: SimilarTab,
  holders: HoldersTab,
  earnings: EarningsTab,
  fundamental: FundamentalTabBody,
  scenario: ScenarioTabBody,
}
