import { getMoneyFlowReadModel } from '@/lib/server/money-flow-read-model'
import { fundamentalTickerRoute } from '@/lib/server/fundamental-ticker-route'

export const dynamic = 'force-dynamic'

export const GET = fundamentalTickerRoute({
  label: 'money-flow',
  load: getMoneyFlowReadModel,
  isNotFound: (model) => model.coverage === 'no_data',
  notFoundError: 'money_flow_not_found',
  unavailableError: 'money_flow_unavailable',
})
