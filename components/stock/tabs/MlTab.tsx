'use client'

import { useCallback } from 'react'
import { StockMlInsights } from '@/components/stock/StockMlInsights'
import { TabHeading } from '@/components/stock/tabs/StockTabFrame'
import { useStockTabRead } from '@/components/stock/tabs/useStockTabData'
import { ShortTermCheck } from '@/components/stock/tabs/ml/ShortTermCheck'
import { PhysicalTradePlanPart } from '@/components/stock/tabs/ml/PhysicalTradePlanCards'
import type { StockTabContext } from '@/components/stock/tabs/types'

/** ML予測：短期チェック → 観察プラン → 値動きの近い銘柄・過去の ML 予測（S4d が要点と「—」を足す） */
function MlTab({ ctx }: { ctx: StockTabContext }) {
  const { ticker, analysisDate, load } = ctx
  const physicalRead = useStockTabRead(load, 'physical')
  const similarsRead = useStockTabRead(load, 'similars')
  const loadSimilars = useCallback(() => load('similars'), [load])

  return (
    <>
      <TabHeading tab="ml" />
      <ShortTermCheck
        ticker={ticker}
        quote={ctx.displayedQuote}
        physicalRead={physicalRead}
        similarsRead={similarsRead}
        latestStage={ctx.latestStage}
        stageLoading={ctx.firstScreen.stage.status === 'loading'}
      />
      <PhysicalTradePlanPart ticker={ticker} analysisDate={analysisDate} />
      <StockMlInsights ticker={ticker} analysisDate={analysisDate} showPhysicsPanel={false} loadSimilars={loadSimilars} />
    </>
  )
}

export { MlTab }
