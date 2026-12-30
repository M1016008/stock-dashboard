import type { NextRequest } from 'next/server'
import { savedTriggerNotificationSettingsHandlers, invalidTriggerAreaResponse, triggerRouteMarket } from '@/lib/server/trigger-discovery-routes'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'

type RouteContext = { params: Promise<{ id: string }> }

// ?area=us は米国株の保存済み Trigger
const handlers = { JP: savedTriggerNotificationSettingsHandlers('JP'), US: savedTriggerNotificationSettingsHandlers('US') }

export function GET(request: NextRequest, context: RouteContext) {
  const market = triggerRouteMarket(request)
  return market ? handlers[market].GET(request, context) : invalidTriggerAreaResponse()
}

export function PUT(request: NextRequest, context: RouteContext) {
  const market = triggerRouteMarket(request)
  return market ? handlers[market].PUT(request, context) : invalidTriggerAreaResponse()
}
