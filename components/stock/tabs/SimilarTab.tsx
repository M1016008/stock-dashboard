'use client'

import { useState } from 'react'
import { SimilarityComparisonDetail, type SimilarityComparisonSummary } from '@/components/stock/SimilarityComparisonDetail'
import { HistoricalAnalogExplorer, type HistoricalAnalogSummary } from '@/components/stock/HistoricalAnalogExplorer'
import { KeyPoints, TabHeading } from '@/components/stock/tabs/StockTabFrame'
import { similarKeyPoints } from '@/components/stock/tabs/ml/key-points'
import type { StockTabContext } from '@/components/stock/tabs/types'

/** 類似局面：要点 → 同業・財務の比較 → 過去の近い局面 */
function SimilarTab({ ctx }: { ctx: StockTabContext }) {
  const [peer, setPeer] = useState<SimilarityComparisonSummary | null>(null)
  const [analog, setAnalog] = useState<HistoricalAnalogSummary | null>(null)
  return (
    <>
      <TabHeading tab="similar" />
      <KeyPoints items={similarKeyPoints(peer, analog)} />
      <SimilarityComparisonDetail ticker={ctx.ticker} analysisDate={ctx.analysisDate} showSummaryCounts={false} onSummary={setPeer} />
      <HistoricalAnalogExplorer ticker={ctx.ticker} analysisDate={ctx.analysisDate} showSummaryCounts={false} onSummary={setAnalog} />
    </>
  )
}

export { SimilarTab }
