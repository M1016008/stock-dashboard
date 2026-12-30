'use client'

import { useEffect, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { directionLabelJa, fmtLift, fmtPct, fmtRate } from '@/components/stock/technical-view'
import { physicalPlanDirectionLabel, physicalPlanStatisticsLabel } from '@/lib/physical-plan'
import type { PhysicalPlanLevel, PhysicalPlanHorizon, PhysicalPlanResponse } from '@/components/stock/tabs/types'

/** 観察プラン。/api/stock-physical-plan は ML予測のタブだけが読む（今は Physical Momentum の欄の中で読んでいた） */
function PhysicalTradePlanPart({ ticker, analysisDate }: { ticker: string; analysisDate: string | null }) {
  const [plan, setPlan] = useState<PhysicalPlanResponse | null>(null)
  const [planLoading, setPlanLoading] = useState(true)
  const [planError, setPlanError] = useState('')

  useEffect(() => {
    let cancelled = false
    setPlanLoading(true)
    setPlanError('')
    const planParams = analysisDate ? `?date=${encodeURIComponent(analysisDate)}` : ''
    fetch(`/api/stock-physical-plan/${encodeURIComponent(ticker)}${planParams}`, { cache: 'no-store' })
      .then((res) => res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`)))
      .then((value: PhysicalPlanResponse) => { if (!cancelled) setPlan(value) }, (reason: Error) => { if (!cancelled) setPlanError(reason.message) })
      .finally(() => {
        if (!cancelled) setPlanLoading(false)
      })
    return () => { cancelled = true }
  }, [ticker, analysisDate])

  return <PhysicalTradePlanCards loading={planLoading} error={planError} plan={plan} />
}

function PhysicalTradePlanCards({
  loading,
  error,
  plan,
}: {
  loading: boolean
  error: string
  plan: PhysicalPlanResponse | null
}) {
  const panelClass = 'min-w-0 rounded-[var(--radius-card)] border border-[var(--color-border-default)] bg-white'
  const headerClass = 'flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 px-3 py-2'
  const titleClass = 'm-0 text-[12px] font-bold text-[var(--color-text-primary)]'
  const metaClass = 'text-[11px] font-medium text-[var(--color-text-tertiary)]'

  if (loading) {
    return (
      <section className={panelClass} aria-label="観察プラン">
        <div className={headerClass}>
          <h3 className={titleClass}>短期・中期・長期プラン</h3>
          <span className={metaClass}>統計と物理MLを確認中...</span>
        </div>
        <div className="divide-y divide-[var(--color-border-soft)] border-t border-[var(--color-border-soft)]">
          {[0, 1, 2, 3].map((index) => (
            <div key={index} className="h-11 animate-pulse bg-[var(--color-surface-subtle)]/60" />
          ))}
        </div>
      </section>
    )
  }

  if (error) {
    return (
      <section className={panelClass} aria-label="観察プラン">
        <div className={headerClass}>
          <h3 className={titleClass}>短期・中期・長期プラン</h3>
          <span className="text-[11px] font-medium text-[var(--price-down)]">取得エラー: {error}</span>
        </div>
      </section>
    )
  }

  if (!plan?.available || plan.horizons.length === 0) {
    return (
      <section className={panelClass} aria-label="観察プラン">
        <div className={headerClass}>
          <h3 className={titleClass}>短期・中期・長期プラン</h3>
          <span className={metaClass}>物理ML特徴量が不足しています</span>
        </div>
        <p className="m-0 border-t border-[var(--color-border-soft)] px-3 py-2 text-[12px] font-medium text-[var(--color-text-tertiary)]">現時点では時間軸別の統計解釈を作れません。</p>
      </section>
    )
  }

  return (
    <section className={panelClass} aria-label="観察プラン">
      <div className={headerClass}>
        <h3 className={titleClass}>短期・中期・長期の観察プラン</h3>
        <span className={`${metaClass} font-mono`}>{plan.featureAsOfDate ? `特徴量 ${plan.featureAsOfDate}` : '特徴量日付 -'}</span>
      </div>
      <div className="divide-y divide-[var(--color-border-soft)] border-t border-[var(--color-border-soft)]">
        {plan.horizons.map((horizon) => (
          <PhysicalTradePlanCard key={`${horizon.label}-${horizon.horizonDays}`} horizon={horizon} />
        ))}
      </div>
      <p className="m-0 border-t border-[var(--color-border-soft)] px-3 py-2 text-[11px] font-medium leading-4 text-[var(--color-text-tertiary)]">
        {plan.note ?? 'この表示は現在形状と過去検証統計から作る観察メモです。売買を断定するものではありません。'}
      </p>
    </section>
  )
}

function PhysicalTradePlanCard({ horizon }: { horizon: PhysicalPlanHorizon }) {
  const tone = tradePlanToneStyle(horizon.suggestion.tone)
  const topCandidates = horizon.candidates
    .slice()
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 3)
  const decision = horizon.suggestion.decision
  const levels = horizon.levels
  const liftMark = horizon.lift == null || !Number.isFinite(horizon.lift) ? '' : horizon.lift >= 1 ? '▲' : '▼'
  const [open, setOpen] = useState(false)
  const detailsId = `physical-plan-detail-${horizon.horizonDays}`
  const chipClass = 'border border-[var(--color-border-soft)] px-1.5'
  // 狭い画面は縦積み / sm: 左に期間・右に内容 / lg: 期間・結論と構造・統計・価格の4列 + 下段に条件(全幅)。行の高さは内容なり
  return (
    <article className="min-w-0 px-3 py-2" style={{ boxShadow: `inset 3px 0 0 ${tone.color}` }}>
      <div className="grid gap-x-4 gap-y-1.5 sm:grid-cols-[6rem_minmax(0,1fr)] lg:grid-cols-[6rem_minmax(0,1.5fr)_minmax(0,.9fr)_minmax(0,1.3fr)]">
        <div className="flex items-baseline gap-2 sm:col-start-1 sm:row-span-4 sm:row-start-1 sm:block lg:col-start-1 lg:row-span-2 lg:row-start-1">
          <span className="block text-[12px] font-bold text-[var(--color-text-primary)]">{horizon.label}</span>
          <span className="font-mono text-[11px] font-medium text-[var(--color-text-tertiary)]">{horizon.horizonDays}営業日</span>
        </div>
        <div className="min-w-0 sm:col-start-2 sm:row-start-1 lg:col-start-2">
          <strong className="block text-[14px] font-bold leading-snug [text-wrap:pretty]" style={{ color: tone.color }}>{horizon.suggestion.headline}</strong>
          <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-[11px] font-semibold text-[var(--color-text-secondary)]">
            <span className={chipClass}>構造 {physicalPlanDirectionLabel(decision.structureDirection)}</span>
            <span className={chipClass}>PMS/PFS {physicalPlanDirectionLabel(decision.momentumDirection)}</span>
            {decision.candidateDirection !== 'wait' && (
              <span className={chipClass}>物理ML {physicalPlanDirectionLabel(decision.candidateDirection)}</span>
            )}
            <span className={chipClass}>{physicalPlanStatisticsLabel(decision.statisticsQuality)}</span>
          </div>
        </div>
        <dl className="m-0 flex flex-wrap gap-x-4 gap-y-0.5 text-[12px] sm:col-start-2 sm:row-start-2 lg:col-start-3 lg:row-start-1 lg:grid lg:grid-cols-1 lg:content-start">
          <div className="flex items-baseline justify-between gap-2">
            <dt className="text-[11px] font-medium text-[var(--color-text-tertiary)]">的中率(同状態)</dt>
            <dd className="m-0 font-mono font-bold tabular-nums text-[var(--color-text-primary)]">{fmtRate(horizon.hitRate)}</dd>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <dt className="text-[11px] font-medium text-[var(--color-text-tertiary)]">基準率(市場全体)</dt>
            <dd className="m-0 font-mono font-bold tabular-nums text-[var(--color-text-primary)]">{fmtRate(horizon.baseRate)}</dd>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <dt className="text-[11px] font-medium text-[var(--color-text-tertiary)]">Lift ・ 信頼 {horizon.confidenceLabel}</dt>
            <dd className="m-0 font-mono font-bold tabular-nums text-[var(--color-text-primary)]">{liftMark}{fmtLift(horizon.lift)}</dd>
          </div>
        </dl>
        {levels ? (
          <div className="grid max-w-md grid-cols-3 gap-2 sm:col-start-2 sm:row-start-3 lg:col-start-4 lg:row-start-1 lg:max-w-none">
            <PhysicalPlanLevelChip label="支持" level={levels.support} tone="support" />
            <PhysicalPlanLevelChip label="抵抗" level={levels.resistance} tone="resistance" />
            <PhysicalPlanLevelChip label="割れ注意" level={levels.breakdown} tone="breakdown" />
          </div>
        ) : (
          <span className="text-[11px] font-medium text-[var(--color-text-tertiary)] sm:col-start-2 sm:row-start-3 lg:col-start-4 lg:row-start-1">価格の目安は未算出</span>
        )}
        <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 sm:col-start-2 sm:row-start-4 lg:col-span-3 lg:col-start-2 lg:row-start-2">
          <span className="min-w-0 flex-1 basis-[18rem] text-[12px] font-medium leading-5 text-[var(--color-text-secondary)]">
            <b className="font-bold text-[var(--color-text-primary)]">{horizon.suggestion.conditionLabel}</b> {horizon.suggestion.invalidation}
          </span>
          <button
            type="button"
            onClick={() => setOpen((current) => !current)}
            aria-expanded={open}
            aria-controls={detailsId}
            className="inline-flex min-h-11 shrink-0 items-center gap-1 text-[11px] font-bold text-[var(--color-brand-700)] sm:min-h-6"
          >
            候補・検証日
            <ChevronRight size={12} className={`transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
          </button>
        </div>
      </div>
      {open && (
        <div id={detailsId} className="space-y-1.5 pb-1 pt-0.5 text-[12px] font-medium leading-5 text-[var(--color-text-secondary)]">
          <p className="m-0">{horizon.suggestion.stance}</p>
          <div className="flex flex-wrap gap-1.5 text-[11px] font-semibold">
            {topCandidates.length > 0 ? topCandidates.map((candidate) => (
              <span key={`${candidate.direction}-${candidate.rank}`} className="border border-[var(--color-border-soft)] px-1.5">
                {directionLabelJa(candidate.direction)} #{candidate.rank}
              </span>
            )) : (
              <span className="border border-[var(--color-border-soft)] px-1.5">物理ML上位外</span>
            )}
            {horizon.sampleCount != null && (
              <span className="border border-[var(--color-border-soft)] px-1.5">検証 n={horizon.sampleCount.toLocaleString('ja-JP')}</span>
            )}
          </div>
          {horizon.suggestion.checklist.slice(0, 2).map((item) => (
            <div key={item} className="grid grid-cols-[8px_minmax(0,1fr)] items-start gap-1.5">
              <span className="mt-2 h-1.5 w-1.5 rounded-full" style={{ background: tone.color }} />
              <span>{item}</span>
            </div>
          ))}
          <div className="font-mono text-[11px] text-[var(--color-text-tertiary)]">
            {levels ? `基準 ${levels.baseDate} 終値 ${fmtPrice(levels.close)} ・ ` : ''}{horizon.evaluationDate ? `検証 ${horizon.evaluationDate}` : '検証日 -'}
          </div>
        </div>
      )}
    </article>
  )
}

function PhysicalPlanLevelChip({
  label,
  level,
  tone,
}: {
  label: string
  level: PhysicalPlanLevel
  tone: 'base' | 'support' | 'resistance' | 'breakdown'
}) {
  const color =
    tone === 'support' ? 'var(--price-up)'
      : tone === 'resistance' || tone === 'breakdown' ? 'var(--price-down)'
        : 'var(--text-primary)'
  return (
    <div className="min-w-0">
      <span className="block text-[11px] font-medium text-[var(--color-text-tertiary)]">{label}</span>
      <strong className="block whitespace-nowrap font-mono text-[13px] font-bold tabular-nums" style={{ color }}>{fmtPrice(level.value)}</strong>
      <small className="block text-[11px] font-medium leading-tight text-[var(--color-text-tertiary)]">
        {level.label}{level.distancePct != null ? ` ${fmtPct(level.distancePct)}` : ''}
      </small>
    </div>
  )
}

function tradePlanToneStyle(tone: PhysicalPlanHorizon['suggestion']['tone']) {
  if (tone === 'positive') {
    return { color: 'var(--price-up)', border: 'rgba(22, 163, 74, 0.34)', background: 'rgba(22, 163, 74, 0.06)' }
  }
  if (tone === 'negative') {
    return { color: 'var(--price-down)', border: 'rgba(37, 99, 235, 0.34)', background: 'rgba(37, 99, 235, 0.06)' }
  }
  if (tone === 'warning') {
    return { color: '#b45309', border: 'rgba(245, 158, 11, 0.36)', background: 'rgba(245, 158, 11, 0.08)' }
  }
  return { color: 'var(--text-secondary)', border: 'var(--border-subtle)', background: 'var(--bg-elevated)' }
}

function fmtPrice(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '-'
  return `${Math.round(value).toLocaleString('ja-JP')}円`
}

export { PhysicalTradePlanPart, PhysicalTradePlanCards }
