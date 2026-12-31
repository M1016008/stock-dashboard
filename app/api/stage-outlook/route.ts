// 次の 6 ステージの見込み。/api/stage-outlook?code=111111（6 桁のコードで引く。銘柄では引かない）
// 表がまだ無い・空の間は 200 で status: 'not_ready'。決まらない桁「-」のあるコードは status: 'undetermined'。

import { NextRequest, NextResponse } from 'next/server'
import { getStageOutlook, isStageOutlookCode } from '@/lib/server/stage-outlook'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'

const NO_STORE = { 'cache-control': 'no-store' }

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  for (const key of new Set(params.keys())) {
    if (key !== 'code') return NextResponse.json({ error: 'unknown_param', param: key }, { status: 400, headers: NO_STORE })
  }
  const codes = params.getAll('code')
  if (codes.length !== 1 || !isStageOutlookCode(codes[0])) {
    return NextResponse.json({ error: 'invalid_code', param: 'code' }, { status: 400, headers: NO_STORE })
  }
  try {
    return NextResponse.json(await getStageOutlook(codes[0]), { headers: NO_STORE })
  } catch (error) {
    console.error('stage outlook read failed:', error)
    return NextResponse.json({ error: 'stage_outlook_unavailable' }, { status: 500, headers: NO_STORE })
  }
}
