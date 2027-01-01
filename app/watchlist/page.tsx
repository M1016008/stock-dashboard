// ウォッチリスト（監視）。案 A：一覧に「変わった」を足す（オーナー 12/30 13:08、見本 design-20261230/04-watchlist.html）。
// 一覧はこのブラウザの localStorage（lib/watchlist-store.ts）なので、銘柄ごとの値は 'use client' の部品が読む。
// 更新の帯は銘柄によらない市場全体の日付なので、ここ（サーバー）で「今日」と同じ帯を描いて渡す。
import { TodayStatusBand } from '@/components/today/TodayStatusBand'
import { WatchlistPageClient } from '@/components/watchlist/WatchlistPageClient'
import { getWatchlistChanges } from '@/lib/server/watchlist-changes'
import { watchlistStatusItems } from '@/lib/server/watchlist-status'
import { parseWatchlistArea, watchlistAreaMarket } from '@/lib/watchlist-changes'

export const dynamic = 'force-dynamic'

function first(value: string | string[] | undefined): string | null {
  return Array.isArray(value) ? value[0] ?? null : value ?? null
}

export default async function WatchlistPage({
  searchParams,
}: {
  searchParams: Promise<{ area?: string | string[] }>
}) {
  const params = await searchParams
  // 読めない値（?area=xx）は日本株に戻す
  const area = parseWatchlistArea(first(params.area)) ?? 'jp'
  const market = watchlistAreaMarket(area)
  let band = null
  try {
    const summary = await getWatchlistChanges({ market, tickers: [] })
    band = <TodayStatusBand items={watchlistStatusItems(summary, new Date())} />
  } catch (error) {
    console.error('[watchlist] status band read failed', error)
  }
  return <WatchlistPageClient area={area} band={band} />
}
