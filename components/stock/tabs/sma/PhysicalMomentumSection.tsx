'use client'

import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { ScoreThresholdBar } from '@/components/stock/ScoreThresholdBar'
import {
  EMPTY_MOMENTUM_SNAPSHOT,
  fmtScore,
  formatDelta,
  PHYSICAL_BOUNDARIES,
  physicalToneColor,
  scoreLevelLabel,
  trendArrow,
  trendLabelFromDelta,
  trendText,
  type TechnicalMomentumSnapshot,
} from '@/components/stock/technical-view'
import { buildPhysicalMomentumView, buildPhysicalRawMetricView } from '@/lib/physical-momentum-view'
import type { PhysicalMomentumApiRow, PhysicalMomentumResponse, PhysicalMomentumTimeframeView } from '@/components/stock/tabs/types'
import { technicalMomentumSnapshotFromResponse, type StockTabLoad } from '@/components/stock/tabs/useStockTabData'

function PhysicalMomentumSection({
  load,
  onSnapshotChange,
}: {
  /** /api/physical-momentum（limit 260）は親で 1 回だけ読む（2年足・ML予測と同じ読み） */
  load: StockTabLoad
  onSnapshotChange?: (snapshot: TechnicalMomentumSnapshot) => void
}) {
  const [data, setData] = useState<PhysicalMomentumResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    onSnapshotChange?.({ ...EMPTY_MOMENTUM_SNAPSHOT, status: 'loading', message: null })
    load('physical')
      .then((payload) => {
        if (cancelled) return
        setData(payload)
        onSnapshotChange?.(technicalMomentumSnapshotFromResponse(payload))
      }, (reason: Error) => {
        if (cancelled) return
        setError(reason.message)
        onSnapshotChange?.({ ...EMPTY_MOMENTUM_SNAPSHOT, status: 'error', message: reason.message })
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [load, onSnapshotChange])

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
  const velocityMetric = buildPhysicalRawMetricView('velocity', latest?.velocity)
  const accelerationMetric = buildPhysicalRawMetricView('acceleration', latest?.acceleration)
  const forceMetric = buildPhysicalRawMetricView('force', latest?.force)

  // 読み順: 時間軸比較 → PMS推移・内訳（運動状態と整合のまとめは要点、観察プランは ML予測のタブ）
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
                  <PhysicalBreakdown label={velocityMetric.label} help={velocityMetric.detail} value={velocityMetric.value} tone={velocityMetric.tone === 'up' ? 1 : velocityMetric.tone === 'down' ? -1 : 0} />
                  <PhysicalBreakdown label={accelerationMetric.label} help={accelerationMetric.detail} value={accelerationMetric.value} tone={accelerationMetric.tone === 'up' ? 1 : accelerationMetric.tone === 'down' ? -1 : 0} />
                  <PhysicalBreakdown label={forceMetric.label} help={forceMetric.detail} value={forceMetric.value} tone={forceMetric.tone === 'up' ? 1 : forceMetric.tone === 'down' ? -1 : 0} />
                </div>
              </div>
            )}
          />
        </>
      )}
    </section>
  )
}

/** 足ごとの表。まとめの言葉と ▲▼・強弱の数は要点（SmaKeyPoints の summarizeTimeframeAlignment） */
function PhysicalTimeframeConclusionPanel({ views }: { views: PhysicalMomentumTimeframeView[] }) {
  if (views.length === 0) return null
  return (
    <section className="mb-3 min-w-0 overflow-hidden rounded-[var(--radius-card)] border border-[var(--color-border-default)] bg-white" aria-labelledby="physical-timeframe-title">
      <header className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 border-b border-[var(--color-border-soft)] px-3 py-2">
        <h3 id="physical-timeframe-title" className="m-0 text-[12px] font-bold text-[var(--color-text-primary)]">時間軸の整合 <span className="font-medium text-[var(--color-text-secondary)]">足ごと</span></h3>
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

/** 上＝赤・下＝青。上でも下でもない（0・横ばい・変化が小さい・市場平均付近）は普通の字の色（オーナー 12/30） */
function directionColor(direction: number | null | undefined): string {
  if (direction == null || !Number.isFinite(direction) || direction === 0) return 'var(--color-text-primary)'
  return direction > 0 ? 'var(--price-up)' : 'var(--price-down)'
}

/** tone は判定の向き（1・−1・0）。内訳は値の符号ではなく、下の行に書いた判定（ほぼ横ばい・力の変化は小さい など）で色を付ける */
function PhysicalBreakdown({ label, help, value, tone }: { label: string; help: string; value: string; tone: number }) {
  const color = directionColor(tone)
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
  // 言葉（scoreLevelLabel）の色は言葉の向きで。±0.35 未満は「市場平均付近」
  const levelColor = directionColor(Math.abs(chart.latestScore) >= 0.35 ? chart.latestScore : 0)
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
            <strong style={{ color: levelColor }}>{scoreLevelLabel(chart.latestScore)}</strong>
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
        {/* 最新値はグラフ末尾の数値、20日変化は要点（運動状態）にあるため、ここには推移だけを置く */}
        <dl className="m-0 divide-y divide-[var(--color-border-soft)] border-y border-[var(--color-border-soft)]">
          <PhysicalTrendChip label="全期間" value={formatDelta(chart.deltaAll)} tone={chart.deltaAll} />
          <PhysicalTrendChip
            label="直近方向"
            value={trendLabel}
            tone={trendLabel === '改善' ? 1 : trendLabel === '悪化' ? -1 : 0}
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
  const color = directionColor(tone)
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

export { PhysicalMomentumSection, PhysicalMomentumSparkline, PhysicalBreakdown }
