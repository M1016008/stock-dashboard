import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { Suspense } from 'react'
import { JpMonthlyMaMonitor } from '@/components/explore/ma/JpMonthlyMaMonitor'
import { UsMonthlyMaMonitor } from '@/components/explore/ma/UsMonthlyMaMonitor'
import { JpTriggerDiscovery } from '@/components/explore/trigger/JpTriggerDiscovery'
import { UsTriggerDiscovery } from '@/components/explore/trigger/UsTriggerDiscovery'
import {
  EXPLORE_AREA_PARAM, EXPLORE_VIEW_PARAM, exploreAreaHref, parseExploreArea, parseExploreMaView,
} from '@/components/explore/explore-links'
import { PageLoadingSkeleton } from '@/components/ui/PageLoadingSkeleton'

// 「MA 接近」: 月足 MA 監視と、?view=trigger の条件トリガー（日本株・米国株）。
// 古い /ma25m-monitor・/us/ma25m-monitor・/trigger-discovery・/us/trigger-discovery は next.config.ts で飛ばす。

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'

type SearchParams = Promise<Record<string, string | string[] | undefined>>

async function maScreen(searchParams: SearchParams | undefined) {
  const params = searchParams ? await searchParams : {}
  // 同じ名前が 2 つあるときは先頭（/explore とヘッダーの市場の判定と同じ）
  const first = (value: string | string[] | undefined) => Array.isArray(value) ? value[0] : value
  return {
    area: parseExploreArea(first(params[EXPLORE_AREA_PARAM])),
    view: parseExploreMaView(first(params[EXPLORE_VIEW_PARAM])),
  }
}

const TITLES = {
  monthly: {
    jp: { title: '月足MA監視', description: '日本株の月足の移動平均への接近・接触・クロスを確認します。' },
    us: { title: 'US月足MA監視', description: '米国株の月足の移動平均への接近・接触・クロスを確認します。' },
  },
  trigger: {
    jp: { title: '条件トリガー', description: '月足・2週足移動平均への接近を日本株全体から探索し、6軸Stageと比較します。' },
    us: { title: 'US条件トリガー', description: '上向きの月足・2週足移動平均へ上から近づく米国株を探し、ミニチャートと6ステージで比較します。' },
  },
} as const

export async function generateMetadata({ searchParams }: { searchParams?: SearchParams }): Promise<Metadata> {
  const { area, view } = await maScreen(searchParams)
  const { title, description } = TITLES[view][area === 'us' ? 'us' : 'jp']
  return { title: `${title} | StockBoard`, description }
}

export default async function ExploreMaPage({ searchParams }: { searchParams?: SearchParams }) {
  const { area, view } = await maScreen(searchParams)
  // 商品には月足 MA 監視・条件トリガーのデータが無い。市場の切替と同じく「条件で絞る」へ
  if (area === 'commodity') redirect(exploreAreaHref('ma', 'commodity'))
  const us = area === 'us'
  if (view === 'trigger') {
    return (
      <Suspense fallback={<PageLoadingSkeleton title={`${us ? 'US' : ''}条件トリガーを読み込んでいます`} sections={2} />}>
        {us ? <UsTriggerDiscovery /> : <JpTriggerDiscovery />}
      </Suspense>
    )
  }
  return (
    <Suspense fallback={<PageLoadingSkeleton title={`${us ? '米国株の' : ''}月足MA監視を読み込んでいます`} sections={2} />}>
      {us ? <UsMonthlyMaMonitor /> : <JpMonthlyMaMonitor />}
    </Suspense>
  )
}
