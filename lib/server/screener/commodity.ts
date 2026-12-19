import { NextResponse } from 'next/server'
import {
  commodityGroupFromSearchParam,
  commodityLeverageFromSearchParam,
  commodityMarketFromSearchParam,
  commodityProductFromSearchParam,
  getCommodityScreener,
} from '@/lib/queries/commodities'
import { parseStageAxisFilter } from '@/lib/server/screener/filters'

/**
 * The commodity screen of /api/screener?area=commodity (and of the old /api/commodities/screener,
 * kept until the Gateway check). `market` stays the commodity's own JP|US listing filter.
 */
export async function commodityScreenerResponse(searchParams: URLSearchParams): Promise<NextResponse> {
  try {
    const result = await getCommodityScreener({
      market: commodityMarketFromSearchParam(searchParams.get('market')),
      group: commodityGroupFromSearchParam(searchParams.get('group')),
      productType: commodityProductFromSearchParam(searchParams.get('productType')),
      leverage: commodityLeverageFromSearchParam(searchParams.get('leverage')),
      stage: searchParams.get('stage') ?? 'all',
      stages: parseStageAxisFilter(searchParams),
      q: searchParams.get('q') ?? '',
      sort: searchParams.get('sort') ?? 'return20',
      dir: searchParams.get('dir') === 'asc' ? 'asc' : 'desc',
      limit: Number(searchParams.get('limit') ?? 200),
    })
    return NextResponse.json(result)
  } catch (error) {
    console.error('Commodity screener API error:', error)
    return NextResponse.json(
      { error: 'Failed to fetch commodity screener', message: (error as Error).message },
      { status: 500 },
    )
  }
}
