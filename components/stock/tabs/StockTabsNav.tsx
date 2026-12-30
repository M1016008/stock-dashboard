'use client'

import { useEffect, useRef } from 'react'
import { STOCK_TABS, type StockTabId } from '@/components/stock/tabs/stock-tabs'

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

/** 8 つのタブ。携帯は 1 行で横に動かし、右端を薄くして「›」を置く（続きがあると分かるように、オーナー 12/29） */
function StockTabsNav({
  active,
  onSelect,
  revealOnChange,
}: {
  active: StockTabId
  onSelect: (tab: StockTabId) => void
  revealOnChange: { readonly current: boolean }
}) {
  const activeTabRef = useActiveTabInView(active, revealOnChange)
  return (
    <div className="relative max-md:after:pointer-events-none max-md:after:absolute max-md:after:inset-y-0 max-md:after:right-0 max-md:after:w-10 max-md:after:bg-[linear-gradient(to_right,rgba(255,255,255,0),#fff)] max-md:after:content-['']">
      <div className="-mb-px flex gap-0.5 overflow-x-auto [scrollbar-width:none] max-md:pr-6 [&::-webkit-scrollbar]:hidden" role="tablist" aria-label="詳しい情報">
        {STOCK_TABS.map((tab) => (
          <button
            key={tab.id}
            id={`stock-tab-${tab.id}`}
            ref={active === tab.id ? activeTabRef : undefined}
            type="button"
            role="tab"
            aria-selected={active === tab.id}
            aria-controls="stock-tab-panel"
            onClick={() => onSelect(tab.id)}
            className={`inline-flex h-11 shrink-0 items-center whitespace-nowrap border-b-[3px] px-3 text-[13px] ${
              active === tab.id
                ? 'border-[var(--color-brand-800)] font-bold text-[var(--color-text-primary)]'
                : 'border-transparent font-semibold text-[var(--color-text-secondary)] hover:border-[var(--color-border-default)] hover:text-[var(--color-text-primary)]'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <span aria-hidden="true" className="pointer-events-none absolute right-1 top-1/2 z-[1] -translate-y-1/2 text-[16px] text-[var(--color-text-tertiary)] md:hidden">›</span>
    </div>
  )
}

export { useActiveTabInView, StockTabsNav }
