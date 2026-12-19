import type { NextRequest } from 'next/server'
import { usScreenerResponse } from '@/lib/server/screener/us'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'

/** Kept until the Gateway check after P2. The screens use /api/screener?area=us. */
export function GET(request: NextRequest) {
  return usScreenerResponse(new URL(request.url).searchParams)
}
