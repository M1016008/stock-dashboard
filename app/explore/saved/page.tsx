import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { SavedConditionsClient } from '@/components/explore/saved/SavedConditionsClient'
import { EXPLORE_AREA_PARAM, exploreAreaHref, parseExploreArea } from '@/components/explore/explore-links'

// 「銘柄探索 › 保存した条件」。市場は ?area=jp|us（商品は保存する画面が無いので「条件で絞る」へ）。

export const dynamic = 'force-dynamic'

type SearchParams = Promise<Record<string, string | string[] | undefined>>

async function savedArea(searchParams: SearchParams | undefined) {
  const value = searchParams ? (await searchParams)[EXPLORE_AREA_PARAM] : undefined
  // 重なった area は先頭を使う（ヘッダーの市場の切替と同じ）
  return parseExploreArea(Array.isArray(value) ? value[0] : value)
}

export async function generateMetadata({ searchParams }: { searchParams?: SearchParams }): Promise<Metadata> {
  const us = await savedArea(searchParams) === 'us'
  return {
    title: `${us ? 'US保存した条件' : '保存した条件'} | StockBoard`,
    description: `${us ? '米国株の' : ''}スクリーナー・条件トリガーで保存した条件を一覧にします。`,
  }
}

export default async function ExploreSavedPage({ searchParams }: { searchParams?: SearchParams }) {
  const area = await savedArea(searchParams)
  if (area === 'commodity') redirect(exploreAreaHref('saved', 'commodity'))
  return <SavedConditionsClient area={area} />
}
