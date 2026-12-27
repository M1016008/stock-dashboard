import { NextRequest, NextResponse } from 'next/server'
import { loadScreenerSparklines, parseSparklineRequest } from '@/lib/server/screener/sparklines'

// 表の「20日の値動き」（③ T4）。表に描いている行の銘柄だけを受け取る（500 銘柄まで）
export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const parsed = parseSparklineRequest(new URL(request.url).searchParams)
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
  try {
    return NextResponse.json(await loadScreenerSparklines(parsed.date, parsed.tickers))
  } catch (error) {
    console.error('screener sparklines failed:', error)
    return NextResponse.json({ error: '20日の値動きを読めませんでした' }, { status: 500 })
  }
}
