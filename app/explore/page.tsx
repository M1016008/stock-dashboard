import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { Suspense } from 'react'
import HexStageMapView from '@/components/hex/HexStageMapView'
import { CommodityScreener } from '@/components/commodities/CommodityScreener'
import { ExploreNav } from '@/components/explore/ExploreNav'
import {
  EXPLORE_AREA_PARAM, EXPLORE_VIEW_PARAM, exploreViewHref, parseExploreArea, parseExploreView,
  type ExploreArea, type ExploreView,
} from '@/components/explore/explore-links'
import { PageTitle } from '@/components/layout/PageTitle'
import { UsDataCoverageStrip } from '@/components/us/UsDataCoverageStrip'
import { UsScreenerClient } from '@/components/us/UsScreenerClient'
import { getUniverseFilterMeta, parseUniverseFilter } from '@/lib/market-universe'
import { getUsDashboardAsOfState } from '@/lib/queries/dashboard-as-of'

// 「銘柄探索 › 条件で絞る」。市場は ?area=jp|us|commodity、見せ方は ?view=matrix（ステージ行列）。
// 日本株の一覧はまだ /screener にある（PR 9 で移す）。

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'

type SearchParams = Record<string, string | string[] | undefined>

function first(value: string | string[] | undefined): string | null {
  return Array.isArray(value) ? value[0] ?? null : value ?? null
}

function screenOf(params: SearchParams): { area: ExploreArea; view: ExploreView } {
  return { area: parseExploreArea(first(params[EXPLORE_AREA_PARAM])), view: parseExploreView(first(params[EXPLORE_VIEW_PARAM])) }
}

const TITLES: Record<ExploreArea, Record<ExploreView, { title: string; description: string }>> = {
  jp: {
    list: { title: 'スクリーナー', description: '日本株を条件で絞り込みます。' },
    matrix: { title: 'ステージスクリーナー', description: '日足・週足・月足のHEXステージ行列から銘柄を絞り込む' },
  },
  us: {
    list: { title: 'USスクリーナー', description: '米国株のステージ、移動平均、価格変化を条件で絞り込みます。' },
    matrix: { title: 'USステージスクリーナー', description: '米国株を日足・週足・月足のHEXステージ行列から絞り込みます。' },
  },
  commodity: {
    list: { title: 'コモディティスクリーナー', description: 'コモディティETF/ETNを分類、ステージ、騰落率、MA方向で絞り込み' },
    matrix: { title: 'コモディティスクリーナー', description: 'コモディティETF/ETNを分類、ステージ、騰落率、MA方向で絞り込み' },
  },
}

export async function generateMetadata({ searchParams }: { searchParams?: Promise<SearchParams> }): Promise<Metadata> {
  const { area, view } = screenOf(searchParams ? await searchParams : {})
  const { title, description } = TITLES[area][view]
  return { title: `${title} — StockBoard`, description }
}

function LoadingStageMap() {
  return (
    <div role="status" aria-busy="true" className="flex min-h-[360px] animate-pulse items-center justify-center rounded-[6px] border border-[var(--color-border-soft)] bg-[var(--color-surface-subtle)] text-[12px] text-[var(--color-text-tertiary)]">
      ステージ行列を読み込み中…
    </div>
  )
}

/** 日本株の一覧は /screener のまま。area・view 以外の問い合わせは付けて渡す */
function jpListHref(params: SearchParams): string {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (key === EXPLORE_AREA_PARAM || key === EXPLORE_VIEW_PARAM || value == null) continue
    for (const item of Array.isArray(value) ? value : [value]) query.append(key, item)
  }
  const qs = query.toString()
  return qs ? `/screener?${qs}` : '/screener'
}

export default async function ExploreScreenPage({ searchParams }: { searchParams?: Promise<SearchParams> }) {
  const params = searchParams ? await searchParams : {}
  const { area, view } = screenOf(params)

  if (area === 'commodity') {
    // 商品のステージ行列は無い。一覧へ
    if (view === 'matrix') redirect(exploreViewHref('commodity', 'list')!)
    return <CommodityScreener params={params} />
  }

  if (view === 'list') {
    if (area === 'jp') redirect(jpListHref(params))
    // 日付が 2 つ以上なら「最新」に寄せず、無効のまま渡す
    const requestedDate = Array.isArray(params.date) ? params.date.join(',') : params.date ?? null
    const asOf = await getUsDashboardAsOfState(requestedDate)
    return (
      <div className="w-full">
        <UsScreenerClient
          initialAsOf={{
            requestedDate: asOf.requestedDate,
            resolvedDate: asOf.resolvedDate,
            earliestDate: asOf.earliestDate,
            latestDate: asOf.latestDate,
            availability: asOf.availability,
            mode: asOf.mode === 'latest' ? 'LATEST' : asOf.mode === 'historical' ? 'HISTORICAL' : null,
          }}
        />
      </div>
    )
  }

  const us = area === 'us'
  const universeMeta = us ? null : getUniverseFilterMeta(parseUniverseFilter(first(params.universe)))
  return (
    <div className="sb-page">
      <PageTitle
        eyebrow="銘柄探索"
        title={TITLES[area].matrix.title}
        subtitle={us
          ? '米国株の日足・週足・月足のB×Aステージ行列から、セルをクリックして銘柄を絞り込みます。'
          : '日足・週足・月足のB×Aステージ行列から、市場全体の銘柄をクリックで絞り込みます。'}
        badge={universeMeta ? `${universeMeta.shortLabel}に絞り込み中` : undefined}
      >
        <ExploreNav tab="screen" area={area} view="matrix" />
        {us && <UsDataCoverageStrip scope="stage-screener" />}
      </PageTitle>

      <div className="sb-section">
        <Suspense fallback={<LoadingStageMap />}>
          <HexStageMapView market={us ? 'US' : 'JP'} />
        </Suspense>
      </div>
    </div>
  )
}
