// 日本株の今日の数（マーケットの画面、計画 05 の M2）。/api/market/today?market=JP&date=YYYY-MM-DD
// 値上がり・値下がり、移動平均線より上の割合（今日・前の日・21 営業日前）、52 週の新高値・新安値、6 桁の改善・悪化・混在、
// 6 桁の並びの上位 14。今ある表を読むだけ（lib/server/market-today.ts）。market は今は JP だけ。GET だけ。

import { NextRequest, NextResponse } from 'next/server'
import { isStageDistributionDate } from '@/lib/server/stage-distribution'
import { MARKET_DEFAULT_FLOOR } from '@/lib/market-page'
import { marketMovers } from '@/lib/market-today'
import { getMarketToday } from '@/lib/server/market-today'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'

const PARAMS = new Set(['market', 'date'])
const NO_STORE = { 'cache-control': 'no-store' }

function badRequest(error: string, param: string) {
  return NextResponse.json({ error, param }, { status: 400, headers: NO_STORE })
}

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  for (const key of new Set(params.keys())) {
    if (!PARAMS.has(key)) return badRequest('unknown_param', key)
    if (params.getAll(key).length > 1) return badRequest('duplicate_param', key)
  }
  if ((params.get('market') ?? 'JP') !== 'JP') return badRequest('invalid_market', 'market')
  const date = params.get('date')
  if (date !== null && !isStageDistributionDate(date)) return badRequest('invalid_date', 'date')

  try {
    const result = await getMarketToday({ date })
    if (result.status !== 'ok') return NextResponse.json(result, { headers: NO_STORE })
    // 上位の元（全銘柄の行）は返さない。上位 5 は画面の既定の下限（10 億円）で絞って返す（M5）
    const { moverPool, ...body } = result
    return NextResponse.json({ ...body, movers: marketMovers(moverPool, MARKET_DEFAULT_FLOOR.JP) }, { headers: NO_STORE })
  } catch (error) {
    console.error('market today read failed:', error)
    return NextResponse.json({ error: 'market_today_unavailable' }, { status: 500, headers: NO_STORE })
  }
}
