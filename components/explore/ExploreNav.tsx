// components/explore/ExploreNav.tsx
// 「銘柄探索」の 4 つのタブと市場の切替。各画面の PageTitle の下に置く（CommodityNav と同じ置き方）。

import { Bookmark, CalendarRange, Grid3x3, List, ListFilter, Radar } from 'lucide-react'
import { ViewTabs } from '@/components/ui/ViewTabs'
import {
  EXPLORE_AREAS, EXPLORE_TABS, exploreAreaHref, exploreTabHref, exploreViewHref,
  type ExploreArea, type ExploreTab, type ExploreView,
} from './explore-links'

const TAB_ICONS = { screen: ListFilter, ranking: CalendarRange, ma: Radar, saved: Bookmark } as const

function unavailableTitle(tab: ExploreTab, area: ExploreArea): string {
  if (tab === 'saved') return '保存した条件の一覧は準備中です'
  return `${EXPLORE_AREAS.find((item) => item.area === area)!.label}の${EXPLORE_TABS.find((item) => item.tab === tab)!.label}はありません`
}

const VIEWS = [
  { view: 'list', label: '一覧で絞る', icon: List },
  { view: 'matrix', label: 'ステージ行列で選ぶ', icon: Grid3x3 },
] as const

export function ExploreNav({ tab, area, view = 'list' }: { tab: ExploreTab; area: ExploreArea; view?: ExploreView }) {
  return (
    <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-2">
      <ViewTabs
        label="銘柄探索"
        current={tab}
        items={EXPLORE_TABS.map((item) => {
          const href = exploreTabHref(item.tab, area)
          const Icon = TAB_ICONS[item.tab]
          return {
            key: item.tab,
            label: item.label,
            icon: <Icon size={14} aria-hidden />,
            href: href ?? undefined,
            disabled: href == null,
            title: href == null ? unavailableTitle(item.tab, area) : undefined,
          }
        })}
      />
      <ViewTabs
        label="市場"
        current={area}
        items={EXPLORE_AREAS.map((item) => ({ key: item.area, label: item.label, href: exploreAreaHref(tab, item.area, view) }))}
      />
      {tab === 'screen' && (
        <ViewTabs
          label="見せ方"
          current={view}
          items={VIEWS.map((item) => {
            const href = exploreViewHref(area, item.view)
            const Icon = item.icon
            return {
              key: item.view,
              label: item.label,
              icon: <Icon size={14} aria-hidden />,
              href: href ?? undefined,
              disabled: href == null,
              title: href == null ? '商品のステージ行列はありません' : undefined,
            }
          })}
        />
      )}
    </div>
  )
}
