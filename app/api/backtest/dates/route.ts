// 古い API。画面は /api/market-dates?market=jp&kind=backtest を使う。外の設定の確かめが済んだら消す。
import { NextRequest, NextResponse } from 'next/server'
import { getJpBacktestDates, jpBacktestHorizon } from '@/lib/server/market-dates'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

export async function GET(request: NextRequest) {
  try {
    const horizon = jpBacktestHorizon(new URL(request.url).searchParams.get('horizon'))
    return NextResponse.json(await getJpBacktestDates(horizon))
  } catch (error) {
    console.error('Backtest dates API error:', error)
    return NextResponse.json(
      { error: 'Backtest dates failed', message: (error as Error).message },
      { status: 500 },
    )
  }
}
