'use client'

import { useCallback, useState } from 'react'
import { StockMlInsights, type StockMlSummary } from '@/components/stock/StockMlInsights'
import { KeyPoints, TabHeading } from '@/components/stock/tabs/StockTabFrame'
import { useStockTabRead } from '@/components/stock/tabs/useStockTabData'
import { buildShortTermView, ShortTermEvidencePart } from '@/components/stock/tabs/ml/ShortTermCheck'
import { PhysicalTradePlanPart } from '@/components/stock/tabs/ml/PhysicalTradePlanCards'
import { mlKeyPoints } from '@/components/stock/tabs/ml/key-points'
import type { StockTabContext } from '@/components/stock/tabs/types'
import { StageOutlookSection } from '@/components/stock/tabs/ml/StageOutlookSection'
import { stageCodeOf } from '@/lib/stock-first-screen'

/** ML予測：次の 6 ステージの見通し → 要点 → 短期チェックの根拠と条件（たたむ）→ 観察プラン → 値動きの近い銘柄・過去の ML 予測と実績 */
function MlTab({ ctx }: { ctx: StockTabContext }) {
  const { ticker, analysisDate, load } = ctx
  const physicalRead = useStockTabRead(load, 'physical')
  const similarsRead = useStockTabRead(load, 'similars')
  const loadSimilars = useCallback(() => load('similars'), [load])
  const [ml, setMl] = useState<StockMlSummary | null>(null)
  const shortTerm = buildShortTermView({
    quote: ctx.displayedQuote,
    physicalRead,
    similarsRead,
    latestStage: ctx.latestStage,
    stageLoading: ctx.firstScreen.stage.status === 'loading',
  })

  return (
    <>
      <TabHeading tab="ml" asOf={ml && !ml.unavailable ? `特徴量 ${ml.featureDate ?? '—'}・モデル学習 ${ml.modelDate ?? '—'}` : undefined} />
      <StageOutlookSection code={ctx.latestStage ? stageCodeOf(ctx.latestStage) : null} asOf={ctx.latestStage?.date ?? null} analysisDate={analysisDate} />
      <KeyPoints items={mlKeyPoints(shortTerm, ml)} />
      <ShortTermEvidencePart view={shortTerm} />
      <PhysicalTradePlanPart ticker={ticker} analysisDate={analysisDate} />
      <StockMlInsights ticker={ticker} analysisDate={analysisDate} showPhysicsPanel={false} loadSimilars={loadSimilars} showReading={false} onSummary={setMl} />
    </>
  )
}

export { MlTab }
