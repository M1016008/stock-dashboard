import type { NextRequest } from 'next/server'
import { savedTriggerCollectionHandlers, invalidTriggerAreaResponse, triggerRouteMarket } from '@/lib/server/trigger-discovery-routes'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'

// ?area=us は米国株の保存済み Trigger（もとの /api/us/trigger-discovery/saved）
const handlers = { JP: savedTriggerCollectionHandlers('JP'), US: savedTriggerCollectionHandlers('US') }

export function GET(request: NextRequest) {
  const market = triggerRouteMarket(request)
  return market ? handlers[market].GET() : invalidTriggerAreaResponse()
}

export function POST(request: NextRequest) {
  const market = triggerRouteMarket(request)
  return market ? handlers[market].POST(request) : invalidTriggerAreaResponse()
}
