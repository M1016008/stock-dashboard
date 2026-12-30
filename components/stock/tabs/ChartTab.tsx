'use client'

import { useCallback, useEffect, useState } from 'react'
import { CandlestickChart } from '@/components/charts/CandlestickChart'
import { StageTimeline, type StageTimelineSnapshot } from '@/components/stock/StageTimeline'
import { TechnicalChartSnapshot, useChartHeight } from '@/components/stock/TechnicalChartSnapshot'
import { Ma25mMonitorSummary } from '@/components/stock/Ma25mMonitorSummary'
import { PerformanceCard } from '@/components/stock/PerformanceCard'
import { ChartMarketRows, TechnicalSnapshotGuide } from '@/components/stock/tabs/chart/ChartParts'
import { TabHeading, TabPart, TabParts } from '@/components/stock/tabs/StockTabFrame'
import { momentumSnapshotFromRead, useStockTabRead } from '@/components/stock/tabs/useStockTabData'
import type { StockTabContext } from '@/components/stock/tabs/types'

/** 2年足：チャート（現在の技術構造つき）→ ステージの変遷（B2）→ 月足 MA → 52週・市場データ・騰落 → 指標の見方 */
function ChartTab({ ctx }: { ctx: StockTabContext }) {
  const { ticker, analysisDate, showActual, focus, onFocused } = ctx
  const [stageSnapshot, setStageSnapshot] = useState<StageTimelineSnapshot>({
    status: 'loading',
    date: null,
    stages: null,
    message: null,
  })
  // 運動量は SMA Dynamics の Physical Momentum と同じ 1 回の読み（親の useStockTabData）から作る
  const momentumSnapshot = momentumSnapshotFromRead(useStockTabRead(ctx.load, 'physical'))
  const handleStageSnapshot = useCallback((snapshot: StageTimelineSnapshot) => {
    setStageSnapshot(snapshot)
  }, [])

  useEffect(() => {
    setStageSnapshot({ status: 'loading', date: null, stages: null, message: null })
  }, [analysisDate, ticker])

  // 「すべて見る」から来たとき：開いてすぐと、変遷を読み終えたとき（上の欄の高さが変わる）に動かす
  useEffect(() => {
    if (focus !== 'stage-timeline') return
    const target = document.getElementById('stage-timeline')
    target?.scrollIntoView({ block: 'start' })
    // キーボード・読み上げの位置も変遷へ動かす
    target?.focus({ preventScroll: true })
    if (stageSnapshot.status !== 'loading') onFocused()
  }, [focus, onFocused, stageSnapshot.status])

  const chartHeight = useChartHeight()

  return (
    <>
      <TabHeading tab="chart" />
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

      <TabParts>
        <TabPart><ChartMarketRows quote={ctx.displayedQuote} /></TabPart>
        <TabPart><PerformanceCard ticker={ticker} analysisDate={analysisDate} /></TabPart>
      </TabParts>

      <TechnicalSnapshotGuide momentum={momentumSnapshot} />
    </>
  )
}

export { ChartTab }
