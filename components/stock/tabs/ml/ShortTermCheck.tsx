'use client'

import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import {
  buildMaFieldInsight,
  directionColor,
  directionGlyph,
  directionWord,
  fmtPct,
  formatDelta,
  maAngleSet,
  maFieldChangeConditions,
  maFieldInputs,
  previousMomentumRow,
  SHORT_TERM_CHANGE_THRESHOLD,
  SHORT_TERM_LEAN_PCT,
  SHORT_TERM_PFS_THRESHOLD,
  SHORT_TERM_PMS_LEVEL,
  SHORT_TERM_STRONG_PCT,
  shortTermSideReading,
  stagePairText,
  stageSide,
  tallyDirection,
  thresholdDirection,
  upperStageText,
  type EvidenceDirection,
  type ShortTermEvidenceItem,
  type ShortTermEvidenceSide,
  type StageEntry,
} from '@/components/stock/technical-view'
import { buildShortTermCheck, formatShortTermStrength, type ShortTermCheckTone } from '@/lib/short-term-check'
import { physicsStatusTone, type PhysicsStatus } from '@/lib/ml/physics-analysis'
import type { StockQuote } from '@/types/stock'
import type { PhysicalMomentumResponse, BasicMlResponse } from '@/components/stock/tabs/types'
import type { StockTabRead } from '@/components/stock/tabs/useStockTabData'
import { ConditionList, SheetRow } from '@/components/stock/tabs/shared'

function buildBasicDecisionSummary(
  stage: StageEntry | null,
  physical: PhysicalMomentumResponse | null,
  ml: BasicMlResponse | null,
  quote: StockQuote | null,
) {
  const latestPhysical = physical?.latest ?? null
  const similars = Array.isArray(ml?.similars) ? ml.similars : []
  const upCount = similars.filter((row) => row.similarDirection === 'up').length
  const downCount = similars.filter((row) => row.similarDirection === 'down').length
  const topSimilarity = similars.reduce((max, row) => Math.max(max, Number(row.similarityScore) || 0), 0)
  const check = buildShortTermCheck({
    stages: stage ? {
      dailyA: stage.daily_a_stage,
      dailyB: stage.daily_b_stage,
      weeklyA: stage.weekly_a_stage,
      weeklyB: stage.weekly_b_stage,
      monthlyA: stage.monthly_a_stage,
      monthlyB: stage.monthly_b_stage,
    } : null,
    physicalMomentumScore: latestPhysical?.physicalMomentumScore,
    physicalForceScore: latestPhysical?.physicalForceScore,
    changePercent: quote?.changePercent,
    mlUpCount: upCount,
    mlDownCount: downCount,
    mlSimilarCount: similars.length,
    mlTopSimilarity: topSimilarity || null,
    physicsStatus: ml?.physicsAnalysis?.physicsStatus ?? null,
  })
  const style = shortTermToneStyle(check.tone)

  return {
    ...check,
    ...style,
  }
}

function buildBasicPhysicsSummary(ml: BasicMlResponse | null, loading: boolean) {
  const analysis = ml?.physicsAnalysis ?? null
  const label: PhysicsStatus | '読込中' = loading
    ? '読込中'
    : analysis?.physicsStatus ?? '算出待ち'
  const style = physicsToneStyle(analysis?.physicsStatus ?? '算出待ち')

  return {
    label,
    pullbackVerdict: loading ? null : analysis?.pullbackVerdict ?? null,
    description: loading
      ? '移動平均線の位置、傾き、加速度、乖離の状態を確認しています。'
      : analysis?.summary ?? '物理特徴量が未生成のため、現在の状態を判定できません。',
    watchPoint: loading ? null : analysis?.watchPoints?.[0] ?? analysis?.riskNotes?.[0] ?? null,
    asOfDate: ml?.featureAsOfDate ?? ml?.asOfDate ?? null,
    ...style,
  }
}

// lib/ml/physics-analysis の物理分類を短期チェックの根拠の向きに読み替える(JP だけが持つ入力)
const PHYSICS_UP_STATUSES = ['上昇加速', '上昇継続', '押し目形成', '反発準備']
const PHYSICS_DOWN_STATUSES = ['過熱注意', '失速警戒', '下落加速']

/** 短期チェックの入力を短期/中期に分け、向きと一致・不一致、判定が変わる境界を並べる */
function buildShortTermEvidence(
  stage: StageEntry | null,
  physical: PhysicalMomentumResponse | null,
  ml: BasicMlResponse | null,
  quote: StockQuote | null,
  decision: ReturnType<typeof buildBasicDecisionSummary>,
) {
  const latest = physical?.latest ?? null
  const status = ml?.physicsAnalysis?.physicsStatus ?? null
  const statusDirection: EvidenceDirection = status == null || status === '算出待ち'
    ? null
    : PHYSICS_UP_STATUSES.includes(status) ? 'up' : PHYSICS_DOWN_STATUSES.includes(status) ? 'down' : 'flat'
  const shortItems: ShortTermEvidenceItem[] = [
    {
      label: '日足Stage A・B',
      name: '日足Stage',
      value: stage ? stagePairText(stage.daily_a_stage, stage.daily_b_stage) : '—',
      direction: stage ? tallyDirection([stageSide(stage.daily_a_stage), stageSide(stage.daily_b_stage)]) : null,
    },
    {
      label: 'PFS 足元の力',
      name: 'PFS',
      value: formatDelta(latest?.physicalForceScore),
      direction: thresholdDirection(latest?.physicalForceScore, SHORT_TERM_PFS_THRESHOLD),
    },
    {
      label: '当日騰落',
      name: '当日騰落',
      value: fmtPct(quote?.changePercent),
      direction: thresholdDirection(quote?.changePercent, SHORT_TERM_CHANGE_THRESHOLD),
    },
    { label: '物理分類', name: '物理分類', value: status ?? '—', direction: statusDirection },
  ]
  const mediumItems: ShortTermEvidenceItem[] = [
    {
      label: '週足Stage A・B',
      name: '週足Stage',
      value: stage ? stagePairText(stage.weekly_a_stage, stage.weekly_b_stage) : '—',
      direction: stage ? tallyDirection([stageSide(stage.weekly_a_stage), stageSide(stage.weekly_b_stage)]) : null,
    },
    {
      label: '月足Stage A・B',
      name: '月足Stage',
      value: stage ? stagePairText(stage.monthly_a_stage, stage.monthly_b_stage) : '—',
      direction: stage ? tallyDirection([stageSide(stage.monthly_a_stage), stageSide(stage.monthly_b_stage)]) : null,
    },
    {
      label: 'PMS 20営業日',
      name: 'PMS',
      value: formatDelta(latest?.physicalMomentumScore),
      direction: thresholdDirection(latest?.physicalMomentumScore, SHORT_TERM_PMS_LEVEL),
    },
  ]
  const side = (key: ShortTermEvidenceSide['key'], label: string, items: ShortTermEvidenceItem[]): ShortTermEvidenceSide => ({
    key,
    label,
    items,
    up: items.filter((item) => item.direction === 'up').length,
    down: items.filter((item) => item.direction === 'down').length,
    direction: tallyDirection(items.map((item) => item.direction)),
  })
  const shortSide = side('short', '短期 日足・足元', shortItems)
  const mediumSide = side('medium', stage ? `中期 週・月足(上位足 ${upperStageText(stage)})` : '中期 週・月足', mediumItems)

  const agreement = shortSide.direction == null || mediumSide.direction == null
    ? { label: '判定材料なし', color: 'var(--color-text-tertiary)' }
    : shortSide.direction === mediumSide.direction && shortSide.direction !== 'flat'
      ? { label: `一致(ともに${directionWord(shortSide.direction)})`, color: directionColor(shortSide.direction) }
      : shortSide.direction !== 'flat' && mediumSide.direction !== 'flat'
        ? { label: `不一致(短期${directionGlyph(shortSide.direction)} 中期${directionGlyph(mediumSide.direction)})`, color: '#b45309' }
        : { label: `片方が中立(短期${directionGlyph(shortSide.direction)} 中期${directionGlyph(mediumSide.direction)})`, color: 'var(--color-text-secondary)' }

  const boundary: Record<string, string> = {
    強気優勢: `上昇強度が${SHORT_TERM_STRONG_PCT}%未満で「好転候補」`,
    好転候補: `上昇強度${SHORT_TERM_STRONG_PCT}%以上で「強気優勢」、${SHORT_TERM_LEAN_PCT}%未満で「中立」`,
    中立: `上昇強度${SHORT_TERM_LEAN_PCT}%以上で「好転候補」、下落圧力${SHORT_TERM_LEAN_PCT}%以上で「弱含み注意」`,
    弱含み注意: `下落圧力${SHORT_TERM_STRONG_PCT}%以上で「下落警戒」、${SHORT_TERM_LEAN_PCT}%未満で「中立」`,
    下落警戒: `下落圧力が${SHORT_TERM_STRONG_PCT}%未満で「弱含み注意」`,
  }
  const conditions: string[] = []
  if (boundary[decision.label]) conditions.push(boundary[decision.label])
  if (status && PHYSICS_DOWN_STATUSES.includes(status) && decision.label !== '下落警戒') {
    conditions.push(`物理分類「${status}」の間は上向き側の判定が抑えられる`)
  }
  const bearish = decision.label === '弱含み注意' || decision.label === '下落警戒'
  const bullish = decision.label === '強気優勢' || decision.label === '好転候補'
  if (bearish || bullish) {
    const aligned: EvidenceDirection = bearish ? 'down' : 'up'
    const daily = shortItems[0]
    const pfs = shortItems[1]
    if (daily.direction === aligned) conditions.push(`日足Stageが${bearish ? 'S3/S4' : 'S1/S6'}から外れる`)
    if (pfs.direction === aligned) {
      conditions.push(`PFS ${pfs.value}が${bearish ? `-${SHORT_TERM_PFS_THRESHOLD}を上回る` : `+${SHORT_TERM_PFS_THRESHOLD}を下回る`}`)
    }
    if (statusDirection === aligned && status) conditions.push(`物理分類「${status}」が変わる`)
  }

  const reading = shortSide.direction == null || mediumSide.direction == null
    ? null
    : `${shortTermSideReading('短期', shortSide)}。${shortTermSideReading('中期', mediumSide)}。`

  return { sides: [shortSide, mediumSide], agreement, reading, conditions: conditions.slice(0, 3) }
}

function shortTermToneStyle(tone: ShortTermCheckTone) {
  if (tone === 'bullish') {
    return { color: 'var(--price-up)', border: 'rgba(220, 38, 38, 0.28)', background: 'rgba(220, 38, 38, 0.07)' }
  }
  if (tone === 'positive') {
    return { color: '#0f766e', border: 'rgba(20, 184, 166, 0.3)', background: 'rgba(20, 184, 166, 0.07)' }
  }
  if (tone === 'bearish') {
    return { color: 'var(--price-down)', border: 'rgba(37, 99, 235, 0.3)', background: 'rgba(37, 99, 235, 0.07)' }
  }
  if (tone === 'weak') {
    return { color: '#1d4ed8', border: 'rgba(37, 99, 235, 0.24)', background: 'rgba(37, 99, 235, 0.06)' }
  }
  return { color: 'var(--text-secondary)', border: 'var(--border-subtle)', background: 'var(--bg-elevated)' }
}

function physicsToneStyle(status: PhysicsStatus) {
  const tone = physicsStatusTone(status)
  if (tone === 'red') {
    return { color: 'var(--color-market-red)', border: 'rgba(220, 38, 38, 0.3)', background: 'rgba(220, 38, 38, 0.055)' }
  }
  if (tone === 'blue') {
    return { color: 'var(--price-down)', border: 'rgba(37, 99, 235, 0.3)', background: 'rgba(37, 99, 235, 0.055)' }
  }
  if (tone === 'amber') {
    return { color: '#b45309', border: 'rgba(217, 119, 6, 0.3)', background: 'rgba(245, 158, 11, 0.07)' }
  }
  return { color: 'var(--text-secondary)', border: 'var(--border-subtle)', background: 'var(--bg-elevated)' }
}

/** ML予測の「短期チェック」「根拠と条件」の 2 行（今の概要の判断シートの行。中身は今のまま） */
function ShortTermCheck({
  ticker,
  quote,
  physicalRead,
  similarsRead,
  latestStage,
  stageLoading,
}: {
  ticker: string
  quote: StockQuote | null
  physicalRead: StockTabRead<PhysicalMomentumResponse>
  similarsRead: StockTabRead<BasicMlResponse>
  latestStage: StageEntry | null
  stageLoading: boolean
}) {
  const [showSignalDetails, setShowSignalDetails] = useState(false)
  const physical = physicalRead.data
  const physicalLoading = physicalRead.loading
  const ml = similarsRead.data
  const summaryLoading = similarsRead.loading
  const combinedLoading = summaryLoading || stageLoading || physicalLoading
  const decision = buildBasicDecisionSummary(latestStage, physical, ml, quote)
  const physics = buildBasicPhysicsSummary(ml, summaryLoading)

  const latestPhysical = physical?.latest ?? null
  const field = latestPhysical ? buildMaFieldInsight(latestPhysical, previousMomentumRow(physical)) : null
  const angles = latestPhysical ? maAngleSet(latestPhysical) : null
  const fieldInputs = angles ? maFieldInputs(angles) : null
  const changeConditions = field && fieldInputs ? maFieldChangeConditions(field.label, fieldInputs) : []
  const shortTerm = buildShortTermEvidence(latestStage, physical, ml, quote, decision)

  const rowId = ticker.replace(/[^a-zA-Z0-9_-]/g, '-')
  const signalDetailsId = `overview-signal-details-${rowId}`
  const conditionCount = changeConditions.length + shortTerm.conditions.length
  const evidenceSummary = shortTerm.sides
    .map((side) => `${side.key === 'short' ? '短期' : '中期'} ${directionWord(side.direction)}(▲${side.up} ▼${side.down})`)
    .join(' ・ ')

  return (
    <div className="card" style={{ padding: '12px' }}>
      <div className="@container min-w-0">
        <SheetRow label="短期チェック" note="現在">
          <div data-overview-signal-row>
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <strong className="text-[15px] font-black leading-tight" style={{ color: decision.color }}>
                {combinedLoading ? '読み込み中' : decision.label}
              </strong>
              {!combinedLoading && (
                <span className="font-mono text-[11px] font-bold tabular-nums" style={{ color: decision.color }}>
                  {formatShortTermStrength(decision.label, decision.score)}
                </span>
              )}
              <span className="text-[11px] font-semibold text-[var(--color-text-secondary)]">
                短期と中期 <b style={{ color: shortTerm.agreement.color }}>{shortTerm.agreement.label}</b>
              </span>
            </div>
            {!combinedLoading && shortTerm.reading && (
              <p className="m-0 mt-1 text-[12px] font-medium leading-5 text-[var(--color-text-secondary)]">{shortTerm.reading}</p>
            )}
          </div>
        </SheetRow>

        <SheetRow label="根拠と条件" note="短期・中期・見方が変わる条件">
          <button
            type="button"
            className="flex min-h-11 w-full flex-wrap items-center gap-x-3 gap-y-0.5 py-1 text-left hover:bg-[var(--color-surface-subtle)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-brand-700)] sm:min-h-9"
            aria-expanded={showSignalDetails}
            aria-controls={signalDetailsId}
            onClick={() => setShowSignalDetails((current) => !current)}
          >
            <span className="min-w-0 text-[11px] font-semibold text-[var(--color-text-secondary)]">
              {combinedLoading ? '読み込み中' : <>{evidenceSummary} ・ 変わる条件 <b className="font-mono tabular-nums">{conditionCount}</b>件</>}
            </span>
            <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-[11px] font-bold text-[var(--color-brand-700)]">
              {showSignalDetails ? '閉じる' : '根拠と条件を見る'}
              <ChevronRight size={13} className={`transition-transform ${showSignalDetails ? 'rotate-90' : ''}`} aria-hidden="true" />
            </span>
          </button>
          <div id={signalDetailsId} hidden={!showSignalDetails} className="mt-2 grid gap-x-8 gap-y-4 md:grid-cols-2 xl:grid-cols-3">
            {shortTerm.sides.map((side) => (
              <section key={side.key} className="min-w-0" aria-label={side.label}>
                <div className="flex items-baseline justify-between gap-2 border-b border-[var(--color-border-soft)] pb-1">
                  <h4 className="text-[11px] font-bold text-[var(--color-text-primary)]">{side.label}</h4>
                  <span className="shrink-0 font-mono text-[11px] font-semibold tabular-nums text-[var(--color-text-tertiary)]">▲{side.up} ▼{side.down}</span>
                </div>
                <ul className="m-0 mt-1 grid gap-0.5 p-0">
                  {side.items.map((item) => (
                    <li key={item.label} className="grid grid-cols-[14px_minmax(0,1fr)_auto] items-baseline gap-1.5 text-[11px] leading-5">
                      <span aria-hidden="true" className="font-mono text-[10px] font-black" style={{ color: directionColor(item.direction) }}>{directionGlyph(item.direction)}</span>
                      <span className="font-medium text-[var(--color-text-tertiary)]">{item.label}</span>
                      <b className="text-right font-mono text-[11px] font-semibold tabular-nums text-[var(--color-text-primary)]">
                        <span className="sr-only">{directionWord(item.direction)} </span>{item.value}
                      </b>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            <section className="min-w-0 md:col-span-2 xl:col-span-1" aria-label="見方が変わる条件">
              <h4 className="border-b border-[var(--color-border-soft)] pb-1 text-[11px] font-bold text-[var(--color-text-primary)]">見方が変わる条件</h4>
              {changeConditions.length > 0 && (
                <>
                  <div className="mt-1.5 text-[11px] font-semibold text-[var(--color-text-tertiary)]">MA力場「{field?.label}」</div>
                  <ConditionList conditions={changeConditions} />
                </>
              )}
              <div className="mt-1.5 text-[11px] font-semibold text-[var(--color-text-tertiary)]">短期チェック「{decision.label}」</div>
              {shortTerm.conditions.length > 0
                ? <ConditionList conditions={shortTerm.conditions} />
                : <p className="m-0 mt-0.5 text-[11px] font-medium text-[var(--color-text-tertiary)]">—</p>}
            </section>
            <p className="m-0 flex flex-wrap gap-x-4 gap-y-0.5 text-[11px] font-medium text-[var(--color-text-tertiary)] md:col-span-2 xl:col-span-3">
              <span>値動きの近い銘柄 <b className="text-[var(--color-text-secondary)]">{decision.mlText}</b></span>
              {physics.pullbackVerdict && <span>押し目判定 <b className="text-[var(--color-text-secondary)]">{physics.pullbackVerdict}</b></span>}
              <span>物理特徴量 <span className="font-mono tabular-nums">{physics.asOfDate ?? '---'}</span></span>
            </p>
          </div>
        </SheetRow>
      </div>
    </div>
  )
}

export { ShortTermCheck }
