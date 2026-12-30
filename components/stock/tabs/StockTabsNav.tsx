'use client'

import { useEffect, useRef } from 'react'
import { BrainCircuit, ChartCandlestick, LayoutDashboard, Landmark, NotebookPen } from 'lucide-react'
import type { StockDetailTab } from '@/components/stock/tabs/stock-tabs'
// 選んだタブを見える所へ動かす。開いたとき（URL のハッシュでタブが決まるときも）は横に並んだタブの中だけ
// （scrollIntoView は縦にも動くので、携帯で開くとページがタブまで下がり、銘柄名と終値が隠れていた）。
// タブを押した・画面の中のリンク・戻る進むで変わったときは、今までどおりタブが見える所まで縦にも動かす
function useActiveTabInView<T>(active: T, revealOnChange: { readonly current: boolean }) {
  const tabRef = useRef<HTMLButtonElement | null>(null)
  const shown = useRef(active)
  useEffect(() => {
    const tab = tabRef.current
    const changed = shown.current !== active
    shown.current = active
    if (changed && revealOnChange.current) {
      tab?.scrollIntoView({ behavior: 'auto', block: 'nearest', inline: 'center' })
      return
    }
    const strip = tab?.parentElement
    if (!tab || !strip || strip.scrollWidth <= strip.clientWidth) return
    const offset = tab.getBoundingClientRect().left - strip.getBoundingClientRect().left
    strip.scrollTo({ left: strip.scrollLeft + offset - (strip.clientWidth - tab.offsetWidth) / 2, behavior: 'auto' })
  }, [active])
  return tabRef
}

function StockDetailTabs({
  active,
  onSelect,
  revealOnChange,
}: {
  active: StockDetailTab
  onSelect: (tab: StockDetailTab) => void
  revealOnChange: { readonly current: boolean }
}) {
  const activeTabRef = useActiveTabInView(active, revealOnChange)
  const tabs = [
    { id: 'overview' as const, label: '概要', icon: LayoutDashboard },
    { id: 'chart' as const, label: 'チャート・6ステージ', icon: ChartCandlestick },
    { id: 'fundamental' as const, label: 'ファンダメンタル', icon: Landmark },
    { id: 'scenario' as const, label: 'シナリオ', icon: NotebookPen },
    { id: 'ml' as const, label: '類似・比較', icon: BrainCircuit },
  ]
  return (
    <nav className="-mb-px flex gap-1 overflow-x-auto [scrollbar-width:none]" aria-label="個別銘柄分析">
      {tabs.map((tab) => {
        const Icon = tab.icon
        return (
          <button
            key={tab.id}
            ref={active === tab.id ? activeTabRef : undefined}
            type="button"
            onClick={() => onSelect(tab.id)}
            className={`inline-flex h-11 shrink-0 items-center gap-1.5 border-b-2 px-3 text-[13px] sm:h-9 ${
              active === tab.id
                ? 'border-[var(--color-brand-800)] font-bold text-[var(--color-text-primary)]'
                : 'border-transparent font-semibold text-[var(--color-text-secondary)] hover:border-[var(--color-border-default)] hover:text-[var(--color-text-primary)]'
            }`}
            aria-current={active === tab.id ? 'page' : undefined}
          >
            <Icon size={15} aria-hidden="true" className={active === tab.id ? 'text-[var(--color-brand-700)]' : undefined} />
            {tab.label}
          </button>
        )
      })}
    </nav>
  )
}

export { useActiveTabInView, StockDetailTabs }
