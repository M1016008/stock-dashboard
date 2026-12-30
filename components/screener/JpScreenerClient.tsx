// components/screener/JpScreenerClient.tsx
// 日本株の「条件で絞る」（統合スクリーナー｜従来テクニカル）。/explore（area=jp）が出す。前は /screener の画面だった
'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { Columns3, Filter, RotateCcw } from 'lucide-react'
import { toTvSymbol, buildTvWatchlistText } from '@/lib/tv-format'
import { WatchlistButton } from '@/components/ui/WatchlistButton'
import { StageCode } from '@/components/ui/StageCode'
import { MarketDateCalendar } from '@/components/ui/MarketDateCalendar'
import { useMarketDates } from '@/lib/client/market-dates'
import { SCREENER_VIEW_STORAGE_KEYS, SavedViewManager } from '@/components/ui/SavedViewManager'
import { IntegratedScreener } from '@/components/screener/IntegratedScreener'
import { TwoYearLineFilterControl, TwoYearLineResultBadge } from '@/components/screener/TwoYearLineFilter'
import { PageTitle } from '@/components/layout/PageTitle'
import { ExploreNav } from '@/components/explore/ExploreNav'
import { ChoiceChips, Chip, FilterSection, NumberFilter, StageAxesFilter } from '@/components/explore/ScreenerFilterParts'
import { hasAnyStage, STAGE_AXES, type StageAxisKey } from '@/lib/explore/screener-fields'
import { ViewTabs } from '@/components/ui/ViewTabs'
import { replaceCurrentUrlFilters } from '@/lib/client/url-filter-state'
import { getUniverseFilterMeta, parseUniverseFilter, UNIVERSE_FILTER_PARAM } from '@/lib/market-universe'
import { formatShortTermStrength, SHORT_TERM_CHECK_LABELS, type ShortTermCheckLabel } from '@/lib/short-term-check'
import type { PhysicsStatus } from '@/lib/ml/physics-analysis'
import { DataTable, type DataColumn } from '@/components/ui/DataTable'
import { RankingStockCell } from '@/components/ui/RankingStockCell'
import { Sparkline } from '@/components/ui/Sparkline'
import { changeToneClass, formatChangePct, formatLargeJp, formatPrice, NO_VALUE, sortRowsNullsLast } from '@/lib/table-format'
import { parseTwoYearLineFilter, parseTwoYearLinePatternFilter, type TwoYearLineFilter, type TwoYearLinePatternFilter } from '@/lib/two-year-line-registry'
import {
  earningsTimeBucketLabel,
  type EarningsTimeBucket,
  type EarningsTimeKind,
} from '@/lib/earnings-time'

type Market = 'JP'
type TableView = 'compact' | 'core' | 'all'

// /api/screener の mlProbability（lib/server/screener/ml-probability.ts の ScreenerProbabilityDay と同じ形）
type MlProbabilityDay = {
  date: string
  status: 'complete' | 'partial' | 'none' | 'no_table' | 'error'
  models: Array<{ horizonDays: number; upModel: string | null; downModel: string | null; trainedAt: string | null }>
  resolvedDays: number
}
type ProbKey = 'probUp10' | 'probDown10' | 'probUp20' | 'probDown20'
// 見出しの下にいつも出す文（12/28 オーナーの指示の文のまま）。条件は ML_PROBABILITY_LABELS.classic（10・20 日とも +10%・−5%）。
// 条件が変わったら scripts/test-screener-ml-probability.ts が止める
const ML_PROBABILITY_MEANING = '上昇＝+10% に一度でも届く確率、下落＝−5% に一度でも届く確率。条件が違うので、2つの大きさは比べられない'
const ML_PROBABILITY_GROUP = 'ML予測（参考・精度検証中）'

const TABLE_VIEW_KEY = 'stockboard_jp_screener_columns_v1'

// 時価総額レンジ（円）。.minは含む / .maxは含まない。億単位の閾値で設計。
const MCAP_BINS: { label: string; min: number; max: number }[] = [
  { label: '〜100億',     min: 0,           max: 1e10 },
  { label: '100〜500億',  min: 1e10,        max: 5e10 },
  { label: '500〜2,000億', min: 5e10,        max: 2e11 },
  { label: '2,000億〜1兆', min: 2e11,        max: 1e12 },
  { label: '1兆〜5兆',    min: 1e12,        max: 5e12 },
  { label: '5兆〜',       min: 5e12,        max: Number.POSITIVE_INFINITY },
]

const MARGIN_FILTER_ORDER = ['貸借', '信用', 'その他', '未設定']
const EARNINGS_WINDOW_OPTIONS = [
  { weeks: 1, label: '1週間以内', businessDays: 5 },
  { weeks: 2, label: '2週間以内', businessDays: 10 },
  { weeks: 3, label: '3週間以内', businessDays: 15 },
] as const
type EarningsWindowWeeks = typeof EARNINGS_WINDOW_OPTIONS[number]['weeks']
const EARNINGS_TIME_BUCKET_OPTIONS: EarningsTimeBucket[] = [
  'pre_open',
  'morning',
  'lunch',
  'afternoon',
  'after_close',
  'unknown',
]
const VOLUME_MIN_OPTIONS = [
  { value: 100_000, label: '10万株以上' },
  { value: 300_000, label: '30万株以上' },
  { value: 500_000, label: '50万株以上' },
  { value: 1_000_000, label: '100万株以上' },
  { value: 3_000_000, label: '300万株以上' },
] as const
type VolumeMinValue = typeof VOLUME_MIN_OPTIONS[number]['value']
const MA200_DIRECTION_OPTIONS = [
  { key: 'up', label: '上向き', description: '200日線が上向き' },
  { key: 'down', label: '下向き', description: '200日線が下向き' },
  { key: 'flat', label: '横ばい', description: '200日線がほぼ横ばい' },
] as const
type Ma200Direction = typeof MA200_DIRECTION_OPTIONS[number]['key']
const MA200_FLAT_THRESHOLD = 0.05
const MARKET_SEGMENT_SORT_ORDER = [
  'プライム',
  'スタンダード',
  'グロース',
  'TOKYO PRO Market',
  'その他',
  '未設定',
] as const
const PHYSICAL_STATUS_LABELS: PhysicsStatus[] = [
  '上昇加速',
  '上昇継続',
  '押し目形成',
  '反発準備',
  '過熱注意',
  '失速警戒',
  '下落加速',
  '見送り',
  '算出待ち',
]
const PHYSICAL_STATUS_HORIZONS = [5, 10, 20, 40, 60, 90, 200] as const
type PhysicalStatusHorizon = typeof PHYSICAL_STATUS_HORIZONS[number]
type PhysicalStatusOption = {
  label: PhysicsStatus
  count: number
  confidence: number | null
  evaluatedCount: number
}

interface StockRow {
  ticker: string
  name: string
  market: Market
  marketSegment: string
  marginType?: string
  sectorLarge: string
  sector33?: string | null
  sector17Name?: string | null
  sector33Name?: string | null
  majorCategory?: string | null
  subIndustry?: string | null
  price: number | null
  currency?: string | null
  changePercent: number | null
  changePercentWeek?: number
  changePercentMonth?: number
  perfPct3m?: number | null
  perfPct6m?: number | null
  perfPctYtd?: number | null
  return20d?: number | null
  // 確率 4 列（③ T5b）。一覧と同じ日付の記録（Classic）。%（0〜100）、記録の無い銘柄は null
  probUp10?: number | null
  probDown10?: number | null
  probUp20?: number | null
  probDown20?: number | null
  volume: number | null
  avgVolume10d?: number | null
  avgVolume30d?: number | null
  marketCap?: number | null
  marketCapCurrency?: string | null
  marketCapStatus?: 'calculated' | 'not_applicable' | 'shares_missing' | 'price_missing'
  sma5Angle?: number | null
  sma25Angle?: number | null
  sma75Angle?: number | null
  sma200Angle?: number | null
  twoYearLineStatus?: 'confirmed' | 'provisional' | null
  twoYearLinePattern?: 'three' | 'four' | null
  twoYearLinePeriods?: readonly number[] | null
  twoYearLineStartClose?: number | null
  twoYearLineEndClose?: number | null
  twoYearLineAngleDeg?: number | null
  twoYearLineLastCandleRisePct?: number | null
  twoYearLineConfirmedDistancePct?: number | null
  twoYearLineConfirmedDistancePriority?: number | null
  twoYearLineAsOfDate?: string | null
  twoYearLinePriceBasisVersion?: string | null
  earningsLastDate?: string | null
  earningsLastDateKind?: 'reported' | 'not_applicable' | 'not_collected' | 'unverified'
  earningsLastDateSource?: string | null
  earningsLastFiscalPeriod?: string | null
  earningsNextDate?: string | null
  earningsNextDateKind?: 'confirmed' | 'estimated' | 'not_announced' | 'not_applicable' | 'no_history'
  earningsNextDateSource?: string | null
  earningsNextFiscalPeriod?: string | null
  earningsNextTime?: string | null
  earningsNextTimeKind?: EarningsTimeKind
  earningsNextTimeBucket?: string | null
  earningsNextPredictionConfidence?: string | null
  earningsNextPredictionSampleCount?: number | null
  earningsNextPredictionModeCount?: number | null
  daily_a_stage: number | null
  daily_b_stage: number | null
  weekly_a_stage: number | null
  weekly_b_stage: number | null
  monthly_a_stage: number | null
  monthly_b_stage: number | null
  physicalMomentumScore?: number | null
  physicalForceScore?: number | null
  physicalEnergyScore?: number | null
  physicalMomentumRank?: number | null
  physicalMomentumTrend?: 'rising' | 'falling' | 'flat' | null
  physicalAcceleration?: number | null
  physicalForce?: number | null
  physicalStatusLabel: PhysicsStatus
  physicalStatusScore?: number | null
  physicalStatusSourceDate?: string | null
  physicalStatusTargetDirection?: 'up' | 'down' | 'wait' | null
  physicalStatusHitRate?: number | null
  physicalStatusBaseRate?: number | null
  physicalStatusLift?: number | null
  physicalStatusConfidence?: number | null
  physicalStatusSampleCount?: number | null
  physicalStatusHorizonDays?: number | null
  physicalStatusEvaluationDate?: string | null
  shortTermCheckLabel: ShortTermCheckLabel
  shortTermCheckScore: number
  shortTermCheckReasons?: string[]
  shortTermCheckMlText?: string
}

type SortKey =
  | 'ticker'
  | 'marginType'
  | 'marketSegment'
  | 'sector33'
  | 'sectorLarge'
  | 'majorCategory'
  | 'subIndustry'
  | 'name'
  | 'price'
  | 'currency'
  | 'changePercent'
  | 'changePercentWeek'
  | 'changePercentMonth'
  | 'perfPct3m'
  | 'perfPct6m'
  | 'perfPctYtd'
  | 'return20d'
  | 'probUp10'
  | 'probDown10'
  | 'probUp20'
  | 'probDown20'
  | 'volume'
  | 'avgVolume10d'
  | 'avgVolume30d'
  | 'marketCap'
  | 'turnover'
  | 'marketCapCurrency'
  | 'sma5Angle'
  | 'sma25Angle'
  | 'sma75Angle'
  | 'sma200Angle'
  | 'physicalMomentumScore'
  | 'physicalForceScore'
  | 'physicalEnergyScore'
  | 'physicalMomentumRank'
  | 'physicalStatusScore'
  | 'physicalStatusConfidence'
  | 'physicalStatusHitRate'
  | 'physicalStatusLift'
  | 'shortTermCheckScore'
  | 'earningsLastDate'
  | 'earningsLastElapsedDays'
  | 'earningsNextDate'
  | 'earningsNextBusinessDays'
  | 'twoYearLineAngleDeg'
  | 'twoYearLineLastCandleRisePct'
  | 'twoYearLineConfirmedDistancePriority'

interface SortState {
  key: SortKey
  dir: 'asc' | 'desc'
}

interface JpScreenerView {
  stages: Partial<Record<StageAxisKey, number[]>>
  selectedDate: string | null
  selectedMarketSegment: string
  selectedSectorLarge: string
  selectedSector33: string
  selectedMajorCategory?: string
  selectedSubIndustry?: string
  selectedMarginType: string
  selectedVolumeMin: VolumeMinValue | null
  selectedEarningsWindowWeeks: EarningsWindowWeeks | null
  selectedEarningsTimeBucket?: EarningsTimeBucket | ''
  selectedMa200Direction: Ma200Direction | ''
  selectedShortTermCheck: string
  selectedPhysicalStatus: string
  selectedMcapBins: number[]
  pmsMin: string
  pfsMin: string
  pesMin: string
  accelerationPositive: boolean
  forcePositive: boolean
  stage23Candidate: boolean
  pmsTrend: string
  selectedPhysicalStatusHorizon: PhysicalStatusHorizon
  selectedTwoYearLine?: TwoYearLineFilter
  selectedTwoYearPattern?: TwoYearLinePatternFilter
  twoYearAngleMin?: string
  twoYearAngleMax?: string
  sort: SortState | null
}

interface ActiveFilterChip {
  key: string
  label: string
  value: string
  tone?: 'red' | 'blue' | 'green' | 'amber' | 'purple' | 'neutral'
}

interface SummaryMetric {
  label: string
  value: string
  sub: string
  tone?: 'red' | 'blue' | 'green' | 'amber' | 'purple' | 'neutral'
}

const SORT_KEY_VALUES: readonly SortKey[] = [
  'ticker',
  'marginType',
  'marketSegment',
  'sector33',
  'sectorLarge',
  'majorCategory',
  'subIndustry',
  'name',
  'price',
  'currency',
  'changePercent',
  'changePercentWeek',
  'changePercentMonth',
  'perfPct3m',
  'perfPct6m',
  'perfPctYtd',
  'return20d',
  'probUp10',
  'probDown10',
  'probUp20',
  'probDown20',
  'volume',
  'avgVolume10d',
  'avgVolume30d',
  'marketCap',
  'turnover',
  'marketCapCurrency',
  'sma5Angle',
  'sma25Angle',
  'sma75Angle',
  'sma200Angle',
  'physicalMomentumScore',
  'physicalForceScore',
  'physicalEnergyScore',
  'physicalMomentumRank',
  'physicalStatusScore',
  'physicalStatusConfidence',
  'physicalStatusHitRate',
  'physicalStatusLift',
  'shortTermCheckScore',
  'earningsLastDate',
  'earningsLastElapsedDays',
  'earningsNextDate',
  'earningsNextBusinessDays',
  'twoYearLineAngleDeg',
  'twoYearLineLastCandleRisePct',
  'twoYearLineConfirmedDistancePriority',
]

const SORT_OPTIONS: Array<{ key: SortKey; label: string; descLabel?: string; ascLabel?: string }> = [
  { key: 'marketSegment', label: '市場区分', descLabel: '逆順', ascLabel: 'プライム順' },
  { key: 'majorCategory', label: '四季報60分類', descLabel: '降順', ascLabel: '昇順' },
  { key: 'subIndustry', label: '業種細分類', descLabel: '降順', ascLabel: '昇順' },
  { key: 'marketCap', label: '時価総額', descLabel: '大きい順', ascLabel: '小さい順' },
  { key: 'volume', label: '出来高', descLabel: '多い順', ascLabel: '少ない順' },
  { key: 'avgVolume10d', label: '10日平均出来高', descLabel: '多い順', ascLabel: '少ない順' },
  { key: 'avgVolume30d', label: '30日平均出来高', descLabel: '多い順', ascLabel: '少ない順' },
  { key: 'turnover', label: '売買代金（終値×出来高）', descLabel: '多い順', ascLabel: '少ない順' },
  { key: 'changePercent', label: '日次騰落率', descLabel: '上昇順', ascLabel: '下落順' },
  { key: 'changePercentWeek', label: '週次騰落率', descLabel: '上昇順', ascLabel: '下落順' },
  { key: 'changePercentMonth', label: '月次騰落率', descLabel: '上昇順', ascLabel: '下落順' },
  { key: 'return20d', label: '20日騰落率', descLabel: '上昇順', ascLabel: '下落順' },
  { key: 'shortTermCheckScore', label: '短期チェック', descLabel: '強い順', ascLabel: '弱い順' },
  { key: 'physicalStatusScore', label: '物理状態スコア', descLabel: '強い順', ascLabel: '弱い順' },
  { key: 'physicalMomentumScore', label: 'PMS', descLabel: '高い順', ascLabel: '低い順' },
  { key: 'physicalForceScore', label: 'PFS', descLabel: '高い順', ascLabel: '低い順' },
  { key: 'physicalEnergyScore', label: 'PES', descLabel: '高い順', ascLabel: '低い順' },
  { key: 'sma200Angle', label: '200日線の向き', descLabel: '上向き順', ascLabel: '下向き順' },
  { key: 'physicalStatusConfidence', label: '物理状態 確度', descLabel: '高い順', ascLabel: '低い順' },
  { key: 'earningsNextBusinessDays', label: '次回決算まで', descLabel: '遠い順', ascLabel: '近い順' },
  { key: 'twoYearLineAngleDeg', label: '24か月線 角度', descLabel: '大きい順', ascLabel: '小さい順' },
  { key: 'twoYearLineLastCandleRisePct', label: '24か月線 最後の陽線', descLabel: '上昇率が大きい順', ascLabel: '上昇率が小さい順' },
  { key: 'twoYearLineConfirmedDistancePriority', label: '24か月線 現在位置', descLabel: '確定ライン下で近い順', ascLabel: '優先度が低い順' },
  { key: 'ticker', label: 'コード', descLabel: '降順', ascLabel: '昇順' },
  { key: 'name', label: '銘柄名', descLabel: '降順', ascLabel: '昇順' },
]

function isSortKey(value: string | null): value is SortKey {
  return SORT_KEY_VALUES.includes(value as SortKey)
}

function parsePhysicalStatusHorizon(value: string | null): PhysicalStatusHorizon {
  const parsed = Number(value)
  return PHYSICAL_STATUS_HORIZONS.includes(parsed as PhysicalStatusHorizon)
    ? parsed as PhysicalStatusHorizon
    : 20
}

function parseEarningsWindowWeeks(value: string | null): EarningsWindowWeeks | null {
  const parsed = Number(value)
  return EARNINGS_WINDOW_OPTIONS.some((option) => option.weeks === parsed)
    ? parsed as EarningsWindowWeeks
    : null
}

function parseVolumeMin(value: string | null): VolumeMinValue | null {
  const parsed = Number(value)
  return VOLUME_MIN_OPTIONS.some((option) => option.value === parsed)
    ? parsed as VolumeMinValue
    : null
}

function parseMa200Direction(value: string | null): Ma200Direction | '' {
  return MA200_DIRECTION_OPTIONS.some((option) => option.key === value)
    ? value as Ma200Direction
    : ''
}

function parseMcapBins(value: string | null): Set<number> {
  if (!value) return new Set()
  const selected = value
    .split(',')
    .map((item) => Number(item.trim()))
    .filter((idx) => Number.isInteger(idx) && idx >= 0 && idx < MCAP_BINS.length)
  return new Set(selected)
}

function parseStageSelection(value: string | null): number[] {
  if (!value) return []
  return Array.from(new Set(
    value
      .split(',')
      .map((item) => Number(item.trim()))
      .filter((stage) => Number.isInteger(stage) && stage >= 1 && stage <= 6),
  )).sort((a, b) => a - b)
}

function initialStageFilters(searchParams: ReturnType<typeof useSearchParams>): Partial<Record<StageAxisKey, number[]>> {
  const next: Partial<Record<StageAxisKey, number[]>> = {}
  for (const axis of STAGE_AXES) {
    const stages = parseStageSelection(searchParams.get(axis.key))
    if (stages.length > 0) next[axis.key] = stages
  }
  return next
}

function defaultSortDir(key: SortKey): SortState['dir'] {
  return key === 'earningsNextBusinessDays'
    || key === 'marketSegment'
    || key === 'majorCategory'
    || key === 'subIndustry'
    ? 'asc'
    : 'desc'
}

function initialSortState(searchParams: ReturnType<typeof useSearchParams>): SortState {
  const requested = searchParams.get('sort')
  if (isSortKey(requested)) {
    return {
      key: requested,
      dir: searchParams.get('dir') === 'asc' ? 'asc' : 'desc',
    }
  }
  return { key: 'marketCap', dir: 'desc' }
}

function parseUrlLimit(value: string | null): number | null {
  if (!value) return null
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) return null
  return Math.min(5000, Math.max(1, Math.floor(parsed)))
}

function LegacyScreenerPage() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const activeUniverse = parseUniverseFilter(searchParams.get(UNIVERSE_FILTER_PARAM))
  const activeUniverseMeta = getUniverseFilterMeta(activeUniverse)
  const requestedLimit = parseUrlLimit(searchParams.get('limit'))
  const [stages, setStages] = useState<Partial<Record<StageAxisKey, number[]>>>(() => initialStageFilters(searchParams))
  const [results, setResults] = useState<StockRow[]>([])
  const [mlProbability, setMlProbability] = useState<MlProbabilityDay | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [universe, setUniverse] = useState(0)
  const [cached, setCached] = useState(false)
  const [snapshotDate, setSnapshotDate] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [sort, setSort] = useState<SortState | null>(() => initialSortState(searchParams))
  const [copiedTicker, setCopiedTicker] = useState<string | null>(null)
  const availableDates = useMarketDates({ market: 'jp', limit: 10000 })
  const [selectedDate, setSelectedDate] = useState<string | null>(() => searchParams.get('date')) // null = 最新
  const [selectedMarketSegment, setSelectedMarketSegment] = useState<string>(() => searchParams.get('marketSegment') ?? '')
  const [selectedSectorLarge, setSelectedSectorLarge] = useState<string>(() => searchParams.get('sectorLarge') ?? '')
  const [selectedSector33, setSelectedSector33] = useState<string>(() => searchParams.get('sector33') ?? '')
  const [selectedMajorCategory, setSelectedMajorCategory] = useState<string>(() => searchParams.get('majorCategory') ?? '')
  const [selectedSubIndustry, setSelectedSubIndustry] = useState<string>(() => searchParams.get('subIndustry') ?? '')
  const [selectedMarginType, setSelectedMarginType] = useState<string>(() => searchParams.get('marginType') ?? '')
  const [selectedVolumeMin, setSelectedVolumeMin] = useState<VolumeMinValue | null>(() => (
    parseVolumeMin(searchParams.get('volumeMin'))
  ))
  const [selectedEarningsWindowWeeks, setSelectedEarningsWindowWeeks] = useState<EarningsWindowWeeks | null>(() => (
    parseEarningsWindowWeeks(searchParams.get('earningsWindowWeeks'))
  ))
  const [selectedEarningsTimeBucket, setSelectedEarningsTimeBucket] = useState<EarningsTimeBucket | ''>(() => {
    const value = searchParams.get('earningsTimeBucket')
    return EARNINGS_TIME_BUCKET_OPTIONS.includes(value as EarningsTimeBucket)
      ? value as EarningsTimeBucket
      : ''
  })
  const [selectedMa200Direction, setSelectedMa200Direction] = useState<Ma200Direction | ''>(() => (
    parseMa200Direction(searchParams.get('ma200Direction'))
  ))
  const [selectedShortTermCheck, setSelectedShortTermCheck] = useState<string>(() => searchParams.get('shortTermCheck') ?? '')
  const [selectedPhysicalStatus, setSelectedPhysicalStatus] = useState<string>(() => searchParams.get('physicalStatus') ?? '')
  const [selectedMcapBins, setSelectedMcapBins] = useState<Set<number>>(() => parseMcapBins(searchParams.get('mcapBins')))
  const [pmsMin, setPmsMin] = useState(() => searchParams.get('pmsMin') ?? '')
  const [pfsMin, setPfsMin] = useState(() => searchParams.get('pfsMin') ?? '')
  const [pesMin, setPesMin] = useState(() => searchParams.get('pesMin') ?? '')
  const [accelerationPositive, setAccelerationPositive] = useState(() => searchParams.get('accelerationPositive') === '1')
  const [forcePositive, setForcePositive] = useState(() => searchParams.get('forcePositive') === '1')
  const [stage23Candidate, setStage23Candidate] = useState(() => searchParams.get('stage23Candidate') === '1')
  const [pmsTrend, setPmsTrend] = useState(() => searchParams.get('pmsTrend') ?? '')
  const [selectedPhysicalStatusHorizon, setSelectedPhysicalStatusHorizon] = useState<PhysicalStatusHorizon>(() => (
    parsePhysicalStatusHorizon(searchParams.get('physicalStatusHorizon'))
  ))
  const [selectedTwoYearLine, setSelectedTwoYearLine] = useState<TwoYearLineFilter>(() => (
    parseTwoYearLineFilter(searchParams.get('twoYearLine'))
  ))
  const [selectedTwoYearPattern, setSelectedTwoYearPattern] = useState<TwoYearLinePatternFilter>(() => (
    parseTwoYearLinePatternFilter(searchParams.get('twoYearPattern'))
  ))
  const [twoYearAngleMin, setTwoYearAngleMin] = useState(() => searchParams.get('twoYearAngleMin') ?? '')
  const [twoYearAngleMax, setTwoYearAngleMax] = useState(() => searchParams.get('twoYearAngleMax') ?? '')
  const [filtersExpanded, setFiltersExpanded] = useState(true)
  const [tableView, setTableView] = useState<TableView>('core')
  const referenceDate = snapshotDate ?? selectedDate
  const tradingDates = useMemo(
    () => availableDates.map((item) => item.date).filter(Boolean).sort(),
    [availableDates],
  )


  useEffect(() => {
    const stageParams = Object.fromEntries(
      STAGE_AXES.map((axis) => [axis.key, stages[axis.key]?.slice().sort((a, b) => a - b).join(',') ?? null]),
    )
    replaceCurrentUrlFilters({
      ...stageParams,
      date: selectedDate,
      marketSegment: selectedMarketSegment,
      sectorLarge: selectedSectorLarge,
      sector33: selectedSector33,
      majorCategory: selectedMajorCategory,
      subIndustry: selectedSubIndustry,
      marginType: selectedMarginType,
      volumeMin: selectedVolumeMin,
      earningsWindowWeeks: selectedEarningsWindowWeeks,
      earningsTimeBucket: selectedEarningsTimeBucket,
      ma200Direction: selectedMa200Direction,
      shortTermCheck: selectedShortTermCheck,
      physicalStatus: selectedPhysicalStatus,
      mcapBins: Array.from(selectedMcapBins).sort((a, b) => a - b).join(','),
      pmsMin: pmsMin.trim(),
      pfsMin: pfsMin.trim(),
      pesMin: pesMin.trim(),
      accelerationPositive,
      forcePositive,
      stage23Candidate,
      pmsTrend,
      physicalStatusHorizon: selectedPhysicalStatusHorizon === 20 ? null : selectedPhysicalStatusHorizon,
      twoYearLine: selectedTwoYearLine === 'none' ? null : selectedTwoYearLine,
      twoYearPattern: selectedTwoYearLine === 'none' || selectedTwoYearPattern === 'either' ? null : selectedTwoYearPattern,
      twoYearAngleMin: selectedTwoYearLine === 'none' ? null : twoYearAngleMin.trim(),
      twoYearAngleMax: selectedTwoYearLine === 'none' ? null : twoYearAngleMax.trim(),
      sort: sort?.key,
      dir: sort?.dir,
    })
  }, [
    stages,
    selectedDate,
    selectedMarketSegment,
    selectedSectorLarge,
    selectedSector33,
    selectedMajorCategory,
    selectedSubIndustry,
    selectedMarginType,
    selectedVolumeMin,
    selectedEarningsWindowWeeks,
    selectedEarningsTimeBucket,
    selectedMa200Direction,
    selectedShortTermCheck,
    selectedTwoYearLine,
    selectedTwoYearPattern,
    twoYearAngleMin,
    twoYearAngleMax,
    selectedPhysicalStatus,
    selectedMcapBins,
    pmsMin,
    pfsMin,
    pesMin,
    accelerationPositive,
    forcePositive,
    stage23Candidate,
    pmsTrend,
    selectedPhysicalStatusHorizon,
    sort,
  ])

  useEffect(() => {
    const saved = window.localStorage.getItem(TABLE_VIEW_KEY)
    if (saved === 'compact' || saved === 'core' || saved === 'all') setTableView(saved)
  }, [])

  const updateTableView = (next: TableView) => {
    setTableView(next)
    window.localStorage.setItem(TABLE_VIEW_KEY, next)
  }

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    const params = new URLSearchParams({ market: 'JP' })
    if (activeUniverse) params.set(UNIVERSE_FILTER_PARAM, activeUniverse)
    if (selectedDate) params.set('date', selectedDate)
    if (pmsMin.trim()) params.set('pmsMin', pmsMin.trim())
    if (pfsMin.trim()) params.set('pfsMin', pfsMin.trim())
    if (pesMin.trim()) params.set('pesMin', pesMin.trim())
    if (accelerationPositive) params.set('accelerationPositive', '1')
    if (forcePositive) params.set('forcePositive', '1')
    if (stage23Candidate) params.set('stage23Candidate', '1')
    if (pmsTrend) params.set('pmsTrend', pmsTrend)
    if (selectedTwoYearLine !== 'none') {
      params.set('twoYearLine', selectedTwoYearLine)
      if (selectedTwoYearPattern !== 'either') params.set('twoYearPattern', selectedTwoYearPattern)
      if (twoYearAngleMin.trim()) params.set('twoYearAngleMin', twoYearAngleMin.trim())
      if (twoYearAngleMax.trim()) params.set('twoYearAngleMax', twoYearAngleMax.trim())
      if (sort?.key.startsWith('twoYearLine')) {
        params.set('sort', sort.key)
        params.set('dir', sort.dir)
      }
    }
    if (requestedLimit != null) params.set('limit', String(requestedLimit))
    params.set('physicalStatusHorizon', String(selectedPhysicalStatusHorizon))
    for (const [k, v] of Object.entries(stages)) {
      if (v && v.length > 0) params.set(k, v.join(','))
    }

    fetch(`/api/screener?${params}`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((d) => {
        if (cancelled) return
        if (d.error) throw new Error(d.error)
        setResults(d.results ?? [])
        setMlProbability(d.mlProbability ?? null)
        setUniverse(d.universe ?? 0)
        setCached(d.cached)
        setSnapshotDate(d.date ?? null)
        setNotice(d.notice ?? null)
        setLoading(false)
      })
      .catch((e) => {
        if (!cancelled) {
          setError((e as Error).message)
          setLoading(false)
        }
      })
    return () => { cancelled = true }
  }, [stages, selectedDate, activeUniverse, pmsMin, pfsMin, pesMin, accelerationPositive, forcePositive, stage23Candidate, pmsTrend, selectedPhysicalStatusHorizon, selectedTwoYearLine, selectedTwoYearPattern, twoYearAngleMin, twoYearAngleMax, sort, requestedLimit])

  const filterText = useMemo(() => {
    const parts: string[] = []
    for (const ax of STAGE_AXES) {
      const sel = stages[ax.key]
      if (sel && sel.length > 0) {
        parts.push(`${ax.label} ∈ {${[...sel].sort().join(',')}}`)
      }
    }
    return parts.join(' AND ')
  }, [stages])

  // 業種・時価総額のクライアントサイド絞り込み
  const filteredResults = useMemo(() => {
    return results.filter((r) => {
      if (selectedMarketSegment && marketSegmentFilterValue(r.marketSegment) !== selectedMarketSegment) return false
      if (selectedSectorLarge && r.sectorLarge !== selectedSectorLarge) return false
      if (selectedSector33 && (r.sector33 ?? r.sector33Name) !== selectedSector33) return false
      if (selectedMajorCategory && r.majorCategory !== selectedMajorCategory) return false
      if (selectedSubIndustry && r.subIndustry !== selectedSubIndustry) return false
      if (selectedMarginType && (r.marginType ?? '未設定') !== selectedMarginType) return false
      if (selectedVolumeMin != null && ((r.volume ?? 0) < selectedVolumeMin)) return false
      if (selectedEarningsWindowWeeks != null) {
        const window = EARNINGS_WINDOW_OPTIONS.find((option) => option.weeks === selectedEarningsWindowWeeks)
        const days = businessDaysUntil(r.earningsNextDate, referenceDate, tradingDates)
        if (!window || days == null || days < 0 || days > window.businessDays) return false
      }
      if (selectedEarningsTimeBucket && r.earningsNextTimeBucket !== selectedEarningsTimeBucket) return false
      if (selectedMa200Direction && ma200DirectionOf(r.sma200Angle) !== selectedMa200Direction) return false
      if (selectedShortTermCheck && r.shortTermCheckLabel !== selectedShortTermCheck) return false
      if (selectedPhysicalStatus && r.physicalStatusLabel !== selectedPhysicalStatus) return false
      if (selectedMcapBins.size > 0) {
        const cap = r.marketCap ?? -1
        const matched = Array.from(selectedMcapBins).some((idx) => {
          const bin = MCAP_BINS[idx]
          if (!bin) return false
          return cap >= bin.min && cap < bin.max
        })
        if (!matched) return false
      }
      return true
    })
  }, [results, selectedMarketSegment, selectedSectorLarge, selectedSector33, selectedMajorCategory, selectedSubIndustry, selectedMarginType, selectedVolumeMin, selectedEarningsWindowWeeks, selectedEarningsTimeBucket, referenceDate, tradingDates, selectedMa200Direction, selectedShortTermCheck, selectedPhysicalStatus, selectedMcapBins])

  const shortTermOptions = useMemo(() => {
    const counts = new Map<string, number>()
    for (const r of results) {
      counts.set(r.shortTermCheckLabel, (counts.get(r.shortTermCheckLabel) ?? 0) + 1)
    }
    return SHORT_TERM_CHECK_LABELS.map((label) => [label, counts.get(label) ?? 0] as const)
  }, [results])

  const physicalStatusOptions = useMemo<PhysicalStatusOption[]>(() => {
    const stats = new Map<string, { count: number; confidenceTotal: number; evaluatedCount: number }>()
    for (const r of results) {
      const current = stats.get(r.physicalStatusLabel) ?? { count: 0, confidenceTotal: 0, evaluatedCount: 0 }
      current.count += 1
      const confidence = physicalStatusConfidencePct(r)
      if (confidence != null) {
        current.confidenceTotal += confidence
        current.evaluatedCount += 1
      }
      stats.set(r.physicalStatusLabel, current)
    }
    return PHYSICAL_STATUS_LABELS.map((label) => {
      const item = stats.get(label)
      return {
        label,
        count: item?.count ?? 0,
        confidence: item && item.evaluatedCount > 0 ? item.confidenceTotal / item.evaluatedCount : null,
        evaluatedCount: item?.evaluatedCount ?? 0,
      }
    })
  }, [results])

  const marginOptions = useMemo(() => {
    const counts = new Map<string, number>()
    for (const r of results) {
      const key = r.marginType?.trim() || '未設定'
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    return Array.from(counts.entries())
      .sort(([a], [b]) => {
        const ai = MARGIN_FILTER_ORDER.indexOf(a)
        const bi = MARGIN_FILTER_ORDER.indexOf(b)
        if (ai !== -1 || bi !== -1) return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi)
        return a.localeCompare(b, 'ja')
      })
  }, [results])

  const marketSegmentOptions = useMemo(() => {
    const counts = new Map<string, number>()
    for (const r of results) {
      const key = marketSegmentFilterValue(r.marketSegment)
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    return Array.from(counts.entries())
      .sort(([a], [b]) => marketSegmentSortValue(a).localeCompare(marketSegmentSortValue(b), 'ja'))
  }, [results])

  const volumeMinCounts = useMemo(() => (
    VOLUME_MIN_OPTIONS.map((option) => [
      option.value,
      results.filter((row) => (row.volume ?? 0) >= option.value).length,
    ] as const)
  ), [results])

  // セクターのドロップダウン候補
  const sectorOptions = useMemo(() => {
    const large: Record<string, number> = {}
    const sector33: Record<string, { count: number; large: string }> = {}
    for (const r of results) {
      const l = r.sectorLarge || '（未分類）'
      large[l] = (large[l] ?? 0) + 1
      const s33 = r.sector33 ?? r.sector33Name
      if (s33) {
        const cur = sector33[s33] ?? { count: 0, large: l }
        cur.count++
        cur.large = l
        sector33[s33] = cur
      }
    }
    const largeArr = Object.entries(large).sort((a, b) => b[1] - a[1])
    // 大分類が選ばれている場合は、小分類はその配下のみ
    const sector33Arr = Object.entries(sector33)
      .filter(([, v]) => !selectedSectorLarge || v.large === selectedSectorLarge)
      .sort((a, b) => b[1].count - a[1].count)
    return { largeArr, sector33Arr, sector33Map: sector33 }
  }, [results, selectedSectorLarge])

  const classificationOptions = useMemo(() => {
    const major = new Map<string, number>()
    const sub = new Map<string, { count: number; major: string }>()
    for (const row of results) {
      const majorCategory = row.majorCategory?.trim()
      const subIndustry = row.subIndustry?.trim()
      if (majorCategory) major.set(majorCategory, (major.get(majorCategory) ?? 0) + 1)
      if (majorCategory && subIndustry) {
        const current = sub.get(subIndustry) ?? { count: 0, major: majorCategory }
        current.count += 1
        current.major = majorCategory
        sub.set(subIndustry, current)
      }
    }
    const majorArr = Array.from(major.entries()).sort(([a], [b]) => a.localeCompare(b, 'ja'))
    const subArr = Array.from(sub.entries())
      .filter(([, value]) => !selectedMajorCategory || value.major === selectedMajorCategory)
      .sort(([a], [b]) => a.localeCompare(b, 'ja'))
    return { majorArr, subArr, subMap: sub }
  }, [results, selectedMajorCategory])

  const sortedResults = useMemo(() => {
    if (!sort) return filteredResults
    // 値が無い行は向きに関係なく最後
    return sortRowsNullsLast(filteredResults, (row) => sortValue(row, sort.key, referenceDate, tradingDates), sort.dir)
  }, [filteredResults, sort, referenceDate, tradingDates])
  const displayLimit = requestedLimit ?? 500
  const displayedResults = useMemo(() => sortedResults.slice(0, Math.min(500, displayLimit)), [sortedResults, displayLimit])

  // 20日の値動き（③ T4）。描いている行（多くて 500）の銘柄のうち、まだ読んでいない分だけを頼む。全銘柄は読まない
  const [sparklines, setSparklines] = useState<{ date: string | null; series: Record<string, number[]>; loaded: ReadonlySet<string> }>(
    () => ({ date: null, series: {}, loaded: new Set() }),
  )
  useEffect(() => {
    if (!referenceDate) return
    const known = sparklines.date === referenceDate ? sparklines.loaded : new Set<string>()
    const missing = displayedResults.map((row) => row.ticker).filter((ticker) => !known.has(ticker)).slice(0, 500)
    if (missing.length === 0) return
    const controller = new AbortController()
    fetch(`/api/screener/sparklines?${new URLSearchParams({ date: referenceDate, tickers: missing.join(',') })}`, { cache: 'no-store', signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { series?: Record<string, number[]> } | null) => {
        setSparklines((previous) => {
          const sameDate = previous.date === referenceDate
          const loaded = new Set(sameDate ? previous.loaded : [])
          for (const ticker of missing) loaded.add(ticker)
          return { date: referenceDate, series: { ...(sameDate ? previous.series : {}), ...(body?.series ?? {}) }, loaded }
        })
      })
      .catch(() => { /* 中断（描く行が変わった）か通信が切れたとき。次に描く行が変わった時にもう一度頼む。HTTP の失敗は上で「—」にする */ })
    return () => controller.abort()
  }, [referenceDate, displayedResults, sparklines])
  const sparklineOf = useCallback((ticker: string) => (
    sparklines.date === referenceDate && sparklines.loaded.has(ticker) ? sparklines.series[ticker] ?? [] : undefined
  ), [sparklines, referenceDate])
  const marketCapCoverage = useMemo(() => {
    const calculated = filteredResults.filter((r) => r.marketCap != null && r.marketCap > 0).length
    const notApplicable = filteredResults.filter((r) => r.marketCapStatus === 'not_applicable').length
    const missing = filteredResults.length - calculated - notApplicable
    return { calculated, notApplicable, missing }
  }, [filteredResults])
  const activeFilterChips = useMemo<ActiveFilterChip[]>(() => {
    const chips: ActiveFilterChip[] = []
    if (selectedDate) chips.push({ key: 'date', label: '日付', value: selectedDate, tone: 'blue' })
    if (activeUniverseMeta) chips.push({ key: 'universe', label: 'ユニバース', value: activeUniverseMeta.shortLabel, tone: 'red' })
    if (selectedMarketSegment) chips.push({ key: 'marketSegment', label: '市場区分', value: selectedMarketSegment, tone: 'purple' })
    if (selectedSectorLarge) chips.push({ key: 'sectorLarge', label: '17業種', value: selectedSectorLarge, tone: 'green' })
    if (selectedSector33) chips.push({ key: 'sector33', label: '33業種', value: selectedSector33, tone: 'green' })
    if (selectedMajorCategory) chips.push({ key: 'majorCategory', label: '60分類', value: selectedMajorCategory, tone: 'purple' })
    if (selectedSubIndustry) chips.push({ key: 'subIndustry', label: '細分類', value: selectedSubIndustry, tone: 'purple' })
    if (selectedMarginType) chips.push({ key: 'marginType', label: '貸借/信用', value: selectedMarginType, tone: selectedMarginType === '貸借' ? 'blue' : 'neutral' })
    if (selectedVolumeMin != null) chips.push({ key: 'volumeMin', label: '出来高', value: `${selectedVolumeMin.toLocaleString('ja-JP')}株以上`, tone: 'amber' })
    if (selectedEarningsWindowWeeks != null) {
      const option = EARNINGS_WINDOW_OPTIONS.find((item) => item.weeks === selectedEarningsWindowWeeks)
      chips.push({ key: 'earningsWindowWeeks', label: '次回決算', value: option?.label ?? `${selectedEarningsWindowWeeks}週間以内`, tone: 'amber' })
    }
    if (selectedEarningsTimeBucket) {
      chips.push({
        key: 'earningsTimeBucket',
        label: '発表時間帯',
        value: earningsTimeBucketLabel(selectedEarningsTimeBucket),
        tone: 'amber',
      })
    }
    if (selectedMa200Direction) {
      const option = MA200_DIRECTION_OPTIONS.find((item) => item.key === selectedMa200Direction)
      chips.push({ key: 'ma200Direction', label: '200日線', value: option?.label ?? selectedMa200Direction, tone: selectedMa200Direction === 'down' ? 'blue' : selectedMa200Direction === 'up' ? 'red' : 'neutral' })
    }
    if (selectedMcapBins.size > 0) {
      const labels = Array.from(selectedMcapBins)
        .sort((a, b) => a - b)
        .map((idx) => MCAP_BINS[idx]?.label)
        .filter(Boolean)
      chips.push({ key: 'mcapBins', label: '時価総額', value: labels.join(' / '), tone: 'purple' })
    }
    if (selectedShortTermCheck) chips.push({ key: 'shortTermCheck', label: '短期チェック', value: selectedShortTermCheck, tone: selectedShortTermCheck.includes('下落') || selectedShortTermCheck.includes('弱') ? 'blue' : 'red' })
    if (selectedTwoYearLine !== 'none') {
      const statusLabel = selectedTwoYearLine === 'confirmed' ? '確定ラインあり' : selectedTwoYearLine === 'provisional' ? '暫定ラインあり' : '確定・暫定'
      const patternLabel = selectedTwoYearPattern === 'three' ? '3本型' : selectedTwoYearPattern === 'four' ? '4本型' : '両型'
      const angleLabel = twoYearAngleMin.trim() || twoYearAngleMax.trim()
        ? `${twoYearAngleMin.trim() || '0'}°〜${twoYearAngleMax.trim() || '90'}°`
        : ''
      const value = [statusLabel, patternLabel, angleLabel].filter(Boolean).join(' / ')
      chips.push({ key: 'twoYearLine', label: '24か月足', value, tone: selectedTwoYearLine === 'provisional' ? 'amber' : 'green' })
    }
    if (selectedPhysicalStatus) chips.push({ key: 'physicalStatus', label: '物理状態', value: selectedPhysicalStatus, tone: selectedPhysicalStatus.includes('下落') || selectedPhysicalStatus.includes('失速') ? 'blue' : 'red' })
    if (selectedPhysicalStatusHorizon !== 20) chips.push({ key: 'physicalStatusHorizon', label: '物理検証', value: `${selectedPhysicalStatusHorizon}営業日`, tone: 'neutral' })
    if (pmsMin.trim()) chips.push({ key: 'pmsMin', label: 'PMS', value: `${pmsMin.trim()}以上`, tone: 'red' })
    if (pfsMin.trim()) chips.push({ key: 'pfsMin', label: 'PFS', value: `${pfsMin.trim()}以上`, tone: 'red' })
    if (pesMin.trim()) chips.push({ key: 'pesMin', label: 'PES', value: `${pesMin.trim()}以上`, tone: 'red' })
    if (pmsTrend) chips.push({ key: 'pmsTrend', label: 'PMS方向', value: pmsTrend === 'rising' ? '上昇中' : '低下中', tone: pmsTrend === 'rising' ? 'red' : 'blue' })
    if (accelerationPositive) chips.push({ key: 'accelerationPositive', label: '加速度', value: 'プラス', tone: 'red' })
    if (forcePositive) chips.push({ key: 'forcePositive', label: '力', value: 'プラス', tone: 'red' })
    if (stage23Candidate) chips.push({ key: 'stage23Candidate', label: 'ステージ', value: '2→3候補', tone: 'green' })
    for (const axis of STAGE_AXES) {
      const selected = stages[axis.key]
      if (selected && selected.length > 0) {
        chips.push({ key: axis.key, label: axis.label, value: selected.join(','), tone: 'neutral' })
      }
    }
    return chips
  }, [
    activeUniverseMeta,
    accelerationPositive,
    forcePositive,
    pesMin,
    pfsMin,
    pmsMin,
    pmsTrend,
    selectedDate,
    selectedEarningsWindowWeeks,
    selectedEarningsTimeBucket,
    selectedMa200Direction,
    selectedMarginType,
    selectedMajorCategory,
    selectedMarketSegment,
    selectedMcapBins,
    selectedPhysicalStatus,
    selectedPhysicalStatusHorizon,
    selectedSector33,
    selectedSectorLarge,
    selectedSubIndustry,
    selectedShortTermCheck,
    selectedTwoYearLine,
    selectedTwoYearPattern,
    selectedVolumeMin,
    stage23Candidate,
    stages,
    twoYearAngleMin,
    twoYearAngleMax,
  ])
  const resultSummaryMetrics = useMemo<SummaryMetric[]>(() => {
    const count = filteredResults.length
    const liquid = filteredResults.filter((row) => (row.volume ?? 0) >= 1_000_000).length
    const upcoming = filteredResults.filter((row) => {
      const days = businessDaysUntil(row.earningsNextDate, referenceDate, tradingDates)
      return days != null && days >= 0 && days <= 5
    }).length
    const bullish = filteredResults.filter((row) => row.shortTermCheckLabel === '強気優勢' || row.shortTermCheckLabel === '好転候補').length
    const bearish = filteredResults.filter((row) => row.shortTermCheckLabel === '下落警戒' || row.shortTermCheckLabel === '弱含み注意').length
    const pmsReady = filteredResults.filter((row) => row.physicalMomentumScore != null && Number.isFinite(row.physicalMomentumScore)).length
    return [
      {
        label: '抽出件数',
        value: count.toLocaleString('ja-JP'),
        sub: `母集団 ${universe.toLocaleString('ja-JP')} / 表示 ${Math.min(displayedResults.length, count).toLocaleString('ja-JP')}`,
        tone: 'neutral',
      },
      {
        label: '流動性',
        value: `${liquid.toLocaleString('ja-JP')}件`,
        sub: '当日出来高100万株以上',
        tone: liquid > 0 ? 'amber' : 'neutral',
      },
      {
        label: '決算注意',
        value: `${upcoming.toLocaleString('ja-JP')}件`,
        sub: '5営業日以内',
        tone: upcoming > 0 ? 'amber' : 'neutral',
      },
      {
        label: '短期ラベル',
        value: `強 ${bullish.toLocaleString('ja-JP')} / 弱 ${bearish.toLocaleString('ja-JP')}`,
        sub: '強気・好転 / 下落・弱含み',
        tone: bullish >= bearish ? 'red' : 'blue',
      },
      {
        label: 'PMS coverage',
        value: `${pmsReady.toLocaleString('ja-JP')}件`,
        sub: count > 0 ? `${Math.round((pmsReady / count) * 100)}% 算出済み` : '抽出なし',
        tone: pmsReady === count && count > 0 ? 'green' : 'neutral',
      },
    ]
  }, [displayedResults.length, filteredResults, referenceDate, tradingDates, universe])

  function toggleSort(key: SortKey) {
    setSort((prev) => {
      if (!prev || prev.key !== key) return { key, dir: defaultSortDir(key) }
      if (prev.dir === 'desc') return { key, dir: 'asc' }
      return null
    })
  }

  function setSortKey(key: SortKey) {
    setSort((prev) => ({
      key,
      dir: prev?.key === key ? prev.dir : defaultSortDir(key),
    }))
  }

  function setSortDir(dir: SortState['dir']) {
    setSort((prev) => prev ? { ...prev, dir } : { key: 'volume', dir })
  }

  async function copyTvSymbol(ticker: string, ms: string) {
    const sym = toTvSymbol(ticker, ms)
    try {
      await navigator.clipboard.writeText(sym)
      setCopiedTicker(ticker)
      setTimeout(() => setCopiedTicker((c) => (c === ticker ? null : c)), 1200)
    } catch (e) {
      console.error('clipboard write failed', e)
    }
  }

  function downloadTvWatchlist() {
    const symbols = sortedResults.map((r) => toTvSymbol(r.ticker, r.marketSegment))
    const today = new Date().toISOString().split('T')[0]
    const sectionName = `Screener_JP_${today}`
    const text = buildTvWatchlistText(symbols, sectionName)
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${sectionName}.txt`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
  }

  function resetAllFilters() {
    setStages({})
    setSelectedDate(null)
    setSelectedMarketSegment('')
    setSelectedSectorLarge('')
    setSelectedSector33('')
    setSelectedMajorCategory('')
    setSelectedSubIndustry('')
    setSelectedMarginType('')
    setSelectedVolumeMin(null)
    setSelectedEarningsWindowWeeks(null)
    setSelectedEarningsTimeBucket('')
    setSelectedMa200Direction('')
    setSelectedShortTermCheck('')
    setSelectedPhysicalStatus('')
    setSelectedMcapBins(new Set())
    setPmsMin('')
    setPfsMin('')
    setPesMin('')
    setAccelerationPositive(false)
    setForcePositive(false)
    setStage23Candidate(false)
    setPmsTrend('')
    setSelectedPhysicalStatusHorizon(20)
    setSelectedTwoYearLine('none')
    setSelectedTwoYearPattern('either')
    setTwoYearAngleMin('')
    setTwoYearAngleMax('')
    setSort({ key: 'marketCap', dir: 'desc' })
    router.replace('/explore')
  }

  function removeUrlParams(...keys: string[]) {
    const params = new URLSearchParams(searchParams.toString())
    for (const key of keys) params.delete(key)
    const qs = params.toString()
    router.replace(`/explore${qs ? `?${qs}` : ''}`)
  }

  function clearFilterChip(key: string) {
    switch (key) {
      case 'date':
        setSelectedDate(null)
        removeUrlParams('date')
        break
      case 'universe': {
        removeUrlParams(UNIVERSE_FILTER_PARAM)
        break
      }
      case 'marketSegment':
        setSelectedMarketSegment('')
        removeUrlParams('marketSegment')
        break
      case 'sectorLarge':
        setSelectedSectorLarge('')
        setSelectedSector33('')
        removeUrlParams('sectorLarge', 'sector33')
        break
      case 'sector33':
        setSelectedSector33('')
        removeUrlParams('sector33')
        break
      case 'majorCategory':
        setSelectedMajorCategory('')
        setSelectedSubIndustry('')
        removeUrlParams('majorCategory', 'subIndustry')
        break
      case 'subIndustry':
        setSelectedSubIndustry('')
        removeUrlParams('subIndustry')
        break
      case 'marginType':
        setSelectedMarginType('')
        removeUrlParams('marginType')
        break
      case 'volumeMin':
        setSelectedVolumeMin(null)
        removeUrlParams('volumeMin')
        break
      case 'earningsWindowWeeks':
        setSelectedEarningsWindowWeeks(null)
        removeUrlParams('earningsWindowWeeks')
        break
      case 'earningsTimeBucket':
        setSelectedEarningsTimeBucket('')
        removeUrlParams('earningsTimeBucket')
        break
      case 'ma200Direction':
        setSelectedMa200Direction('')
        removeUrlParams('ma200Direction')
        break
      case 'mcapBins':
        setSelectedMcapBins(new Set())
        removeUrlParams('mcapBins')
        break
      case 'shortTermCheck':
        setSelectedShortTermCheck('')
        removeUrlParams('shortTermCheck')
        break
      case 'physicalStatus':
        setSelectedPhysicalStatus('')
        removeUrlParams('physicalStatus')
        break
      case 'physicalStatusHorizon':
        setSelectedPhysicalStatusHorizon(20)
        removeUrlParams('physicalStatusHorizon')
        break
      case 'pmsMin':
        setPmsMin('')
        removeUrlParams('pmsMin')
        break
      case 'pfsMin':
        setPfsMin('')
        removeUrlParams('pfsMin')
        break
      case 'pesMin':
        setPesMin('')
        removeUrlParams('pesMin')
        break
      case 'pmsTrend':
        setPmsTrend('')
        removeUrlParams('pmsTrend')
        break
      case 'accelerationPositive':
        setAccelerationPositive(false)
        removeUrlParams('accelerationPositive')
        break
      case 'forcePositive':
        setForcePositive(false)
        removeUrlParams('forcePositive')
        break
      case 'stage23Candidate':
        setStage23Candidate(false)
        removeUrlParams('stage23Candidate')
        break
      case 'twoYearLine':
        setSelectedTwoYearLine('none')
        setSelectedTwoYearPattern('either')
        setTwoYearAngleMin('')
        setTwoYearAngleMax('')
        removeUrlParams('twoYearLine', 'twoYearPattern', 'twoYearAngleMin', 'twoYearAngleMax')
        break
      default:
        if (STAGE_AXES.some((axis) => axis.key === key)) {
          setStages((prev) => {
            const next = { ...prev }
            delete next[key as StageAxisKey]
            return next
          })
          removeUrlParams(key)
        }
        break
    }
  }

  const savedView = {
    stages,
    selectedDate,
    selectedMarketSegment,
    selectedSectorLarge,
    selectedSector33,
    selectedMajorCategory,
    selectedSubIndustry,
    selectedMarginType,
    selectedVolumeMin,
    selectedEarningsWindowWeeks,
    selectedEarningsTimeBucket,
    selectedMa200Direction,
    selectedShortTermCheck,
    selectedPhysicalStatus,
    selectedMcapBins: Array.from(selectedMcapBins),
    pmsMin,
    pfsMin,
    pesMin,
    accelerationPositive,
    forcePositive,
    stage23Candidate,
    pmsTrend,
    selectedPhysicalStatusHorizon,
    selectedTwoYearLine,
    selectedTwoYearPattern,
    twoYearAngleMin,
    twoYearAngleMax,
    sort,
  } satisfies JpScreenerView

  function applySavedView(view: JpScreenerView) {
    setStages(view.stages ?? {})
    setSelectedDate(view.selectedDate ?? null)
    setSelectedMarketSegment(view.selectedMarketSegment ?? '')
    setSelectedSectorLarge(view.selectedSectorLarge ?? '')
    setSelectedSector33(view.selectedSector33 ?? '')
    setSelectedMajorCategory(view.selectedMajorCategory ?? '')
    setSelectedSubIndustry(view.selectedSubIndustry ?? '')
    setSelectedMarginType(view.selectedMarginType ?? '')
    setSelectedVolumeMin(view.selectedVolumeMin ?? null)
    setSelectedEarningsWindowWeeks(view.selectedEarningsWindowWeeks ?? null)
    setSelectedEarningsTimeBucket(view.selectedEarningsTimeBucket ?? '')
    setSelectedMa200Direction(view.selectedMa200Direction ?? '')
    setSelectedShortTermCheck(view.selectedShortTermCheck ?? '')
    setSelectedPhysicalStatus(view.selectedPhysicalStatus ?? '')
    setSelectedMcapBins(new Set(view.selectedMcapBins ?? []))
    setPmsMin(view.pmsMin ?? '')
    setPfsMin(view.pfsMin ?? '')
    setPesMin(view.pesMin ?? '')
    setAccelerationPositive(Boolean(view.accelerationPositive))
    setForcePositive(Boolean(view.forcePositive))
    setStage23Candidate(Boolean(view.stage23Candidate))
    setPmsTrend(view.pmsTrend ?? '')
    setSelectedPhysicalStatusHorizon(
      PHYSICAL_STATUS_HORIZONS.includes(view.selectedPhysicalStatusHorizon)
        ? view.selectedPhysicalStatusHorizon
        : 20,
    )
    setSelectedTwoYearLine(parseTwoYearLineFilter(view.selectedTwoYearLine))
    setSelectedTwoYearPattern(parseTwoYearLinePatternFilter(view.selectedTwoYearPattern))
    setTwoYearAngleMin(view.twoYearAngleMin ?? '')
    setTwoYearAngleMax(view.twoYearAngleMax ?? '')
    setSort(view.sort && isSortKey(view.sort.key)
      ? { key: view.sort.key, dir: view.sort.dir === 'asc' ? 'asc' : 'desc' }
      : { key: 'marketCap', dir: 'desc' })
  }

  return (
    <div className="flex min-w-0 flex-col">
      <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-[var(--color-border-default)] bg-[var(--color-surface-subtle)] px-3 py-2">
        <SavedViewManager
          storageKey={SCREENER_VIEW_STORAGE_KEYS.jp}
          value={savedView}
          onApply={applySavedView}
        />
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={resetAllFilters}
            className="btn w-8 px-0"
            title="条件をリセット"
            aria-label="条件をリセット"
          >
            <RotateCcw size={14} />
          </button>
          <button
            type="button"
            onClick={() => setFiltersExpanded((current) => !current)}
            className="btn"
            data-variant={filtersExpanded ? 'primary' : undefined}
            aria-expanded={filtersExpanded}
          >
            <Filter size={14} />
            条件 {activeFilterChips.length > 0 ? `(${activeFilterChips.length})` : ''}
          </button>
        </div>
      </div>
      {filtersExpanded && (
      <div className="flex flex-col gap-3">
      <FilterSection area="jp" field="segment">
        <ChoiceChips
          value={selectedMarketSegment}
          empty=""
          allLabel={`全て（${results.length.toLocaleString('ja-JP')}）`}
          options={marketSegmentOptions.map(([segment, count]) => ({ value: segment, label: `${segment}（${count.toLocaleString('ja-JP')}）` }))}
          onChange={setSelectedMarketSegment}
        />
      </FilterSection>

      <FilterSection area="jp" field="sector">
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: 'var(--text-muted)' }}>
            17業種
            <select
              value={selectedSectorLarge}
              onChange={(e) => {
                setSelectedSectorLarge(e.target.value)
                setSelectedSector33('') // 17業種が変わったら33業種はリセット
              }}
              style={mcSelectStyle}
            >
              <option value="">全て（{results.length}）</option>
              {sectorOptions.largeArr.map(([cat, n]) => (
                <option key={cat} value={cat}>{cat}（{n}）</option>
              ))}
            </select>
          </label>

          <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: 'var(--text-muted)' }}>
            33業種
            <select
              value={selectedSector33}
              onChange={(e) => {
                const v = e.target.value
                setSelectedSector33(v)
                // 33業種を選んだら、対応する17業種も常に上書きする。
                // 「全て」を選んだ場合は大分類はそのまま。
                if (v) {
                  const owner = sectorOptions.sector33Map[v]?.large
                  if (owner && owner !== '（未分類）') setSelectedSectorLarge(owner)
                }
              }}
              style={mcSelectStyle}
            >
              <option value="">全て</option>
              {sectorOptions.sector33Arr.map(([cat, v]) => (
                <option key={cat} value={cat}>{cat}（{v.count}）</option>
              ))}
            </select>
          </label>

          {(selectedSectorLarge || selectedSector33) && (
            <Chip active={false} onClick={() => { setSelectedSectorLarge(''); setSelectedSector33('') }}>× クリア</Chip>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap', marginTop: '10px', paddingTop: '10px', borderTop: '1px solid var(--border-subtle)' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: 'var(--text-muted)' }}>
            四季報60分類
            <select
              data-testid="major-category-filter"
              value={selectedMajorCategory}
              onChange={(event) => {
                setSelectedMajorCategory(event.target.value)
                setSelectedSubIndustry('')
              }}
              style={mcSelectStyle}
            >
              <option value="">全て（{results.length}）</option>
              {classificationOptions.majorArr.map(([category, count]) => (
                <option key={category} value={category}>{category}（{count}）</option>
              ))}
            </select>
          </label>

          <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: 'var(--text-muted)' }}>
            業種細分類
            <select
              data-testid="sub-industry-filter"
              value={selectedSubIndustry}
              onChange={(event) => {
                const value = event.target.value
                setSelectedSubIndustry(value)
                if (value) setSelectedMajorCategory(classificationOptions.subMap.get(value)?.major ?? '')
              }}
              style={{ ...mcSelectStyle, maxWidth: '320px' }}
            >
              <option value="">全て</option>
              {classificationOptions.subArr.map(([industry, value]) => (
                <option key={industry} value={industry}>{industry}（{value.count}）</option>
              ))}
            </select>
          </label>

          {(selectedMajorCategory || selectedSubIndustry) && (
            <Chip active={false} onClick={() => { setSelectedMajorCategory(''); setSelectedSubIndustry('') }}>× クリア</Chip>
          )}
        </div>
      </FilterSection>

      <FilterSection area="jp" field="margin">
        <ChoiceChips
          value={selectedMarginType}
          empty=""
          allLabel={`全て（${results.length.toLocaleString('ja-JP')}）`}
          options={marginOptions.map(([type, count]) => ({ value: type, label: `${type}（${count.toLocaleString('ja-JP')}）` }))}
          onChange={setSelectedMarginType}
        />
      </FilterSection>

      <FilterSection area="jp" field="volume">
        <ChoiceChips
          value={selectedVolumeMin}
          empty={null}
          allLabel={`全て（${results.length.toLocaleString('ja-JP')}）`}
          options={VOLUME_MIN_OPTIONS.map((option) => ({
            value: option.value,
            label: `${option.label}（${(volumeMinCounts.find(([value]) => value === option.value)?.[1] ?? 0).toLocaleString('ja-JP')}）`,
            title: `当日出来高が${option.label}の銘柄だけを表示します`,
          }))}
          onChange={setSelectedVolumeMin}
        >
          {selectedVolumeMin != null && (
            <span className="text-[11px] text-[var(--color-text-tertiary)]">選択中: {selectedVolumeMin.toLocaleString('ja-JP')}株以上</span>
          )}
        </ChoiceChips>
      </FilterSection>

      <FilterSection area="jp" field="earnings">
        <ChoiceChips
          value={selectedEarningsWindowWeeks}
          empty={null}
          allLabel="全て"
          options={EARNINGS_WINDOW_OPTIONS.map((option) => ({ value: option.weeks, label: option.label, title: `次回決算まで${option.businessDays}営業日以内の銘柄だけを表示` }))}
          onChange={setSelectedEarningsWindowWeeks}
        >
          <Chip active={sort?.key === 'earningsNextBusinessDays' && sort.dir === 'asc'} onClick={() => setSort({ key: 'earningsNextBusinessDays', dir: 'asc' })} title="次回決算までの残営業日が少ない順に並べます">近い順に並べる</Chip>
          <Chip active={sort?.key === 'earningsNextBusinessDays' && sort.dir === 'desc'} onClick={() => setSort({ key: 'earningsNextBusinessDays', dir: 'desc' })} title="次回決算までの残営業日が多い順に並べます">遠い順に並べる</Chip>
        </ChoiceChips>
        <div className="mt-2">
          <ChoiceChips
            label="発表時間帯"
            value={selectedEarningsTimeBucket}
            empty=""
            allLabel="全て"
            options={EARNINGS_TIME_BUCKET_OPTIONS.map((bucket) => ({ value: bucket, label: earningsTimeBucketLabel(bucket) }))}
            onChange={setSelectedEarningsTimeBucket}
          />
        </div>
      </FilterSection>

      <FilterSection area="jp" field="ma200">
        <ChoiceChips
          value={selectedMa200Direction}
          empty=""
          allLabel="全て"
          options={MA200_DIRECTION_OPTIONS.map((option) => ({ value: option.key, label: option.label, title: option.description }))}
          onChange={setSelectedMa200Direction}
        >
          <Chip active={sort?.key === 'sma200Angle' && sort.dir === 'desc'} onClick={() => setSort({ key: 'sma200Angle', dir: 'desc' })} title="200日線の角度が強く上向きの順に並べます">上向きが強い順</Chip>
          <Chip active={sort?.key === 'sma200Angle' && sort.dir === 'asc'} onClick={() => setSort({ key: 'sma200Angle', dir: 'asc' })} title="200日線の角度が強く下向きの順に並べます">下向きが強い順</Chip>
          <Chip active={sort?.key === 'physicalStatusConfidence' && sort.dir === 'desc'} onClick={() => setSort({ key: 'physicalStatusConfidence', dir: 'desc' })} title="物理状態の過去検証 confidence が高い順に並べます">確度が高い順</Chip>
        </ChoiceChips>
      </FilterSection>

      <FilterSection area="jp" field="marketCap">
        <div className="flex flex-wrap gap-1.5">
          {MCAP_BINS.map((bin, idx) => (
            <Chip
              key={bin.label}
              active={selectedMcapBins.has(idx)}
              onClick={() => setSelectedMcapBins((prev) => {
                const next = new Set(prev)
                if (next.has(idx)) next.delete(idx)
                else next.add(idx)
                return next
              })}
            >
              {bin.label}
            </Chip>
          ))}
          {selectedMcapBins.size > 0 && <Chip active={false} onClick={() => setSelectedMcapBins(new Set())}>× クリア</Chip>}
        </div>
      </FilterSection>

      <FilterSection area="jp" field="shortTerm">
        <ChoiceChips
          value={selectedShortTermCheck}
          empty=""
          allLabel={`全て（${results.length.toLocaleString('ja-JP')}）`}
          options={shortTermOptions.map(([label, count]) => ({
            value: label,
            label: `${label}（${count.toLocaleString('ja-JP')}）`,
            style: shortTermFilterChipStyle(label, selectedShortTermCheck === label),
          }))}
          onChange={setSelectedShortTermCheck}
        />
      </FilterSection>

      <FilterSection area="jp" field="physical">
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          <NumberFilter label="PMS >=" value={pmsMin} onChange={setPmsMin} placeholder="例: 1.0" />
          <NumberFilter label="PFS >=" value={pfsMin} onChange={setPfsMin} placeholder="例: 0.8" />
          <NumberFilter label="PES >=" value={pesMin} onChange={setPesMin} placeholder="例: 0.8" />
          <label className="flex items-center gap-2 text-[11px] font-bold text-[var(--color-text-secondary)]">
            PMS方向
            <select value={pmsTrend} onChange={(event) => setPmsTrend(event.target.value)} className="h-8 min-w-0 flex-1 px-2 text-[12px]">
              <option value="">全て</option>
              <option value="rising">上昇中</option>
              <option value="falling">低下中</option>
            </select>
          </label>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <span className="mr-0.5 text-[11px] font-bold text-[var(--color-text-secondary)]">物理状態 検証期間</span>
          {PHYSICAL_STATUS_HORIZONS.map((horizon) => (
            <Chip
              key={horizon}
              active={selectedPhysicalStatusHorizon === horizon}
              onClick={() => setSelectedPhysicalStatusHorizon(horizon)}
              title={
                horizon === 5
                  ? '超短期の初動・急失速を見ます'
                  : horizon === 10
                    ? '初動が本物か、短期で確認します'
                    : horizon === 20
                      ? '標準の短期〜1か月目線です'
                      : '中期の答え合わせです'
              }
            >
              {horizon}営業日
            </Chip>
          ))}
        </div>
        <div className="mt-2">
          <ChoiceChips
            label="ラベル"
            value={selectedPhysicalStatus}
            empty=""
            allLabel={`全て（${results.length.toLocaleString('ja-JP')}）`}
            options={physicalStatusOptions.map((option) => ({
              value: option.label,
              title: `${option.label}: 過去ML検証ベースの平均確度 ${formatPhysicalConfidence(option.confidence)} / 対象 ${option.count.toLocaleString('ja-JP')}件 / 検証済み ${option.evaluatedCount.toLocaleString('ja-JP')}件`,
              style: physicalStatusFilterChipStyle(option.label, selectedPhysicalStatus === option.label),
              label: (
                <>
                  {option.label} 確度{formatPhysicalConfidence(option.confidence)}
                  <span className="ml-1 font-mono opacity-70">{' / '}n={option.count.toLocaleString('ja-JP')}</span>
                </>
              ),
            }))}
            onChange={setSelectedPhysicalStatus}
          />
        </div>
        <div className="mt-2 flex flex-wrap gap-1.5">
          <Chip active={accelerationPositive} onClick={() => setAccelerationPositive((v) => !v)}>Acceleration &gt; 0</Chip>
          <Chip active={forcePositive} onClick={() => setForcePositive((v) => !v)}>Force &gt; 0</Chip>
          <Chip active={stage23Candidate} onClick={() => setStage23Candidate((v) => !v)}>Stage2→3候補</Chip>
          {(pmsMin || pfsMin || pesMin || accelerationPositive || forcePositive || stage23Candidate || pmsTrend || selectedPhysicalStatus) && (
            <Chip
              active={false}
              onClick={() => {
                setPmsMin('')
                setPfsMin('')
                setPesMin('')
                setAccelerationPositive(false)
                setForcePositive(false)
                setStage23Candidate(false)
                setPmsTrend('')
                setSelectedPhysicalStatus('')
              }}
            >
              × クリア
            </Chip>
          )}
        </div>
      </FilterSection>

      <FilterSection area="jp" field="twoYearLine">
        <TwoYearLineFilterControl
          value={selectedTwoYearLine}
          onChange={(value) => {
            setSelectedTwoYearLine(value)
            if (value === 'none' && sort?.key.startsWith('twoYearLine')) setSort({ key: 'marketCap', dir: 'desc' })
          }}
          pattern={selectedTwoYearPattern}
          onPatternChange={setSelectedTwoYearPattern}
          angleMin={twoYearAngleMin}
          angleMax={twoYearAngleMax}
          onAngleMinChange={setTwoYearAngleMin}
          onAngleMaxChange={setTwoYearAngleMax}
        />
      </FilterSection>

      <FilterSection area="jp" field="stage">
        <StageAxesFilter value={stages} onChange={setStages}>
          {hasAnyStage(stages) && (
            <div className="mt-2 border border-[var(--color-border-soft)] bg-[var(--color-surface-subtle)] px-3 py-2 text-[11px] text-[var(--color-text-secondary)]">
              🔍 フィルタ条件: <span className="font-mono text-[var(--color-text-primary)]">{filterText}</span>
            </div>
          )}
        </StageAxesFilter>
      </FilterSection>
      </div>
      )}

      <ScreenerConditionPanel
        chips={activeFilterChips}
        onReset={resetAllFilters}
        onClearChip={clearFilterChip}
        sort={sort}
      />

      <ResultSummaryStrip metrics={resultSummaryMetrics} />

      {error && (
        <div className="card" style={{ padding: '12px', borderLeft: '3px solid var(--price-down)' }}>
          <p style={{ fontSize: '12px', color: 'var(--price-down)', margin: 0 }}>エラー: {error}</p>
        </div>
      )}

      {notice && (
        <div className="card" style={{ padding: '12px', borderLeft: '3px solid var(--accent-primary)' }}>
          <p style={{ fontSize: '12px', color: 'var(--text-secondary)', margin: 0 }}>
            ℹ️ {notice}
          </p>
        </div>
      )}

      {loading && results.length === 0 ? (
        <ScreenerLoadingSkeleton />
      ) : (
        <div className="card" style={{ overflow: 'hidden' }}>
          <div style={{ padding: '8px 12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid var(--border-subtle)', gap: '8px', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '12px', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <span><strong>{sortedResults.length}</strong>件 / 母集団 {universe}銘柄</span>
              {activeUniverseMeta && (
                <span className="rounded-full border border-[var(--color-market-red)] bg-[var(--color-price-up-bg)] px-2 py-0.5 text-[11px] font-bold text-[var(--color-market-red)]">
                  {activeUniverseMeta.shortLabel}
                </span>
              )}
              <span style={{ color: 'var(--text-muted)' }}>
                時価総額 {marketCapCoverage.calculated.toLocaleString()}件算出
                {marketCapCoverage.notApplicable > 0 ? ` / ${marketCapCoverage.notApplicable.toLocaleString()}件対象外` : ''}
                {marketCapCoverage.missing > 0 ? ` / ${marketCapCoverage.missing.toLocaleString()}件未取得` : ''}
              </span>
              {sortedResults.length > displayedResults.length && (
                <span style={{ color: 'var(--text-muted)' }}>
                  表示は先頭 {displayedResults.length} 件
                </span>
              )}
              {availableDates.length > 0 && (
                <MarketDateCalendar
                  dates={availableDates}
                  value={selectedDate}
                  onChange={setSelectedDate}
                  label="スクリーナー日付"
                  align="left"
                  compact
                />
              )}
              {cached && <span style={{ color: 'var(--text-muted)' }}>（DB）</span>}
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 700, color: 'var(--text-muted)' }}>
                並び替え
                <select
                  value={sort?.key ?? ''}
                  onChange={(event) => {
                    const key = event.target.value
                    if (isSortKey(key)) setSortKey(key)
                    else setSort(null)
                  }}
                  style={{ ...mcSelectStyle, minWidth: 168 }}
                  aria-label="スクリーナーの並び替え条件"
                >
                  <option value="">未指定</option>
                  {SORT_OPTIONS.map((option) => (
                    <option key={option.key} value={option.key} disabled={option.key.startsWith('twoYearLine') && selectedTwoYearLine === 'none'}>{option.label}</option>
                  ))}
                </select>
              </label>
              <select
                value={sort?.dir ?? 'desc'}
                onChange={(event) => setSortDir(event.target.value === 'asc' ? 'asc' : 'desc')}
                disabled={!sort}
                style={{ ...mcSelectStyle, minWidth: 104, opacity: sort ? 1 : 0.55 }}
                aria-label="スクリーナーの並び替え順序"
              >
                <option value="desc">{sortDirectionLabels(sort).desc}</option>
                <option value="asc">{sortDirectionLabels(sort).asc}</option>
              </select>
              <div
                style={{ display: 'inline-flex', height: 32, border: '1px solid var(--border-base)', background: 'var(--bg-surface)' }}
                aria-label="表示する列"
              >
                {([
                  ['compact', '判断'],
                  ['core', '主要'],
                  ['all', '全列'],
                ] as const).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => updateTableView(value)}
                    aria-pressed={tableView === value}
                    title={`${label}列を表示`}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      padding: '0 9px',
                      border: 0,
                      borderRight: value === 'all' ? 0 : '1px solid var(--border-base)',
                      background: tableView === value ? 'var(--accent-primary)' : 'transparent',
                      color: tableView === value ? '#fff' : 'var(--text-secondary)',
                      fontSize: 11,
                      fontWeight: 800,
                      cursor: 'pointer',
                    }}
                  >
                    {value === 'all' && <Columns3 size={13} />}
                    {label}
                  </button>
                ))}
              </div>
              <button
                onClick={downloadTvWatchlist}
                disabled={sortedResults.length === 0}
                style={{
                  padding: '6px 12px',
                  fontSize: '11px',
                  background: sortedResults.length > 0 ? 'var(--accent-primary)' : 'var(--bg-surface)',
                  color: sortedResults.length > 0 ? '#fff' : 'var(--text-muted)',
                  border: `1px solid ${sortedResults.length > 0 ? 'var(--accent-primary)' : 'var(--border-base)'}`,
                  borderRadius: 'var(--radius-sm)',
                  cursor: sortedResults.length > 0 ? 'pointer' : 'not-allowed',
                  fontWeight: 600,
                  fontFamily: 'var(--font-mono)',
                }}
                title="TradingView の銘柄リストにインポートできる .txt をダウンロード"
              >
                📤 TVリストをダウンロード
              </button>
            </div>
          </div>
          {sortedResults.length === 0 ? (
            <div style={{ padding: '32px', textAlign: 'center', display: 'grid', gap: '12px', justifyItems: 'center' }}>
              <div style={{
                width: '44px',
                height: '44px',
                borderRadius: 999,
                display: 'grid',
                placeItems: 'center',
                color: 'var(--text-muted)',
                background: 'var(--bg-elevated)',
                border: '1px solid var(--border-base)',
                fontSize: '18px',
              }}>
                0
              </div>
              <div>
                <p style={{ fontSize: '13px', fontWeight: 800, color: 'var(--text-primary)', margin: '0 0 4px' }}>
                  該当する銘柄がありません
                </p>
                <p style={{ fontSize: '12px', color: 'var(--text-muted)', margin: 0 }}>
                  出来高下限・決算日・200日線・HEXステージのいずれかを緩めると候補が戻りやすいです。
                </p>
              </div>
              <button
                type="button"
                onClick={resetAllFilters}
                style={mcChipStyle(false)}
              >
                条件をすべてクリア
              </button>
            </div>
          ) : (
            <>
              {tableView !== 'compact' && <MlProbabilityNote probability={mlProbability} />}
              <DataTable
                caption="従来テクニカルの結果"
                rows={displayedResults}
                rowKey={(row) => row.ticker}
                columns={resultColumns(tableView, { referenceDate, tradingDates, copiedTicker, onCopyTv: copyTvSymbol, sparkline: sparklineOf, probability: mlProbability })}
                onSort={(key) => { if (isSortKey(key)) toggleSort(key) }}
                sort={sort}
                maxHeight="max-h-[72vh]"
                stickyFirst
                density="compact"
              />
              <p className="border-t border-[var(--color-border-subtle)] px-3 py-1.5 text-[11px] text-[var(--color-text-tertiary)]">
                売買代金は終値×出来高で代用（期間ランキングと同じ）。値が無いものは「—」、並べ替えでは常に最後。
              </p>
            </>
          )}
        </div>
      )}
      </div>
    </div>
  )
}

// 結果の表の列。先頭は見本の案D の列（今の API で出せるもの）、その後ろに今の表にある列。
// 見せ方（判断・主要・全列）は列の key の一覧で選ぶ。全列は全部。
const RESULT_VIEW_COLUMNS: Record<Exclude<TableView, 'all'>, ReadonlySet<string>> = {
  compact: new Set(['stock', 'stage', 'price', 'changePercent', 'shortTermCheck', 'physicalStatus', 'sma200Angle', 'physicalMomentumScore']),
  core: new Set([
    'stock', 'marketSegment', 'sectorLarge', 'sector33', 'majorCategory', 'stage', 'sparkline20d', 'price', 'changePercent', 'return20d', 'volume', 'turnover', 'marketCap',
    'probUp20', 'probDown20', 'probUp10', 'probDown10',
    'shortTermCheck', 'physicalStatus', 'subIndustry', 'sma200Angle', 'physicalMomentumScore', 'physicalForceScore', 'physicalEnergyScore',
  ]),
}

type PctKey = 'changePercent' | 'changePercentWeek' | 'changePercentMonth' | 'perfPct3m' | 'perfPct6m' | 'perfPctYtd' | 'return20d'
type TextKey = 'sectorLarge' | 'sector33' | 'majorCategory' | 'subIndustry'

function resultColumns(view: TableView, context: {
  referenceDate: string | null
  tradingDates: string[]
  copiedTicker: string | null
  onCopyTv: (ticker: string, marketSegment: string) => void
  // 20日の値動きの終値。まだ読んでいない銘柄は undefined
  sparkline: (ticker: string) => number[] | undefined
  probability: MlProbabilityDay | null
}): Array<DataColumn<StockRow>> {
  const { referenceDate, tradingDates, copiedTicker, onCopyTv, sparkline, probability } = context
  // 確率の見出しにカーソルを乗せた時: モデルの名前と学習日・結果が出た日の数（学習に使ったデータの正解率は出さない）
  const probabilityTitle = (horizon: 10 | 20) => {
    const model = probability?.models.find((item) => item.horizonDays === horizon)
    return [
      ML_PROBABILITY_MEANING,
      probability?.status === 'error'
        ? '確率を読めませんでした'
        : model ? `モデル: 上昇 ${model.upModel ?? '—'}・下落 ${model.downModel ?? '—'}（学習日 ${model.trainedAt ?? '不明'}）` : 'この日のモデルの記録はありません',
      `精度検証中（結果が出た日 ${probability?.resolvedDays ?? 0} 日）`,
      '学習に使ったデータの正解率は出しません',
    ].join('\n')
  }
  const prob = (key: ProbKey, label: string, horizon: 10 | 20, color: string, divider = false): DataColumn<StockRow> => ({
    key, label: <span title={probabilityTitle(horizon)}>{label}</span>, group: ML_PROBABILITY_GROUP, sortKey: key, width: 'w-[108px]',
    className: divider ? 'border-l border-[#cfd7e2]' : undefined,
    cell: (row) => <ProbabilityCell value={row[key] ?? null} color={color} />,
  })
  const OTHER = 'そのほか'
  const pct = (key: PctKey, label: string, group: string): DataColumn<StockRow> => ({
    key, label, group, sortKey: key, align: 'right', width: 'w-[80px]',
    className: (row) => `font-mono ${changeToneClass(row[key])}`,
    cell: (row) => formatChangePct(row[key]),
  })
  const text = (key: TextKey, label: string, group: string, width: string, className = ''): DataColumn<StockRow> => ({
    key, label, group, sortKey: key, width, className: `truncate ${className}`,
    title: (row) => row[key] ?? undefined,
    cell: (row) => row[key] || NO_VALUE,
  })
  const large = (key: 'volume' | 'avgVolume10d' | 'avgVolume30d', label: string, group: string): DataColumn<StockRow> => ({
    key, label, group, sortKey: key, align: 'right', width: 'w-[80px]', className: 'font-mono',
    cell: (row) => formatLargeJp(row[key]),
  })
  const score = (key: 'physicalForceScore' | 'physicalEnergyScore', label: string): DataColumn<StockRow> => ({
    key, label, group: OTHER, sortKey: key, align: 'right', width: 'w-[64px]', className: 'font-mono',
    cell: (row) => <span style={{ color: scoreColor(row[key]) }}>{fmtScore(row[key])}</span>,
  })
  const angle = (key: 'sma5Angle' | 'sma25Angle' | 'sma75Angle', label: string): DataColumn<StockRow> => ({
    key, label, group: OTHER, sortKey: key, align: 'right', width: 'w-[88px]',
    className: (row) => `font-mono ${changeToneClass(row[key])}`,
    cell: (row) => fmtAngle(row[key] ?? undefined),
  })
  const columns: Array<DataColumn<StockRow>> = [
    {
      // 横幅 1600 以上（1680 など）は名前を長く出す。切れた名前は、欄にカーソルを乗せると title で全部出る
      key: 'stock', label: 'コード・銘柄名', group: '銘柄', sortKeys: [{ key: 'ticker', label: 'コード' }, { key: 'name', label: '銘柄名' }], width: 'w-[248px] min-[1600px]:w-[360px]',
      title: (row) => `${row.ticker} ${row.name}`,
      cell: (row) => <>
        <span className="flex min-w-0 items-center gap-1">
          <span className="shrink-0"><WatchlistButton ticker={row.ticker} size="sm" /></span>
          <RankingStockCell market="JP" ticker={row.ticker} name={row.name} href={`/stock/${encodeURIComponent(row.ticker)}`} analysisDate={referenceDate} context="screener" />
        </span>
        {row.twoYearLineStatus && (
          <span className="block whitespace-normal pb-1">
            <TwoYearLineResultBadge
              status={row.twoYearLineStatus}
              pattern={row.twoYearLinePattern}
              periods={row.twoYearLinePeriods}
              startClose={row.twoYearLineStartClose}
              endClose={row.twoYearLineEndClose}
              angleDeg={row.twoYearLineAngleDeg}
              lastCandleRisePct={row.twoYearLineLastCandleRisePct}
              confirmedDistancePct={row.twoYearLineConfirmedDistancePct}
              asOfDate={row.twoYearLineAsOfDate}
              priceBasisVersion={row.twoYearLinePriceBasisVersion}
            />
          </span>
        )}
      </>,
    },
    {
      key: 'marketSegment', label: '市場', group: '市場・業種', sortKey: 'marketSegment', width: 'w-[112px]', className: 'truncate',
      title: (row) => row.marketSegment || undefined,
      cell: (row) => row.marketSegment
        ? <span className="rounded-[3px] border border-[var(--color-border-default)] px-[5px] text-[11px] leading-[17px] text-[var(--color-text-secondary)]">{row.marketSegment}</span>
        : NO_VALUE,
    },
    text('sectorLarge', '17業種', '市場・業種', 'w-[128px]', 'text-[var(--color-text-secondary)]'),
    text('sector33', '33業種', '市場・業種', 'w-[112px]'),
    text('majorCategory', '60分類', '市場・業種', 'w-[128px]', 'font-medium'),
    {
      key: 'stage', label: 'ステージ 日｜週｜月', group: '状態', width: 'w-[150px]',
      cell: (row) => <StageCode stages={[row.daily_a_stage, row.daily_b_stage, row.weekly_a_stage, row.weekly_b_stage, row.monthly_a_stage, row.monthly_b_stage]} />,
    },
    {
      // 20 営業日前からの終値の線（③ T4）。線の両端は 20日騰落と同じ 2 日。並べ替えない
      key: 'sparkline20d', label: '20日の値動き', group: '値動き', width: 'w-[104px]',
      cell: (row) => {
        const values = sparkline(row.ticker)
        return values === undefined
          ? <span className="inline-block h-[24px] w-[92px]" aria-hidden="true" />
          : <Sparkline values={values} label={`${row.ticker} の20日の値動き`} width={92} height={24} emptyText={NO_VALUE} />
      },
    },
    { key: 'price', label: '終値', group: '値動き', sortKey: 'price', align: 'right', width: 'w-[84px]', className: 'font-mono', cell: (row) => formatPrice(row.price) },
    pct('changePercent', '前日比', '値動き'),
    pct('return20d', '20日騰落', '値動き'),
    large('volume', '出来高', '売買・規模'),
    {
      key: 'turnover', label: <span title="終値×出来高で代用">売買代金</span>, group: '売買・規模', sortKey: 'turnover', align: 'right', width: 'w-[84px]', className: 'font-mono',
      cell: (row) => formatLargeJp(turnoverOf(row)),
    },
    {
      key: 'marketCap', label: '時価総額', group: '売買・規模', sortKey: 'marketCap', align: 'right', width: 'w-[88px]', className: 'font-mono',
      title: (row) => marketCapMissingReason(row) ?? undefined,
      cell: (row) => formatLargeJp(row.marketCap != null && row.marketCap > 0 ? row.marketCap : null),
    },
    // 見本の案D の右端の 4 列（③ T5b）。上昇は薄い赤・下落は薄い青の棒（株価の上がり下がりの濃い赤・青とは分ける）。
    // 20 日を先、10 日を後（12/30 オーナー）
    prob('probUp20', '上昇確率20日', 20, '#d9898a'),
    prob('probDown20', '下落確率20日', 20, '#7fa7d6'),
    prob('probUp10', '上昇確率10日', 10, '#d9898a', true),
    prob('probDown10', '下落確率10日', 10, '#7fa7d6'),
    { key: 'shortTermCheck', label: '短期チェック', group: OTHER, sortKey: 'shortTermCheckScore', width: 'w-[152px]', cell: (row) => <ShortTermCheckBadge row={row} /> },
    { key: 'physicalStatus', label: '物理状態', group: OTHER, sortKey: 'physicalStatusScore', width: 'w-[140px]', cell: (row) => <PhysicalStatusBadge row={row} /> },
    {
      key: 'physicalMomentumScore', label: 'PMS', group: OTHER, sortKey: 'physicalMomentumScore', align: 'right', width: 'w-[80px]', className: 'font-mono',
      cell: (row) => <span style={{ color: scoreColor(row.physicalMomentumScore) }}>
        {fmtScore(row.physicalMomentumScore)}
        <span style={{ marginLeft: '4px', color: 'var(--text-muted)', fontSize: '10px' }}>{pmsTrendSymbol(row.physicalMomentumTrend)}</span>
      </span>,
    },
    score('physicalForceScore', 'PFS'),
    score('physicalEnergyScore', 'PES'),
    {
      key: 'physicalMomentumRank', label: 'PMS順位', group: OTHER, sortKey: 'physicalMomentumRank', align: 'right', width: 'w-[72px]', className: 'font-mono',
      cell: (row) => row.physicalMomentumRank != null ? row.physicalMomentumRank.toLocaleString('ja-JP') : NO_VALUE,
    },
    {
      key: 'sma200Angle', label: 'SMA200角度', group: OTHER, sortKey: 'sma200Angle', align: 'right', width: 'w-[124px]',
      className: (row) => `font-mono ${sma200ToneClass(row.sma200Angle ?? undefined)}`,
      cell: (row) => fmtLongSmaAngle(row.sma200Angle ?? undefined),
    },
    angle('sma5Angle', 'SMA5角度'),
    angle('sma25Angle', 'SMA25角度'),
    angle('sma75Angle', 'SMA75角度'),
    pct('changePercentWeek', '週%', OTHER),
    pct('changePercentMonth', '月%', OTHER),
    pct('perfPct3m', '3ヶ月%', OTHER),
    pct('perfPct6m', '6ヶ月%', OTHER),
    pct('perfPctYtd', '年初来%', OTHER),
    large('avgVolume10d', '平均10日', OTHER),
    large('avgVolume30d', '平均30日', OTHER),
    text('subIndustry', '業種細分類', OTHER, 'w-[140px]'),
    {
      key: 'marginType', label: '貸借/信用', group: OTHER, sortKey: 'marginType', width: 'w-[80px]',
      cell: (row) => row.marginType ? (
        <span style={{
          display: 'inline-block',
          padding: '1px 6px',
          fontSize: '10px',
          border: `1px solid ${row.marginType === '貸借' ? 'var(--accent-primary)' : 'var(--text-muted)'}`,
          color: row.marginType === '貸借' ? 'var(--accent-primary)' : 'var(--text-muted)',
          borderRadius: '2px',
        }}>
          {row.marginType}
        </span>
      ) : NO_VALUE,
    },
    {
      key: 'tvSymbol', label: 'TV形式', group: OTHER, width: 'w-[136px]',
      cell: (row) => {
        const tv = toTvSymbol(row.ticker, row.marketSegment)
        const copied = copiedTicker === row.ticker
        return (
          <button
            onClick={() => onCopyTv(row.ticker, row.marketSegment)}
            title={copied ? 'コピーしました' : `${tv} をクリップボードにコピー`}
            style={{
              padding: '2px 8px',
              fontSize: '11px',
              fontFamily: 'var(--font-mono)',
              fontWeight: 600,
              background: copied ? 'var(--price-up, #22c55e)' : 'var(--bg-elevated)',
              color: copied ? '#fff' : 'var(--text-secondary)',
              border: `1px solid ${copied ? 'var(--price-up, #22c55e)' : 'var(--border-base)'}`,
              borderRadius: 'var(--radius-sm)',
              cursor: 'pointer',
              transition: 'all 0.15s',
            }}
          >
            {copied ? '✓ コピー済み' : tv}
          </button>
        )
      },
    },
    {
      key: 'earningsLastDate', label: '前回決算', group: OTHER, sortKey: 'earningsLastDate', width: 'w-[124px]',
      // 1 行に収める（「全列」の行の高さを「主要」とそろえる、12/30 オーナー）。入らない字は省略し、乗せると全部出る
      title: (row) => {
        const lastEarnings = earningsLastDisplay(row)
        return `${row.earningsLastDate ?? lastEarnings.label}・${lastEarnings.badge}\n${lastEarnings.title}`
      },
      cell: (row) => {
        const lastEarnings = earningsLastDisplay(row)
        return (
          <span className="flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap">
            <span className="shrink-0" style={{
              fontFamily: row.earningsLastDate ? 'var(--font-mono)' : undefined,
              fontSize: '11px',
              color: row.earningsLastDate ? 'var(--text-secondary)' : lastEarnings.color,
              fontWeight: row.earningsLastDate ? 500 : 700,
            }}>
              {row.earningsLastDate ?? lastEarnings.label}
            </span>
            <span className="min-w-0 truncate" style={earningsBadgeStyle(lastEarnings)}>{lastEarnings.badge}</span>
          </span>
        )
      },
    },
    {
      key: 'earningsLastElapsedDays', label: '前回から', group: OTHER, sortKey: 'earningsLastElapsedDays', align: 'right', width: 'w-[84px]', className: 'font-mono',
      cell: (row) => {
        const elapsed = daysSince(row.earningsLastDate, referenceDate)
        return <span style={{ color: elapsed == null ? earningsLastDisplay(row).color : elapsedDaysColor(elapsed) }}>
          {elapsed == null ? earningsLastDisplay(row).label : fmtDaysSince(elapsed)}
        </span>
      },
    },
    {
      key: 'earningsNextDate', label: '次回決算', group: OTHER, sortKey: 'earningsNextDate', width: 'w-[156px]',
      // 1 行に収める（日付と札だけ。時刻と前場・後場は乗せると出る。12/30 オーナー）
      title: (row) => {
        const nextEarnings = earningsNextDisplay(row)
        return `${row.earningsNextDate ?? nextEarnings.label}${earningsNextTimeText(row)}・${nextEarnings.badge}\n${nextEarnings.title}`
      },
      cell: (row) => {
        const nextEarnings = earningsNextDisplay(row)
        return (
          <span className="flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap">
            <span className="shrink-0" style={{
              fontFamily: row.earningsNextDate ? 'var(--font-mono)' : undefined,
              fontSize: '11px',
              color: row.earningsNextDate ? 'var(--text-secondary)' : 'var(--text-muted)',
            }}>
              {row.earningsNextDate ?? nextEarnings.label}
            </span>
            <span className="min-w-0 truncate" style={earningsBadgeStyle(nextEarnings)}>{nextEarnings.badge}</span>
          </span>
        )
      },
    },
    {
      key: 'earningsNextBusinessDays', label: '残営業日', group: OTHER, sortKey: 'earningsNextBusinessDays', align: 'right', width: 'w-[104px]', className: 'font-mono',
      cell: (row) => {
        const days = businessDaysUntil(row.earningsNextDate, referenceDate, tradingDates)
        return <span style={{ color: daysColor(days) }}>{fmtBusinessDaysUntil(days)}</span>
      },
    },
  ]
  if (view === 'all') return columns
  const keys = RESULT_VIEW_COLUMNS[view]
  return columns.filter((column) => keys.has(column.key))
}

// 次回決算の時刻と前場・後場（欄の title に出す）。日付が無ければ空
function earningsNextTimeText(row: StockRow): string {
  if (!row.earningsNextDate) return ''
  const time = row.earningsNextTime
    ? `${row.earningsNextTime}${row.earningsNextTimeKind === 'predicted' ? '頃（予想）' : ''}`
    : '時刻未定'
  return ` ${time} / ${earningsTimeBucketLabel((row.earningsNextTimeBucket ?? 'unknown') as EarningsTimeBucket)}`
}

function earningsBadgeStyle(display: { color: string; border: string; background: string }): React.CSSProperties {
  return {
    display: 'inline-block',
    padding: '1px 5px',
    borderRadius: '2px',
    border: `1px solid ${display.border}`,
    color: display.color,
    background: display.background,
    fontSize: '10px',
    lineHeight: 1.25,
    fontWeight: 700,
  }
}

function ScreenerConditionPanel({
  chips,
  sort,
  onReset,
  onClearChip,
}: {
  chips: ActiveFilterChip[]
  sort: SortState | null
  onReset: () => void
  onClearChip: (key: string) => void
}) {
  const sortLabel = sort
    ? `${SORT_OPTIONS.find((option) => option.key === sort.key)?.label ?? sort.key} / ${sort.dir === 'desc' ? sortDirectionLabels(sort).desc : sortDirectionLabels(sort).asc}`
    : '未指定'
  return (
    <div className="card" style={{
      padding: '12px',
      display: 'grid',
      gridTemplateColumns: 'minmax(0, 1fr) auto',
      gap: '12px',
      alignItems: 'start',
      border: '1px solid var(--border-subtle)',
      background: 'var(--color-surface-subtle)',
    }}>
      <div style={{ minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '8px' }}>
          <span style={{ fontSize: '12px', fontWeight: 900, color: 'var(--text-primary)' }}>
            現在の条件
          </span>
          <span style={{
            padding: '2px 7px',
            borderRadius: 999,
            border: '1px solid var(--border-base)',
            color: 'var(--text-secondary)',
            background: 'var(--bg-elevated)',
            fontSize: '10px',
            fontWeight: 800,
            fontFamily: 'var(--font-mono)',
          }}>
            並び替え: {sortLabel}
          </span>
        </div>
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
          {chips.length === 0 ? (
            <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
              条件未指定。全銘柄から広く確認中。
            </span>
          ) : chips.map((chip) => (
            <button
              key={`${chip.key}-${chip.value}`}
              type="button"
              onClick={() => onClearChip(chip.key)}
              title={`${chip.label} 条件を外す`}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                padding: '4px 8px',
                borderRadius: 999,
                fontSize: '11px',
                fontWeight: 800,
                whiteSpace: 'nowrap',
                cursor: 'pointer',
                ...filterChipToneStyle(chip.tone ?? 'neutral'),
              }}
            >
              <span style={{ opacity: 0.72 }}>{chip.label}</span>
              <span>{chip.value}</span>
              <span aria-hidden="true" style={{ opacity: 0.7, fontWeight: 900 }}>×</span>
            </button>
          ))}
        </div>
      </div>
      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
        <button
          type="button"
          onClick={onReset}
          style={{
            ...mcChipStyle(false),
            borderColor: chips.length > 0 ? 'var(--accent-primary)' : 'var(--border-base)',
            color: chips.length > 0 ? 'var(--accent-primary)' : 'var(--text-secondary)',
            fontWeight: 800,
          }}
        >
          全条件クリア
        </button>
      </div>
    </div>
  )
}

function ResultSummaryStrip({ metrics }: { metrics: SummaryMetric[] }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '8px' }}>
      {metrics.map((metric) => (
        <div
          key={metric.label}
          className="card"
          style={{
            padding: '10px 12px',
            minHeight: 72,
            border: `1px solid ${filterChipToneStyle(metric.tone ?? 'neutral').borderColor}`,
            background: filterChipToneStyle(metric.tone ?? 'neutral').background,
          }}
        >
          <div style={{ fontSize: '10px', color: 'var(--text-muted)', fontWeight: 800, marginBottom: '5px' }}>
            {metric.label}
          </div>
          <div style={{ fontSize: '17px', lineHeight: 1.15, fontWeight: 900, color: filterChipToneStyle(metric.tone ?? 'neutral').color }}>
            {metric.value}
          </div>
          <div style={{ marginTop: '4px', fontSize: '11px', color: 'var(--text-secondary)' }}>
            {metric.sub}
          </div>
        </div>
      ))}
    </div>
  )
}

function ScreenerLoadingSkeleton() {
  return (
    <div className="card" style={{ overflow: 'hidden' }}>
      <div style={{ padding: '10px 12px', borderBottom: '1px solid var(--border-subtle)' }}>
        <div style={{ ...skeletonBlock, width: '180px', height: '14px' }} />
      </div>
      <div style={{ padding: '10px 12px', display: 'grid', gap: '8px' }}>
        {Array.from({ length: 8 }).map((_, index) => (
          <div
            key={index}
            style={{
              display: 'grid',
              gridTemplateColumns: '70px minmax(130px, 1fr) 90px 80px 120px',
              gap: '10px',
              alignItems: 'center',
              minWidth: 0,
            }}
          >
            <div style={{ ...skeletonBlock, height: '12px' }} />
            <div style={{ ...skeletonBlock, height: '12px', width: `${70 + (index % 3) * 8}%` }} />
            <div style={{ ...skeletonBlock, height: '12px' }} />
            <div style={{ ...skeletonBlock, height: '12px' }} />
            <div style={{ ...skeletonBlock, height: '12px' }} />
          </div>
        ))}
      </div>
      <div style={{ padding: '0 12px 12px', fontSize: '11px', color: 'var(--text-muted)' }}>
        初回表示用データを段階ロード中です。
      </div>
    </div>
  )
}

function fmtScore(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return NO_VALUE
  return v.toFixed(2)
}

function fmtRate(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return NO_VALUE
  return `${(v * 100).toFixed(0)}%`
}

function fmtLift(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return NO_VALUE
  return `${v.toFixed(2)}x`
}

function scoreColor(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return 'var(--text-muted)'
  if (v > 0) return 'var(--price-up)'
  if (v < 0) return 'var(--price-down)'
  return 'var(--text-secondary)'
}

function pmsTrendSymbol(trend: StockRow['physicalMomentumTrend']): string {
  if (trend === 'rising') return '↑'
  if (trend === 'falling') return '↓'
  if (trend === 'flat') return '→'
  return ''
}

function shortTermTone(label: ShortTermCheckLabel) {
  switch (label) {
    case '強気優勢':
      return {
        color: 'var(--price-up)',
        border: 'rgba(220, 38, 38, 0.28)',
        background: 'rgba(220, 38, 38, 0.07)',
      }
    case '好転候補':
      return {
        color: '#0f766e',
        border: 'rgba(20, 184, 166, 0.3)',
        background: 'rgba(20, 184, 166, 0.07)',
      }
    case '下落警戒':
      return {
        color: 'var(--price-down)',
        border: 'rgba(37, 99, 235, 0.3)',
        background: 'rgba(37, 99, 235, 0.07)',
      }
    case '弱含み注意':
      return {
        color: '#1d4ed8',
        border: 'rgba(37, 99, 235, 0.22)',
        background: 'rgba(37, 99, 235, 0.05)',
      }
    default:
      return {
        color: 'var(--text-secondary)',
        border: 'var(--border-base)',
        background: 'var(--bg-elevated)',
      }
  }
}

function shortTermFilterChipStyle(label: ShortTermCheckLabel, active: boolean): React.CSSProperties {
  const tone = shortTermTone(label)
  return {
    background: active ? tone.color : tone.background,
    color: active ? '#fff' : tone.color,
    border: `1px solid ${active ? tone.color : tone.border}`,
    fontWeight: 700,
  }
}

// 確率の欄（見本の案D）: 52px の薄い溝に棒と、整数の %。値が無ければ「—」。
// 棒は 0〜100% の目盛り（12/30 オーナー：50% で満ちると 51% と 57% が同じ長さになる）。0 より大きい値は 2px 以上
function probabilityBarWidth(value: number): number {
  if (!(value > 0)) return 0
  return Math.max(2, Math.round(Math.min(100, value) / 100 * 52))
}

function ProbabilityCell({ value, color }: { value: number | null; color: string }) {
  if (value == null || !Number.isFinite(value)) return <span className="block text-right">{NO_VALUE}</span>
  return (
    <span className="flex items-center justify-end gap-[6px]">
      <span className="block h-[6px] w-[52px] overflow-hidden rounded-[3px] bg-[#edf0f4]" aria-hidden="true">
        <span className="block h-[6px] rounded-[3px]" style={{ width: `${probabilityBarWidth(value)}px`, background: color }} />
      </span>
      <span className="inline-block w-[32px] text-right font-mono">{Math.round(value)}%</span>
    </span>
  )
}

// 確率の意味は、カーソルを乗せなくても読めるように表の上にいつも出す（12/28 オーナー）
function MlProbabilityNote({ probability }: { probability: MlProbabilityDay | null }) {
  return (
    <p className="border-b border-[var(--color-border-subtle)] px-3 py-1.5 text-[11px] leading-[1.6] text-[var(--color-text-secondary)]">
      <span className="font-semibold">{ML_PROBABILITY_GROUP}</span>　{ML_PROBABILITY_MEANING}。
      {probability?.status === 'partial' && <span className="ml-1 text-[var(--color-text-primary)]">この日は一部の銘柄がそろう前に計算した値です（精度の確かめには使いません）。</span>}
      {probability?.status === 'none' && <span className="ml-1">この日の確率の記録はありません（記録を始める前の日か、モデルが無かった日）。</span>}
      {probability?.status === 'no_table' && <span className="ml-1">確率の記録はまだありません（記録の表が作られる前です）。</span>}
      {probability?.status === 'error' && <span className="ml-1 text-[var(--color-text-primary)]">確率を読めませんでした（一覧はそのまま出しています）。</span>}
    </p>
  )
}

function ShortTermCheckBadge({ row }: { row: StockRow }) {
  const tone = shortTermTone(row.shortTermCheckLabel)
  const strengthText = formatShortTermStrength(row.shortTermCheckLabel, row.shortTermCheckScore)
  const title = [
    `${strengthText}（内部スコア ${row.shortTermCheckScore.toFixed(2)} を0〜100換算）`,
    ...(row.shortTermCheckReasons ?? []),
    row.shortTermCheckMlText ? `ML類似: ${row.shortTermCheckMlText}` : null,
  ].filter(Boolean).join(' / ')
  return (
    <span
      title={title}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '5px',
        border: `1px solid ${tone.border}`,
        background: tone.background,
        color: tone.color,
        borderRadius: '999px',
        padding: '3px 8px',
        fontSize: '11px',
        fontWeight: 800,
        whiteSpace: 'nowrap',
      }}
    >
      {row.shortTermCheckLabel}
      <small style={{ fontFamily: 'var(--font-mono)', opacity: 0.84 }}>
        / {strengthText}
      </small>
    </span>
  )
}

function physicalStatusTone(label: PhysicsStatus) {
  switch (label) {
    case '上昇加速':
    case '上昇継続':
      return {
        color: 'var(--price-up)',
        border: 'rgba(220, 38, 38, 0.28)',
        background: 'rgba(220, 38, 38, 0.07)',
      }
    case '押し目形成':
    case '反発準備':
      return {
        color: '#0f766e',
        border: 'rgba(20, 184, 166, 0.3)',
        background: 'rgba(20, 184, 166, 0.07)',
      }
    case '下落加速':
      return {
        color: 'var(--price-down)',
        border: 'rgba(37, 99, 235, 0.32)',
        background: 'rgba(37, 99, 235, 0.08)',
      }
    case '失速警戒':
      return {
        color: '#1d4ed8',
        border: 'rgba(37, 99, 235, 0.24)',
        background: 'rgba(37, 99, 235, 0.06)',
      }
    case '過熱注意':
      return {
        color: '#b45309',
        border: 'rgba(245, 158, 11, 0.34)',
        background: 'rgba(245, 158, 11, 0.1)',
      }
    default:
      return {
        color: 'var(--text-secondary)',
        border: 'var(--border-base)',
        background: 'var(--bg-elevated)',
      }
  }
}

function physicalStatusFilterChipStyle(label: PhysicsStatus, active: boolean): React.CSSProperties {
  const tone = physicalStatusTone(label)
  return {
    background: active ? tone.color : tone.background,
    color: active ? '#fff' : tone.color,
    border: `1px solid ${active ? tone.color : tone.border}`,
    fontWeight: 700,
  }
}

function PhysicalStatusBadge({ row }: { row: StockRow }) {
  const tone = physicalStatusTone(row.physicalStatusLabel)
  const confidence = physicalStatusConfidencePct(row)
  const source = row.physicalStatusSourceDate ? `特徴量日付 ${row.physicalStatusSourceDate}` : '特徴量未取得'
  const score = row.physicalStatusScore != null && Number.isFinite(row.physicalStatusScore)
    ? ` / 並び替えスコア ${row.physicalStatusScore.toFixed(1)}`
    : ''
  const target = row.physicalStatusTargetDirection === 'up'
    ? '上昇'
    : row.physicalStatusTargetDirection === 'down'
      ? '下落'
      : row.physicalStatusTargetDirection === 'wait'
        ? '見送り'
        : '未検証'
  const calibration = row.physicalStatusHitRate != null
    ? ` / 過去検証 ${row.physicalStatusHorizonDays ?? '-'}営業日 ${target}: 的中${fmtRate(row.physicalStatusHitRate)} base${fmtRate(row.physicalStatusBaseRate)} lift${fmtLift(row.physicalStatusLift)} 信頼${row.physicalStatusConfidence?.toFixed(0) ?? '-'} n=${row.physicalStatusSampleCount ?? '-'} 評価日${row.physicalStatusEvaluationDate ?? '-'}`
    : ' / 過去検証は次回ML日次後に反映'
  return (
    <span
      title={`${source}${score}${calibration}`}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '5px',
        border: `1px solid ${tone.border}`,
        background: tone.background,
        color: tone.color,
        borderRadius: '999px',
        padding: '3px 8px',
        fontSize: '11px',
        fontWeight: 800,
        whiteSpace: 'nowrap',
      }}
    >
      {row.physicalStatusLabel}
      {confidence != null ? (
        <small style={{ fontFamily: 'var(--font-mono)', opacity: 0.82 }}>
          確度{formatPhysicalConfidence(confidence)}
        </small>
      ) : row.physicalStatusScore != null && Number.isFinite(row.physicalStatusScore) && (
        <small style={{ fontFamily: 'var(--font-mono)', opacity: 0.78 }}>
          {row.physicalStatusScore.toFixed(0)}
        </small>
      )}
    </span>
  )
}

function physicalStatusConfidencePct(row: StockRow): number | null {
  if (row.physicalStatusConfidence != null && Number.isFinite(row.physicalStatusConfidence)) {
    return clampPercent(row.physicalStatusConfidence)
  }
  if (row.physicalStatusHitRate != null && Number.isFinite(row.physicalStatusHitRate)) {
    const hitRate = normalizeRate(row.physicalStatusHitRate)
    const baseRate = row.physicalStatusBaseRate != null && Number.isFinite(row.physicalStatusBaseRate)
      ? normalizeRate(row.physicalStatusBaseRate)
      : null
    const lift = row.physicalStatusLift != null && Number.isFinite(row.physicalStatusLift)
      ? row.physicalStatusLift
      : null
    const liftBonus = lift != null ? Math.max(-15, Math.min(15, (lift - 1) * 12)) : 0
    const baseBonus = baseRate != null ? Math.max(-12, Math.min(12, (hitRate - baseRate) * 35)) : 0
    return clampPercent((hitRate * 100) + liftBonus + baseBonus)
  }
  return null
}

function normalizeRate(value: number): number {
  if (!Number.isFinite(value)) return 0
  if (value > 1) return Math.max(0, Math.min(1, value / 100))
  return Math.max(0, Math.min(1, value))
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, value))
}

function formatPhysicalConfidence(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '未検証'
  return `${Math.round(value)}%`
}

function fmtAngle(v: number | undefined): string {
  if (v == null || !Number.isFinite(v)) return NO_VALUE
  const sign = v > 0 ? '+' : ''
  return `${sign}${v.toFixed(2)}°`
}

function fmtLongSmaAngle(v: number | undefined): string {
  if (v == null || !Number.isFinite(v)) return NO_VALUE
  const label = ma200DirectionLabel(v)
  return `${label} ${fmtAngle(v)}`
}

function ma200DirectionOf(v: number | null | undefined): Ma200Direction | null {
  if (v == null || !Number.isFinite(v)) return null
  if (Math.abs(v) < MA200_FLAT_THRESHOLD) return 'flat'
  return v > 0 ? 'up' : 'down'
}

function ma200DirectionLabel(v: number | null | undefined): string {
  const direction = ma200DirectionOf(v)
  if (direction === 'up') return '上向き'
  if (direction === 'down') return '下向き'
  if (direction === 'flat') return '横ばい'
  return '判定不可'
}

function sma200ToneClass(v: number | undefined): string {
  if (ma200DirectionOf(v) === 'flat') return 'text-[var(--color-text-secondary)]'
  return changeToneClass(v)
}

/** 売買代金の代用（終値×出来高）。DB に売買代金の列が無いため */
function turnoverOf(row: StockRow): number | null {
  return row.price != null && row.volume != null ? row.price * row.volume : null
}

/** 時価総額が無いときの理由（表は「—」にして、理由は title に出す） */
function marketCapMissingReason(row: StockRow): string | null {
  if (row.marketCap != null && row.marketCap > 0) return null
  if (row.marketCapStatus === 'not_applicable') return '対象外'
  if (row.marketCapStatus === 'price_missing') return '株価なし'
  return '未取得'
}

function earningsNextDisplay(row: StockRow): {
  label: string
  badge: string
  title: string
  color: string
  border: string
  background: string
} {
  const source = earningsSourceLabel(row.earningsNextDateSource)
  const fiscal = row.earningsNextFiscalPeriod ? ` / ${row.earningsNextFiscalPeriod}` : ''
  switch (row.earningsNextDateKind) {
    case 'confirmed':
      return {
        label: row.earningsNextDate ?? '公式予定',
        badge: source ? `公式 ${source}` : '公式予定',
        title: `公式ソースから取得した決算発表予定です${fiscal}。`,
        color: 'var(--accent-primary)',
        border: 'var(--accent-primary)',
        background: 'var(--bg-elevated)',
      }
    case 'estimated':
      return {
        label: row.earningsNextDate ?? '推定',
        badge: '推定',
        title: '公式予定が未公表のため、直近の決算発表日から約3か月後として推定しています。確定日は決算ページで公式取得後に置き換わります。',
        color: 'var(--text-secondary)',
        border: 'var(--border-base)',
        background: 'var(--bg-surface)',
      }
    case 'not_applicable':
      return {
        label: '対象外',
        badge: '対象外',
        title: 'ETF、REIT、投資法人など、通常の事業会社決算予定として扱わない銘柄です。',
        color: 'var(--text-muted)',
        border: 'var(--border-subtle)',
        background: 'var(--bg-elevated)',
      }
    case 'not_announced':
      return {
        label: '未公表',
        badge: '公式予定なし',
        title: '過去の決算履歴はありますが、基準日以降の公式予定はまだDBにありません。',
        color: 'var(--text-muted)',
        border: 'var(--border-subtle)',
        background: 'var(--bg-elevated)',
      }
    case 'no_history':
    default:
      return {
        label: '未取得',
        badge: '履歴なし',
        title: 'この銘柄の決算発表予定・履歴がDBにありません。JPX公式またはJ-Quants取得後に反映されます。',
        color: 'var(--text-muted)',
        border: 'var(--border-subtle)',
        background: 'var(--bg-elevated)',
      }
  }
}

function earningsLastDisplay(row: StockRow): {
  label: string
  badge: string
  title: string
  color: string
  border: string
  background: string
} {
  const source = earningsSourceLabel(row.earningsLastDateSource)
  const fiscal = row.earningsLastFiscalPeriod ? ` / ${row.earningsLastFiscalPeriod}` : ''
  switch (row.earningsLastDateKind) {
    case 'reported':
      return {
        label: row.earningsLastDate ?? '前回決算',
        badge: source ? source : '実績',
        title: `J-Quants等から取得した決算発表実績です${fiscal}。`,
        color: 'var(--accent-primary)',
        border: 'var(--accent-primary)',
        background: 'var(--bg-elevated)',
      }
    case 'not_applicable':
      return {
        label: '対象外',
        badge: '対象外',
        title: 'ETF、REIT、投資法人など、通常の事業会社決算として扱わない銘柄です。',
        color: 'var(--text-muted)',
        border: 'var(--border-subtle)',
        background: 'var(--bg-elevated)',
      }
    case 'unverified':
      return {
        label: '未検証',
        badge: '未検証',
        title: '表示中の日付が、DBに保存済みのJ-Quants決算実績より古いため、前回決算を検証できません。',
        color: 'var(--text-muted)',
        border: 'var(--border-subtle)',
        background: 'var(--bg-elevated)',
      }
    case 'not_collected':
    default:
      return {
        label: '未取得',
        badge: '未取得',
        title: '普通株ですが、J-Quants fins/summary 由来の決算実績がまだDBにありません。補完バッチの対象です。',
        color: 'var(--text-muted)',
        border: 'var(--border-subtle)',
        background: 'var(--bg-elevated)',
      }
  }
}

function earningsSourceLabel(source: string | null | undefined): string | null {
  if (source === 'jquants_fins_summary') return 'JQ実績'
  if (source === 'jpx') return 'JPX'
  if (source === 'jquants') return 'JQ'
  return null
}

function sortValue(row: StockRow, key: SortKey, referenceDate: string | null, tradingDates: string[]): unknown {
  if (key === 'earningsLastElapsedDays') return daysSince(row.earningsLastDate, referenceDate)
  if (key === 'earningsNextBusinessDays') return businessDaysUntil(row.earningsNextDate, referenceDate, tradingDates)
  if (key === 'marketSegment') return marketSegmentSortValue(row.marketSegment)
  if (key === 'turnover') return turnoverOf(row)
  return (row as unknown as Record<string, unknown>)[key]
}

function marketSegmentSortValue(segment: string | null | undefined): string {
  const normalized = marketSegmentFilterValue(segment)
  const matchedIndex = MARKET_SEGMENT_SORT_ORDER.findIndex((item) => normalized.includes(item))
  const order = matchedIndex >= 0 ? matchedIndex : MARKET_SEGMENT_SORT_ORDER.length
  return `${String(order).padStart(2, '0')}:${normalized}`
}

function marketSegmentFilterValue(segment: string | null | undefined): string {
  return segment?.trim() || '未設定'
}

function parseDateUtc(dateStr: string | null | undefined): number | null {
  if (!dateStr) return null
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr)
  if (!m) return null
  return Date.UTC(+m[1], +m[2] - 1, +m[3])
}

function referenceDateUtc(referenceDate: string | null): number {
  const parsed = parseDateUtc(referenceDate)
  if (parsed != null) return parsed
  const now = new Date()
  return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
}

function referenceDateIso(referenceDate: string | null): string {
  const parsed = parseDateUtc(referenceDate)
  const base = parsed ?? referenceDateUtc(null)
  return formatIsoUtc(base)
}

function formatIsoUtc(time: number): string {
  const d = new Date(time)
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
}

function addDaysUtc(time: number, days: number): number {
  return time + days * 86400000
}

function isWeekdayUtc(time: number): boolean {
  const day = new Date(time).getUTCDay()
  return day >= 1 && day <= 5
}

/** 前回決算日から基準日までの経過日数。基準日は表示中のスナップショット日付。 */
function daysSince(dateStr: string | null | undefined, referenceDate: string | null): number | null {
  const target = parseDateUtc(dateStr)
  if (target == null) return null
  return Math.round((referenceDateUtc(referenceDate) - target) / 86400000)
}

/** 次回決算日までの残営業日数。DB内取引日を優先し、将来未収録分は平日換算する。 */
function businessDaysUntil(dateStr: string | null | undefined, referenceDate: string | null, tradingDates: string[]): number | null {
  const target = parseDateUtc(dateStr)
  if (target == null) return null
  const from = referenceDateIso(referenceDate)
  const to = formatIsoUtc(target)
  if (from === to) return 0
  if (to < from) return -countBusinessDaysForward(to, from, tradingDates)
  return countBusinessDaysForward(from, to, tradingDates)
}

function countBusinessDaysForward(fromExclusive: string, toInclusive: string, tradingDates: string[]): number {
  let count = tradingDates.filter((date) => date > fromExclusive && date <= toInclusive).length
  const latestTradingDate = tradingDates[tradingDates.length - 1]
  const fallbackStart = latestTradingDate && latestTradingDate > fromExclusive ? latestTradingDate : fromExclusive
  if (toInclusive > fallbackStart) {
    const start = parseDateUtc(fallbackStart)
    const end = parseDateUtc(toInclusive)
    if (start != null && end != null) {
      for (let time = addDaysUtc(start, 1); time <= end; time = addDaysUtc(time, 1)) {
        if (isWeekdayUtc(time)) count += 1
      }
    }
  }
  return count
}

function fmtDaysSince(d: number | null): string {
  if (d == null) return NO_VALUE
  if (d === 0) return '本日'
  if (d > 0) return `${d}日経過`
  return `${Math.abs(d)}日後`
}

function fmtBusinessDaysUntil(d: number | null): string {
  if (d == null) return NO_VALUE
  if (d === 0) return '本日'
  if (d > 0) return `${d}営業日`
  return `${d}営業日 (過去)`
}

function elapsedDaysColor(d: number | null): string {
  if (d == null) return 'var(--text-muted)'
  if (d < 0) return 'var(--accent-primary)'
  if (d <= 14) return 'var(--accent-primary)'
  if (d <= 45) return 'var(--text-secondary)'
  return 'var(--text-muted)'
}

function daysColor(d: number | null): string {
  if (d == null) return 'var(--text-muted)'
  if (d < 0) return 'var(--text-muted)'
  if (d <= 7) return 'var(--price-down, #ef4444)'    // 1週間以内: 強調赤
  if (d <= 30) return 'var(--accent-primary)'         // 1ヶ月以内: 強調
  return 'var(--text-secondary)'
}

function sortDirectionLabels(sort: SortState | null): { desc: string; asc: string } {
  if (!sort) return { desc: '多い順', asc: '少ない順' }
  const option = SORT_OPTIONS.find((item) => item.key === sort.key)
  return {
    desc: option?.descLabel ?? '降順',
    asc: option?.ascLabel ?? '昇順',
  }
}

function filterChipToneStyle(tone: ActiveFilterChip['tone'] = 'neutral'): React.CSSProperties {
  switch (tone) {
    case 'red':
      return {
        color: 'var(--price-up)',
        background: 'rgba(220, 38, 38, 0.07)',
        borderColor: 'rgba(220, 38, 38, 0.28)',
        border: '1px solid rgba(220, 38, 38, 0.28)',
      }
    case 'blue':
      return {
        color: 'var(--price-down)',
        background: 'rgba(37, 99, 235, 0.07)',
        borderColor: 'rgba(37, 99, 235, 0.28)',
        border: '1px solid rgba(37, 99, 235, 0.28)',
      }
    case 'green':
      return {
        color: '#0f766e',
        background: 'rgba(20, 184, 166, 0.08)',
        borderColor: 'rgba(20, 184, 166, 0.32)',
        border: '1px solid rgba(20, 184, 166, 0.32)',
      }
    case 'amber':
      return {
        color: '#b45309',
        background: 'rgba(245, 158, 11, 0.1)',
        borderColor: 'rgba(245, 158, 11, 0.34)',
        border: '1px solid rgba(245, 158, 11, 0.34)',
      }
    case 'purple':
      return {
        color: '#7c3aed',
        background: 'rgba(124, 58, 237, 0.08)',
        borderColor: 'rgba(124, 58, 237, 0.28)',
        border: '1px solid rgba(124, 58, 237, 0.28)',
      }
    default:
      return {
        color: 'var(--text-secondary)',
        background: 'var(--bg-elevated)',
        borderColor: 'var(--border-base)',
        border: '1px solid var(--border-base)',
      }
  }
}

const mcSelectStyle: React.CSSProperties = {
  padding: '5px 8px',
  fontSize: '12px',
  fontFamily: 'var(--font-mono)',
  background: 'var(--bg-elevated)',
  color: 'var(--text-primary)',
  border: '1px solid var(--border-base)',
  borderRadius: 'var(--radius-sm)',
  cursor: 'pointer',
  minWidth: '180px',
}

const mcChipStyle = (active: boolean): React.CSSProperties => ({
  padding: '6px 12px',
  fontSize: '11px',
  fontFamily: 'var(--font-mono)',
  background: active ? 'var(--accent-primary)' : 'var(--bg-elevated)',
  color: active ? '#fff' : 'var(--text-secondary)',
  border: `1px solid ${active ? 'var(--accent-primary)' : 'var(--border-base)'}`,
  borderRadius: 'var(--radius-sm)',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  fontWeight: active ? 600 : 400,
})

const skeletonBlock: React.CSSProperties = {
  width: '100%',
  borderRadius: '4px',
  background: 'linear-gradient(90deg, var(--bg-elevated), var(--bg-surface), var(--bg-elevated))',
  border: '1px solid var(--border-subtle)',
}

export function JpScreenerClient() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const mode = searchParams.get('mode') === 'legacy' ? 'legacy' : 'integrated'
  const setMode = (next: 'integrated' | 'legacy') => {
    const params = new URLSearchParams(searchParams.toString())
    if (next === 'legacy') params.set('mode', 'legacy')
    else params.delete('mode')
    router.replace(`/explore${params.size > 0 ? `?${params.toString()}` : ''}`, { scroll: false })
  }
  return (
    <div className="flex w-full min-w-0 flex-col gap-4">
      <PageTitle
        eyebrow="銘柄探索"
        title="スクリーナー"
        subtitle={mode === 'integrated'
          ? '業績・バリュエーション・株主還元・市場構造・テクニカルを、同じ基準日で横断して絞り込みます。'
          : '最新スナップショットを、6ステージ・移動平均・物理指標などテクニカル条件で絞り込みます（複数の軸はAND）。'}
      >
        <ExploreNav tab="screen" area="jp" />
        <ViewTabs
          label="スクリーナーの種類"
          current={mode}
          items={[
            { key: 'integrated', label: '統合スクリーナー', onClick: () => setMode('integrated') },
            { key: 'legacy', label: '従来テクニカル', onClick: () => setMode('legacy') },
          ]}
        />
      </PageTitle>
      {mode === 'integrated' ? <IntegratedScreener /> : <LegacyScreenerPage />}
    </div>
  )
}
