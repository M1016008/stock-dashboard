type StockDetailTab = 'overview' | 'chart' | 'fundamental' | 'scenario' | 'ml'
type FundamentalTab = 'summary' | 'performance' | 'financial' | 'valuation' | 'returns'

const FUNDAMENTAL_HASHES: Record<Exclude<FundamentalTab, 'summary'>, string> = {
  performance: 'performance',
  financial: 'financial',
  valuation: 'valuation',
  returns: 'returns',
}

export { FUNDAMENTAL_HASHES }
export type { StockDetailTab, FundamentalTab }
