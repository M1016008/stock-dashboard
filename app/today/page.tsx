// app/today/page.tsx
// 「今日」（見本 01-today.html の案 A）。上の帯・更新の帯・携帯の 3 枚・① ② ③ の箱・日経平均の 1 行。
// 市場は ?area=us（/explore と同じ）。売買代金の下限は市場ごとの名前（jpMinTurnover・usMinTurnover）。
// まず /today だけに出す（③-4）。/ とナビは P8 まで変えない。
// 米国株は案 B（⑤ U-T1・オーナー 12/30 ⑤-18）：② ③ と指数の内訳を 1 行にたたみ、① を全幅にする。① は株だけ（U-T2）。

import type { Metadata } from 'next'
import { TodayStatusBand } from '@/components/today/TodayStatusBand'
import { TodayNikkeiLine } from '@/components/today/TodayPendingBoxes'
import { TodayStageBox } from '@/components/today/TodayStageBox'
import { TodayConditionsBox } from '@/components/today/TodayConditionsBox'
import { TodayMlBox } from '@/components/today/TodayMlBox'
import { TodayTiles } from '@/components/today/TodayTiles'
import { todayHref, TodayToolbar } from '@/components/today/TodayToolbar'
import { TodayUsLayout } from '@/components/today/TodayUsFoldedLine'
import { todayStatusItems, type TodayLoad } from '@/components/today/today-format'
import { TurnoverFloorInput } from '@/components/ui/TurnoverFloorInput'
import { getTodayStageChanges, type TodayStageChangesInput } from '@/lib/queries/stage-transition-scanner'
import { usStageTransitionExecutor } from '@/lib/server/us-stage-transition-scanner'
import { countUsSavedTriggers, loadUsTodayStockFilter } from '@/lib/server/us-today-stock-only'
import { getTodayConditions } from '@/lib/server/today-conditions'
import { getTodayMl } from '@/lib/server/today-ml'
import { todayConditionsBand } from '@/lib/today-conditions'
import { parseTodayMlHorizon, TODAY_ML_HORIZON_PARAM, todayMlBand, todayMlHorizonHrefs } from '@/lib/today-ml'
import type { TodayStatusKey, TodayStatusMarket } from '@/lib/today-status'
import { usTodayBandItems } from '@/lib/today-us-fold'
import { parseTurnoverFloor, TURNOVER_FLOOR_PARAM } from '@/lib/turnover-floor'

export const metadata: Metadata = {
  title: '今日 — StockBoard',
  description: '前の営業日からステージが変わった銘柄と、更新が済んだかを 1 画面で確かめる',
}

export const dynamic = 'force-dynamic'

type SearchParams = Record<string, string | string[] | undefined>

// 米国株の ①（分析用 DB）。読み方はここ 1 か所だけ。⑤ の「株だけ」の口（U-T2）を onlyTickers に渡す
function loadUsStageChanges(minTurnover: number, onlyTickers: NonNullable<TodayStageChangesInput['onlyTickers']>) {
  return getTodayStageChanges({ minTurnover, requireActiveTicker: true, usInvestableOnly: true, onlyTickers }, usStageTransitionExecutor)
}

async function loadStageChanges(market: TodayStatusMarket, minTurnover: number): Promise<TodayLoad> {
  // 株の一覧（本体の DB）が読めない・空のときは「読めなかった」にする（絞らずに出すと ETF が上に並ぶ）。
  // 帯には分析用の DB ではなく株の一覧のせいと出す
  let onlyTickers: Awaited<ReturnType<typeof loadUsTodayStockFilter>> | null = null
  if (market === 'US') {
    try {
      onlyTickers = await loadUsTodayStockFilter()
    } catch (error) {
      console.error('[today] US stock list read failed', error)
      return { changes: null, failed: true, failedReason: '株の一覧（本体の DB）が読めない' }
    }
  }
  try {
    const changes = onlyTickers ? await loadUsStageChanges(minTurnover, onlyTickers) : await getTodayStageChanges({ minTurnover })
    return { changes, failed: false }
  } catch (error) {
    console.error('[today] stage changes read failed', error)
    return { changes: null, failed: true }
  }
}

// たたむ 1 行の「保存した条件トリガー N 個」。読めなければ数を書かない（null）
async function loadSavedTriggerCount(): Promise<number | null> {
  try {
    return await countUsSavedTriggers()
  } catch (error) {
    console.error('[today] US saved trigger count read failed', error)
    return null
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
  const mlHorizon = parseTodayMlHorizon(sp[TODAY_ML_HORIZON_PARAM])
  // ② ③ は日本株だけ読む（米国株は毎日の当てはめも全銘柄の確率も無い）。読むだけで当てはめ・計算はしない
  const [load, savedTriggerCount, conditions, ml] = await Promise.all([
    loadStageChanges(market, floor.min),
    market === 'US' ? loadSavedTriggerCount() : null,
    market === 'JP' ? getTodayConditions() : null,
    market === 'JP' ? getTodayMl(mlHorizon, floor.min) : null,
  ])
  const items = todayStatusItems(market, load, now, market === 'JP' ? todayConditionsBand(conditions) : null, market === 'JP' ? todayMlBand(ml) : null)
  // ③ の 20 日｜10 日の切り替え。下限はそのまま残し、初めの 20 日は書かない
  const jpHref = todayHref('JP', { JP: floors.JP.min, US: floors.US.min })
  const mlHrefs = todayMlHorizonHrefs(jpHref)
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
      <TodayStatusBand items={market === 'US' ? usTodayBandItems(items) : items} />
      {market === 'US' ? (
        <TodayUsLayout floor={floor} load={load} item={item('stage')} savedTriggerCount={savedTriggerCount} jpHref={jpHref} />
      ) : (
        <>
          <TodayTiles load={load} conditions={conditions} />
          <TodayStageBox market={market} floor={floor} load={load} item={item('stage')} />
          <TodayConditionsBox data={conditions} item={item('conditions')} />
          <TodayMlBox data={ml} item={item('ml')} floor={floor} hrefs={mlHrefs} />
          {/* 中身ができるまでの 1 行の箱（オーナー 12/30：大きな空白を作らない） */}
          <TodayNikkeiLine />
        </>
      )}
    </div>
  )
}
