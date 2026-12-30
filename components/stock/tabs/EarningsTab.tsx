'use client'

import { useEffect } from 'react'
import { EarningsCard } from '@/components/stock/EarningsCard'
import { FinancialPerformanceTimeline } from '@/components/stock/FinancialPerformanceTimeline'
import { TabHeading } from '@/components/stock/tabs/StockTabFrame'
import { CurrentOnlyDataNotice } from '@/components/stock/tabs/shared'
import { ShikihoOverviewSection } from '@/components/stock/tabs/shikiho/ShikihoParts'
import type { StockTabContext } from '@/components/stock/tabs/types'

/** 決算・材料：次回決算と四季報 → 業績タイムライン（S4c が要点とたたむ形を足す） */
function EarningsTab({ ctx }: { ctx: StockTabContext }) {
  const { ticker, analysisDate, focus, onFocused } = ctx

  // 古い #shikiho・?tab=shikiho から来たとき：四季報の記事まで動かす
  useEffect(() => {
    if (focus !== 'shikiho') return
    document.getElementById('stock-shikiho')?.scrollIntoView({ behavior: 'auto', block: 'start' })
    onFocused()
  }, [focus, onFocused])

  return (
    <>
      <TabHeading tab="earnings" />
      <section id="stock-shikiho" className="scroll-mt-32 overflow-hidden rounded-[var(--radius-card)] border border-[var(--color-border-default)] bg-white" aria-label="決算予定と会社四季報">
        <div className="px-3 py-3 sm:px-4 sm:py-3.5">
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
          : <ShikihoOverviewSection info={ctx.shikihoInfo} loading={ctx.loading} />}
      </section>
      <FinancialPerformanceTimeline ticker={ticker} analysisDate={analysisDate} />
    </>
  )
}

export { EarningsTab }
