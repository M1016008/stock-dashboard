'use client'

import { SmaDynamicsSection } from '@/components/stock/sma-dynamics/SmaDynamicsSection'
import { useSmaLinkIntent } from '@/components/stock/sma-dynamics/useSmaLinkIntent'
import { PhysicsAnalysisPanel } from '@/components/stock/PhysicsAnalysisPanel'
import type { PhysicsAnalysis } from '@/lib/ml/physics-analysis'
import { FoldedPart, TabHeading, TabPart, TabParts } from '@/components/stock/tabs/StockTabFrame'
import { useStockTabRead } from '@/components/stock/tabs/useStockTabData'
import { MaStateRows } from '@/components/stock/tabs/sma/MaStateRows'
import { PhysicalMomentumSection } from '@/components/stock/tabs/sma/PhysicalMomentumSection'
import { SmaKeyPoints } from '@/components/stock/tabs/sma/SmaKeyPoints'
import type { StockTabContext } from '@/components/stock/tabs/types'

/** SMA Dynamics：要点 4 つ → MA の表（たたむ）・物理ステータス → Physical Momentum → SMA Dynamics Lab（⑤ の見本 02 案 A） */
function SmaTab({ ctx }: { ctx: StockTabContext }) {
  const { ticker, analysisDate } = ctx
  const physicalRead = useStockTabRead(ctx.load, 'physical')
  const similarsRead = useStockTabRead(ctx.load, 'similars')
  const smaLinkIntent = useSmaLinkIntent(`JP:${ticker}`)
  const stageLoading = ctx.firstScreen.stage.status === 'loading'
  // /api/ml/current-similars の物理ステータス（今は ML の部品の中に出ていた。米国株・商品は今のまま ML の部品の中）
  const physicsAnalysis = (similarsRead.data?.physicsAnalysis ?? null) as PhysicsAnalysis | null
  // 過去の日は API が物理ステータスを計算しない（/api/ml/current-similars は日付つきの時 null）
  const physicsEmptyReason = similarsRead.loading
    ? '読み込み中'
    : similarsRead.error
      ? `取得できませんでした（${similarsRead.error}）`
      : analysisDate ? '過去の日は計算していない' : '物理特徴量がそろわない'
  const latestDate = physicalRead.data?.latest?.date

  return (
    <>
      <TabHeading tab="sma" asOf={latestDate ? `${latestDate} の値` : undefined} />
      <SmaKeyPoints physicalRead={physicalRead} latestStage={ctx.latestStage} stageLoading={stageLoading} history={ctx.firstScreen.history} />
      <TabParts>
        <TabPart>
          <FoldedPart title="MA の表（傾きと終値の位置）" summary="状態の根拠・短期と長期の平均・見方が変わる条件">
            <MaStateRows physicalRead={physicalRead} latestStage={ctx.latestStage} stageLoading={stageLoading} />
          </FoldedPart>
        </TabPart>
        <TabPart><PhysicsAnalysisPanel analysis={physicsAnalysis} emptyReason={physicsEmptyReason} /></TabPart>
        <TabPart full><PhysicalMomentumSection load={ctx.load} /></TabPart>
        <TabPart full>
          <SmaDynamicsSection market="JP" ticker={ticker.replace('.T', '')} name={ctx.name} analysisDate={analysisDate} linkIntent={smaLinkIntent} />
        </TabPart>
      </TabParts>
    </>
  )
}

export { SmaTab }
