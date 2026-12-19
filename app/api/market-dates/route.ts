// app/api/market-dates/route.ts
// 画面で選べる日付の API（1 本）。?market=jp|us&kind=snapshot|dashboard|backtest[&horizon=][&limit=]
// 古い 5 本（/api/hex/available-dates など）は、外の設定の確かめが済むまで残している。

import { NextRequest, NextResponse } from 'next/server'
import { loadMarketDates, parseMarketDatesRequest } from '@/lib/server/market-dates'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const maxDuration = 30

export async function GET(request: NextRequest) {
  const parsed = parseMarketDatesRequest(request.nextUrl.searchParams)
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
  try {
    return NextResponse.json(await loadMarketDates(parsed), { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    console.error('market dates API error:', error)
    return NextResponse.json({ error: 'market_dates_failed' }, { status: 500 })
  }
}
