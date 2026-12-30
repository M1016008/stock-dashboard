import type { PhysicsStatus } from '@/lib/ml/physics-analysis'
import type { PhysicalPlanDecision } from '@/lib/physical-plan'
import type { StageEntry } from '@/components/stock/technical-view'
import type { useStockFirstScreenData } from '@/components/stock/StockChartStagePanels'
import type { StockQuote } from '@/types/stock'
import type { FundamentalTab, StockTabFocus, StockTabId } from '@/components/stock/tabs/stock-tabs'
import type { StockTabLoad } from '@/components/stock/tabs/useStockTabData'

interface StockMarginInfo {
  latest: {
    marginType: string | null
    asOfDate: string | null
    longMargin: number | null
    shortMargin: number | null
    longChange: number | null
    shortChange: number | null
    creditRatio: number | null
    shortRatio: number | null
  } | null
  history: Array<{
    date: string
    longMargin: number | null
    shortMargin: number | null
    longChange: number | null
    shortChange: number | null
  }>
}

interface ShikihoProfile {
  ticker: string
  forecastPer: number | null
  actualPbr: number | null
  forecastRoe: number | null
  dividendYield: number | null
  headline1: string | null
  description1: string | null
  headline2: string | null
  description2: string | null
  issueLabel: string | null
  releaseDate: string | null
  companyFeature: string | null
  consolidatedBusiness: string | null
  updatedAt: number
}

interface ShikihoInfo {
  ticker: string
  profile: ShikihoProfile | null
  source: string
}

interface PhysicalMomentumApiRow {
  date: string
  velocity: number | null
  acceleration: number | null
  momentum: number | null
  force: number | null
  ma5Angle: number | null
  ma25Angle: number | null
  ma75Angle: number | null
  ma200Angle: number | null
  maAngleAvg: number | null
  energy: number | null
  physicalMomentumScore: number | null
  physicalForceScore: number | null
  physicalEnergyScore: number | null
}

interface PhysicalMomentumResponse {
  latest: PhysicalMomentumApiRow | null
  history: PhysicalMomentumApiRow[]
  rank: number | null
  totalRanked: number
  trend: 'rising' | 'falling' | 'flat' | null
  latestScoredDate?: string | null
  isScoreFresh?: boolean
  scoreSource?: 'stored' | 'runtime_raw' | null
  isScoreRefreshRunning?: boolean
  timeframeViews?: PhysicalMomentumTimeframeView[]
}

interface PhysicalMomentumTimeframeView {
  interval: 'D' | '2D' | 'W' | 'M'
  label: string
  basis: string
  latestDate: string | null
  lookbackBars: number
  approxTradingDays: number | null
  scoreSource: 'market_z' | 'local_timeframe_z'
  historyCount: number
  physicalMomentumScore: number | null
  physicalForceScore: number | null
  physicalEnergyScore: number | null
  trend: 'rising' | 'falling' | 'flat' | null
}

interface PhysicalPlanCandidate {
  asOfDate: string
  direction: 'up' | 'down' | 'wait'
  rank: number
  score: number
  modelName: string | null
}

interface PhysicalPlanLevel {
  label: string
  value: number | null
  distancePct: number | null
}

interface PhysicalPlanLevels {
  baseDate: string
  close: number
  support: PhysicalPlanLevel
  resistance: PhysicalPlanLevel
  breakdown: PhysicalPlanLevel
}

interface PhysicalPlanHorizon {
  label: string
  horizonDays: number
  description: string
  statusLabel: string
  targetDirection: 'up' | 'down' | 'wait' | null
  hitRate: number | null
  baseRate: number | null
  lift: number | null
  confidenceScore: number | null
  confidenceLabel: string
  sampleCount: number | null
  adverseRate: number | null
  avgReturnPct: number | null
  avgMaxReturnPct: number | null
  avgMinReturnPct: number | null
  medianReturnPct: number | null
  evaluationDate: string | null
  candidates: PhysicalPlanCandidate[]
  levels: PhysicalPlanLevels | null
  suggestion: {
    tone: 'positive' | 'negative' | 'neutral' | 'warning'
    stance: string
    headline: string
    summary: string
    checklist: string[]
    conditionLabel: string
    invalidation: string
    decision: PhysicalPlanDecision
  }
}

interface PhysicalPlanResponse {
  ok: boolean
  available: boolean
  ticker: string
  featureSet?: string
  featureAsOfDate?: string | null
  requestedDate?: string | null
  priceAsOfDate?: string | null
  note?: string
  horizons: PhysicalPlanHorizon[]
}

type BasicMlSimilar = {
  similarDirection: 'up' | 'down' | null
  similarityScore: number
}

type BasicMlResponse = {
  asOfDate?: string | null
  featureAsOfDate?: string | null
  count?: number
  similars?: BasicMlSimilar[]
  physicsAnalysis?: {
    physicsStatus?: PhysicsStatus | null
    pullbackVerdict?: string | null
    summary?: string | null
    watchPoints?: string[]
    riskNotes?: string[]
  } | null
}

/** 親（StockDetailClient）が全部のタブに渡す値。S4a の後は変えない（S4 計画 2-1・5 章） */
interface StockTabContext {
  ticker: string
  code: string
  /** 分からないときは null */
  name: string | null
  analysisDate: string | null
  analysisParamsReady: boolean
  showActual: boolean
  /** 最新の値 */
  quote: StockQuote | null
  /** 過去の日を選んだときはその日の値 */
  displayedQuote: StockQuote | null
  loading: boolean
  shikihoInfo: ShikihoInfo | null
  marginType: string | null
  classifications: {
    marketSegment: string | null
    sector17: string | null
    sector33: string | null
    majorCategory: string | null
    subIndustry: string | null
  }
  /** 最初の画面で 1 回読んだ /api/history・/api/stage-history */
  firstScreen: ReturnType<typeof useStockFirstScreenData>
  latestStage: StageEntry | null
  /** 共通の読み込み（physical・similars・margin。useStockTabData） */
  load: StockTabLoad
  fundamentalTab: FundamentalTab
  selectTab: (tab: StockTabId, fundamentalTab?: FundamentalTab) => void
  selectFundamentalTab: (tab: FundamentalTab) => void
  revealOnChange: { readonly current: boolean }
  /** 開いた後に動かす先。動かし終えたら onFocused */
  focus: StockTabFocus | null
  onFocused: () => void
  updateAnalysisDate: (date: string | null) => void
}

export type { StockMarginInfo, ShikihoInfo, PhysicalMomentumApiRow, PhysicalMomentumResponse, PhysicalMomentumTimeframeView, PhysicalPlanLevel, PhysicalPlanHorizon, PhysicalPlanResponse, BasicMlResponse, StockTabContext }
