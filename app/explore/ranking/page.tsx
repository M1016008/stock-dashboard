import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { Suspense } from 'react'
import { PeriodExplorerClient } from './PeriodExplorerClient'
import { EXPLORE_AREA_PARAM, exploreAreaHref, parseExploreArea } from '@/components/explore/explore-links'
import { PageLoadingSkeleton } from '@/components/ui/PageLoadingSkeleton'
import { getPeriodExplorerCalendar } from '@/lib/server/period-explorer-read-model'

export const dynamic = 'force-dynamic'

type SearchParams = Promise<Record<string, string | string[] | undefined>>

async function rankingArea(searchParams: SearchParams | undefined) {
  const value = searchParams ? (await searchParams)[EXPLORE_AREA_PARAM] : undefined
  return parseExploreArea(typeof value === 'string' ? value : null)
}

export async function generateMetadata({ searchParams }: { searchParams?: SearchParams }): Promise<Metadata> {
  const us = await rankingArea(searchParams) === 'us'
  return {
    title: `${us ? 'US期間ランキング' : '期間ランキング'} | StockBoard`,
    description: `任意期間の値動き、6ステージ、MA、流動性、${us ? 'SEC分類を横断して米国株' : '業種を横断して銘柄'}を探索します。`,
  }
}

export default async function ExploreRankingPage({ searchParams }: { searchParams?: SearchParams }) {
  const area = await rankingArea(searchParams)
  // 商品にはランキングのデータが無い。市場の切替と同じく「条件で絞る」へ
  if (area === 'commodity') redirect(exploreAreaHref('ranking', 'commodity'))
  const market = area === 'us' ? 'US' : 'JP'
  const dates = await getPeriodExplorerCalendar(market)
  const defaultTo = dates.at(-1) ?? ''
  const defaultFrom = dates[Math.max(0, dates.length - 20)] ?? defaultTo
  return (
    <Suspense fallback={<PageLoadingSkeleton title={`${market === 'US' ? 'US' : ''}期間ランキングを読み込んでいます`} sections={2} />}>
      <PeriodExplorerClient market={market} calendarDates={dates} defaultFrom={defaultFrom} defaultTo={defaultTo} />
    </Suspense>
  )
}
