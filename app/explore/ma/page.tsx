import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { Suspense } from 'react'
import { JpMonthlyMaMonitor } from '@/components/explore/ma/JpMonthlyMaMonitor'
import { UsMonthlyMaMonitor } from '@/components/explore/ma/UsMonthlyMaMonitor'
import { EXPLORE_AREA_PARAM, exploreAreaHref, parseExploreArea } from '@/components/explore/explore-links'
import { PageLoadingSkeleton } from '@/components/ui/PageLoadingSkeleton'

// 「MA 接近」: 月足 MA 監視（日本株・米国株）。古い /ma25m-monitor・/us/ma25m-monitor は next.config.ts で飛ばす。
// 条件トリガー（?mode=trigger）は後の PR で足す。

export const dynamic = 'force-dynamic'

type SearchParams = Promise<Record<string, string | string[] | undefined>>

async function maArea(searchParams: SearchParams | undefined) {
  const value = searchParams ? (await searchParams)[EXPLORE_AREA_PARAM] : undefined
  // area が 2 つあるときは先頭（/explore とヘッダーの市場の判定と同じ）
  return parseExploreArea(Array.isArray(value) ? value[0] : value)
}

export async function generateMetadata({ searchParams }: { searchParams?: SearchParams }): Promise<Metadata> {
  const us = await maArea(searchParams) === 'us'
  return {
    title: `${us ? 'US月足MA監視' : '月足MA監視'} | StockBoard`,
    description: `${us ? '米国株' : '日本株'}の月足の移動平均への接近・接触・クロスを確認します。`,
  }
}

export default async function ExploreMaPage({ searchParams }: { searchParams?: SearchParams }) {
  const area = await maArea(searchParams)
  // 商品には月足 MA 監視のデータが無い。市場の切替と同じく「条件で絞る」へ
  if (area === 'commodity') redirect(exploreAreaHref('ma', 'commodity'))
  const us = area === 'us'
  return (
    <Suspense fallback={<PageLoadingSkeleton title={`${us ? '米国株の' : ''}月足MA監視を読み込んでいます`} sections={2} />}>
      {us ? <UsMonthlyMaMonitor /> : <JpMonthlyMaMonitor />}
    </Suspense>
  )
}
