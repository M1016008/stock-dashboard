// 古い API。画面は /api/market-dates?market=us&kind=snapshot を使う。外の設定の確かめが済んだら消す。
import { NextRequest, NextResponse } from 'next/server'
import { getUsSnapshotDates } from '@/lib/server/market-dates'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'

export async function GET(request: NextRequest) {
  try {
    const limit = Math.min(5000, Math.max(1, Number(new URL(request.url).searchParams.get('limit') ?? 500)))
    const { dates, cache } = await getUsSnapshotDates(limit)
    return NextResponse.json({ market: 'US', dates, cache })
  } catch (error) {
    return NextResponse.json(
      { error: 'US HEX dates failed', message: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    )
  }
}
