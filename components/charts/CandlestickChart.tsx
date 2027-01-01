// components/charts/CandlestickChart.tsx
// Phase 3.6: TradingView 外部ウィジェットを置換する自前ローソク足チャート。
// データは /api/history (= ローカル ohlcv_daily) を叩く。MA は JS 側で計算。
// lightweight-charts v5 (TradingView OSS) ベース。

'use client'

import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import {
  createChart,
  createSeriesMarkers,
  CandlestickSeries,
  LineSeries,
  HistogramSeries,
  ColorType,
  LineStyle,
  PriceScaleMode,
  type IChartApi,
  type ISeriesApi,
  type Logical,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts'
import type { OHLCV } from '@/types/stock'
import {
  CHART_INTERVAL_OPTIONS,
  angleDeg,
  defaultMaLinesForInterval,
  defaultPeriodForInterval,
  initialVisiblePeriodForInterval,
  intervalLabel,
  intervalToSpec,
  requiresTradingSessionCalendar,
  resampleOhlcv,
  resampleOhlcvOnCoveredTradingSessions,
  smaSeries as calcSmaSeries,
  stageFromThreeMa,
  type ChartIntervalCode,
} from '@/lib/timeframes'
import { movingAverageColor } from '@/lib/chart-colors'
import { STAGE_BORDER_COLORS, STAGE_CHIP_COLORS, STAGE_INK } from '@/lib/stage-colors'
import {
  aggregateTwentyFourMonthCandles,
  standardizedRisingCloseAngleDeg,
  type RisingCloseLine,
  type TwoYearCandle,
} from '@/lib/two-year-candles'
import {
  resolveTwoYearLineDisplay,
  resolveTwoYearLineDisplays,
  type ResolvedTwoYearLineDisplay,
  type TwoYearLineSlot,
} from '@/lib/two-year-line-display'
import { TwoYearLineSettings, useTwoYearLineDisplaySettings } from '@/components/charts/TwoYearLineSettings'
import {
  buildTwoYearLineRegistry,
  type TwoYearLineRegistry,
} from '@/lib/two-year-line-registry'
import { projectRisingCloseLineToBars } from '@/lib/two-year-line-chart-points'
import { buildTwoYearOverlayBoxes, twoYearTickLabel, TWO_YEAR_OVERLAY_CANDLE_MIN_SPACING_PX } from '@/lib/two-year-overlay'
import { TwoYearOverlayPrimitive } from '@/components/charts/TwoYearOverlayPrimitive'

export type TvInterval = ChartIntervalCode

export interface ChartDateRange {
  startDate: string
  endDate: string
}

/** チャートの下に時間軸をそろえて描く部品（個別銘柄の日足ステージの帯）に渡す、足の位置 */
export interface ChartTimeScaleLayout {
  /** 足を描く幅（右の価格の目盛りを除く、px） */
  plotWidth: number
  /** 足 1 本の間隔（px） */
  barSpacing: number
  /** 足の日付 → 足の真ん中の x（px）。見えていない足は 0〜plotWidth の外 */
  xByDate: ReadonlyMap<string, number>
}

interface CandlestickChartProps {
  ticker: string
  height?: number
  maLines?: number[]
  maLinesByInterval?: Partial<Record<TvInterval, number[]>>
  interval?: TvInterval
  showTimeframeSelector?: boolean
  timeframeOptions?: TvInterval[]
  market?: 'JP' | 'US'
  historyPeriod?: string
  /**
   * 全期間を取り、初めから全期間を表示する。API から取るときは、暦だけで区切れる足
   * (週足・月足・年足など) をサーバーで足にしてから受け取り、応答を日足の数十分の一にする。
   */
  fullHistory?: boolean
  initialVisiblePeriod?: string
  selectedRange?: ChartDateRange | null
  syncSelectedRange?: boolean
  rangeLabel?: string
  enableRangeDragSelect?: boolean
  analysisDate?: string | null
  revealAfterAnalysis?: boolean
  historyData?: OHLCV[]
  marketSessions?: readonly string[]
  marketAsOfDate?: string
  compact?: boolean
  /** Stock Detail と明示的なFixtureだけで24か月足ラインを有効にする。 */
  showTwoYearLines?: boolean
  /** 'segmented': 主要4足+「その他の足」select、余白なしのツールバー(オプトイン。既定は従来の全タブ表示) */
  toolbarVariant?: 'default' | 'segmented'
  /** 'strip': 要約をチャート直下の1〜2行にまとめる(オプトイン。既定は従来のカード表示) */
  summaryVariant?: 'cards' | 'strip'
  onVisibleRangeChange?: (range: ChartDateRange, interval: TvInterval, source?: 'visible' | 'drag') => void
  /** 渡したときだけ、作った時・動かした時・幅が変わった時に足の位置を知らせる（既定は何もしない） */
  onTimeScaleLayoutChange?: (layout: ChartTimeScaleLayout) => void
}

// segmented ツールバーで常時表示する足。残りは「その他の足」にまとめる
const PRIMARY_TIMEFRAMES: TvInterval[] = ['D', 'W', 'M', 'Y']

const TWO_YEAR_LINE_HALO_COLOR = 'rgba(255, 255, 255, 0.72)'

// ローソク足の色（日本式: 陽=赤、陰=青）と、2 年足の箱・終値の線に替えるときの透明
const CANDLE_SHOWN = {
  upColor: '#c62828', downColor: '#1565c0', borderUpColor: '#c62828',
  borderDownColor: '#1565c0', wickUpColor: '#c62828', wickDownColor: '#1565c0',
}
const CANDLE_HIDDEN = {
  upColor: 'transparent', downColor: 'transparent', borderUpColor: 'transparent',
  borderDownColor: 'transparent', wickUpColor: 'transparent', wickDownColor: 'transparent',
}

// 取得期間 (interval 別に必要 OHLCV 日数の目安)
const PERIOD_BY_INTERVAL: Record<TvInterval, string> = {
  D: '1y',   // 日足: 1 年
  '2D': '2y',
  '3D': '5y',
  W: '5y',   // 週足: 5 年
  '2W': '10y',
  '3W': 'all',
  M: '10y',  // 月足: 10 年
  '2M': '10y',
  '3M': 'all',
  '6M': 'all',
  Y: 'all',
  '2Y': 'all',
  '3Y': 'all',
  '5Y': 'all',
}

const PERIOD_DAYS: Record<string, number> = {
  '1mo': 30,
  '3mo': 90,
  '6mo': 180,
  '1y': 365,
  '2y': 730,
  '5y': 1825,
  '10y': 3650,
}

function maColor(period: number, index = 0): string {
  return movingAverageColor(period, index)
}

export function CandlestickChart({
  ticker,
  height = 500,
  maLines = [5, 25, 75, 200],
  maLinesByInterval,
  interval = 'D',
  showTimeframeSelector = false,
  timeframeOptions = ['D', '2D', '3D', 'W', '2W', '3W', 'M', '2M', '3M', '6M', 'Y', '2Y', '3Y', '5Y'],
  market = 'JP',
  historyPeriod,
  fullHistory = false,
  initialVisiblePeriod,
  selectedRange,
  syncSelectedRange = false,
  rangeLabel,
  enableRangeDragSelect = false,
  analysisDate = null,
  revealAfterAnalysis = false,
  historyData,
  marketSessions,
  marketAsOfDate,
  compact = false,
  showTwoYearLines = false,
  toolbarVariant = 'default',
  summaryVariant = 'cards',
  onVisibleRangeChange,
  onTimeScaleLayoutChange,
}: CandlestickChartProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const twoYearLineExtensionRef = useRef<SVGSVGElement>(null)
  const paintTwoYearLineExtensionsRef = useRef<() => void>(() => {})
  const rangeHighlightRef = useRef<HTMLDivElement>(null)
  const dragSelectionRef = useRef<HTMLDivElement>(null)
  const chartRef = useRef<IChartApi | null>(null)
  const selectedRangeRef = useRef<ChartDateRange | null>(selectedRange ?? null)
  const onVisibleRangeChangeRef = useRef<typeof onVisibleRangeChange>(onVisibleRangeChange)
  const onTimeScaleLayoutChangeRef = useRef<typeof onTimeScaleLayoutChange>(onTimeScaleLayoutChange)
  const applyingRangeRef = useRef(false)
  const readyForVisibleEventsRef = useRef(false)
  const lastEmittedRangeKeyRef = useRef('')
  const dragStartXRef = useRef(0)
  const draggingRangeRef = useRef(false)
  const [data, setData] = useState<OHLCV[] | null>(null)
  const [fetchedMarketSessions, setFetchedMarketSessions] = useState<readonly string[]>(marketSessions ?? [])
  const [fetchedMarketAsOfDate, setFetchedMarketAsOfDate] = useState<string | null>(marketAsOfDate ?? null)
  const [twoYearRegistry, setTwoYearRegistry] = useState<TwoYearLineRegistry | null>(null)
  const [twoYearRegistryStatus, setTwoYearRegistryStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const { settings: twoYearDisplaySettings, updateSlot: updateTwoYearSlot, reset: resetTwoYearDisplay } = useTwoYearLineDisplaySettings()
  const twoYearDisplaysRef = useRef<ReadonlyMap<string, ResolvedTwoYearLineDisplay>>(new Map())
  const twoYearSeriesEntriesRef = useRef<TwoYearSeriesEntry[]>([])
  const [priceScaleMode, setPriceScaleMode] = useState<'normal' | 'logarithmic'>('normal')
  // 2 年足を重ねる・高値安値の枠（どちらも初めは切。画面だけの表示で、計算の値は変えない）
  const [twoYearOverlay, setTwoYearOverlay] = useState(false)
  const [twoYearRange, setTwoYearRange] = useState(false)
  const twoYearRangeRef = useRef(twoYearRange)
  twoYearRangeRef.current = twoYearRange
  const twoYearOverlayPrimitiveRef = useRef<TwoYearOverlayPrimitive | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [activeInterval, setActiveInterval] = useState<TvInterval>(interval)
  const effectiveInterval = showTimeframeSelector ? activeInterval : interval
  const effectiveMaLines = maLinesByInterval?.[effectiveInterval] ?? (showTimeframeSelector ? defaultMaLinesForInterval(effectiveInterval) : maLines)
  const [selectedMAs, setSelectedMAs] = useState<number[]>(maLines)
  const [rangeDragEnabled, setRangeDragEnabled] = useState(false)
  const maLinesKey = effectiveMaLines.join(',')
  // 重ねるのは 2 年より短い足だけ（3 年足・5 年足は足 1 本が 2 年足をまたぐので出さない）
  const canOverlayTwoYear = !compact && showTwoYearLines && !['2Y', '3Y', '5Y'].includes(effectiveInterval)
  const overlayActive = canOverlayTwoYear && twoYearOverlay
  // 重ねる表示は過去 6 年から見るので、全期間を取る（同じ API・同じ値）
  const fetchPeriod = fullHistory || overlayActive ? 'all' : historyPeriod ?? PERIOD_BY_INTERVAL[effectiveInterval] ?? defaultPeriodForInterval(effectiveInterval)
  const effectiveSpec = intervalToSpec(effectiveInterval)
  const needsMarketCalendar = effectiveInterval === '2Y' || requiresTradingSessionCalendar(effectiveSpec)
  // 足の日付はその足の最後の日なので、受け取った足をもう一度 resampleOhlcv しても変わらない。
  const serverInterval = fullHistory && !needsMarketCalendar && effectiveInterval !== 'D' ? effectiveInterval : null
  const visiblePeriod = initialVisiblePeriod ?? (fullHistory ? 'all' : initialVisiblePeriodForInterval(effectiveInterval))
  const canRangeDragSelect = Boolean(enableRangeDragSelect && onVisibleRangeChange)

  useEffect(() => {
    selectedRangeRef.current = selectedRange ?? null
  }, [selectedRange])

  useEffect(() => {
    onVisibleRangeChangeRef.current = onVisibleRangeChange
  }, [onVisibleRangeChange])

  useEffect(() => {
    onTimeScaleLayoutChangeRef.current = onTimeScaleLayoutChange
  }, [onTimeScaleLayoutChange])

  useEffect(() => {
    if (!enableRangeDragSelect) setRangeDragEnabled(false)
  }, [enableRangeDragSelect])

  useEffect(() => {
    setActiveInterval(interval)
  }, [interval])

  useEffect(() => {
    setSelectedMAs(effectiveMaLines)
  }, [maLinesKey, effectiveInterval])

  // データフェッチ
  useEffect(() => {
    if (historyData) {
      setData(historyData)
      setFetchedMarketSessions(marketSessions ?? [])
      setFetchedMarketAsOfDate(marketAsOfDate ?? marketSessions?.at(-1) ?? null)
      setLoading(false)
      setError(null)
      return
    }
    let cancelled = false
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    const basePath = market === 'US' ? '/api/us/history' : '/api/history'
    const query = new URLSearchParams({ period: fetchPeriod })
    if (serverInterval) query.set('interval', serverInterval)
    if (needsMarketCalendar) {
      query.set('meta', '1')
      query.set('calendar', '1')
    }
    if (analysisDate && !revealAfterAnalysis) query.set('asOfDate', analysisDate)
    fetch(`${basePath}/${encodeURIComponent(ticker)}?${query.toString()}`, {
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(r => r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)))
      .then((payload: OHLCV[] | { rows: OHLCV[]; marketSessions?: string[]; marketAsOfDate?: string | null }) => {
        if (cancelled) return
        const rows = Array.isArray(payload) ? payload : payload.rows
        setData(rows)
        setFetchedMarketSessions(Array.isArray(payload) ? [] : payload.marketSessions ?? [])
        setFetchedMarketAsOfDate(Array.isArray(payload) ? null : payload.marketAsOfDate ?? null)
        setLoading(false)
      })
      .catch(e => {
        if (cancelled) return
        setError(e.message ?? 'fetch failed')
        setLoading(false)
      })
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [analysisDate, ticker, fetchPeriod, historyData, market, marketAsOfDate, marketSessions, needsMarketCalendar, revealAfterAnalysis, serverInterval])

  // 24か月足の判定元は表示中の時間足から独立させる。
  useEffect(() => {
    if (compact || !showTwoYearLines) {
      setTwoYearRegistry(null)
      setTwoYearRegistryStatus('idle')
      return
    }
    const requestedAsOfDate = analysisDate && !revealAfterAnalysis
      ? [analysisDate, marketAsOfDate, marketSessions?.at(-1), historyData?.at(-1)?.date]
          .filter((value): value is string => Boolean(value))
          .sort()
          .at(0)
      : marketAsOfDate ?? marketSessions?.at(-1) ?? historyData?.at(-1)?.date
    if (historyData) {
      if (!requestedAsOfDate) {
        setTwoYearRegistry(null)
        setTwoYearRegistryStatus('error')
        return
      }
      setTwoYearRegistry(buildTwoYearLineRegistry({
        market,
        securityKey: `fixture:${market}:${ticker}`,
        asOfDate: requestedAsOfDate,
        priceBasisVersion: 'fixture-v1',
        history: historyData.filter((row) => row.date <= requestedAsOfDate),
        exchangeSessions: (marketSessions ?? []).filter((date) => date <= requestedAsOfDate),
      }))
      setTwoYearRegistryStatus('ready')
      return
    }
    let cancelled = false
    const controller = new AbortController()
    const basePath = market === 'US' ? '/api/us/history' : '/api/history'
    setTwoYearRegistry(null)
    setTwoYearRegistryStatus('loading')
    const query = new URLSearchParams({ twoYearRegistry: '1' })
    if (requestedAsOfDate) query.set('asOfDate', requestedAsOfDate)
    fetch(`${basePath}/${encodeURIComponent(ticker)}?${query.toString()}`, {
      cache: 'no-store',
      signal: controller.signal,
    })
      .then((response) => response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`)))
      .then((registry: TwoYearLineRegistry) => {
        if (cancelled) return
        setTwoYearRegistry(registry)
        setTwoYearRegistryStatus('ready')
      })
      .catch((registryError) => {
        if (cancelled) return
        if (registryError instanceof DOMException && registryError.name === 'AbortError') return
        setTwoYearRegistry(null)
        setTwoYearRegistryStatus('error')
      })
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [analysisDate, compact, historyData, market, marketAsOfDate, marketSessions, revealAfterAnalysis, showTwoYearLines, ticker])

  // 日足 → 指定時間軸に集約 + MA 計算用に整形
  const { grouped, candles, mas, resolvedAnalysisDate, twoYearCandles, risingCloseLines, projectedRisingCloseLines } = useMemo(() => {
    if (!data || data.length === 0) {
      return {
        grouped: [] as OHLCV[],
        candles: [],
        mas: {} as Record<number, { time: UTCTimestamp; value: number }[]>,
        resolvedAnalysisDate: null as string | null,
        twoYearCandles: [] as TwoYearCandle[],
        risingCloseLines: [] as RisingCloseLine[],
        projectedRisingCloseLines: [] as Array<{ line: RisingCloseLine; points: Array<{ time: string; value: number }> }>,
      }
    }

    const analysisRows = analysisDate && !revealAfterAnalysis
      ? data.filter((row) => row.date <= analysisDate)
      : data
    const marketCalendarAsOfDate = analysisDate && !revealAfterAnalysis
      ? [analysisDate, fetchedMarketAsOfDate, fetchedMarketSessions.at(-1)]
          .filter((value): value is string => Boolean(value))
          .sort()
          .at(0) ?? null
      : fetchedMarketAsOfDate ?? fetchedMarketSessions.at(-1) ?? null
    const aggregationAsOfDate = marketCalendarAsOfDate ?? analysisRows.at(-1)?.date ?? null
    const twoYearCandles = effectiveInterval === '2Y'
      ? twoYearRegistry?.candles ?? (aggregationAsOfDate ? aggregateTwentyFourMonthCandles(analysisRows, {
          market,
          asOfDate: aggregationAsOfDate,
          exchangeSessions: fetchedMarketSessions,
        }) : [])
      : []
    const grouped = effectiveInterval === '2Y'
      ? twoYearCandles.map(({ date, open, high, low, close, volume, adjustedClose }) => ({
          date,
          open,
          high,
          low,
          close,
          volume,
          adjustedClose,
        }))
      : requiresTradingSessionCalendar(effectiveSpec)
        // 暦（SPY・1306）より古い行は外し、暦に穴があれば 2D は出さない（投げると画面ごと落ちる）
        ? resampleOhlcvOnCoveredTradingSessions(analysisRows, effectiveSpec, fetchedMarketSessions) ?? []
        : resampleOhlcv(analysisRows, effectiveSpec)
    const resolvedAnalysisDate = analysisDate
      ? effectiveInterval === '2Y'
        ? twoYearCandles.find((candle) => analysisDate >= candle.periodStart && analysisDate <= candle.periodEnd)?.date ?? null
        : grouped.filter((row) => row.date <= analysisDate).at(-1)?.date ?? null
      : null

    // 2 年足の表示の色（形成中・不完全）は TwoYearOverlayPrimitive が描く
    const candles = grouped.map(d => ({
      time: dateToTime(d.date),
      open: d.open,
      high: d.high,
      low: d.low,
      close: d.close,
    }))

    // MA 計算 (SMA、各期間ぶん)
    const mas: Record<number, { time: UTCTimestamp; value: number }[]> = {}
    for (const period of selectedMAs) {
      const series: { time: UTCTimestamp; value: number }[] = []
      const values = calcSmaSeries(grouped, period)
      for (let i = 0; i < grouped.length; i++) {
        const value = values[i]
        if (value == null) continue
        series.push({ time: dateToTime(grouped[i].date), value })
      }
      mas[period] = series
    }

    // Fail closed while the canonical registry is loading or unavailable. This
    // prevents a locally recomputed line from using a different price basis.
    const risingCloseLines = showTwoYearLines && twoYearRegistryStatus === 'ready'
      ? twoYearRegistry?.lines ?? []
      : []
    const projectedRisingCloseLines = risingCloseLines
      .map((line) => ({ line, points: projectRisingCloseLineToBars(line, grouped.map((row) => row.date)) }))
      .filter((entry) => entry.points.length >= 2)

    return { grouped, candles, mas, resolvedAnalysisDate, twoYearCandles, risingCloseLines, projectedRisingCloseLines }
  }, [analysisDate, data, effectiveInterval, effectiveSpec, fetchedMarketAsOfDate, fetchedMarketSessions, market, revealAfterAnalysis, selectedMAs, showTwoYearLines, twoYearRegistry, twoYearRegistryStatus])

  const twoYearLineDisplays = useMemo(
    () => resolveTwoYearLineDisplays(projectedRisingCloseLines.map((entry) => entry.line), twoYearDisplaySettings),
    [projectedRisingCloseLines, twoYearDisplaySettings],
  )
  twoYearDisplaysRef.current = twoYearLineDisplays
  const twoYearSlotDisplays = useMemo(() => {
    const bySlot: Partial<Record<TwoYearLineSlot, ResolvedTwoYearLineDisplay>> = {}
    for (const display of twoYearLineDisplays.values()) {
      if (display.slot) bySlot[display.slot] = display
    }
    return bySlot
  }, [twoYearLineDisplays])

  // 設定変更はチャートを作り直さず、既存シリーズに即時反映する
  useEffect(() => {
    for (const entry of twoYearSeriesEntriesRef.current) {
      const display = twoYearLineDisplays.get(entry.line.id)
      if (!display) continue
      Object.assign(entry, {
        mainColor: display.color,
        mainWidth: display.width,
        lineStyle: lightweightLineStyle(display.style),
        dashArray: display.dashArray,
        slot: display.slot,
      })
      entry.haloSeries.applyOptions({ lineStyle: entry.lineStyle })
      entry.series.applyOptions({ color: entry.mainColor, lineStyle: entry.lineStyle })
    }
    paintTwoYearLineExtensionsRef.current()
  }, [twoYearLineDisplays])

  const candleDates = useMemo(() => grouped.map((row) => row.date), [grouped])
  const twoYearBoxes = useMemo(() => {
    if (effectiveInterval === '2Y') return buildTwoYearOverlayBoxes(twoYearCandles, candleDates, 'two-year')
    if (!overlayActive || twoYearRegistryStatus !== 'ready' || !twoYearRegistry) return []
    return buildTwoYearOverlayBoxes(twoYearRegistry.candles, candleDates, 'overlay')
  }, [candleDates, effectiveInterval, overlayActive, twoYearCandles, twoYearRegistry, twoYearRegistryStatus])
  const timeframeSummary = useMemo(
    () => buildTimeframeSummary(grouped, effectiveInterval, selectedMAs),
    [grouped, effectiveInterval, selectedMAs],
  )

  // チャート描画
  useEffect(() => {
    if (!containerRef.current || candles.length === 0) return
    const chartContainer = containerRef.current

    // 既存チャート破棄
    if (chartRef.current) {
      chartRef.current.remove()
      chartRef.current = null
    }

    const chart = createChart(chartContainer, {
      width: chartContainer.clientWidth,
      height,
      layout: {
        background: { type: ColorType.Solid, color: '#ffffff' },
        textColor: '#525252',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: 'rgba(0,0,0,0.04)' },
        horzLines: { color: 'rgba(0,0,0,0.04)' },
      },
      timeScale: {
        borderColor: 'rgba(0,0,0,0.10)',
        timeVisible: false,
        rightOffset: showTwoYearLines && projectedRisingCloseLines.length > 0 ? 6 : 0,
        // 重ねる表示は狭い幅（スマホ）でも過去 6 年の日足が入るよう、足の間隔をもっと詰められるようにする
        ...(overlayActive ? { minBarSpacing: 0.05 } : {}),
      },
      rightPriceScale: {
        borderColor: 'rgba(0,0,0,0.10)',
        mode: priceScaleMode === 'logarithmic' ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal,
      },
      crosshair: { mode: 1 },
    })

    // ローソク足 (日本式: 陽=赤、陰=青)
    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor:        '#c62828',  // 価格上昇 = 赤（決まり）
      downColor:      '#1565c0',  // 価格下降 = 青（決まり）
      borderUpColor:  '#c62828',
      borderDownColor:'#1565c0',
      wickUpColor:    '#c62828',
      wickDownColor:  '#1565c0',
    })
    candleSeries.setData(candles)
    // 2 年足だけの表示は隙間なしの箱で描くので、ローソク足そのものは透明にする（目盛り・十字線のため残す）
    if (effectiveInterval === '2Y') candleSeries.applyOptions({ ...CANDLE_HIDDEN, priceLineColor: '#475569' })
    const twoYearStartYearByTime = new Map(twoYearCandles.map((candle) => [Number(dateToTime(candle.date)), candle.startYear]))
    if (effectiveInterval === '2Y') {
      chart.applyOptions({ timeScale: { tickMarkFormatter: (time: Time) => {
        const startYear = twoYearStartYearByTime.get(Number(time))
        return startYear === undefined ? null : twoYearTickLabel(startYear)
      } } })
    }
    let twoYearOverlayPrimitive: TwoYearOverlayPrimitive | null = null
    if (twoYearBoxes.length > 0) {
      twoYearOverlayPrimitive = new TwoYearOverlayPrimitive(twoYearBoxes, {
        mode: effectiveInterval === '2Y' ? 'two-year' : 'overlay',
        showRange: twoYearRangeRef.current,
      })
      candleSeries.attachPrimitive(twoYearOverlayPrimitive)
    }
    twoYearOverlayPrimitiveRef.current = twoYearOverlayPrimitive
    // 重ねる表示で足 1 本の幅が 4px 未満のときは、足を終値の線にする（4px 以上でローソク足に戻す）
    const closeLineSeries = overlayActive
      ? chart.addSeries(LineSeries, {
          color: '#334155',
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
          visible: false,
        })
      : null
    closeLineSeries?.setData(grouped.map((row) => ({ time: dateToTime(row.date), value: row.close })))
    let closeLineShown = false
    const applyOverlayBarStyle = () => {
      if (!closeLineSeries) return
      const first = chart.timeScale().logicalToCoordinate(0 as Logical)
      const second = chart.timeScale().logicalToCoordinate(1 as Logical)
      if (first === null || second === null) return
      const asLine = Number(second) - Number(first) < TWO_YEAR_OVERLAY_CANDLE_MIN_SPACING_PX
      if (asLine === closeLineShown) return
      closeLineShown = asLine
      closeLineSeries.applyOptions({ visible: asLine, lastValueVisible: asLine })
      candleSeries.applyOptions(asLine ? { ...CANDLE_HIDDEN, lastValueVisible: false } : { ...CANDLE_SHOWN, lastValueVisible: true })
    }
    if (resolvedAnalysisDate) {
      createSeriesMarkers(candleSeries, [{
        time: dateToTime(resolvedAnalysisDate),
        position: 'aboveBar',
        color: '#b45309',
        shape: 'square',
        text: effectiveInterval === '2Y'
          ? (revealAfterAnalysis ? '分析対象期間' : 'この期間')
          : (revealAfterAnalysis ? '分析基準' : 'この日時点'),
      }])
    }

    if (compact) {
      const volumeSeries = chart.addSeries(HistogramSeries, {
        priceFormat: { type: 'volume' },
        priceScaleId: 'volume',
        priceLineVisible: false,
        lastValueVisible: false,
      })
      volumeSeries.priceScale().applyOptions({
        scaleMargins: { top: 0.78, bottom: 0 },
      })
      volumeSeries.setData(grouped.map((row) => ({
        time: dateToTime(row.date),
        value: row.volume,
        color: row.close >= row.open ? 'rgba(220,38,38,0.34)' : 'rgba(37,99,235,0.34)',
      })))
    }

    // MA 各種
    for (const [index, period] of selectedMAs.entries()) {
      const series = chart.addSeries(LineSeries, {
        color:     maColor(period, index),
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
      })
      series.setData(mas[period] ?? [])
    }

    const twoYearLineSeries = projectedRisingCloseLines.map(({ line, points }) => {
      const display = twoYearDisplaysRef.current.get(line.id) ?? resolveTwoYearLineDisplay(line.status, null, {})
      const mainColor = display.color
      const mainWidth = display.width
      const lineStyle = lightweightLineStyle(display.style)
      const data = points.map((point) => ({
        time: dateToTime(point.time),
        value: point.value,
      }))
      const haloSeries = chart.addSeries(LineSeries, {
        color: TWO_YEAR_LINE_HALO_COLOR,
        lineWidth: 4,
        lineStyle,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
        autoscaleInfoProvider: () => null,
      })
      haloSeries.setData(data)
      const series = chart.addSeries(LineSeries, {
        color: mainColor,
        lineWidth: mainWidth,
        lineStyle,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: true,
        autoscaleInfoProvider: () => null,
      })
      series.setData(data)
      return {
        line, points, series, haloSeries, mainColor, mainWidth, lineStyle,
        dashArray: display.dashArray, slot: display.slot,
      } satisfies TwoYearSeriesEntry
    })
    twoYearSeriesEntriesRef.current = twoYearLineSeries

    const paintTwoYearLineExtensions = () => {
      const layer = twoYearLineExtensionRef.current
      const container = containerRef.current
      if (!layer || !container) return
      layer.replaceChildren()
      const plotWidth = chart.timeScale().width()
      const plotHeight = Math.max(0, container.clientHeight - chart.timeScale().height())
      if (plotWidth <= 0 || plotHeight <= 0) return
      layer.setAttribute('viewBox', `0 0 ${plotWidth} ${plotHeight}`)
      layer.style.width = `${plotWidth}px`
      layer.style.height = `${plotHeight}px`

      for (const entry of twoYearLineSeries) {
        const coordinates = entry.points
          .map((point) => ({
            x: chart.timeScale().timeToCoordinate(dateToTime(point.time)),
            y: entry.series.priceToCoordinate(point.value),
            value: point.value,
          }))
          .flatMap((point) => point.x === null || point.y === null
            ? []
            : [{ x: Number(point.x), y: Number(point.y), value: point.value }])
        const end = coordinates.at(-1)
        const previous = [...coordinates].reverse().find((point) => end && Math.abs(point.x - end.x) > 0.5)
        if (!end || !previous) continue
        const rightEdge = plotWidth - 1
        if (end.x >= rightEdge) continue
        // 値の上の直線のまま右へ延ばす（対数の目盛りでは線と同じく少し曲がる）
        const valuePerPx = (end.value - previous.value) / (end.x - previous.x)
        const startX = Math.max(0, end.x)
        const points = Array.from({ length: Math.ceil((rightEdge - startX) / 8) + 1 }, (_, step) => Math.min(rightEdge, startX + step * 8))
          .map((x) => [x, entry.series.priceToCoordinate(end.value + valuePerPx * (x - end.x))] as const)
          .flatMap(([x, y]) => y === null || !Number.isFinite(Number(y)) ? [] : [`${x},${Number(y)}`]).join(' ')
        if (!points.includes(' ')) continue
        appendTwoYearExtensionLine(layer, {
          points,
          color: TWO_YEAR_LINE_HALO_COLOR,
          width: 4,
          dashArray: entry.dashArray,
          status: entry.line.status,
          slot: entry.slot,
          halo: true,
        })
        appendTwoYearExtensionLine(layer, {
          points,
          color: entry.mainColor,
          width: entry.mainWidth,
          dashArray: entry.dashArray,
          status: entry.line.status,
          slot: entry.slot,
          halo: false,
        })
      }
    }
    let lastLayoutKey = ''
    const emitTimeScaleLayout = () => {
      const notify = onTimeScaleLayoutChangeRef.current
      if (!notify) return
      const timeScale = chart.timeScale()
      const first = timeScale.logicalToCoordinate(0 as Logical)
      const second = timeScale.logicalToCoordinate(1 as Logical)
      if (first === null || second === null) return
      const key = `${timeScale.width()}:${first}:${second}`
      // 十字線を動かすだけ（足の位置が同じ）のときは知らせない
      if (key === lastLayoutKey) return
      lastLayoutKey = key
      const xByDate = new Map<string, number>()
      for (const date of candleDates) {
        const x = timeScale.timeToCoordinate(dateToTime(date))
        if (x !== null) xByDate.set(date, Number(x))
      }
      notify({ plotWidth: timeScale.width(), barSpacing: Number(second) - Number(first), xByDate })
    }
    let extensionPaintFrame: number | null = null
    const scheduleTwoYearLineExtensionPaint = () => {
      if (extensionPaintFrame !== null) window.cancelAnimationFrame(extensionPaintFrame)
      extensionPaintFrame = window.requestAnimationFrame(() => {
        extensionPaintFrame = null
        paintTwoYearLineExtensions()
        emitTimeScaleLayout()
      })
    }
    paintTwoYearLineExtensionsRef.current = paintTwoYearLineExtensions

    const paintSelectedRange = () => {
      const target = rangeHighlightRef.current
      if (!target) return
      const range = selectedRangeRef.current
      if (!range) {
        target.dataset.visible = 'false'
        target.style.opacity = '0'
        return
      }
      const chartRange = chartRangeForDateRange(range, candleDates)
      if (!chartRange) {
        target.dataset.visible = 'false'
        target.style.opacity = '0'
        return
      }
      const startX = chart.timeScale().timeToCoordinate(dateToTime(chartRange.startDate))
      const endX = chart.timeScale().timeToCoordinate(dateToTime(chartRange.endDate))
      if (startX == null || endX == null) {
        target.dataset.visible = 'false'
        target.style.opacity = '0'
        return
      }
      const left = Math.min(startX, endX)
      const width = Math.max(6, Math.abs(endX - startX))
      target.style.left = `${left}px`
      target.style.width = `${width}px`
      target.dataset.visible = 'true'
      target.style.opacity = '1'
    }

    const emitVisibleRange = (rawRange: unknown) => {
      paintSelectedRange()
      scheduleTwoYearLineExtensionPaint()
      if (!onVisibleRangeChangeRef.current || applyingRangeRef.current || !readyForVisibleEventsRef.current) return
      const visibleRange = visibleTimeRangeToDateRange(rawRange, candleDates)
      if (!visibleRange) return
      const key = `${visibleRange.startDate}:${visibleRange.endDate}`
      const selected = selectedRangeRef.current
      if (selected && key === `${selected.startDate}:${selected.endDate}`) return
      if (key === lastEmittedRangeKeyRef.current) return
      lastEmittedRangeKeyRef.current = key
      onVisibleRangeChangeRef.current(visibleRange, effectiveInterval)
    }
    const repaintTwoYearLineExtensions = () => {
      applyOverlayBarStyle()
      scheduleTwoYearLineExtensionPaint()
    }

    applyingRangeRef.current = true
    readyForVisibleEventsRef.current = false
    chart.timeScale().fitContent()
    const initialRange =
      syncSelectedRange && selectedRangeRef.current
        ? selectedRangeRef.current
        : rangeFromPeriod(candleDates, visiblePeriod)
    if (initialRange) {
      setVisibleDateRange(chart, initialRange, candleDates)
    }
    if (overlayActive && !(syncSelectedRange && selectedRangeRef.current) && candleDates.length > 1) {
      // 重ねる表示の最初は過去 6 年と、形成中の箱の終わりまでの右の余白
      const lastIndex = candleDates.length - 1
      const startDate = new Date(`${candleDates[lastIndex]}T00:00:00Z`)
      startDate.setUTCFullYear(startDate.getUTCFullYear() - 6)
      const startIso = startDate.toISOString().slice(0, 10)
      const startIndex = Math.max(0, candleDates.findIndex((date) => date >= startIso))
      const boxEnd = Math.max(lastIndex, ...twoYearBoxes.map((box) => box.toLogical))
      chart.timeScale().setVisibleLogicalRange({ from: startIndex, to: Math.min(boxEnd + 2, lastIndex + 600) })
    }
    applyOverlayBarStyle()
    paintSelectedRange()
    paintTwoYearLineExtensions()
    // 足の位置を知らせるのは、onTimeScaleLayoutChange を渡されたときだけ（ほかの画面の動きは変えない）
    const reportsLayout = Boolean(onTimeScaleLayoutChangeRef.current)
    if (reportsLayout) scheduleTwoYearLineExtensionPaint()
    chart.timeScale().subscribeVisibleTimeRangeChange(emitVisibleRange)
    chart.timeScale().subscribeVisibleLogicalRangeChange(repaintTwoYearLineExtensions)
    if (reportsLayout) chart.timeScale().subscribeSizeChange(repaintTwoYearLineExtensions)
    chartRef.current = chart
    const readyTimer = window.setTimeout(() => {
      applyingRangeRef.current = false
      readyForVisibleEventsRef.current = true
    }, 500)

    // リサイズ対応
    const resize = () => {
      if (containerRef.current && chartRef.current) {
        chartRef.current.applyOptions({ width: containerRef.current.clientWidth })
        paintSelectedRange()
        scheduleTwoYearLineExtensionPaint()
      }
    }
    const resizeObserver = new ResizeObserver(resize)
    resizeObserver.observe(chartContainer)
    window.addEventListener('resize', resize)
    chartContainer.addEventListener('wheel', scheduleTwoYearLineExtensionPaint, { passive: true })
    chartContainer.addEventListener('pointermove', scheduleTwoYearLineExtensionPaint)
    chartContainer.addEventListener('pointerup', scheduleTwoYearLineExtensionPaint)
    chartContainer.addEventListener('pointercancel', scheduleTwoYearLineExtensionPaint)
    chartContainer.addEventListener('dblclick', scheduleTwoYearLineExtensionPaint)

    return () => {
      if (extensionPaintFrame !== null) window.cancelAnimationFrame(extensionPaintFrame)
      resizeObserver.disconnect()
      window.removeEventListener('resize', resize)
      chartContainer.removeEventListener('wheel', scheduleTwoYearLineExtensionPaint)
      chartContainer.removeEventListener('pointermove', scheduleTwoYearLineExtensionPaint)
      chartContainer.removeEventListener('pointerup', scheduleTwoYearLineExtensionPaint)
      chartContainer.removeEventListener('pointercancel', scheduleTwoYearLineExtensionPaint)
      chartContainer.removeEventListener('dblclick', scheduleTwoYearLineExtensionPaint)
      window.clearTimeout(readyTimer)
      chart.timeScale().unsubscribeVisibleTimeRangeChange(emitVisibleRange)
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(repaintTwoYearLineExtensions)
      if (reportsLayout) chart.timeScale().unsubscribeSizeChange(repaintTwoYearLineExtensions)
      paintTwoYearLineExtensionsRef.current = () => {}
      twoYearSeriesEntriesRef.current = []
      twoYearOverlayPrimitiveRef.current = null
      twoYearLineExtensionRef.current?.replaceChildren()
      if (chartRef.current) {
        chartRef.current.remove()
        chartRef.current = null
      }
    }
  }, [
    candleDates,
    candles,
    compact,
    effectiveInterval,
    grouped,
    height,
    mas,
    overlayActive,
    resolvedAnalysisDate,
    revealAfterAnalysis,
    projectedRisingCloseLines,
    twoYearBoxes,
    twoYearCandles,
    selectedMAs,
    syncSelectedRange,
    visiblePeriod,
  ])

  useEffect(() => {
    twoYearOverlayPrimitiveRef.current?.setOptions({ showRange: twoYearRange })
  }, [twoYearRange])

  useEffect(() => {
    chartRef.current?.priceScale('right').applyOptions({
      mode: priceScaleMode === 'logarithmic' ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal,
    })
    window.requestAnimationFrame(() => paintTwoYearLineExtensionsRef.current())
  }, [priceScaleMode])

  useEffect(() => {
    const chart = chartRef.current
    if (!chart) return
    const target = rangeHighlightRef.current
    const range = selectedRange ?? null
    if (!range) {
      if (target) target.dataset.visible = 'false'
      if (target) target.style.opacity = '0'
      return
    }
    if (syncSelectedRange) {
      applyingRangeRef.current = true
      setVisibleDateRange(chart, range, candleDates)
      window.setTimeout(() => { applyingRangeRef.current = false }, 300)
    }
    const chartRange = chartRangeForDateRange(range, candleDates)
    if (!chartRange) {
      if (target) target.dataset.visible = 'false'
      if (target) target.style.opacity = '0'
      return
    }
    const startX = chart.timeScale().timeToCoordinate(dateToTime(chartRange.startDate))
    const endX = chart.timeScale().timeToCoordinate(dateToTime(chartRange.endDate))
    if (!target || startX == null || endX == null) {
      if (target) target.dataset.visible = 'false'
      if (target) target.style.opacity = '0'
      return
    }
    const left = Math.min(startX, endX)
    const width = Math.max(6, Math.abs(endX - startX))
    target.style.left = `${left}px`
    target.style.width = `${width}px`
    target.dataset.visible = 'true'
    target.style.opacity = '1'
  }, [selectedRange, syncSelectedRange, candleDates])

  const toggleMA = (period: number) => {
    setSelectedMAs(prev =>
      prev.includes(period) ? prev.filter(p => p !== period) : [...prev, period].sort((a, b) => a - b)
    )
  }

  function paintDragSelection(startX: number, endX: number) {
    const target = dragSelectionRef.current
    if (!target) return
    const left = Math.min(startX, endX)
    const width = Math.abs(endX - startX)
    target.style.left = `${left}px`
    target.style.width = `${Math.max(2, width)}px`
    target.style.opacity = '1'
  }

  function clearDragSelection() {
    const target = dragSelectionRef.current
    if (!target) return
    target.style.opacity = '0'
    target.style.width = '0px'
  }

  function chartCoordinateFromPointer(event: ReactPointerEvent<HTMLElement>) {
    const rect = event.currentTarget.getBoundingClientRect()
    return clamp(event.clientX - rect.left, 0, rect.width)
  }

  function emitDragRange(startX: number, endX: number) {
    const chart = chartRef.current
    if (!chart || Math.abs(endX - startX) < 8) return
    const startTime = chart.timeScale().coordinateToTime(startX)
    const endTime = chart.timeScale().coordinateToTime(endX)
    const rawStartDate = chartTimeToIsoDate(startTime)
    const rawEndDate = chartTimeToIsoDate(endTime)
    if (!rawStartDate || !rawEndDate) return
    const orderedRange =
      rawStartDate <= rawEndDate
        ? { startDate: rawStartDate, endDate: rawEndDate }
        : { startDate: rawEndDate, endDate: rawStartDate }
    const snappedRange = chartRangeForDateRange(orderedRange, candleDates)
    if (!snappedRange) return
    const key = `${snappedRange.startDate}:${snappedRange.endDate}`
    lastEmittedRangeKeyRef.current = key
    onVisibleRangeChangeRef.current?.(snappedRange, effectiveInterval, 'drag')
  }

  function handleRangePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (!canRangeDragSelect || !rangeDragEnabled || loading || error || candles.length === 0) return
    const startX = chartCoordinateFromPointer(event)
    dragStartXRef.current = startX
    draggingRangeRef.current = true
    paintDragSelection(startX, startX)
    event.currentTarget.setPointerCapture(event.pointerId)
    event.preventDefault()
  }

  function handleRangePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (!draggingRangeRef.current) return
    paintDragSelection(dragStartXRef.current, chartCoordinateFromPointer(event))
    event.preventDefault()
  }

  function handleRangePointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    if (!draggingRangeRef.current) return
    draggingRangeRef.current = false
    const endX = chartCoordinateFromPointer(event)
    clearDragSelection()
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    emitDragRange(dragStartXRef.current, endX)
    setRangeDragEnabled(false)
    event.preventDefault()
  }

  function handleRangePointerCancel(event: ReactPointerEvent<HTMLDivElement>) {
    draggingRangeRef.current = false
    clearDragSelection()
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  const segmented = toolbarVariant === 'segmented'
  const primaryTimeframes = timeframeOptions.filter((option) => PRIMARY_TIMEFRAMES.includes(option))
  const moreTimeframes = timeframeOptions.filter((option) => !PRIMARY_TIMEFRAMES.includes(option))
  const moreTimeframeActive = moreTimeframes.includes(effectiveInterval)

  const maToggles = !compact && effectiveMaLines.map((period, index) => (
    <label key={period} style={{
      display: 'flex',
      alignItems: 'center',
      gap: '4px',
      cursor: 'pointer',
      fontSize: '11px',
      fontFamily: 'var(--font-mono)',
    }} className={segmented ? 'min-h-11 sm:min-h-8' : undefined}>
      <input
        type="checkbox"
        checked={selectedMAs.includes(period)}
        onChange={() => toggleMA(period)}
        style={{ accentColor: maColor(period, index) }}
      />
      <span style={{ color: maColor(period, index) }}>{period}</span>
    </label>
  ))

  return (
    <div style={chartRootStyle}>
      {/* MA トグル */}
      <div style={segmented ? segmentedToolbarStyle : {
        display: 'flex',
        gap: '12px',
        alignItems: 'center',
        padding: '8px 0',
        marginBottom: '8px',
        flexWrap: 'wrap',
      }}>
        {showTimeframeSelector && !segmented && (
          <div style={timeframeSelectorStyle} role="tablist" aria-label="チャート時間軸">
            {timeframeOptions.map((option) => (
              <button
                key={option}
                type="button"
                role="tab"
                onClick={() => setActiveInterval(option)}
                style={timeframeButtonStyle(option === effectiveInterval)}
                aria-selected={option === effectiveInterval}
              >
                {intervalLabel(option)}
              </button>
            ))}
          </div>
        )}
        {showTimeframeSelector && segmented && (
          <div style={segmentedGroupStyle}>
            <div style={segmentedTimeframesStyle} role="group" aria-label="チャート時間軸">
              {primaryTimeframes.map((option) => (
                <button
                  key={option}
                  type="button"
                  onClick={() => setActiveInterval(option)}
                  style={segmentedTimeframeButtonStyle(option === effectiveInterval)}
                  className="min-h-11 sm:min-h-8"
                  aria-pressed={option === effectiveInterval}
                >
                  {intervalLabel(option)}
                </button>
              ))}
            </div>
            {moreTimeframes.length > 0 && (
              <select
                aria-label="その他の足"
                value={moreTimeframeActive ? effectiveInterval : ''}
                onChange={(event) => {
                  const next = moreTimeframes.find((option) => option === event.target.value)
                  if (next) setActiveInterval(next)
                }}
                style={segmentedSelectStyle(moreTimeframeActive)}
                className="min-h-11 sm:min-h-8"
              >
                <option value="" disabled>その他の足</option>
                {moreTimeframes.map((option) => (
                  <option key={option} value={option}>{intervalLabel(option)}</option>
                ))}
              </select>
            )}
          </div>
        )}
        {segmented ? (
          !compact && (
            <div role="group" aria-label="移動平均線" style={segmentedMaGroupStyle}>
              <span style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-muted)' }}>MA</span>
              {maToggles}
            </div>
          )
        ) : (
          <>
            {!compact && <span style={{ fontSize: '10px', color: 'var(--text-muted)' }}>MA:</span>}
            {maToggles}
          </>
        )}
        {(canRangeDragSelect || selectedRange) && (
          <div style={toolbarRangeGroupStyle}>
            {canRangeDragSelect && (
              <button
                type="button"
                onClick={() => setRangeDragEnabled((value) => !value)}
                style={rangeDragButtonStyle(rangeDragEnabled)}
                aria-pressed={rangeDragEnabled}
              >
                {rangeDragEnabled ? '範囲選択中' : '範囲選択'}
              </button>
            )}
            {selectedRange && (
              <span style={rangePillStyle}>
                {rangeLabel ?? '選択期間'} {selectedRange.startDate} → {selectedRange.endDate}
              </span>
            )}
          </div>
        )}
        {!compact && (
          <div role="group" aria-label="価格スケール"style={priceScaleToggleStyle}>
            <button
              type="button"
              onClick={() => setPriceScaleMode('normal')}
              aria-pressed={priceScaleMode === 'normal'}
              style={priceScaleButtonStyle(priceScaleMode === 'normal')}
            >
              通常
            </button>
            <button
              type="button"
              onClick={() => setPriceScaleMode('logarithmic')}
              aria-pressed={priceScaleMode === 'logarithmic'}
              style={priceScaleButtonStyle(priceScaleMode === 'logarithmic')}
            >
              対数
            </button>
          </div>
        )}
        {!compact && showTwoYearLines && (
          <div role="group" aria-label="2年足の表示" style={{ ...priceScaleToggleStyle, marginLeft: 0 }}>
            {canOverlayTwoYear && (
              <button
                type="button"
                onClick={() => setTwoYearOverlay((value) => !value)}
                aria-pressed={twoYearOverlay}
                style={priceScaleButtonStyle(twoYearOverlay)}
              >
                2年足を重ねる
              </button>
            )}
            {(effectiveInterval === '2Y' || overlayActive) && (
              <button
                type="button"
                onClick={() => setTwoYearRange((value) => !value)}
                aria-pressed={twoYearRange}
                style={priceScaleButtonStyle(twoYearRange)}
              >
                高値・安値の枠
              </button>
            )}
          </div>
        )}
        {!compact && showTwoYearLines && (
          <TwoYearLineSettings
            settings={twoYearDisplaySettings}
            displays={twoYearSlotDisplays}
            onChange={updateTwoYearSlot}
            onReset={resetTwoYearDisplay}
          />
        )}
      </div>
      {!compact && showTwoYearLines && (
        <TwoYearCandleLegend
          candles={twoYearCandles}
          lines={risingCloseLines}
          status={twoYearRegistryStatus}
          displays={twoYearLineDisplays}
          calendarAvailable={twoYearRegistry
            ? twoYearRegistry.availability === 'available'
            : fetchedMarketSessions.length > 0 && Boolean(fetchedMarketAsOfDate)}
          showCandleState={effectiveInterval === '2Y'}
        />
      )}
      {!compact && summaryVariant === 'cards' && <TimeframeSummaryBar summary={timeframeSummary} />}

      {/* チャートコンテナ */}
      <div style={{ position: 'relative', width: '100%', maxWidth: '100%', minWidth: 0, height }}>
        {loading && (
          <div style={loadingOverlayStyle}>
            <span style={loadingTextStyle}>OHLCV 読込中... {ticker}</span>
          </div>
        )}
        {error && !loading && (
          <div style={loadingOverlayStyle}>
            <span style={{ ...loadingTextStyle, color: 'var(--price-down)' }}>
              データ取得失敗: {error}
            </span>
          </div>
        )}
        {!loading && !error && candles.length === 0 && (
          <div style={loadingOverlayStyle}>
            <span style={loadingTextStyle}>データなし</span>
          </div>
        )}
        <div ref={containerRef} style={{ height, width: '100%', maxWidth: '100%', minWidth: 0 }} />
        <svg
          ref={twoYearLineExtensionRef}
          data-two-year-line-extension-layer
          style={twoYearLineExtensionLayerStyle}
          aria-hidden="true"
        />
        <div ref={rangeHighlightRef} style={rangeHighlightStyle} data-visible="false" />
        {canRangeDragSelect && (
          <>
            <div
              style={rangeDragCaptureStyle(rangeDragEnabled)}
              onPointerDown={handleRangePointerDown}
              onPointerMove={handleRangePointerMove}
              onPointerUp={handleRangePointerUp}
              onPointerCancel={handleRangePointerCancel}
              title={rangeDragEnabled ? 'ドラッグしてチャート期間を選択' : undefined}
            />
            <div ref={dragSelectionRef} style={dragSelectionStyle} aria-hidden="true" />
          </>
        )}
      </div>
      {!compact && summaryVariant === 'strip' && (
        <TimeframeSummaryStrip summary={timeframeSummary} showAngle={effectiveInterval !== 'D'} />
      )}
    </div>
  )
}

// ─── ヘルパー ───

type TwoYearSeriesEntry = {
  line: RisingCloseLine
  points: ReadonlyArray<{ time: string; value: number }>
  series: ISeriesApi<'Line'>
  haloSeries: ISeriesApi<'Line'>
  mainColor: string
  mainWidth: 2 | 3
  lineStyle: LineStyle
  dashArray: string | null
  slot: TwoYearLineSlot | null
}

function lightweightLineStyle(style: ResolvedTwoYearLineDisplay['style']): LineStyle {
  return style === 'dashed' ? LineStyle.Dashed : style === 'dotted' ? LineStyle.Dotted : LineStyle.Solid
}

function appendTwoYearExtensionLine(
  layer: SVGSVGElement,
  options: Readonly<{
    points: string
    color: string
    width: number
    dashArray: string | null
    status: RisingCloseLine['status']
    slot: TwoYearLineSlot | null
    halo: boolean
  }>,
) {
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline')
  line.setAttribute('points', options.points)
  line.setAttribute('fill', 'none')
  line.setAttribute('stroke', options.color)
  line.setAttribute('stroke-width', String(options.width))
  line.setAttribute('stroke-linecap', 'round')
  line.setAttribute('vector-effect', 'non-scaling-stroke')
  line.setAttribute('data-two-year-line-extension', options.status)
  line.setAttribute('data-halo', options.halo ? 'true' : 'false')
  if (options.slot) line.setAttribute('data-two-year-line-slot', options.slot)
  if (options.dashArray) line.setAttribute('stroke-dasharray', options.dashArray)
  layer.appendChild(line)
}

type TimeframeSummary = {
  intervalLabel: string
  stage: number | null
  stageText: string
  headline: string
  tone: 'up' | 'down' | 'neutral' | 'warning'
  maStructure: string
  maTone: SummaryTone
  maOrderDetail: string
  angleSummary: string
  angleTone: SummaryTone
  angleDetail: string
  momentumSummary: string
  momentumTone: SummaryTone
  volumeSummary: string
  volumeTone: SummaryTone
  rangeSummary: string
  rangeTone: SummaryTone
  observation: string
}

type SummaryTone = 'up' | 'down' | 'neutral' | 'warning'

function buildTimeframeSummary(rows: OHLCV[], interval: TvInterval, maLines: number[]): TimeframeSummary | null {
  if (rows.length < 2) return null
  const label = intervalLabel(interval)
  const periods = maLines.length >= 3 ? maLines.slice(0, 3) : defaultMaLinesForInterval(interval).slice(0, 3)
  const latestIndex = rows.length - 1
  const maValues = periods.map((period) => smaAtSafe(rows, period, latestIndex))
  const stage = stageFromThreeMa(maValues[0] ?? null, maValues[1] ?? null, maValues[2] ?? null)
  const maOrder = periods
    .map((period, index) => ({ period, value: maValues[index] }))
    .filter((item): item is { period: number; value: number } => item.value != null && Number.isFinite(item.value))
    .sort((a, b) => b.value - a.value)
    .map((item) => maPeriodLabel(item.period, interval))
    .join(' > ') || '-'

  const angleLookback = Math.min(5, Math.max(1, latestIndex))
  const angleValues = periods.map((period) => {
    const current = smaAtSafe(rows, period, latestIndex)
    const previous = smaAtSafe(rows, period, latestIndex - angleLookback)
    return angleDeg(current, previous, angleLookback)
  })
  const angleParts = periods.map((period, index) => {
    const angle = angleValues[index]
    return angle == null ? `${maPeriodLabel(period, interval)} -` : `${maPeriodLabel(period, interval)} ${angle >= 0 ? '+' : ''}${angle.toFixed(1)}°`
  })

  const latest = rows[latestIndex]
  const previous = rows[latestIndex - 1]
  const latestReturnPrice = priceForReturn(latest)
  const previousReturnPrice = priceForReturn(previous)
  const closeChange = previousReturnPrice > 0 ? ((latestReturnPrice - previousReturnPrice) / previousReturnPrice) * 100 : null
  const volumeWindow = rows.slice(Math.max(0, rows.length - 21), rows.length - 1).filter((row) => row.volume > 0)
  const avgVolume = volumeWindow.length > 0 ? volumeWindow.reduce((sum, row) => sum + row.volume, 0) / volumeWindow.length : null
  const volumeRatio = avgVolume && avgVolume > 0 ? latest.volume / avgVolume : null
  const rangeRows = rows.slice(Math.max(0, rows.length - 20))
  const high20 = Math.max(...rangeRows.map((row) => row.high))
  const low20 = Math.min(...rangeRows.map((row) => row.low))
  const return20Base = rows.length > 20 ? priceForReturn(rows[rows.length - 21]) : null
  const return20 = return20Base != null && return20Base > 0
    ? ((latestReturnPrice - return20Base) / return20Base) * 100
    : null
  const volatility = rangeRows.length > 1
    ? (Math.max(...rangeRows.map((row) => row.high)) - Math.min(...rangeRows.map((row) => row.low))) / latest.close * 100
    : null

  const hasReturnDiscontinuity = closeChange != null && Math.abs(closeChange) > 50
  const latestLowBreak = latest.low <= low20
  const latestHighBreak = latest.high >= high20
  const stageBias = stageBiasLabel(stage)
  const maStructure = maStructureLabel(stage)
  const angleSummary = angleSummaryLabel(angleValues)
  const momentumSummary = hasReturnDiscontinuity
    ? '足元: データ段差を確認'
    : closeChange == null
      ? '足元: 変化不明'
      : `足元: ${priceMoveLabel(closeChange)} ${formatSignedPct(closeChange)}`
  const volumeSummary = volumeRatio == null
    ? '出来高: 比較不可'
    : `出来高: ${volumeRatioLabel(volumeRatio)} ${volumeRatio.toFixed(1)}倍`
  const rangeSummary = volatility == null
    ? '20本: 値幅不明'
    : `20本: ${twentyBarRangeLabel(volatility)} / ${twentyBarDirection(latestHighBreak, latestLowBreak, return20)}`
  const tone = summaryTone(stage, angleValues, closeChange, return20, latestHighBreak, latestLowBreak)
  const headline = summaryHeadline(tone, stageBias)
  const maTone = stageToSummaryTone(stage)
  const angleTone = angleToneLabel(angleValues)
  const momentumTone = momentumToneLabel(closeChange, hasReturnDiscontinuity)
  const volumeTone = volumeToneLabel(volumeRatio)
  const rangeTone = rangeToneLabel(volatility, latestHighBreak, latestLowBreak, return20)

  return {
    intervalLabel: label,
    stage,
    stageText: stage == null ? 'ステージ判定不足' : `S${stage}`,
    headline,
    tone,
    maStructure,
    maTone,
    maOrderDetail: maOrder,
    angleSummary,
    angleTone,
    angleDetail: angleParts.join(' / '),
    momentumSummary,
    momentumTone,
    volumeSummary,
    volumeTone,
    rangeSummary,
    rangeTone,
    observation: observationText(tone, stage, volumeRatio, volatility),
  }
}

function smaAtSafe(rows: OHLCV[], period: number, index: number): number | null {
  if (index < 0) return null
  const values = calcSmaSeries(rows, period)
  return values[index] ?? null
}

function priceForReturn(row: OHLCV): number {
  return row.adjustedClose != null && Number.isFinite(row.adjustedClose) ? row.adjustedClose : row.close
}

function maPeriodLabel(period: number, interval: TvInterval): string {
  if (interval === 'D') return `${period}日線`
  if (interval === 'W') return `${period}週線`
  if (interval === 'M') return `${period}ヶ月線`
  return `${period}本線`
}

function stageBiasLabel(stage: number | null): string {
  if (stage === 1) return '上昇配列'
  if (stage === 2) return '短期調整'
  if (stage === 3) return '悪化進行'
  if (stage === 4) return '下降配列'
  if (stage === 5) return '反発試し'
  if (stage === 6) return '好転候補'
  return '判定不足'
}

function maStructureLabel(stage: number | null): string {
  if (stage === 1) return '短期線が上。上昇基調'
  if (stage === 2) return '短期線が中期線を下回る調整'
  if (stage === 3) return '短期線が下。悪化が進行'
  if (stage === 4) return '長期線が上。戻り売り優勢'
  if (stage === 5) return '短期線が反発。底打ち確認'
  if (stage === 6) return '短期線が上。好転候補'
  return 'MA不足'
}

function angleSummaryLabel(angles: Array<number | null>): string {
  const labels = ['短期', '中期', '長期']
  const parts = angles.map((angle, index) => `${labels[index] ?? `${index + 1}本目`}${angleStateLabel(angle)}`)
  return parts.join(' / ')
}

function angleStateLabel(angle: number | null): string {
  if (angle == null || !Number.isFinite(angle)) return '不明'
  const abs = Math.abs(angle)
  if (abs >= 45) return angle > 0 ? '急上昇' : '急降下'
  if (abs >= 15) return angle > 0 ? '上向き' : '下向き'
  if (abs >= 5) return angle > 0 ? 'やや上向き' : 'やや下向き'
  return '横ばい'
}

function priceMoveLabel(changePct: number): string {
  const abs = Math.abs(changePct)
  if (abs >= 3) return changePct > 0 ? '大幅高' : '大幅安'
  if (abs >= 1) return changePct > 0 ? '上昇' : '下落'
  if (abs >= 0.3) return changePct > 0 ? '小幅高' : '小幅安'
  return '横ばい'
}

function volumeRatioLabel(ratio: number): string {
  if (ratio >= 2) return '商い急増'
  if (ratio >= 1.2) return '通常より多い'
  if (ratio >= 0.8) return '通常並み'
  return '薄商い'
}

function twentyBarRangeLabel(volatility: number): string {
  if (volatility >= 25) return '値幅かなり大'
  if (volatility >= 15) return '値幅大きめ'
  if (volatility >= 8) return '値幅あり'
  return '値幅小さめ'
}

function twentyBarDirection(isHighBreak: boolean, isLowBreak: boolean, returnPct: number | null): string {
  if (isHighBreak) return '高値更新'
  if (isLowBreak) return '安値更新'
  if (returnPct == null || !Number.isFinite(returnPct)) return '方向不明'
  if (returnPct >= 5) return `上向き ${formatSignedPct(returnPct)}`
  if (returnPct <= -5) return `下向き ${formatSignedPct(returnPct)}`
  return `横ばい圏 ${formatSignedPct(returnPct)}`
}

function formatSignedPct(value: number): string {
  return `${value >= 0 ? '+' : ''}${value.toFixed(1)}%`
}

function summaryTone(
  stage: number | null,
  angles: Array<number | null>,
  closeChange: number | null,
  return20: number | null,
  isHighBreak: boolean,
  isLowBreak: boolean,
): 'up' | 'down' | 'neutral' | 'warning' {
  let up = 0
  let down = 0

  if (stage === 1 || stage === 6) up += 2
  if (stage === 3 || stage === 4) down += 2
  if (stage === 2) down += 1
  if (stage === 5) up += 1

  for (const angle of angles) {
    if (angle == null || !Number.isFinite(angle)) continue
    if (angle >= 10) up += 1
    if (angle <= -10) down += 1
  }

  if (closeChange != null && Number.isFinite(closeChange)) {
    if (closeChange >= 0.5) up += 1
    if (closeChange <= -0.5) down += 1
  }
  if (return20 != null && Number.isFinite(return20)) {
    if (return20 >= 3) up += 1
    if (return20 <= -3) down += 1
  }
  if (isHighBreak) up += 1
  if (isLowBreak) down += 1

  if (up >= down + 2) return 'up'
  if (down >= up + 2) return 'down'
  if (up >= 3 && down >= 3) return 'warning'
  return 'neutral'
}

function stageToSummaryTone(stage: number | null): SummaryTone {
  if (stage === 1 || stage === 6) return 'up'
  if (stage === 3 || stage === 4) return 'down'
  if (stage === 2 || stage === 5) return 'warning'
  return 'neutral'
}

function angleToneLabel(angles: Array<number | null>): SummaryTone {
  const valid = angles.filter((angle): angle is number => angle != null && Number.isFinite(angle))
  if (valid.length === 0) return 'neutral'
  const up = valid.filter((angle) => angle >= 10).length
  const down = valid.filter((angle) => angle <= -10).length
  if (up >= 2) return 'up'
  if (down >= 2) return 'down'
  if (up > 0 && down > 0) return 'warning'
  return 'neutral'
}

function momentumToneLabel(changePct: number | null, hasDiscontinuity: boolean): SummaryTone {
  if (hasDiscontinuity) return 'warning'
  if (changePct == null || !Number.isFinite(changePct)) return 'neutral'
  if (changePct >= 0.5) return 'up'
  if (changePct <= -0.5) return 'down'
  return 'neutral'
}

function volumeToneLabel(ratio: number | null): SummaryTone {
  if (ratio == null || !Number.isFinite(ratio)) return 'neutral'
  if (ratio >= 1.2) return 'up'
  if (ratio < 0.8) return 'warning'
  return 'neutral'
}

function rangeToneLabel(
  volatility: number | null,
  isHighBreak: boolean,
  isLowBreak: boolean,
  returnPct: number | null,
): SummaryTone {
  if (isHighBreak) return 'up'
  if (isLowBreak) return 'down'
  if (returnPct != null && Number.isFinite(returnPct)) {
    if (returnPct >= 5) return 'up'
    if (returnPct <= -5) return 'down'
  }
  if (volatility != null && Number.isFinite(volatility) && volatility >= 15) return 'warning'
  return 'neutral'
}

function summaryHeadline(tone: TimeframeSummary['tone'], stageBias: string): string {
  if (tone === 'up') return `${stageBias}: 上方向を確認`
  if (tone === 'down') return `${stageBias}: 下方向に注意`
  if (tone === 'warning') return `${stageBias}: 上下に振れやすい`
  return `${stageBias}: 方向確認中`
}

function observationText(tone: TimeframeSummary['tone'], stage: number | null, volumeRatio: number | null, volatility: number | null): string {
  const volumeWeak = volumeRatio != null && volumeRatio < 0.8
  const highVol = volatility != null && volatility >= 15
  if (tone === 'down') {
    return volumeWeak
      ? '下向きだが商いは薄め。戻り局面の出来高を確認。'
      : '戻り売りや安値更新の有無を優先確認。'
  }
  if (tone === 'up') {
    return volumeWeak
      ? '形は上向き。出来高が伴うかを確認。'
      : '高値更新後も短期線上を保てるか確認。'
  }
  if (tone === 'warning' || highVol) return '値幅が大きく、追いかけず支持線・抵抗線を確認。'
  if (stage === 5 || stage === 6) return '好転候補。短期線の上で定着できるか確認。'
  return '方向感は限定的。次の高値・安値抜けを待つ状態。'
}

function TimeframeSummaryBar({ summary }: { summary: TimeframeSummary | null }) {
  if (!summary) return null
  const stageTone = stageToneColor(summary.stage)
  const toneColor = summaryToneColor(summary.tone)
  return (
    <div style={summaryBarStyle}>
      <div style={summaryHeaderStyle}>
        <span style={summaryBadgeStyle(stageTone, (summary.stage != null && STAGE_INK[summary.stage]) || stageTone)}>{summary.intervalLabel} {summary.stageText}</span>
        <strong style={summaryHeadlineStyle(toneColor)}>{summary.headline}</strong>
        <span style={summaryObservationStyle}>{summary.observation}</span>
      </div>
      <div style={summaryChipGridStyle}>
        <SummaryChip label="MA配置" main={summary.maStructure} sub={summary.maOrderDetail} tone={summary.maTone} />
        <SummaryChip label="傾き" main={summary.angleSummary} sub={summary.angleDetail} tone={summary.angleTone} />
        <SummaryChip label="足元" main={summary.momentumSummary} tone={summary.momentumTone} />
        <SummaryChip label="商い" main={summary.volumeSummary} tone={summary.volumeTone} />
        <SummaryChip label="値幅" main={summary.rangeSummary} tone={summary.rangeTone} />
      </div>
    </div>
  )
}

function TwoYearCandleLegend({
  candles,
  lines,
  status,
  displays,
  calendarAvailable,
  showCandleState,
}: {
  candles: readonly TwoYearCandle[]
  lines: readonly RisingCloseLine[]
  status: 'idle' | 'loading' | 'ready' | 'error'
  displays: ReadonlyMap<string, ResolvedTwoYearLineDisplay>
  calendarAvailable: boolean
  showCandleState: boolean
}) {
  const confirmedLine = lines.find((line) => line.status === 'confirmed') ?? null
  const provisionalLine = lines.find((line) => line.status === 'provisional') ?? null
  const confirmedDisplay = (confirmedLine && displays.get(confirmedLine.id)) || resolveTwoYearLineDisplay('confirmed', null, {})
  const provisionalDisplay = (provisionalLine && displays.get(provisionalLine.id)) || resolveTwoYearLineDisplay('provisional', null, {})
  const formingCandles = candles.filter((candle) => candle.status === 'forming').length
  const incompleteCandles = candles.filter((candle) => candle.status === 'incomplete').length
  const formingPeriods = candles
    .filter((candle) => candle.status === 'forming')
    .map((candle) => `${candle.startYear}–${candle.startYear + 1}`)
    .join(', ')
  return (
    <div style={twoYearLegendStyle} data-two-year-chart-legend role="note" aria-live="polite" aria-label="2年足と上昇終値ラインの状態">
      <strong style={twoYearLegendTitleStyle}>24か月足 上昇終値ライン</strong>
      <span style={twoYearLegendItemStyle}>
        <i
          style={legendSwatchStyle(confirmedDisplay)}
          data-two-year-legend-swatch="confirmed"
          data-line-style={confirmedDisplay.style}
          data-line-color={confirmedDisplay.color}
          aria-hidden="true"
        />
        {confirmedLine ? `確定ライン・${confirmedLine.pattern === 'three' ? '3本型' : '4本型'} ${formatLineAngle(confirmedLine)}` : '確定ラインなし'}
      </span>
      <span style={twoYearLegendItemStyle}>
        <i
          style={legendSwatchStyle(provisionalDisplay)}
          data-two-year-legend-swatch="provisional"
          data-line-style={provisionalDisplay.style}
          data-line-color={provisionalDisplay.color}
          aria-hidden="true"
        />
        {provisionalLine ? `暫定ライン・${provisionalLine.pattern === 'three' ? '3本型' : '4本型'} ${formatLineAngle(provisionalLine)}` : '暫定ラインなし'}
      </span>
      {showCandleState && formingCandles > 0 && <span style={twoYearFormingBadgeStyle}>形成中 {formingPeriods || formingCandles}（橙枠）</span>}
      {showCandleState && incompleteCandles > 0 && <span style={twoYearIncompleteBadgeStyle}>不完全足 {incompleteCandles}（灰色・判定外）</span>}
      {status === 'loading' && <span style={twoYearIncompleteBadgeStyle}>ライン判定を確認中</span>}
      {status === 'error' && <span style={twoYearIncompleteBadgeStyle}>ライン判定を取得できません</span>}
      {status === 'ready' && !calendarAvailable && <span style={twoYearIncompleteBadgeStyle}>市場日カレンダー未確認（ライン判定停止）</span>}
    </div>
  )
}

function formatLineAngle(line: RisingCloseLine): string {
  const angle = standardizedRisingCloseAngleDeg(line)
  return angle === null ? '' : `${angle.toFixed(1)}°`
}

function SummaryChip({ label, main, sub, tone }: { label: string; main: string; sub?: string; tone: SummaryTone }) {
  const palette = summaryTonePalette(tone)
  return (
    <span style={summaryChipStyle(palette)}>
      <small style={summaryChipLabelStyle(palette)}>{label}</small>
      <b style={summaryChipMainStyle(palette)}>{main}</b>
      {sub && <span style={summaryChipSubStyle} title={sub}>{sub}</span>}
    </span>
  )
}

/** チャート直下に置く1〜2行の要約。showAngle=false のときは傾きを出さない(日足は呼び出し側のMA傾きブロックに集約) */
function TimeframeSummaryStrip({ summary, showAngle }: { summary: TimeframeSummary | null; showAngle: boolean }) {
  if (!summary) return null
  const toneColor = summaryToneColor(summary.tone)
  const items: Array<{ key: string; text: string; sub?: string; tone: SummaryTone }> = [
    { key: 'ma', text: `MA配置: ${summary.maStructure}`, sub: summary.maOrderDetail, tone: summary.maTone },
    ...(showAngle ? [{ key: 'angle', text: `この足の傾き: ${summary.angleSummary}`, sub: summary.angleDetail, tone: summary.angleTone }] : []),
    { key: 'momentum', text: summary.momentumSummary, tone: summary.momentumTone },
    { key: 'volume', text: summary.volumeSummary, tone: summary.volumeTone },
    { key: 'range', text: summary.rangeSummary, tone: summary.rangeTone },
  ]
  return (
    <div style={summaryStripStyle} data-chart-summary="strip">
      <div style={summaryHeaderStyle}>
        <span style={summaryStripBadgeStyle}>
          {summary.intervalLabel}
          {summary.stage != null ? (
            <span style={summaryStripStageMarkStyle(summary.stage)}>S{summary.stage}</span>
          ) : (
            <span>{summary.stageText}</span>
          )}
        </span>
        <strong style={summaryStripHeadlineStyle(toneColor)}>{summary.headline}</strong>
        <span style={summaryObservationStyle}>{summary.observation}</span>
      </div>
      <div style={summaryStripItemsStyle}>
        {items.map((item) => (
          <span key={item.key} style={{ color: summaryTonePalette(item.tone).text }}>
            {item.text}
            {item.sub && <span style={summaryStripSubStyle}> ({item.sub})</span>}
          </span>
        ))}
      </div>
    </div>
  )
}

// ステージの濃い色（決まり）。前は 1・6 緑、2・5 橙、3・4 青の 3 つにまとめていた
function stageToneColor(stage: number | null): string {
  return (stage != null && STAGE_BORDER_COLORS[stage]) || 'var(--text-muted)'
}

function summaryToneColor(tone: TimeframeSummary['tone']): string {
  if (tone === 'up') return '#dc2626'
  if (tone === 'down') return '#2563eb'
  if (tone === 'warning') return '#d97706'
  return 'var(--text-primary)'
}

function dateToTime(isoDate: string): UTCTimestamp {
  // lightweight-charts は UNIX timestamp (秒) または "YYYY-MM-DD" 文字列を受ける。
  // 確実性のため秒に変換。
  return Math.floor(new Date(isoDate + 'T00:00:00Z').getTime() / 1000) as UTCTimestamp
}

function setVisibleDateRange(chart: IChartApi, range: ChartDateRange, dates: string[]) {
  const chartRange = chartRangeForDateRange(range, dates) ?? range
  chart.timeScale().setVisibleRange({
    from: dateToTime(chartRange.startDate),
    to: dateToTime(chartRange.endDate),
  })
}

function chartRangeForDateRange(range: ChartDateRange, dates: string[]): ChartDateRange | null {
  if (dates.length === 0) return null
  const startDate =
    lastDateOnOrBefore(dates, range.startDate) ??
    firstDateOnOrAfter(dates, range.startDate)
  const endDate =
    firstDateOnOrAfter(dates, range.endDate) ??
    lastDateOnOrBefore(dates, range.endDate)
  if (!startDate || !endDate) return null
  return startDate <= endDate
    ? { startDate, endDate }
    : { startDate: endDate, endDate: startDate }
}

function rangeFromPeriod(dates: string[], period: string | undefined): ChartDateRange | null {
  if (dates.length === 0 || !period) return null
  const days = PERIOD_DAYS[period]
  if (!days) return null
  const endDate = dates[dates.length - 1]
  const threshold = new Date(`${endDate}T00:00:00Z`)
  threshold.setUTCDate(threshold.getUTCDate() - days)
  const thresholdIso = threshold.toISOString().slice(0, 10)
  const startDate = dates.find((date) => date >= thresholdIso) ?? dates[0]
  return { startDate, endDate }
}

function visibleTimeRangeToDateRange(rawRange: unknown, dates: string[]): ChartDateRange | null {
  if (!rawRange || dates.length === 0 || typeof rawRange !== 'object') return null
  const range = rawRange as { from?: unknown; to?: unknown }
  const from = chartTimeToIsoDate(range.from)
  const to = chartTimeToIsoDate(range.to)
  if (!from || !to) return null
  const startDate = firstDateOnOrAfter(dates, from) ?? dates[0]
  const endDate = lastDateOnOrBefore(dates, to) ?? dates[dates.length - 1]
  if (startDate > endDate) return null
  return { startDate, endDate }
}

function chartTimeToIsoDate(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(Math.floor(value) * 1000).toISOString().slice(0, 10)
  }
  if (typeof value === 'string') {
    return /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null
  }
  if (value && typeof value === 'object') {
    const businessDay = value as { year?: unknown; month?: unknown; day?: unknown }
    if (
      typeof businessDay.year === 'number' &&
      typeof businessDay.month === 'number' &&
      typeof businessDay.day === 'number'
    ) {
      return [
        String(businessDay.year).padStart(4, '0'),
        String(businessDay.month).padStart(2, '0'),
        String(businessDay.day).padStart(2, '0'),
      ].join('-')
    }
  }
  return null
}

function firstDateOnOrAfter(dates: string[], target: string): string | null {
  return dates.find((date) => date >= target) ?? null
}

function lastDateOnOrBefore(dates: string[], target: string): string | null {
  for (let i = dates.length - 1; i >= 0; i--) {
    if (dates[i] <= target) return dates[i]
  }
  return null
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

const loadingOverlayStyle: React.CSSProperties = {
  position: 'absolute',
  inset: 0,
  background: 'var(--bg-surface)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  zIndex: 1,
}

const loadingTextStyle: React.CSSProperties = {
  color: 'var(--text-muted)',
  fontSize: '12px',
  fontFamily: 'var(--font-mono)',
}

const twoYearLineExtensionLayerStyle: React.CSSProperties = {
  position: 'absolute',
  top: 0,
  left: 0,
  overflow: 'hidden',
  pointerEvents: 'none',
  zIndex: 1,
}

const chartRootStyle: React.CSSProperties = {
  width: '100%',
  maxWidth: '100%',
  minWidth: 0,
}

const timeframeSelectorStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: '2px',
  maxWidth: '100%',
  overflowX: 'auto',
  padding: '3px',
  border: '1px solid var(--border-base)',
  borderRadius: 'var(--radius-sm)',
  background: 'var(--bg-muted)',
}

function timeframeButtonStyle(active: boolean): React.CSSProperties {
  return {
    border: active ? '1px solid rgba(217, 119, 6, 0.45)' : '1px solid transparent',
    borderRadius: '6px',
    background: active ? 'var(--bg-surface)' : 'transparent',
    color: active ? 'var(--accent-primary)' : 'var(--text-secondary)',
    boxShadow: active ? '0 1px 3px rgba(15, 23, 42, 0.10)' : 'none',
    fontSize: '11px',
    fontWeight: 800,
    lineHeight: 1,
    padding: '6px 9px',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  }
}

const summaryBarStyle: React.CSSProperties = {
  display: 'grid',
  gap: '8px',
  margin: '0 0 8px',
  padding: '10px',
  border: '1px solid var(--border-base)',
  borderRadius: 'var(--radius-sm)',
  background: '#fff',
  color: 'var(--text-secondary)',
  fontSize: '12px',
  fontWeight: 700,
}

const segmentedToolbarStyle: React.CSSProperties = {
  display: 'flex',
  gap: '4px 12px',
  alignItems: 'center',
  flexWrap: 'wrap',
  width: '100%',
  maxWidth: '100%',
  minWidth: 0,
  marginBottom: '8px',
}

const segmentedGroupStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  flexWrap: 'wrap',
  maxWidth: '100%',
  minWidth: 0,
}

const segmentedTimeframesStyle: React.CSSProperties = {
  display: 'inline-flex',
  border: '1px solid var(--color-border-default)',
  borderRadius: 'var(--radius-sm)',
  overflow: 'hidden',
  background: '#fff',
}

function segmentedTimeframeButtonStyle(active: boolean): React.CSSProperties {
  return {
    border: 'none',
    background: active ? 'var(--color-brand-900)' : 'transparent',
    color: active ? '#fff' : 'var(--text-secondary)',
    fontSize: '12px',
    fontWeight: 700,
    lineHeight: 1,
    padding: '0 12px',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  }
}

function segmentedSelectStyle(active: boolean): React.CSSProperties {
  return {
    border: `1px solid ${active ? 'var(--color-brand-900)' : 'var(--color-border-default)'}`,
    borderRadius: 'var(--radius-sm)',
    background: active ? 'var(--color-brand-900)' : '#fff',
    color: active ? '#fff' : 'var(--text-secondary)',
    fontSize: '12px',
    fontWeight: 700,
    padding: '0 6px',
    cursor: 'pointer',
  }
}

const segmentedMaGroupStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: '2px 12px',
  maxWidth: '100%',
  minWidth: 0,
}

const priceScaleToggleStyle: React.CSSProperties = {
  display: 'inline-flex',
  marginLeft: 'auto',
  border: '1px solid var(--color-border-default)',
  borderRadius: 'var(--radius-sm)',
  overflow: 'hidden',
  background: '#fff',
}

function priceScaleButtonStyle(active: boolean): React.CSSProperties {
  return {
    minHeight: '40px',
    border: 0,
    borderLeft: '1px solid var(--color-border-soft)',
    background: active ? 'var(--color-brand-900)' : '#fff',
    color: active ? '#fff' : 'var(--text-secondary)',
    fontSize: '11px',
    fontWeight: 700,
    padding: '0 9px',
    cursor: 'pointer',
  }
}

const summaryStripStyle: React.CSSProperties = {
  display: 'grid',
  gap: '4px',
  marginTop: '8px',
  paddingTop: '8px',
  borderTop: '1px solid var(--color-border-soft)',
  color: 'var(--text-secondary)',
}

const twoYearLegendStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: '6px 12px',
  marginTop: '8px',
  padding: '7px 9px',
  border: '1px solid var(--color-border-soft)',
  borderRadius: '6px',
  background: 'var(--bg-subtle)',
  color: 'var(--text-secondary)',
  fontSize: '11px',
  lineHeight: 1.4,
}

const twoYearLegendTitleStyle: React.CSSProperties = {
  color: 'var(--text-primary)',
  fontSize: '11px',
}

const twoYearLegendItemStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: '5px',
  whiteSpace: 'nowrap',
}

function legendSwatchStyle(display: ResolvedTwoYearLineDisplay): React.CSSProperties {
  return {
    display: 'inline-block',
    width: '22px',
    borderTop: `${display.width}px ${display.style} ${display.color}`,
  }
}

const twoYearFormingBadgeStyle: React.CSSProperties = {
  border: '1px solid rgba(217, 119, 6, 0.32)',
  borderRadius: '4px',
  background: '#fffbeb',
  color: '#92400e',
  padding: '2px 5px',
}

const twoYearIncompleteBadgeStyle: React.CSSProperties = {
  border: '1px solid rgba(100, 116, 139, 0.28)',
  borderRadius: '4px',
  background: '#f8fafc',
  color: '#475569',
  padding: '2px 5px',
}

const summaryStripBadgeStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  color: 'var(--color-brand-900)',
  fontSize: '12px',
  fontWeight: 700,
}

function summaryStripStageMarkStyle(stage: number): React.CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: '28px',
    height: '18px',
    padding: '0 4px',
    borderRadius: '3px',
    background: STAGE_CHIP_COLORS[stage]?.bg ?? 'var(--text-muted)',
    color: STAGE_CHIP_COLORS[stage]?.text ?? '#fff',
    fontFamily: 'var(--font-mono)',
    fontSize: '11px',
    fontWeight: 700,
  }
}

function summaryStripHeadlineStyle(color: string): React.CSSProperties {
  return { color, fontSize: '13px', fontWeight: 700, lineHeight: 1.35 }
}

const summaryStripItemsStyle: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: '2px 16px',
  fontSize: '12px',
  fontWeight: 600,
  lineHeight: 1.5,
}

const summaryStripSubStyle: React.CSSProperties = {
  color: 'var(--text-muted)',
  fontFamily: 'var(--font-mono)',
  fontSize: '11px',
  fontWeight: 500,
}

const summaryHeaderStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  flexWrap: 'wrap',
}

function summaryHeadlineStyle(color: string): React.CSSProperties {
  return {
    color,
    fontSize: '13px',
    lineHeight: 1.35,
  }
}

const summaryObservationStyle: React.CSSProperties = {
  color: 'var(--text-secondary)',
  fontSize: '11px',
  lineHeight: 1.5,
}

const summaryChipGridStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
  gap: '7px',
}

type SummaryTonePalette = {
  accent: string
  border: string
  bg: string
  text: string
  label: string
}

function summaryTonePalette(tone: SummaryTone): SummaryTonePalette {
  if (tone === 'up') {
    return {
      accent: '#dc2626',
      border: 'rgba(220, 38, 38, 0.24)',
      bg: 'var(--color-price-up-bg)',
      text: '#991b1b',
      label: '#b91c1c',
    }
  }
  if (tone === 'down') {
    return {
      accent: '#2563eb',
      border: 'rgba(37, 99, 235, 0.24)',
      bg: 'var(--color-price-down-bg)',
      text: '#1d4ed8',
      label: '#2563eb',
    }
  }
  if (tone === 'warning') {
    return {
      accent: '#d97706',
      border: 'rgba(217, 119, 6, 0.28)',
      bg: '#fffbeb',
      text: '#92400e',
      label: '#b45309',
    }
  }
  return {
    accent: '#64748b',
    border: 'var(--border-subtle)',
    bg: 'rgba(255,255,255,0.78)',
    text: 'var(--text-primary)',
    label: 'var(--text-muted)',
  }
}

function summaryChipStyle(palette: SummaryTonePalette): React.CSSProperties {
  return {
    minWidth: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: '3px',
    border: `1px solid ${palette.border}`,
    borderLeft: `4px solid ${palette.accent}`,
    borderRadius: '6px',
    background: palette.bg,
    padding: '7px 8px',
    boxShadow: '0 1px 2px rgba(15, 23, 42, 0.04)',
  }
}

function summaryChipLabelStyle(palette: SummaryTonePalette): React.CSSProperties {
  return {
    color: palette.label,
    fontSize: '10px',
    fontWeight: 900,
    lineHeight: 1,
  }
}

function summaryChipMainStyle(palette: SummaryTonePalette): React.CSSProperties {
  return {
    color: palette.text,
    fontSize: '12px',
    lineHeight: 1.35,
  }
}

const summaryChipSubStyle: React.CSSProperties = {
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  color: 'var(--text-muted)',
  fontFamily: 'var(--font-mono)',
  fontSize: '10px',
  lineHeight: 1.3,
}

function summaryBadgeStyle(color: string, ink = color): React.CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    border: `1px solid ${color}`,
    borderRadius: '999px',
    color: ink,
    background: 'rgba(255,255,255,0.72)',
    fontFamily: 'var(--font-mono)',
    fontSize: '11px',
    fontWeight: 900,
    lineHeight: 1,
    padding: '4px 8px',
  }
}

const toolbarRangeGroupStyle: React.CSSProperties = {
  marginLeft: 'auto',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'flex-end',
  gap: '8px',
  flexWrap: 'wrap',
}

const rangePillStyle: React.CSSProperties = {
  border: '1px solid rgba(245, 158, 11, 0.35)',
  borderRadius: 'var(--radius-sm)',
  background: 'rgba(250, 204, 21, 0.12)',
  color: 'var(--text-secondary)',
  fontFamily: 'var(--font-mono)',
  fontSize: '10px',
  padding: '3px 8px',
  whiteSpace: 'nowrap',
}

function rangeDragButtonStyle(active: boolean): React.CSSProperties {
  return {
    border: `1px solid ${active ? 'rgba(245, 158, 11, 0.75)' : 'var(--border-base)'}`,
    borderRadius: 'var(--radius-sm)',
    background: active ? 'rgba(250, 204, 21, 0.18)' : 'var(--bg-surface)',
    color: active ? 'var(--accent-primary)' : 'var(--text-secondary)',
    fontSize: '10px',
    fontWeight: 700,
    fontFamily: 'var(--font-mono)',
    lineHeight: 1,
    padding: '6px 9px',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  }
}

const rangeHighlightStyle: React.CSSProperties = {
  position: 'absolute',
  top: 0,
  bottom: 0,
  zIndex: 2,
  pointerEvents: 'none',
  borderLeft: '2px solid rgba(245, 158, 11, 0.75)',
  borderRight: '2px solid rgba(245, 158, 11, 0.75)',
  background: 'rgba(250, 204, 21, 0.16)',
  opacity: 0,
}

function rangeDragCaptureStyle(active: boolean): React.CSSProperties {
  return {
    position: 'absolute',
    inset: 0,
    zIndex: 4,
    cursor: active ? 'crosshair' : 'default',
    pointerEvents: active ? 'auto' : 'none',
    touchAction: active ? 'none' : 'auto',
    background: 'transparent',
  }
}

const dragSelectionStyle: React.CSSProperties = {
  position: 'absolute',
  top: 0,
  bottom: 0,
  zIndex: 5,
  pointerEvents: 'none',
  borderLeft: '2px solid rgba(217, 119, 6, 0.95)',
  borderRight: '2px solid rgba(217, 119, 6, 0.95)',
  background: 'rgba(245, 158, 11, 0.24)',
  opacity: 0,
}
