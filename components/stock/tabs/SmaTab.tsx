'use client'

import { SmaDynamicsSection } from '@/components/stock/sma-dynamics/SmaDynamicsSection'
import { useSmaLinkIntent } from '@/components/stock/sma-dynamics/useSmaLinkIntent'
import { PhysicsAnalysisPanel } from '@/components/stock/PhysicsAnalysisPanel'
import type { PhysicsAnalysis } from '@/lib/ml/physics-analysis'
import { TabHeading } from '@/components/stock/tabs/StockTabFrame'
import { useStockTabRead } from '@/components/stock/tabs/useStockTabData'
import { MaStateRows } from '@/components/stock/tabs/sma/MaStateRows'
import { PhysicalMomentumSection } from '@/components/stock/tabs/sma/PhysicalMomentumSection'
import type { StockTabContext } from '@/components/stock/tabs/types'

/** SMA Dynamics：MA の状態 → 物理ステータス → Physical Momentum → SMA Dynamics Lab（S4b が要点とたたむ形を足す） */
function SmaTab({ ctx }: { ctx: StockTabContext }) {
  const { ticker, analysisDate } = ctx
  const physicalRead = useStockTabRead(ctx.load, 'physical')
  const similarsRead = useStockTabRead(ctx.load, 'similars')
  const smaLinkIntent = useSmaLinkIntent(`JP:${ticker}`)
  // /api/ml/current-similars の物理ステータス（今は ML の部品の中に出ていた。米国株・商品は今のまま ML の部品の中）
  const physicsAnalysis = (similarsRead.data?.physicsAnalysis ?? null) as PhysicsAnalysis | null

  return (
    <>
      <TabHeading tab="sma" />
      <MaStateRows ticker={ticker} physicalRead={physicalRead} latestStage={ctx.latestStage} stageLoading={ctx.firstScreen.stage.status === 'loading'} />
      {physicsAnalysis && <PhysicsAnalysisPanel analysis={physicsAnalysis} />}
      <PhysicalMomentumSection load={ctx.load} />
      <SmaDynamicsSection market="JP" ticker={ticker.replace('.T', '')} name={ctx.name} analysisDate={analysisDate} linkIntent={smaLinkIntent} />
    </>
  )
}

export { SmaTab }
