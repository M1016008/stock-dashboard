import { cache } from 'react'
import { DashboardTradeSignalTableClient } from '@/components/dashboard/DashboardTradeSignalTableClient'
import { getDashboardTradeSignals } from '@/lib/queries/dashboard-trade-signals'
import type { DashboardTradeSignalMarket } from '@/lib/queries/dashboard-trade-signals'
import { parseTurnoverSelection } from '@/lib/dashboard-turnover-bands'
import type { UniverseFilterValue } from '@/lib/market-universe'

/**
 * 売買候補の取得を 1 リクエスト内で共有する (Hero の件数表示と一覧が同じ結果を使う)。
 * React cache は引数の数でも区別するので、省略した引数も埋めてから呼ぶ。売買代金の範囲は URL の値のまま。
 */
const loadTradeSignalsCached = cache(
  (
    date: string | null,
    universe: UniverseFilterValue,
    scenarioInterval: string | null,
    market: DashboardTradeSignalMarket | 'ALL',
    jpTurnover: string | null,
    usTurnover: string | null,
  ) => getDashboardTradeSignals({
    date,
    universe,
    scenarioInterval,
    market,
    turnover: { JP: parseTurnoverSelection('JP', jpTurnover), US: parseTurnoverSelection('US', usTurnover) },
  }),
)

export function loadDashboardTradeSignals(
  date: string | null,
  universe: UniverseFilterValue,
  scenarioInterval: string | null,
  market: DashboardTradeSignalMarket | 'ALL' = 'ALL',
  jpTurnover: string | null = null,
  usTurnover: string | null = null,
) {
  return loadTradeSignalsCached(date, universe, scenarioInterval, market, jpTurnover, usTurnover)
}

export async function DashboardTradeSignalTable({
  date = null,
  universe = null,
  scenarioInterval = null,
  market = 'ALL',
  jpTurnover = null,
  usTurnover = null,
}: {
  date?: string | null
  universe?: UniverseFilterValue
  scenarioInterval?: string | null
  market?: DashboardTradeSignalMarket | 'ALL'
  jpTurnover?: string | null
  usTurnover?: string | null
}) {
  const data = await loadDashboardTradeSignals(
    date ?? null,
    universe ?? null,
    scenarioInterval ?? null,
    market,
    jpTurnover ?? null,
    usTurnover ?? null,
  )
  return (
    <DashboardTradeSignalTableClient
      data={data}
      usHistorical={market === 'US' && date != null}
      previewAnalysisDate={market === 'US' ? date : undefined}
    />
  )
}
