// app/today/page.tsx
// 「今日」（見本 01-today.html の案 A）。上の帯・更新の帯・携帯の 3 枚・① ② ③ の箱・日経平均の 1 行。
// 市場は ?area=us（/explore と同じ）。売買代金の下限は市場ごとの名前（jpMinTurnover・usMinTurnover）。
// まず /today だけに出す（③-4）。/ とナビは P8 まで変えない。

import type { Metadata } from 'next'
import { TodayStatusBand } from '@/components/today/TodayStatusBand'
import { TodayNikkeiLine, TodayPendingBoxes } from '@/components/today/TodayPendingBoxes'
import { TodayStageBox } from '@/components/today/TodayStageBox'
import { TodayTiles } from '@/components/today/TodayTiles'
import { TodayToolbar } from '@/components/today/TodayToolbar'
import { todayStatusItems, type TodayLoad } from '@/components/today/today-format'
import { TurnoverFloorInput } from '@/components/ui/TurnoverFloorInput'
import { getTodayStageChanges, type TodayStageChangesInput } from '@/lib/queries/stage-transition-scanner'
import { usStageTransitionExecutor } from '@/lib/server/us-stage-transition-scanner'
import type { TodayStatusKey, TodayStatusMarket } from '@/lib/today-status'
import { parseTurnoverFloor, TURNOVER_FLOOR_PARAM } from '@/lib/turnover-floor'

export const metadata: Metadata = {
  title: '今日 — StockBoard',
  description: '前の営業日からステージが変わった銘柄と、更新が済んだかを 1 画面で確かめる',
}

export const dynamic = 'force-dynamic'

type SearchParams = Record<string, string | string[] | undefined>

// 米国株の ①（分析用 DB）。読み方はここ 1 か所だけ。⑤ の「株だけ」の口（U-T2）は onlyTickers に渡す（今は渡さない）
function loadUsStageChanges(minTurnover: number, onlyTickers?: TodayStageChangesInput['onlyTickers']) {
  return getTodayStageChanges({ minTurnover, requireActiveTicker: true, usInvestableOnly: true, onlyTickers }, usStageTransitionExecutor)
}

async function loadStageChanges(market: TodayStatusMarket, minTurnover: number): Promise<TodayLoad> {
  try {
    const changes = market === 'US' ? await loadUsStageChanges(minTurnover) : await getTodayStageChanges({ minTurnover })
    return { changes, failed: false }
  } catch (error) {
    console.error('[today] stage changes read failed', error)
    return { changes: null, failed: true }
  }
}

export default async function TodayPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams
  const area = Array.isArray(sp.area) ? sp.area[0] : sp.area
  const market: TodayStatusMarket = area === 'us' ? 'US' : 'JP'
  const floors = {
    JP: parseTurnoverFloor('JP', sp[TURNOVER_FLOOR_PARAM.JP]),
    US: parseTurnoverFloor('US', sp[TURNOVER_FLOOR_PARAM.US]),
  }
  const floor = floors[market]
  const now = new Date()
  const load = await loadStageChanges(market, floor.min)
  const items = todayStatusItems(market, load, now)
  const item = (key: TodayStatusKey) => items.find((entry) => entry.key === key)!

  return (
    <div className="flex w-full min-w-0 flex-col gap-3">
      <h1 className="sr-only">今日</h1>
      <TodayToolbar
        market={market}
        floors={floors}
        valueDate={load.changes?.date ?? null}
        universeCount={load.changes?.universeCount ?? null}
        status={load.changes?.status ?? null}
      >
        <TurnoverFloorInput floor={floor} />
      </TodayToolbar>
      <TodayStatusBand items={items} />
      <TodayTiles load={load} />
      <TodayStageBox market={market} floor={floor} load={load} item={item('stage')} />
      {/* 中身ができるまでの 1 行の箱（オーナー 12/30：大きな空白を作らない）。1024px より狭いと 3 列では「— 準備中」が折れるので縦に並べる */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        <TodayPendingBoxes market={market} conditions={item('conditions')} ml={item('ml')} />
        {market === 'JP' && <TodayNikkeiLine />}
      </div>
    </div>
  )
}
