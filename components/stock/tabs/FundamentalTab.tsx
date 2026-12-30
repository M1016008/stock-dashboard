'use client'

import { useEffect, useState } from 'react'
import { ChevronRight, FileSearch, LayoutDashboard, Landmark, Scale, TrendingUp, WalletCards } from 'lucide-react'
import { StockDecisionSummary } from '@/components/stock/StockDecisionSummary'
import { FinancialPerformanceDetail } from '@/components/stock/FinancialPerformanceDetail'
import { FinancialDetail } from '@/components/stock/FinancialDetail'
import { ValuationDetail } from '@/components/stock/ValuationDetail'
import { ShareholderReturnsDetail } from '@/components/stock/ShareholderReturnsDetail'
import { CompanyInformationDetail } from '@/components/stock/CompanyInformationDetail'
import type { StockQuote } from '@/types/stock'
import type { FundamentalTab } from '@/components/stock/tabs/stock-tabs'
import type { StockTabContext } from '@/components/stock/tabs/types'
import { TabHeading } from '@/components/stock/tabs/StockTabFrame'
import { useActiveTabInView } from '@/components/stock/tabs/StockTabsNav'

function FundamentalWorkspace({
  ticker,
  analysisDate,
  quote,
  active,
  onSelect,
  revealOnChange,
}: {
  ticker: string
  analysisDate: string | null
  quote: StockQuote | null
  active: FundamentalTab
  onSelect: (tab: FundamentalTab) => void
  revealOnChange: { readonly current: boolean }
}) {
  const activeTabRef = useActiveTabInView(active, revealOnChange)
  const tabs = [
    { id: 'summary' as const, label: 'サマリー', icon: LayoutDashboard },
    { id: 'performance' as const, label: '業績', icon: TrendingUp },
    { id: 'financial' as const, label: '財務', icon: Landmark },
    { id: 'valuation' as const, label: 'バリュエーション', icon: Scale },
    { id: 'returns' as const, label: '株主還元', icon: WalletCards },
  ]

  return (
    <section className="flex min-w-0 flex-col gap-4 pb-2" aria-labelledby="fundamental-workspace-title">
      <div className="flex flex-col gap-3">
        <header className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
          <div className="min-w-0">
            <h2 id="fundamental-workspace-title" className="text-[17px] font-bold text-[var(--color-text-primary)]">ファンダメンタル</h2>
            <p className="mt-1 text-[12px] text-[var(--color-text-secondary)]">サマリーで現在地 → 業績・財務の根拠 → 株価の位置 → 株主還元の順に確認します。</p>
          </div>
          <span className="font-mono text-[12px] tabular-nums text-[var(--color-text-tertiary)]">基準日 {analysisDate ?? quote?.priceDate ?? '---'}</span>
        </header>
        {/* 二段目のナビは segmented (ViewTabs と同じ見た目)。一段目の下線タブと役割を分ける */}
        <nav className="view-tabs self-start" aria-label="ファンダメンタル分析" role="tablist">
          {tabs.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              ref={active === id ? activeTabRef : undefined}
              type="button"
              onClick={() => onSelect(id)}
              className="view-tab h-11 sm:h-9"
              role="tab"
              aria-selected={active === id}
              data-active={active === id}
            >
              <Icon size={14} aria-hidden="true" />
              {label}
            </button>
          ))}
        </nav>
      </div>

      {active === 'summary' && (
        <StockDecisionSummary
          ticker={ticker}
          analysisDate={analysisDate}
          quote={quote}
          variant="fundamental"
          onSelectFundamentalTab={onSelect}
        />
      )}
      {active === 'performance' && (
        <FinancialPerformanceDetail ticker={ticker} analysisDate={analysisDate} />
      )}
      {active === 'financial' && <FinancialDetail ticker={ticker} analysisDate={analysisDate} />}
      {active === 'valuation' && <ValuationDetail ticker={ticker} analysisDate={analysisDate} />}
      {active === 'returns' && <ShareholderReturnsDetail ticker={ticker} analysisDate={analysisDate} />}
    </section>
  )
}

function OverviewCompanyDetails({ ticker, analysisDate, initiallyExpanded = false }: { ticker: string; analysisDate: string | null; initiallyExpanded?: boolean }) {
  const [expanded, setExpanded] = useState(initiallyExpanded)
  return (
    <>
      <section className="mx-3 overflow-hidden border-t border-[var(--color-border-soft)] sm:mx-4" aria-label="EDINET企業情報詳細">
        <button
          type="button"
          className="flex min-h-11 w-full items-center gap-3 py-2.5 text-left hover:bg-[var(--color-surface-subtle)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-brand-700)]"
          aria-expanded={expanded}
          aria-controls="overview-company-details"
          onClick={() => setExpanded((current) => !current)}
        >
          <FileSearch size={15} className="shrink-0 text-[var(--color-brand-700)]" aria-hidden="true" />
          <span className="min-w-0">
            <strong className="block text-[12px] font-bold text-[var(--color-text-primary)]">EDINET企業情報</strong>
            <span className="mt-0.5 block text-[10px] font-medium text-[var(--color-text-tertiary)]">
              事業・セグメント・従業員・役員・株主情報を法定開示で確認
            </span>
          </span>
          <span className="ml-auto shrink-0 text-[10px] font-bold text-[var(--color-brand-700)]">
            {expanded ? '閉じる' : '詳細を見る'}
          </span>
          <ChevronRight size={14} className={`shrink-0 transition-transform ${expanded ? 'rotate-90' : ''}`} aria-hidden="true" />
        </button>
      </section>
      {expanded && (
        <div id="overview-company-details">
          <CompanyInformationDetail ticker={ticker} analysisDate={analysisDate} />
        </div>
      )}
    </>
  )
}

/** 財務：5 つの切り替え（サブタブの状態は親）→ 会社情報（EDINET、一番下）。S4c が要点と四季報サマリーを足す */
function FundamentalTabBody({ ctx }: { ctx: StockTabContext }) {
  const { ticker, analysisDate, focus, onFocused } = ctx

  // 古い #company・?tab=company から来たとき：会社情報を開いて動かす
  useEffect(() => {
    if (focus !== 'company') return
    document.getElementById('company-info')?.scrollIntoView({ behavior: 'auto', block: 'start' })
    onFocused()
  }, [focus, onFocused])

  return (
    <>
      <TabHeading tab="fundamental" />
      <FundamentalWorkspace
        ticker={ticker}
        analysisDate={analysisDate}
        quote={ctx.displayedQuote}
        active={ctx.fundamentalTab}
        onSelect={ctx.selectFundamentalTab}
        revealOnChange={ctx.revealOnChange}
      />
      <section id="company-info" className="scroll-mt-32 overflow-hidden rounded-[var(--radius-card)] border border-[var(--color-border-default)] bg-white">
        <OverviewCompanyDetails ticker={ticker} analysisDate={analysisDate} initiallyExpanded={focus === 'company'} />
      </section>
    </>
  )
}

export { FundamentalTabBody }
