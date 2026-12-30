'use client'

import { StockLargeHolders } from '@/components/large-holders/StockLargeHolders'
import { TabHeading } from '@/components/stock/tabs/StockTabFrame'
import { CurrentOnlyDataNotice } from '@/components/stock/tabs/shared'
import { useStockTabRead } from '@/components/stock/tabs/useStockTabData'
import { MarginInfoCard } from '@/components/stock/tabs/holders/MarginInfoCard'
import type { StockTabContext } from '@/components/stock/tabs/types'

/** 大口投資家：信用取引（週次）→ 大口保有（S4c が要点を足す） */
function HoldersTab({ ctx }: { ctx: StockTabContext }) {
  const { ticker, analysisDate } = ctx
  const marginRead = useStockTabRead(ctx.load, 'margin')

  return (
    <>
      <TabHeading tab="holders" />
      {analysisDate
        ? <CurrentOnlyDataNotice label="信用残は現在情報のため、過去の短期判断には含めていません。" />
        : <MarginInfoCard info={marginRead.data} fallbackType={ctx.marginType} />}
      <StockLargeHolders ticker={ticker} analysisDate={analysisDate}
        analysisParamsReady={ctx.analysisParamsReady} />
    </>
  )
}

export { HoldersTab }
