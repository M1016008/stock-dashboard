// app/stock/[ticker]/StockDetailClient.tsx
'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import {
  ChevronRight,
  LayoutDashboard,
} from 'lucide-react'
import { MarginBadges } from '@/components/ui/MarginBadges'
import { PerformanceCard } from '@/components/stock/PerformanceCard'
import { EarningsCard } from '@/components/stock/EarningsCard'
import { StockSummaryCard } from '@/components/stock/StockSummaryCard'
import { StockChartStagePanels, useStockFirstScreenData } from '@/components/stock/StockChartStagePanels'
import { formatPrice as formatSummaryPrice, formatSignedPercent, formatSignedPrice, signedTextTone } from '@/lib/stock-summary'
import { Notice } from '@/components/ui/EmptyState'
import {
  type StageEntry,
} from '@/components/stock/technical-view'
import { StockMovePeriods } from '@/components/stock/StockMovePeriods'
import { StockMlInsights } from '@/components/stock/StockMlInsights'
import { HistoricalAnalogExplorer } from '@/components/stock/HistoricalAnalogExplorer'
import { ScenarioProjectionChart } from '@/components/stock/ScenarioProjectionChart'
import { TradeScenarioNotebook } from '@/components/stock/TradeScenarioNotebook'
import { FinancialPerformanceTimeline } from '@/components/stock/FinancialPerformanceTimeline'
import { StockDecisionSummary } from '@/components/stock/StockDecisionSummary'
import { StockLargeHolders } from '@/components/large-holders/StockLargeHolders'
import { SimilarityComparisonDetail } from '@/components/stock/SimilarityComparisonDetail'
import {
  HistoricalAnalysisModeBar,
  type StockAnalysisReview,
} from '@/components/stock/HistoricalAnalysisModeBar'
import { findTicker } from '@/lib/master/tickers'
import {
  buildStockDecisionSummaryUrls,
} from '@/lib/stock-decision-summary'
import { recordRecentSymbol } from '@/lib/client/stock-workspace'
import type { StockQuote } from '@/types/stock'
import type { StockMarginInfo, ShikihoInfo, PhysicalMomentumResponse } from '@/components/stock/tabs/types'
import { FUNDAMENTAL_HASHES, type StockDetailTab, type FundamentalTab } from '@/components/stock/tabs/stock-tabs'
import { StockDetailTabs } from '@/components/stock/tabs/StockTabsNav'
import { ChartWorkspace } from '@/components/stock/tabs/ChartTab'
import { FundamentalWorkspace, OverviewCompanyDetails } from '@/components/stock/tabs/FundamentalTab'
import { ShikihoOverviewSection } from '@/components/stock/tabs/shikiho/ShikihoParts'
import { CurrentOnlyDataNotice } from '@/components/stock/tabs/shared'
import { MarginInfoCard } from '@/components/stock/tabs/holders/MarginInfoCard'
import { BasicInfoCard } from '@/components/stock/tabs/sma/MaStateRows'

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
  const [marginInfo, setMarginInfo] = useState<StockMarginInfo | null>(null)
  const [shikihoInfo, setShikihoInfo] = useState<ShikihoInfo | null>(null)
  const [loading, setLoading] = useState(true)
  const [analysisDate, setAnalysisDate] = useState<string | null>(null)
  const [analysisParamsReady, setAnalysisParamsReady] = useState(false)
  const [showActual, setShowActual] = useState(false)
  const [analysisReview, setAnalysisReview] = useState<StockAnalysisReview | null>(null)
  const [activeTab, setActiveTab] = useState<StockDetailTab>('overview')
  const [fundamentalTab, setFundamentalTab] = useState<FundamentalTab>('summary')
  // タブを押した・画面の中のリンク・戻る進むでタブが変わった後だけ、タブまで縦にも動かす（開いたときの URL のハッシュでは動かさない）
  const revealTabRef = useRef(false)
  const [summaryOutOfView, setSummaryOutOfView] = useState(false)
  // 最初の画面の「すべて見る」→ チャートのタブのステージの変遷まで動かす（動かし終えたら false）
  const [stageTimelineFocus, setStageTimelineFocus] = useState(false)
  const finishStageTimelineFocus = useCallback(() => setStageTimelineFocus(false), [])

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
    let pending = 4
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

      fetch(`/api/stock-margin/${encodeURIComponent(ticker)}`, { cache: 'no-store' })
        .then((res) => res.ok ? res.json() : null)
        .then((data) => { if (!cancelled && data) setMarginInfo(data) })
        .catch((error) => console.error('Failed to fetch stock margin:', error))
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
    let legacyFocusTimer: number | null = null
    const readTab = () => {
      const hash = window.location.hash.replace('#', '')
      const legacyQueryTab = new URLSearchParams(window.location.search).get('tab')
      if (hash === 'company' || hash === 'shikiho' || legacyQueryTab === 'company' || legacyQueryTab === 'shikiho') {
        setActiveTab('overview')
        setFundamentalTab('summary')
        const url = new URL(window.location.href)
        url.searchParams.delete('tab')
        url.hash = 'overview'
        window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
        if (legacyFocusTimer != null) window.clearTimeout(legacyFocusTimer)
        legacyFocusTimer = window.setTimeout(() => {
          document.getElementById('company-basic-info')?.scrollIntoView({ behavior: 'auto', block: 'start' })
        }, 0)
      } else if (hash === 'performance' || hash === 'financial' || hash === 'valuation' || hash === 'returns') {
        setActiveTab('fundamental')
        setFundamentalTab(hash)
      } else if (hash === 'fundamental') {
        setActiveTab('fundamental')
        setFundamentalTab('summary')
      } else if (hash === 'chart' || hash === 'scenario' || hash === 'ml' || hash === 'overview') {
        setActiveTab(hash)
      }
    }
    readTab()
    recordRecentSymbol({ market: 'JP', ticker: displayCode, name: name === '---' ? null : name })
    const onHashChange = () => {
      revealTabRef.current = true
      readTab()
    }
    window.addEventListener('hashchange', onHashChange)
    return () => {
      if (legacyFocusTimer != null) window.clearTimeout(legacyFocusTimer)
      window.removeEventListener('hashchange', onHashChange)
    }
  }, [displayCode, name])

  const selectTab = (tab: StockDetailTab) => {
    revealTabRef.current = true
    setActiveTab(tab)
    if (tab === 'fundamental') setFundamentalTab('summary')
    const url = new URL(window.location.href)
    url.hash = tab
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
  }

  const selectFundamentalTab = (tab: FundamentalTab) => {
    revealTabRef.current = true
    setActiveTab('fundamental')
    setFundamentalTab(tab)
    const url = new URL(window.location.href)
    url.hash = tab === 'summary' ? 'fundamental' : FUNDAMENTAL_HASHES[tab]
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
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

  return (
    <div className="flex min-w-0 flex-col gap-4">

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
          setStageTimelineFocus(true)
        }}
      />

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
            <StockDetailTabs active={activeTab} onSelect={selectTab} revealOnChange={revealTabRef} />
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

      {activeTab === 'overview' && (
        <OverviewWorkspace
          ticker={ticker}
          quote={quote}
          displayedQuote={displayedQuote}
          marginInfo={marginInfo}
          fallbackType={displayMarginType}
          analysisDate={analysisDate}
          analysisParamsReady={analysisParamsReady}
          loading={loading}
          classifications={{
            marketSegment: displayMarketSegment,
            sector17: displaySectorLarge,
            sector33: displaySector33,
            majorCategory: displayMajorCategory,
            subIndustry: displaySubIndustry,
          }}
          shikihoInfo={shikihoInfo}
          latestStage={latestStage}
          stageLoading={firstScreen.stage.status === 'loading'}
        />
      )}

      {activeTab === 'chart' && (
        <ChartWorkspace
          ticker={ticker}
          companyName={name === '---' ? null : name}
          analysisDate={analysisDate}
          showActual={showActual}
          focusStageTimeline={stageTimelineFocus}
          onStageTimelineFocused={finishStageTimelineFocus}
        />
      )}

      {activeTab === 'fundamental' && (
        <FundamentalWorkspace
          ticker={ticker}
          analysisDate={analysisDate}
          quote={displayedQuote}
          active={fundamentalTab}
          onSelect={selectFundamentalTab}
          revealOnChange={revealTabRef}
        />
      )}

      {activeTab === 'scenario' && (
        <>
          <ScenarioProjectionChart
            ticker={ticker}
            name={name}
            analysisDate={analysisDate}
            showActual={showActual}
            onUseLatest={() => updateAnalysisDate(null)}
          />
          <StockMovePeriods ticker={ticker} analysisDate={analysisDate} />
          <TradeScenarioNotebook
            ticker={ticker}
            name={name}
            quote={displayedQuote}
            selectedRange={null}
            context={{
              marketSegment: displayMarketSegment,
              marginType: displayMarginType,
              sector17: displaySectorLarge,
              sector33: displaySector33,
            }}
          />
        </>
      )}

      {activeTab === 'ml' && (
        <>
          <SimilarityComparisonDetail ticker={ticker} analysisDate={analysisDate} />
          <HistoricalAnalogExplorer ticker={ticker} analysisDate={analysisDate} />
          <StockMlInsights ticker={ticker} analysisDate={analysisDate} />
        </>
      )}

    </div>
  )
}

function OverviewWorkspace({
  ticker,
  quote,
  displayedQuote,
  marginInfo,
  fallbackType,
  analysisDate,
  analysisParamsReady,
  loading,
  classifications,
  shikihoInfo,
  latestStage,
  stageLoading,
}: {
  ticker: string
  quote: StockQuote | null
  displayedQuote: StockQuote | null
  marginInfo: StockMarginInfo | null
  fallbackType?: string | null
  analysisDate: string | null
  analysisParamsReady: boolean
  loading: boolean
  classifications: {
    marketSegment?: string | null
    sector17?: string | null
    sector33?: string | null
    majorCategory?: string | null
    subIndustry?: string | null
  }
  shikihoInfo: ShikihoInfo | null
  latestStage: StageEntry | null
  stageLoading: boolean
}) {
  const [physicalMomentum, setPhysicalMomentum] = useState<PhysicalMomentumResponse | null>(null)
  const [physicalMomentumLoading, setPhysicalMomentumLoading] = useState(true)

  useEffect(() => {
    const controller = new AbortController()
    const physicalUrl = buildStockDecisionSummaryUrls(ticker, analysisDate).physical
    setPhysicalMomentum(null)
    setPhysicalMomentumLoading(true)
    const requestTimer = window.setTimeout(() => {
      const hash = window.location.hash.replace('#', '')
      if (hash && hash !== 'overview' && hash !== 'company' && hash !== 'shikiho') {
        setPhysicalMomentumLoading(false)
        return
      }
      fetch(physicalUrl, { cache: 'no-store', signal: controller.signal })
        .then((response) => response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`)))
        .then((value) => {
          if (!controller.signal.aborted) setPhysicalMomentum(value as PhysicalMomentumResponse)
        })
        .catch(() => undefined)
        .finally(() => {
          if (!controller.signal.aborted) setPhysicalMomentumLoading(false)
        })
    }, 0)
    return () => {
      window.clearTimeout(requestTimer)
      controller.abort()
    }
  }, [analysisDate, ticker])

  return (
    <div className="space-y-4 md:space-y-6">
      {!loading && !quote && (
        <Notice tone="warning" role="status" title="価格データを取得できませんでした">
          J-Quants の日足が見つかりません。上場直後・コード変更・データ更新前の可能性があります。
        </Notice>
      )}
      <OverviewBasicInfoPanel
        ticker={ticker}
        quote={displayedQuote}
        marginInfo={marginInfo}
        fallbackType={fallbackType}
        analysisDate={analysisDate}
        classifications={classifications}
        physicalMomentum={physicalMomentum}
        physicalMomentumLoading={physicalMomentumLoading}
        shikihoInfo={shikihoInfo}
        loading={loading}
        latestStage={latestStage}
        stageLoading={stageLoading}
      />
      <StockDecisionSummary
        ticker={ticker}
        analysisDate={analysisDate}
        quote={displayedQuote}
        variant="overview"
        physicalMomentum={physicalMomentum}
      />
      <FinancialPerformanceTimeline ticker={ticker} analysisDate={analysisDate} />
      <StockLargeHolders ticker={ticker} analysisDate={analysisDate}
        analysisParamsReady={analysisParamsReady} />
    </div>
  )
}

function OverviewBasicInfoPanel({
  ticker,
  quote,
  marginInfo,
  fallbackType,
  analysisDate,
  classifications,
  physicalMomentum,
  physicalMomentumLoading,
  shikihoInfo,
  loading,
  latestStage,
  stageLoading,
}: {
  ticker: string
  quote: StockQuote | null
  marginInfo: StockMarginInfo | null
  fallbackType?: string | null
  analysisDate: string | null
  classifications: {
    marketSegment?: string | null
    sector17?: string | null
    sector33?: string | null
    majorCategory?: string | null
    subIndustry?: string | null
  }
  physicalMomentum: PhysicalMomentumResponse | null
  physicalMomentumLoading: boolean
  shikihoInfo: ShikihoInfo | null
  loading: boolean
  latestStage: StageEntry | null
  stageLoading: boolean
}) {
  return (
    <>
      <section id="company-basic-info" className="scroll-mt-32 overflow-hidden rounded-[var(--radius-card)] border border-[var(--color-border-default)] bg-white" aria-labelledby="company-basic-info-title">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border-soft)] px-3 py-3 sm:gap-3 sm:px-4 sm:py-3.5">
          <div className="flex items-center gap-2.5">
            <LayoutDashboard size={16} className="text-[var(--color-brand-700)]" aria-hidden="true" />
            <div>
              <h2 id="company-basic-info-title" className="text-[14px] font-bold text-[var(--color-text-primary)]">サマリー</h2>
              <div className="mt-0.5 text-[10px] font-medium text-[var(--color-text-tertiary)]">
                市場データ J-Quants / 企業情報 会社四季報CSV
              </div>
            </div>
          </div>
          <div className="font-mono text-[10px] font-medium text-[var(--color-text-tertiary)]">
            基準日 {quote?.priceDate ?? analysisDate ?? '---'}
          </div>
        </header>

        <div
          className="grid items-start gap-x-4 gap-y-3 px-3 py-3 sm:px-4 sm:py-4 xl:grid-cols-[minmax(0,1.08fr)_minmax(0,.92fr)] xl:gap-x-8"
          data-overview-basic-grid
        >
          <BasicInfoCard
            ticker={ticker}
            quote={quote}
            analysisDate={analysisDate}
            physical={physicalMomentum}
            physicalLoading={physicalMomentumLoading}
            latestStage={latestStage}
            stageLoading={stageLoading}
            embedded
            marketSnapshot={(
              <div className="min-w-0 lg:contents" data-overview-market-column>
                <MarketSnapshotCard
                  ticker={ticker}
                  marginInfo={marginInfo}
                  fallbackType={fallbackType}
                  analysisDate={analysisDate}
                  embedded
                />
              </div>
            )}
          />
        </div>

        <div className="mx-3 border-t border-[var(--color-border-soft)] py-3 sm:mx-4 sm:py-3.5">
          {analysisDate
            ? <CurrentOnlyDataNotice label="決算予定は現在情報のため、過去分析モードでは非表示にしています。" compact />
            : <EarningsCard ticker={ticker} compact />}
        </div>
        {analysisDate
          ? (
            <div className="mx-3 border-t border-[var(--color-border-soft)] py-3 sm:mx-4">
              <CurrentOnlyDataNotice label="会社四季報の数字と記事は現在情報のため、過去分析モードでは表示していません。分類は現在属性として表示しています。" compact />
            </div>
          )
          : <ShikihoOverviewSection info={shikihoInfo} loading={loading} />}
        <OverviewCompanyDetails ticker={ticker} analysisDate={analysisDate} />
      </section>
    </>
  )
}

function MarketSnapshotCard({
  ticker,
  marginInfo,
  fallbackType,
  analysisDate,
  embedded = false,
}: {
  ticker: string
  marginInfo: StockMarginInfo | null
  fallbackType?: string | null
  analysisDate: string | null
  embedded?: boolean
}) {
  const [mobileExpanded, setMobileExpanded] = useState(false)
  const latestMargin = marginInfo?.latest
  const latestMarginHistory = marginInfo?.history?.[0]
  const mobileDetailsId = `market-snapshot-details-${ticker.replace(/[^a-zA-Z0-9_-]/g, '-')}`
  return (
    <div className={embedded ? 'lg:contents' : 'card'} style={embedded ? undefined : marketSnapshotCardStyle}>
      <div className="sm:hidden">
        <div className="flex items-center gap-2">
          <strong className="text-[10px] font-black text-[var(--color-text-primary)]">市場・信用</strong>
          {analysisDate ? (
            <span className="text-[9px] font-bold text-[var(--color-text-tertiary)]">信用残は現在情報のため非表示</span>
          ) : (
            <>
              <MarginBadges
                marginType={latestMargin?.marginType ?? fallbackType}
                creditRatio={latestMargin?.creditRatio ?? null}
                shortRatio={latestMargin?.shortRatio ?? null}
                compact
              />
              <span className="ml-auto font-mono text-[9px] font-bold text-[var(--color-text-secondary)]">
                信用倍率 {latestMargin?.creditRatio == null ? '---' : `${latestMargin.creditRatio.toFixed(2)}倍`}
              </span>
            </>
          )}
        </div>
        {!analysisDate && (
          <div className="mt-1 text-[9px] font-semibold text-[var(--color-text-tertiary)]">
            基準週 {latestMargin?.asOfDate ?? latestMarginHistory?.date ?? '---'}
          </div>
        )}
      </div>
      <div className={`mt-2 border-t border-[var(--color-border-soft)] pt-2 sm:mt-0 sm:border-0 sm:pt-0 ${embedded ? 'min-w-0 lg:order-2' : ''}`}>
        <PerformanceCard ticker={ticker} embedded analysisDate={analysisDate} mobileExpanded={mobileExpanded} />
      </div>
      <button
        type="button"
        className="mt-1 flex min-h-11 w-full items-center border-t border-[var(--color-border-soft)] py-2 text-left text-[10px] font-bold text-[var(--color-brand-700)] sm:hidden"
        aria-expanded={mobileExpanded}
        aria-controls={mobileDetailsId}
        onClick={() => setMobileExpanded((current) => !current)}
      >
        その他の騰落率・信用残
        <ChevronRight size={12} className={`ml-auto transition-transform ${mobileExpanded ? 'rotate-90' : ''}`} aria-hidden="true" />
      </button>
      <div id={mobileDetailsId} className={`${mobileExpanded ? 'block' : 'hidden'} mt-1 sm:mt-0 sm:block ${embedded ? 'min-w-0 lg:order-2 lg:col-span-2' : ''}`}>
        <div style={marketSnapshotGridStyle}>
          {analysisDate
            ? <CurrentOnlyDataNotice label="信用残は現在情報のため、過去の短期判断には含めていません。" compact />
            : <MarginInfoCard info={marginInfo} fallbackType={fallbackType} embedded />}
        </div>
      </div>
    </div>
  )
}

const marketSnapshotCardStyle: CSSProperties = {
  padding: '12px',
}

const marketSnapshotGridStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '10px',
}
