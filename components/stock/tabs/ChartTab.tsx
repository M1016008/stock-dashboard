'use client'

import { useCallback, useEffect, useState } from 'react'
import { CandlestickChart } from '@/components/charts/CandlestickChart'
import { StageTimeline, type StageTimelineSnapshot } from '@/components/stock/StageTimeline'
import { SmaDynamicsSection } from '@/components/stock/sma-dynamics/SmaDynamicsSection'
import { useSmaLinkIntent } from '@/components/stock/sma-dynamics/useSmaLinkIntent'
import { TechnicalChartSnapshot, useChartHeight } from '@/components/stock/TechnicalChartSnapshot'
import { EMPTY_MOMENTUM_SNAPSHOT, type TechnicalMomentumSnapshot } from '@/components/stock/technical-view'
import { Ma25mMonitorSummary } from '@/components/stock/Ma25mMonitorSummary'
import { TechnicalSnapshotGuide } from '@/components/stock/tabs/chart/ChartParts'
import { PhysicalMomentumSection } from '@/components/stock/tabs/sma/PhysicalMomentumSection'
function ChartWorkspace({
  ticker,
  companyName,
  analysisDate,
  showActual,
  focusStageTimeline,
  onStageTimelineFocused,
}: {
  ticker: string
  companyName: string | null
  analysisDate: string | null
  showActual: boolean
  focusStageTimeline: boolean
  onStageTimelineFocused: () => void
}) {
  const [stageSnapshot, setStageSnapshot] = useState<StageTimelineSnapshot>({
    status: 'loading',
    date: null,
    stages: null,
    message: null,
  })
  const [momentumSnapshot, setMomentumSnapshot] = useState<TechnicalMomentumSnapshot>({
    ...EMPTY_MOMENTUM_SNAPSHOT,
    status: 'loading',
    message: null,
  })
  const handleStageSnapshot = useCallback((snapshot: StageTimelineSnapshot) => {
    setStageSnapshot(snapshot)
  }, [])
  const handleMomentumSnapshot = useCallback((snapshot: TechnicalMomentumSnapshot) => {
    setMomentumSnapshot(snapshot)
  }, [])

  useEffect(() => {
    setStageSnapshot({ status: 'loading', date: null, stages: null, message: null })
    setMomentumSnapshot({ ...EMPTY_MOMENTUM_SNAPSHOT, status: 'loading', message: null })
  }, [analysisDate, ticker])

  // 「すべて見る」から来たとき：開いてすぐと、変遷を読み終えたとき（上の欄の高さが変わる）に動かす
  useEffect(() => {
    if (!focusStageTimeline) return
    const target = document.getElementById('stage-timeline')
    target?.scrollIntoView({ block: 'start' })
    // キーボード・読み上げの位置も変遷へ動かす
    target?.focus({ preventScroll: true })
    if (stageSnapshot.status !== 'loading') onStageTimelineFocused()
  }, [focusStageTimeline, onStageTimelineFocused, stageSnapshot.status])

  const chartHeight = useChartHeight()
  const smaLinkIntent = useSmaLinkIntent(`JP:${ticker}`)

  // 読み順: 現在の状態(結論) → チャート → 根拠(MA・スコア・Stage) → SMAダイナミクス → Stage変遷 → 月足MA → Physical Momentum → 指標の見方
  return (
    <div className="space-y-3 pb-6 sm:space-y-4" aria-label="チャート・6ステージ分析">
      <section className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--color-border-default)] bg-white" aria-labelledby="main-chart-title" data-section="Price &amp; moving averages">
        <TechnicalChartSnapshot
          market="JP"
          stage={stageSnapshot}
          momentum={momentumSnapshot}
          analysisDate={analysisDate}
          chart={(
            <>
              <h2 id="main-chart-title" className="m-0 mb-2 text-[14px] font-bold text-[var(--color-text-primary)]">価格と移動平均</h2>
              <CandlestickChart
                ticker={ticker}
                interval="D"
                height={chartHeight}
                historyPeriod="all"
                showTwoYearLines
                showTimeframeSelector
                toolbarVariant="segmented"
                summaryVariant="strip"
                maLinesByInterval={{ M: [3, 5, 10, 15, 20, 25] }}
                analysisDate={analysisDate}
                revealAfterAnalysis={showActual}
              />
            </>
          )}
        />
      </section>

      <SmaDynamicsSection market="JP" ticker={ticker.replace('.T', '')} name={companyName} analysisDate={analysisDate} linkIntent={smaLinkIntent} />

      <div id="stage-timeline" tabIndex={-1} className="outline-none min-[1440px]:scroll-mt-[180px]">
        <StageTimeline
          ticker={ticker}
          analysisDate={analysisDate}
          onSnapshotChange={handleStageSnapshot}
        />
      </div>

      <div id="chart-long-term" className="scroll-mt-28">
        <Ma25mMonitorSummary ticker={ticker} analysisDate={analysisDate} />
      </div>

      <PhysicalMomentumSection
        ticker={ticker}
        analysisDate={analysisDate}
        onSnapshotChange={handleMomentumSnapshot}
      />

      <TechnicalSnapshotGuide momentum={momentumSnapshot} />
    </div>
  )
}

export { ChartWorkspace }
