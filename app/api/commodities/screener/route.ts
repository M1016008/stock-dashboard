import type { NextRequest } from 'next/server'
import { commodityScreenerResponse } from '@/lib/server/screener/commodity'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'
export const maxDuration = 30

/** Kept until the Gateway check after P2. The screens use /api/screener?area=commodity. */
export function GET(request: NextRequest) {
  return commodityScreenerResponse(new URL(request.url).searchParams)
}
