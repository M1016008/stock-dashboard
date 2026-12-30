'use client'

import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { ScoreThresholdBar } from '@/components/stock/ScoreThresholdBar'
import {
  buildMaFieldInsight,
  EMPTY_MOMENTUM_SNAPSHOT,
  fmtScore,
  formatDelta,
  PHYSICAL_BOUNDARIES,
  PHYSICAL_FORCE_THRESHOLD,
  PHYSICAL_STRONG_PMS,
  physicalToneColor,
  previousMomentumRow,
  scoreLevelLabel,
  scoreTone,
  trendArrow,
  trendLabelFromDelta,
  trendText,
  type MaFieldInsight,
  type TechnicalMomentumSnapshot,
} from '@/components/stock/technical-view'
import { selectPhysicalMomentumScoreRow } from '@/lib/stock-decision-summary'
import { buildPhysicalMomentumView, buildPhysicalRawMetricView } from '@/lib/physical-momentum-view'
import type { PhysicalMomentumApiRow, PhysicalMomentumResponse, PhysicalMomentumTimeframeView, PhysicalPlanResponse } from '@/components/stock/tabs/types'
import { technicalMomentumSnapshotFromResponse } from '@/components/stock/tabs/useStockTabData'
import { PhysicalTradePlanCards } from '@/components/stock/tabs/ml/PhysicalTradePlanCards'
function PhysicalMomentumSection({
  ticker,
  analysisDate,
  onSnapshotChange,
}: {
  ticker: string
  analysisDate: string | null
  onSnapshotChange?: (snapshot: TechnicalMomentumSnapshot) => void
}) {
  const [data, setData] = useState<PhysicalMomentumResponse | null>(null)
  const [plan, setPlan] = useState<PhysicalPlanResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [planLoading, setPlanLoading] = useState(true)
  const [planError, setPlanError] = useState('')
  const [mobileDetailsOpen, setMobileDetailsOpen] = useState(false)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    setPlanLoading(true)
    setPlanError('')
    setMobileDetailsOpen(false)
    onSnapshotChange?.({ ...EMPTY_MOMENTUM_SNAPSHOT, status: 'loading', message: null })
    const planParams = analysisDate ? `?date=${encodeURIComponent(analysisDate)}` : ''
    Promise.allSettled([
      fetch(`/api/physical-momentum/${encodeURIComponent(ticker)}?market=JP&limit=260${analysisDate ? `&date=${encodeURIComponent(analysisDate)}` : ''}`, { cache: 'no-store' })
        .then((res) => res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))),
      fetch(`/api/stock-physical-plan/${encodeURIComponent(ticker)}${planParams}`, { cache: 'no-store' })
        .then((res) => res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))),
    ])
      .then(([momentumResult, planResult]) => {
        if (cancelled) return
        if (momentumResult.status === 'fulfilled') {
          const payload = momentumResult.value as PhysicalMomentumResponse
          setData(payload)
          onSnapshotChange?.(technicalMomentumSnapshotFromResponse(payload))
        } else {
          const message = (momentumResult.reason as Error).message
          setError(message)
          onSnapshotChange?.({ ...EMPTY_MOMENTUM_SNAPSHOT, status: 'error', message })
        }
        if (planResult.status === 'fulfilled') {
          setPlan(planResult.value)
        } else {
          setPlanError((planResult.reason as Error).message)
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false)
          setPlanLoading(false)
        }
      })
    return () => { cancelled = true }
  }, [ticker, analysisDate, onSnapshotChange])

  const latest = data?.latest ?? null
  const momentumHistoryCount = data?.history?.length ?? 0
  const isMomentumCoverageSparse = momentumHistoryCount < 20
  const isMomentumScoreRuntime = data?.scoreSource === 'runtime_raw'
  const isMomentumScoreStale = Boolean(latest && data?.isScoreFresh === false && !isMomentumScoreRuntime)
  const coverageWarningStyle: CSSProperties = {
    display: 'grid',
    gap: '4px',
    border: '1px solid rgba(245, 158, 11, 0.34)',
    borderRadius: 'var(--radius-sm)',
    background: 'rgba(245, 158, 11, 0.10)',
    color: '#92400e',
    fontSize: '12px',
    fontWeight: 700,
    lineHeight: 1.65,
    padding: '10px 12px',
    marginBottom: '10px',
  }
  const fieldInsight = latest ? buildMaFieldInsight(latest, previousMomentumRow(data)) : null
  const scoreRow = latest && data
    ? selectPhysicalMomentumScoreRow({
      latest,
      history: data.history ?? [],
      latestScoredDate: data.latestScoredDate,
      isScoreFresh: data.isScoreFresh,
    }).scoreRow
    : null
  const velocityMetric = buildPhysicalRawMetricView('velocity', latest?.velocity)
  const accelerationMetric = buildPhysicalRawMetricView('acceleration', latest?.acceleration)
  const forceMetric = buildPhysicalRawMetricView('force', latest?.force)

  // 読み順: 運動状態(結論) → 時間軸比較 → PMS推移・内訳 → 観察プラン(条件)
  return (
    <section className="card p-3 sm:p-4" aria-labelledby="physical-momentum-title">
      <header className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <h2 id="physical-momentum-title" className="m-0 text-[14px] font-bold text-[var(--color-text-primary)]">Physical Momentum</h2>
        <span className="text-[11px] font-medium text-[var(--color-text-tertiary)]">
          方向(PFS)・強さ(PMS)・熱量(PES)を、時間軸ごとに並べた運動状態です。予測ではありません。
        </span>
        {latest && (
          <span className="ml-auto font-mono text-[11px] font-medium text-[var(--color-text-tertiary)]">基準 {latest.date}</span>
        )}
      </header>

      {loading ? (
        <p style={summaryEmptyStyle}>PMSを読込中...</p>
      ) : error ? (
        <p style={{ ...summaryEmptyStyle, color: 'var(--price-down)' }}>PMS取得エラー: {error}</p>
      ) : !latest ? (
        <p style={summaryEmptyStyle}>PMS未計算です。`npm run batch:physical-momentum` 実行後に表示されます。</p>
      ) : (
        <>
          {isMomentumCoverageSparse && (
            <div style={coverageWarningStyle}>
              <strong>結論は保留中</strong>
              <span>
                PMS履歴が{momentumHistoryCount}営業日分しかありません。全期間PMSを再生成中または未完了のため、
                いまはPMS/PFS/PESの数値を投資判断の結論として扱わず、チャート・MA・ステージを優先してください。
              </span>
            </div>
          )}
          {isMomentumScoreStale && (
            <div style={coverageWarningStyle}>
              <strong>最新スコア標準化が未完了</strong>
              <span>
                価格・raw物理量は{latest.date}までありますが、PMS/PFS/PESの標準化済みスコアは
                {data?.latestScoredDate ? `${data.latestScoredDate}まで` : 'まだありません'}。
                古い日付を最新扱いせず、標準化完了後に結論を更新します。
              </span>
            </div>
          )}
          {!isMomentumCoverageSparse && (
            <PhysicalStateSummary
              scoreRow={scoreRow}
              history={data?.history ?? []}
              rank={data?.rank ?? null}
              total={data?.totalRanked ?? 0}
              trend={data?.trend ?? null}
              field={fieldInsight}
            />
          )}

          <PhysicalTimeframeConclusionPanel views={data?.timeframeViews ?? []} />

          <PhysicalMomentumSparkline
            history={data?.history ?? []}
            breakdown={(
              <div className="min-w-0">
                <div className="mb-1 flex flex-wrap items-baseline gap-x-2">
                  <strong className="text-[12px] font-bold text-[var(--color-text-primary)]">内訳</strong>
                  <span className="text-[11px] font-medium text-[var(--color-text-tertiary)]">日足の生の運動量(市場内の強弱はPMS/PFS/PES)</span>
                </div>
                <div className="divide-y divide-[var(--color-border-soft)]">
                  <PhysicalBreakdown label={velocityMetric.label} help={velocityMetric.detail} value={velocityMetric.value} tone={latest.velocity} />
                  <PhysicalBreakdown label={accelerationMetric.label} help={accelerationMetric.detail} value={accelerationMetric.value} tone={latest.acceleration} />
                  <PhysicalBreakdown label={forceMetric.label} help={forceMetric.detail} value={forceMetric.value} tone={latest.force} />
                </div>
              </div>
            )}
          />

          <button
            type="button"
            className="mb-2 inline-flex min-h-11 w-full items-center justify-between rounded-[4px] border border-[var(--color-border-default)] bg-white px-3 text-left text-[12px] font-bold text-[var(--color-text-primary)] sm:hidden"
            onClick={() => setMobileDetailsOpen((open) => !open)}
            aria-expanded={mobileDetailsOpen}
            aria-controls="physical-momentum-details"
          >
            <span>観察プラン(短期・中期・長期)</span>
            <ChevronRight size={15} className={`transition-transform ${mobileDetailsOpen ? 'rotate-90' : ''}`} aria-hidden="true" />
          </button>

          <div id="physical-momentum-details" className={`${mobileDetailsOpen ? 'block' : 'hidden'} sm:block`}>
            <PhysicalTradePlanCards loading={planLoading} error={planError} plan={plan} />
          </div>
        </>
      )}
    </section>
  )
}

/** 日足の結論 → 根拠 → 変化点 を3行で示す。数値はAPI値と既存の判定関数の出力のみ。 */
function PhysicalStateSummary({
  scoreRow,
  history,
  rank,
  total,
  trend,
  field,
}: {
  scoreRow: PhysicalMomentumApiRow | null
  history: PhysicalMomentumApiRow[]
  rank: number | null
  total: number
  trend: PhysicalMomentumResponse['trend']
  field: MaFieldInsight | null
}) {
  const view = buildPhysicalMomentumView({
    pms: scoreRow?.physicalMomentumScore,
    pfs: scoreRow?.physicalForceScore,
    pes: scoreRow?.physicalEnergyScore,
    trend,
    rank,
    total,
    fieldLabel: field?.label,
  })
  const color = physicalToneColor(view.tone)
  // PMS推移チャートの「20日変化」と同じ取り方(スコアのある行の20本前との差)
  const scored = history.filter((row) => row.physicalMomentumScore != null && Number.isFinite(row.physicalMomentumScore))
  const last = scored.at(-1)?.physicalMomentumScore ?? null
  const before20 = scored.length >= 21 ? scored[scored.length - 21].physicalMomentumScore : null
  const delta20 = last != null && before20 != null ? last - before20 : null
  // 算出窓が違う2つの向き(APIの「直近の向き」と、スコアの20本前との差)が食い違うときは、どちらかを選ばず相反として並べる
  const trendDisagrees = delta20 != null && ((trend === 'rising' && delta20 < 0) || (trend === 'falling' && delta20 > 0))
  const details: Array<{ label: string; value: ReactNode; title?: string }> = [
    ...(rank && total
      ? [{ label: 'PMS 市場内', value: <>{rank.toLocaleString('ja-JP')}/{total.toLocaleString('ja-JP')}位</> }]
      : []),
    {
      label: '直近の向き',
      title: 'APIが判定するPMSの直近の向き',
      value: <>{trendArrow(trend)} {trendText(trend)}</>,
    },
    ...(delta20 != null
      ? [{
        label: '20日変化',
        title: 'PMSの20本前との差(PMS推移グラフと同じ取り方)',
        value: <span style={{ color: scoreTone(delta20) }}>{formatDelta(delta20)}</span>,
      }]
      : []),
  ]
  return (
    <section
      className="mb-3 grid gap-x-5 gap-y-1.5 rounded-[var(--radius-card)] border border-[var(--color-border-default)] bg-white px-3 py-2 md:grid-cols-[minmax(260px,1.3fr)_minmax(0,1fr)]"
      aria-label="日足の運動状態"
      data-physical-state
    >
      <div className="min-w-0">
        <div className="text-[11px] font-bold text-[var(--color-text-tertiary)]">運動状態(日足・20営業日)</div>
        <strong className="mt-0.5 block text-[15px] font-bold leading-tight [text-wrap:pretty]" style={{ color }}>{view.label}</strong>
        <p className="m-0 mt-1 text-[12px] font-medium leading-5 text-[var(--color-text-secondary)] [text-wrap:pretty]">{view.summary}</p>
      </div>
      <dl className="m-0 flex min-w-0 flex-wrap content-start items-baseline gap-x-5 gap-y-1">
        {details.map((item) => (
          <div key={item.label} className="flex items-baseline gap-1.5" title={item.title}>
            <dt className="text-[11px] font-medium text-[var(--color-text-tertiary)]">{item.label}</dt>
            <dd className="m-0 font-mono text-[13px] font-bold tabular-nums text-[var(--color-text-primary)]">{item.value}</dd>
          </div>
        ))}
        {trendDisagrees && (
          <div className="flex items-baseline">
            <dt className="sr-only">注意</dt>
            <dd
              className="m-0 border border-dashed border-[var(--color-text-secondary)] px-1 text-[11px] font-bold leading-4 text-[var(--color-text-primary)]"
              title="直近の向き(API判定)と20日変化(20本前との差)は算出窓が異なり、向きが食い違っています"
            >相反(窓が異なる)</dd>
          </div>
        )}
      </dl>
    </section>
  )
}

function PhysicalTimeframeConclusionPanel({ views }: { views: PhysicalMomentumTimeframeView[] }) {
  if (views.length === 0) return null
  const forceUp = views.filter((view) => (view.physicalForceScore ?? 0) >= PHYSICAL_FORCE_THRESHOLD).length
  const forceDown = views.filter((view) => (view.physicalForceScore ?? 0) <= -PHYSICAL_FORCE_THRESHOLD).length
  const strong = views.filter((view) => (view.physicalMomentumScore ?? 0) >= PHYSICAL_STRONG_PMS).length
  const weak = views.filter((view) => (view.physicalMomentumScore ?? 0) <= -PHYSICAL_STRONG_PMS).length
  const alignment = forceUp === views.length
    ? 'すべての時間軸で上向き'
    : forceDown === views.length
      ? 'すべての時間軸で下向き'
      : forceUp > 0 && forceDown > 0
        ? '時間軸で向きが分かれる'
        : forceUp > 0 || forceDown > 0
          ? '一部の時間軸だけに向き'
          : 'どの時間軸も向きは中立'

  return (
    <section className="mb-3 min-w-0 overflow-hidden rounded-[var(--radius-card)] border border-[var(--color-border-default)] bg-white" aria-labelledby="physical-timeframe-title">
      <header className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 border-b border-[var(--color-border-soft)] px-3 py-2">
        <h3 id="physical-timeframe-title" className="m-0 text-[12px] font-bold text-[var(--color-text-primary)]">時間軸の整合 <span className="font-medium text-[var(--color-text-secondary)]">{alignment}</span></h3>
        <span className="font-mono text-[11px] font-medium text-[var(--color-text-tertiary)]">
          方向PFS ▲{forceUp} ▼{forceDown} ・ 強さPMS 強{strong} 弱{weak} / {views.length}
        </span>
      </header>
      <div className="hidden grid-cols-[6rem_minmax(8rem,1.2fr)_repeat(3,minmax(0,1fr))] gap-x-3 border-b border-[var(--color-border-soft)] px-3 py-1 text-[11px] font-bold text-[var(--color-text-tertiary)] sm:grid">
        <span>時間軸</span>
        <span>判定・PMS推移</span>
        <span>PMS 強さ</span>
        <span>PFS 方向</span>
        <span>PES 熱量</span>
      </div>
      <div className="divide-y divide-[var(--color-border-soft)]">
        {views.map((view) => (
          <PhysicalTimeframeConclusionCard key={view.interval} view={view} />
        ))}
      </div>
      <p className="m-0 border-t border-[var(--color-border-soft)] px-3 py-1 text-[11px] font-medium leading-4 text-[var(--color-text-tertiary)]">
        日足=市場比較、他=銘柄内比較。行どうしの数値は直接比べません ・ 縦線=判定の境界
      </p>
    </section>
  )
}

function PhysicalTimeframeConclusionCard({ view }: { view: PhysicalMomentumTimeframeView }) {
  const built = buildPhysicalMomentumView({
    pms: view.physicalMomentumScore,
    pfs: view.physicalForceScore,
    pes: view.physicalEnergyScore,
    trend: view.trend,
  })
  const color = physicalToneColor(built.tone)
  const isPrimary = view.interval === 'D'
  return (
    <div
      className={`grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-x-3 gap-y-1 px-3 py-1.5 sm:grid-cols-[6rem_minmax(8rem,1.2fr)_repeat(3,minmax(0,1fr))] ${isPrimary ? 'bg-[var(--color-surface-subtle)] shadow-[inset_3px_0_0_var(--color-brand-900)]' : ''}`}
      data-physical-timeframe={view.interval}
      title={`${view.label} ${view.basis} ${view.latestDate ?? ''} ${view.scoreSource === 'market_z' ? '市場比較' : '時間軸内比較'}`}
    >
      <span className="min-w-0">
        <span className="block whitespace-nowrap text-[12px] font-bold text-[var(--color-text-primary)]">{view.label}</span>
        <span className="block text-[11px] font-medium text-[var(--color-text-tertiary)]">{view.scoreSource === 'market_z' ? '市場比較' : '銘柄内'}</span>
      </span>
      <span className="min-w-0">
        <strong className="block text-[12px] font-bold leading-tight" style={{ color }}>{built.label}</strong>
        <span className="block text-[11px] font-medium text-[var(--color-text-tertiary)]">PMS {trendArrow(view.trend)} {trendText(view.trend)}</span>
      </span>
      {/* 狭い画面は3スコアを縦に積み、バーに十分な幅を渡す。sm以上は表の列 */}
      <span className="col-span-2 grid gap-y-0.5 sm:contents">
        {([
          ['PMS', view.physicalMomentumScore],
          ['PFS', view.physicalForceScore],
          ['PES', view.physicalEnergyScore],
        ] as const).map(([code, value]) => (
          <span key={code} className="grid min-w-0 grid-cols-[2rem_minmax(0,1fr)] items-center gap-x-2 sm:block">
            <span className="text-[11px] font-bold text-[var(--color-text-tertiary)] sm:hidden">{code}</span>
            <ScoreThresholdBar
              label={`${view.label} ${code}`}
              value={value}
              text={formatDelta(value)}
              neutral={code === 'PES'}
              marks={PHYSICAL_BOUNDARIES.find((item) => item.code === code)?.marks ?? []}
            />
          </span>
        ))}
      </span>
    </div>
  )
}

function PhysicalBreakdown({ label, help, value, tone }: { label: string; help: string; value: string; tone?: number | null }) {
  const color = tone == null || !Number.isFinite(tone) ? 'var(--text-primary)' : tone >= 0 ? 'var(--price-up)' : 'var(--price-down)'
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 py-1.5">
      <span className="text-[12px] font-bold text-[var(--color-text-secondary)]">{label}</span>
      <strong className="text-right font-mono text-[13px] font-bold tabular-nums" style={{ color }}>{value}</strong>
      <small className="col-span-2 text-[11px] font-medium leading-4 text-[var(--color-text-tertiary)]">{help}</small>
    </div>
  )
}

/** PMS推移(左)と、最新値・変化・内訳(右)を1枚にまとめる。高さは内容なり(列を引き伸ばさない) */
function PhysicalMomentumSparkline({ history, breakdown }: { history: PhysicalMomentumApiRow[]; breakdown: ReactNode }) {
  // SVGは実寸(px)で描き、軸ラベルの11pxを画面幅によらず保つ(viewBox縮小で文字が潰れない)
  const [plotBox, setPlotBox] = useState<HTMLDivElement | null>(null)
  const [plotWidth, setPlotWidth] = useState(520)
  useEffect(() => {
    if (!plotBox) return
    const measure = () => setPlotWidth(Math.max(260, Math.round(plotBox.clientWidth)))
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(plotBox)
    return () => observer.disconnect()
  }, [plotBox])
  const chart = useMemo(() => {
    const points = history
      .filter((row) => row.physicalMomentumScore != null && Number.isFinite(row.physicalMomentumScore))
      .slice(-160)
    if (points.length === 0) return null
    const scoreMin = -2.5
    const scoreMax = 2.5
    const span = scoreMax - scoreMin
    const width = plotWidth
    const height = 184
    const pad = { left: 40, right: 58, top: 18, bottom: 26 }
    const innerWidth = width - pad.left - pad.right
    const innerHeight = height - pad.top - pad.bottom
    const yFor = (value: number) => {
      const clipped = Math.max(scoreMin, Math.min(scoreMax, value))
      return pad.top + ((scoreMax - clipped) / span) * innerHeight
    }
    const xFor = (index: number) => pad.left + (points.length === 1 ? innerWidth : (index / (points.length - 1)) * innerWidth)
    const polyline = points
      .map((row, index) => {
        const x = xFor(index)
        const y = yFor(row.physicalMomentumScore as number)
        return `${x.toFixed(1)},${y.toFixed(1)}`
      })
      .join(' ')
    const latest = points[points.length - 1]
    const first = points[0]
    const latestScore = latest.physicalMomentumScore as number
    const firstScore = first.physicalMomentumScore as number
    const prev = points.length >= 2 ? points[points.length - 2] : null
    const prevScore = prev?.physicalMomentumScore ?? null
    const point20 = points.length >= 21 ? points[points.length - 21] : null
    const point60 = points.length >= 61 ? points[points.length - 61] : null
    return {
      points,
      polyline,
      width,
      height,
      pad,
      innerWidth,
      innerHeight,
      scoreMin,
      scoreMax,
      yFor,
      xFor,
      latest,
      latestScore,
      firstDate: first.date,
      lastDate: latest.date,
      latestX: xFor(points.length - 1),
      latestY: yFor(latestScore),
      deltaAll: latestScore - firstScore,
      deltaPrev: prevScore == null ? null : latestScore - prevScore,
      delta20: point20?.physicalMomentumScore == null ? null : latestScore - point20.physicalMomentumScore,
      delta60: point60?.physicalMomentumScore == null ? null : latestScore - point60.physicalMomentumScore,
    }
  }, [history, plotWidth])

  if (!chart) {
    return (
      <section className="mb-3 rounded-[var(--radius-card)] border border-[var(--color-border-default)] bg-white p-3" aria-label="PMS推移と内訳">
        <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
          <div style={physicalSparklineEmptyStyle}>PMS時系列はまだ不足しています。</div>
          {breakdown}
        </div>
      </section>
    )
  }

  const sparse = chart.points.length < 20
  const directionDelta = chart.delta20 ?? chart.delta60 ?? chart.deltaAll
  const trendLabel = trendLabelFromDelta(directionDelta)
  const latestTone = chart.latestScore >= 0 ? 'var(--price-up)' : 'var(--price-down)'
  const latestLabelX = chart.latestX > chart.width - 96 ? chart.latestX - 92 : chart.latestX + 8
  const latestLabelAnchor = chart.latestX > chart.width - 96 ? 'end' : 'start'

  return (
    <section className="mb-3 rounded-[var(--radius-card)] border border-[var(--color-border-default)] bg-white p-3" aria-label="PMS推移と内訳">
     <div className="grid items-start gap-x-5 gap-y-3 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
      <div className="min-w-0" ref={setPlotBox}>
      <div style={physicalSparklineHeaderStyle}>
        <div>
          <strong className="text-[12px] font-bold text-[var(--color-text-primary)]">PMS推移</strong>
          <small style={physicalTrendHeaderNoteStyle}>固定スケールで市場平均との差を表示</small>
        </div>
        <span className="font-mono text-[11px]">{chart.firstDate} → {chart.lastDate}</span>
      </div>
      {sparse ? (
        <div style={physicalSparseTrendStyle}>
          <div style={physicalSparseTrendMainStyle}>
            <strong style={{ color: latestTone }}>{scoreLevelLabel(chart.latestScore)}</strong>
            <span>
              PMS履歴が{chart.points.length}営業日分だけなので、推移チャートとしてはまだ弱いです。
              最新値と直近変化を中心に見てください。
            </span>
          </div>
          <div style={physicalSparsePointRowStyle}>
            {chart.points.map((point) => {
              const score = point.physicalMomentumScore ?? 0
              return (
                <span
                  key={point.date}
                  style={{
                    ...physicalSparsePointStyle,
                    background: score >= 0 ? 'rgba(220, 38, 38, 0.12)' : 'rgba(37, 99, 235, 0.12)',
                    color: score >= 0 ? 'var(--price-up)' : 'var(--price-down)',
                    borderColor: score >= 0 ? 'rgba(220, 38, 38, 0.28)' : 'rgba(37, 99, 235, 0.28)',
                  }}
                >
                  {fmtScore(score)}
                </span>
              )
            })}
          </div>
        </div>
      ) : (
        <svg viewBox={`0 0 ${chart.width} ${chart.height}`} role="img" aria-label="PMS時系列チャート" style={physicalTrendSvgStyle}>
          <rect
            x={chart.pad.left}
            y={chart.pad.top}
            width={chart.innerWidth}
            height={chart.yFor(1) - chart.pad.top}
            fill="rgba(220, 38, 38, 0.07)"
            rx="4"
          />
          <rect
            x={chart.pad.left}
            y={chart.yFor(-1)}
            width={chart.innerWidth}
            height={chart.pad.top + chart.innerHeight - chart.yFor(-1)}
            fill="rgba(37, 99, 235, 0.07)"
            rx="4"
          />
          {[-2, -1, 0, 1, 2].map((line) => (
            <g key={line}>
              <line
                x1={chart.pad.left}
                x2={chart.pad.left + chart.innerWidth}
                y1={chart.yFor(line)}
                y2={chart.yFor(line)}
                stroke={line === 0 ? 'var(--text-muted)' : 'var(--border-subtle)'}
                strokeDasharray={line === 0 ? '4 4' : undefined}
                opacity={line === 0 ? 0.62 : 0.8}
              />
              <text
                x={chart.pad.left - 8}
                y={chart.yFor(line) + 3}
                textAnchor="end"
                fontSize="11"
                fill="var(--text-muted)"
                fontFamily="var(--font-mono)"
              >
                {line > 0 ? `+${line}` : line}
              </text>
            </g>
          ))}
          <polyline
            points={chart.polyline}
            fill="none"
            stroke={latestTone}
            strokeWidth="3"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          <circle cx={chart.latestX} cy={chart.latestY} r="4.8" fill="#fff" stroke={latestTone} strokeWidth="2.6" />
          <text
            x={latestLabelX}
            y={Math.max(16, chart.latestY - 7)}
            textAnchor={latestLabelAnchor}
            fontSize="12"
            fontWeight="800"
            fill={latestTone}
            fontFamily="var(--font-mono)"
          >
            {fmtScore(chart.latestScore)}
          </text>
          <text x={chart.pad.left} y={chart.height - 5} fontSize="11" fill="var(--text-muted)" fontFamily="var(--font-mono)">
            {chart.firstDate}
          </text>
          <text x={chart.pad.left + chart.innerWidth} y={chart.height - 5} textAnchor="end" fontSize="11" fill="var(--text-muted)" fontFamily="var(--font-mono)">
            {chart.lastDate}
          </text>
        </svg>
      )}
      <div style={physicalTrendLegendStyle}>
        <span><i style={{ ...physicalTrendLegendMarkerStyle, background: 'rgba(220, 38, 38, 0.16)' }} /> +1以上: 市場より強い</span>
        <span><i style={{ ...physicalTrendLegendMarkerStyle, background: 'rgba(37, 99, 235, 0.16)' }} /> -1以下: 市場より弱い</span>
        <span><i style={{ ...physicalTrendLegendMarkerStyle, background: 'var(--text-muted)' }} /> 0: 市場平均</span>
      </div>
      </div>
      <div className="min-w-0 space-y-2">
        {/* 最新値はグラフ末尾の数値、20日変化は運動状態の行にあるため、ここには推移だけを置く */}
        <dl className="m-0 divide-y divide-[var(--color-border-soft)] border-y border-[var(--color-border-soft)]">
          <PhysicalTrendChip label="全期間" value={formatDelta(chart.deltaAll)} tone={chart.deltaAll} />
          <PhysicalTrendChip
            label="直近方向"
            value={trendLabel}
            tone={directionDelta}
            note={`${chart.delta20 != null ? '20日変化' : chart.delta60 != null ? '60日変化' : '全期間'}が±0.35を超えるかで判定`}
          />
        </dl>
        {breakdown}
      </div>
     </div>
    </section>
  )
}

function PhysicalTrendChip({ label, value, tone, note }: { label: string; value: string; tone: number | null | undefined; note?: string }) {
  const color = tone == null || !Number.isFinite(tone) ? 'var(--text-primary)' : tone >= 0 ? 'var(--price-up)' : 'var(--price-down)'
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 py-1.5" title={note}>
      <dt className="text-[12px] font-bold text-[var(--color-text-secondary)]">{label}</dt>
      <dd className="m-0 font-mono text-[13px] font-bold tabular-nums" style={{ color }}>{value}</dd>
      {note && <dd className="m-0 basis-full text-[11px] font-medium leading-4 text-[var(--color-text-tertiary)]">{note}</dd>}
    </div>
  )
}

const physicalSparklineHeaderStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'baseline',
  justifyContent: 'space-between',
  gap: '8px',
  color: 'var(--text-secondary)',
  fontSize: '11px',
  marginBottom: '8px',
}

const physicalTrendHeaderNoteStyle: CSSProperties = {
  display: 'block',
  marginTop: '2px',
  color: 'var(--text-muted)',
  fontSize: '11px',
  fontWeight: 500,
}

const physicalTrendSvgStyle: CSSProperties = {
  width: '100%',
  height: '184px',
  display: 'block',
  border: '1px solid var(--border-subtle)',
  borderRadius: 'var(--radius-sm)',
  background: '#fff',
}

const physicalTrendLegendStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: '4px 12px',
  marginTop: '6px',
  color: 'var(--text-muted)',
  fontSize: '11px',
  lineHeight: 1.4,
}

const physicalTrendLegendMarkerStyle: CSSProperties = {
  display: 'inline-block',
  width: '9px',
  height: '9px',
  borderRadius: '2px',
  marginRight: '4px',
  verticalAlign: '-1px',
}

const physicalSparseTrendStyle: CSSProperties = {
  border: '1px solid var(--border-subtle)',
  borderRadius: 'var(--radius-sm)',
  background: '#fff',
  padding: '10px',
}

const physicalSparseTrendMainStyle: CSSProperties = {
  display: 'grid',
  gap: '4px',
  color: 'var(--text-secondary)',
  fontSize: '12px',
  lineHeight: 1.55,
}

const physicalSparsePointRowStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: '5px',
  marginTop: '8px',
}

const physicalSparsePointStyle: CSSProperties = {
  border: '1px solid var(--border-subtle)',
  borderRadius: '999px',
  padding: '3px 7px',
  fontFamily: 'var(--font-mono)',
  fontSize: '11px',
  fontWeight: 700,
}

const physicalSparklineEmptyStyle: CSSProperties = {
  border: '1px solid var(--border-subtle)',
  borderRadius: 'var(--radius-sm)',
  background: '#fff',
  padding: '12px',
  color: 'var(--text-muted)',
  fontSize: '12px',
  textAlign: 'center',
}

const summaryEmptyStyle: CSSProperties = {
  margin: 0,
  color: 'var(--text-muted)',
  fontSize: '11px',
}

export { PhysicalMomentumSection }
