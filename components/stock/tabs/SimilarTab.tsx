'use client'

import { SimilarityComparisonDetail } from '@/components/stock/SimilarityComparisonDetail'
import { HistoricalAnalogExplorer } from '@/components/stock/HistoricalAnalogExplorer'
import { TabHeading } from '@/components/stock/tabs/StockTabFrame'
import type { StockTabContext } from '@/components/stock/tabs/types'

/** 類似局面：同業・財務の比較 → 過去の近い局面（S4d が要点を足す） */
function SimilarTab({ ctx }: { ctx: StockTabContext }) {
  return (
    <>
      <TabHeading tab="similar" />
      <SimilarityComparisonDetail ticker={ctx.ticker} analysisDate={ctx.analysisDate} />
      <HistoricalAnalogExplorer ticker={ctx.ticker} analysisDate={ctx.analysisDate} />
    </>
  )
}

export { SimilarTab }
