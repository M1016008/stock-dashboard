// app/api/hex/available-dates/route.ts
// 古い API。画面は /api/market-dates?market=jp&kind=snapshot を使う。外の設定の確かめが済んだら消す。

import { NextRequest, NextResponse } from 'next/server'
import { getJpSnapshotDates } from '@/lib/server/market-dates'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'

export async function GET(request: NextRequest) {
  const limitParam = Number(new URL(request.url).searchParams.get('limit') ?? 5000)
  const limit = Number.isFinite(limitParam) ? Math.min(Math.max(Math.floor(limitParam), 1), 10000) : 5000
  return NextResponse.json({ success: true, dates: await getJpSnapshotDates(limit) })
}
