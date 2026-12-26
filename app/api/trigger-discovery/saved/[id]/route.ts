import type { NextRequest } from 'next/server'
import { savedTriggerDetailHandlers, invalidTriggerAreaResponse, triggerRouteMarket } from '@/lib/server/trigger-discovery-routes'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'

type RouteContext = { params: Promise<{ id: string }> }

// ?area=us は米国株の保存済み Trigger
const handlers = { JP: savedTriggerDetailHandlers('JP'), US: savedTriggerDetailHandlers('US') }

export function GET(request: NextRequest, context: RouteContext) {
  const market = triggerRouteMarket(request)
  return market ? handlers[market].GET(request, context) : invalidTriggerAreaResponse()
}

export function PATCH(request: NextRequest, context: RouteContext) {
  const market = triggerRouteMarket(request)
  return market ? handlers[market].PATCH(request, context) : invalidTriggerAreaResponse()
}

export function DELETE(request: NextRequest, context: RouteContext) {
  const market = triggerRouteMarket(request)
  return market ? handlers[market].DELETE(request, context) : invalidTriggerAreaResponse()
}
