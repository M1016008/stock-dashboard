// GET /api/watchlist/changes?area=jp|us&tickers=7203,6758
// ウォッチリストの銘柄だけの 6 ステージ・条件・決算と、更新の帯の値を返す（読み取りだけ）。
// 市場は area で受ける（market は日本株の画面では市場区分の絞りの意味のため）。
import { NextRequest, NextResponse } from 'next/server'
import { getWatchlistChanges } from '@/lib/server/watchlist-changes'
import { parseWatchlistArea, parseWatchlistTickers, watchlistAreaMarket } from '@/lib/watchlist-changes'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const revalidate = 0

const NO_STORE = { 'Cache-Control': 'no-store' }

export async function GET(request: NextRequest) {
  const area = parseWatchlistArea(request.nextUrl.searchParams.get('area'))
  if (!area) {
    return NextResponse.json(
      { error: 'invalid_area', message: 'area は jp か us を指定してください。' },
      { status: 400, headers: NO_STORE },
    )
  }
  const market = watchlistAreaMarket(area)
  const parsed = parseWatchlistTickers(request.nextUrl.searchParams.get('tickers'), market)
  try {
    const result = await getWatchlistChanges({ market, tickers: parsed.tickers })
    return NextResponse.json(
      { area, ...result, requestedCount: parsed.requestedCount, truncated: parsed.truncated, invalid: parsed.invalid },
      { headers: NO_STORE },
    )
  } catch (error) {
    console.error('[watchlist changes] read failed', error)
    return NextResponse.json(
      { error: 'watchlist_changes_failed', message: 'ウォッチリストの変化を読めませんでした。' },
      { status: 500, headers: NO_STORE },
    )
  }
}
