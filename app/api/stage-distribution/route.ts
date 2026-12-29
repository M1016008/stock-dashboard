// その日の 6 ステージの分布（市場全体）。/api/stage-distribution?market=JP&date=YYYY-MM-DD&axis=DA
// market は今は JP だけ（米国株は後。計画書 (a) の決定 5）。date が無ければ表のいちばん新しい日、axis が無ければ 6 本の線すべて。
// 表がまだ無い・過去分が済んでいない間は 200 で status: 'not_ready' を返す（配置の後、過去分を流すまでの普通の状態）。

import { NextRequest, NextResponse } from 'next/server'
import { STAGE_DISTRIBUTION_AXES, type StageDistributionAxis } from '@/lib/stage-distribution'
import {
  STAGE_DISTRIBUTION_MARKETS,
  getStageDistributionSnapshot,
  isStageDistributionDate,
  type StageDistributionMarket,
} from '@/lib/server/stage-distribution'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'

const PARAMS = new Set(['market', 'date', 'axis'])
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
  const market = params.get('market') ?? 'JP'
  if (!STAGE_DISTRIBUTION_MARKETS.includes(market as StageDistributionMarket)) return badRequest('invalid_market', 'market')
  const date = params.get('date')
  if (date !== null && !isStageDistributionDate(date)) return badRequest('invalid_date', 'date')
  const axis = params.get('axis')
  if (axis !== null && !STAGE_DISTRIBUTION_AXES.some((item) => item.key === axis)) return badRequest('invalid_axis', 'axis')

  try {
    const snapshot = await getStageDistributionSnapshot({ market: market as StageDistributionMarket, date })
    const body = snapshot.status === 'ok' && axis !== null
      ? { ...snapshot, axes: snapshot.axes.filter((item) => item.axis === (axis as StageDistributionAxis)) }
      : snapshot
    return NextResponse.json(body, { headers: NO_STORE })
  } catch (error) {
    console.error('stage distribution read failed:', error)
    return NextResponse.json({ error: 'stage_distribution_unavailable' }, { status: 500, headers: NO_STORE })
  }
}
