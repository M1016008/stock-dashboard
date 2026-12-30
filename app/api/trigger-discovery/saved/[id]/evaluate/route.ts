import type { NextRequest } from 'next/server'
import { savedTriggerEvaluateHandlers, invalidTriggerAreaResponse, triggerRouteMarket } from '@/lib/server/trigger-discovery-routes'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'
export const maxDuration = 120

type RouteContext = { params: Promise<{ id: string }> }

// ?area=us は米国株の保存済み Trigger
const handlers = { JP: savedTriggerEvaluateHandlers('JP'), US: savedTriggerEvaluateHandlers('US') }

export function POST(request: NextRequest, context: RouteContext) {
  const market = triggerRouteMarket(request)
  return market ? handlers[market].POST(request, context) : invalidTriggerAreaResponse()
}
