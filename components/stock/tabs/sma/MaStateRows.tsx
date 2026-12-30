'use client'

import { useEffect, useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import {
  angleDirectionArrow,
  angleDirectionColor,
  angleDirectionLabel,
  buildMaFieldInsight,
  directionColor,
  directionGlyph,
  directionWord,
  fmtDeg,
  fmtPct,
  MA_FIELD_THRESHOLD_DEG,
  maAngleSet,
  maFieldChangeConditions,
  maFieldInputs,
  normalizeStage,
  previousMomentumRow,
  shortStageLabel,
  STAGE_KEYS,
  STAGE_TIMEFRAME_LABELS,
  type MaAngleSet,
  type StageEntry,
} from '@/components/stock/technical-view'
import { STAGE_LABELS } from '@/lib/hex-stage'
import { STAGE_BG_COLORS, STAGE_BORDER_COLORS } from '@/lib/stage-colors'
import { formatShortTermStrength } from '@/lib/short-term-check'
import type { StockQuote } from '@/types/stock'
import type { PhysicalMomentumResponse, BasicMlResponse } from '@/components/stock/tabs/types'
import { SheetRow, ConditionList } from '@/components/stock/tabs/shared'
import { LedgerItem } from '@/components/stock/tabs/chart/ChartParts'
import { buildBasicDecisionSummary, buildBasicPhysicsSummary, buildShortTermEvidence } from '@/components/stock/tabs/ml/ShortTermCheck'
function BasicInfoCard({
  ticker,
  quote,
  analysisDate,
  physical,
  physicalLoading,
  latestStage,
  stageLoading,
  embedded = false,
  earnings,
  marketSnapshot,
}: {
  ticker: string
  quote: StockQuote | null
  analysisDate: string | null
  physical: PhysicalMomentumResponse | null
  physicalLoading: boolean
  /** 画面で 1 回読んだ /api/stage-history の最新の 1 行（最初の画面の 6ステージと同じ） */
  latestStage: StageEntry | null
  stageLoading: boolean
  embedded?: boolean
  /** 判断シート「次回決算」行に置く内容 */
  earnings?: ReactNode
  /** 二次レイヤー「市場データ・需給」に続けて置く行(変化率・信用取引) */
  marketSnapshot?: ReactNode
}) {
  const [ml, setMl] = useState<BasicMlResponse | null>(null)
  const [summaryLoading, setSummaryLoading] = useState(true)
  const [showSignalDetails, setShowSignalDetails] = useState(false)

  useEffect(() => {
    let cancelled = false
    const code = ticker.replace(/\.T$/i, '')
    setSummaryLoading(true)

    const mlParams = new URLSearchParams({ ticker: code, limit: '6' })
    if (analysisDate) {
      mlParams.set('date', analysisDate)
      mlParams.set('fallback', '1')
    }

    fetch(`/api/ml/current-similars?${mlParams.toString()}`, { cache: 'no-store' })
      .then((res) => res.ok ? res.json() : null)
      .then((value) => { if (!cancelled) setMl(value as BasicMlResponse | null) })
      .catch(() => { if (!cancelled) setMl(null) })
      .finally(() => {
        if (!cancelled) setSummaryLoading(false)
      })

    return () => { cancelled = true }
  }, [analysisDate, ticker])

  const technicals = quote?.technicals
  const macd = technicals?.macd
  const averageVolumeLabel = technicals?.averageVolumeObservationCount &&
    technicals.averageVolumeObservationCount < 30
    ? `${technicals.averageVolumeObservationCount}日平均出来高`
    : '30日平均出来高'
  const macdValue = macd?.relation === 'golden'
    ? 'ゴールデンクロス側'
    : macd?.relation === 'dead'
      ? 'デッドクロス側'
      : macd?.relation === 'neutral'
        ? '中立'
        : '---'
  const macdDetail = macd?.lastCrossDate
    ? `直近${macd.lastCrossType === 'golden' ? 'GC' : 'DC'} ${macd.lastCrossDate}`
    : macd
      ? `MACD ${macd.value.toFixed(2)} / Signal ${macd.signal.toFixed(2)}`
      : '日足データ不足'
  const highDistance = quote?.price != null && quote.fiftyTwoWeekHigh != null && quote.fiftyTwoWeekHigh > 0
    ? ((quote.price / quote.fiftyTwoWeekHigh) - 1) * 100
    : null
  const lowDistance = quote?.price != null && quote.fiftyTwoWeekLow != null && quote.fiftyTwoWeekLow > 0
    ? ((quote.price / quote.fiftyTwoWeekLow) - 1) * 100
    : null
  const rangePosition = quote?.price != null && quote.fiftyTwoWeekHigh != null && quote.fiftyTwoWeekLow != null &&
    quote.fiftyTwoWeekHigh > quote.fiftyTwoWeekLow
    ? Math.min(100, Math.max(0, ((quote.price - quote.fiftyTwoWeekLow) / (quote.fiftyTwoWeekHigh - quote.fiftyTwoWeekLow)) * 100))
    : null
  const items = [
    { label: '時価総額', value: quote?.marketCap != null ? `${(quote.marketCap / 1e8).toLocaleString('ja-JP', { maximumFractionDigits: 0 })} 億円` : '---' },
    { label: '出来高', value: quote?.volume ? quote.volume.toLocaleString('ja-JP') : '---' },
    {
      label: averageVolumeLabel,
      value: technicals?.averageVolume30 != null
        ? `${Math.round(technicals.averageVolume30).toLocaleString('ja-JP')} 株`
        : '---',
      detail: technicals?.asOfDate ? `基準 ${technicals.asOfDate}` : undefined,
    },
    {
      label: 'MACD (12・26・9)',
      value: macdValue,
      detail: macdDetail,
      color: macd?.relation === 'golden'
        ? 'var(--color-market-red)'
        : macd?.relation === 'dead'
          ? 'var(--color-market-blue)'
          : 'var(--text-primary)',
    },
  ]
  // 52週の高値・安値は判断シートの「52週の位置」行で、位置バー・高値比・安値比と一緒に1回だけ表示する
  const fiftyTwoWeekHighText = quote?.fiftyTwoWeekHigh != null ? `¥${quote.fiftyTwoWeekHigh.toLocaleString('ja-JP', { maximumFractionDigits: 1 })}` : '---'
  const fiftyTwoWeekLowText = quote?.fiftyTwoWeekLow != null ? `¥${quote.fiftyTwoWeekLow.toLocaleString('ja-JP', { maximumFractionDigits: 1 })}` : '---'
  const combinedLoading = summaryLoading || stageLoading || physicalLoading
  const decision = buildBasicDecisionSummary(latestStage, physical, ml, quote)
  const physics = buildBasicPhysicsSummary(ml, summaryLoading)

  const latestPhysical = physical?.latest ?? null
  const field = latestPhysical ? buildMaFieldInsight(latestPhysical, previousMomentumRow(physical)) : null
  const angles = latestPhysical ? maAngleSet(latestPhysical) : null
  const fieldInputs = angles ? maFieldInputs(angles) : null
  const changeConditions = field && fieldInputs ? maFieldChangeConditions(field.label, fieldInputs) : []
  const stageClose = latestStage?.close ?? null
  const priceVsMa = latestStage && stageClose != null && Number.isFinite(stageClose)
    ? ([
      ['5日', latestStage.ma_5],
      ['25日', latestStage.ma_25],
      ['75日', latestStage.ma_75],
      ['300日', latestStage.ma_300],
    ] as const).map(([label, ma]) => ({
      label,
      position: ma == null || !Number.isFinite(ma)
        ? null
        : stageClose > ma ? 'above' as const : stageClose < ma ? 'below' as const : 'equal' as const,
    }))
    : []
  const shortTerm = buildShortTermEvidence(latestStage, physical, ml, quote, decision)
  const stateLoading = physicalLoading && !latestPhysical

  const rowId = ticker.replace(/[^a-zA-Z0-9_-]/g, '-')
  const signalDetailsId = `overview-signal-details-${rowId}`
  const conditionCount = changeConditions.length + shortTerm.conditions.length
  const evidenceSummary = shortTerm.sides
    .map((side) => `${side.key === 'short' ? '短期' : '中期'} ${directionWord(side.direction)}(▲${side.up} ▼${side.down})`)
    .join(' ・ ')

  return (
    <div className={embedded ? 'contents' : 'card'} style={embedded ? undefined : { padding: '12px' }}>
      <div className="@container min-w-0" data-overview-current-state>
        <SheetRow label="現在の状態" note={latestPhysical?.date ? `MA力場 ${latestPhysical.date}` : 'MA力場'}>
          <div className="grid gap-x-6 gap-y-1 xl:@[42rem]:grid-cols-[minmax(13rem,auto)_minmax(0,1fr)] xl:@[42rem]:items-baseline">
            <p
              id={`overview-current-state-${rowId}`}
              className="m-0 text-[22px] font-black leading-tight"
              style={{ color: field?.color ?? 'var(--color-text-tertiary)' }}
            >
              {field?.label ?? (stateLoading ? '読み込み中' : 'MA力場未判定')}
            </p>
            {fieldInputs && (
              <p className="m-0 text-[12px] font-medium leading-5 text-[var(--color-text-secondary)]">
                4本のMAのうち±{MA_FIELD_THRESHOLD_DEG}°超で上向き<b className="font-mono tabular-nums">{fieldInputs.up}</b>本・下向き<b className="font-mono tabular-nums">{fieldInputs.down}</b>本。
                短期平均<b className="font-mono tabular-nums" style={{ color: angleDirectionColor(fieldInputs.shortAvg) }}>{fmtDeg(fieldInputs.shortAvg)}</b>、
                長期平均<b className="font-mono tabular-nums" style={{ color: angleDirectionColor(fieldInputs.longAvg) }}>{fmtDeg(fieldInputs.longAvg)}</b>
                {field?.spreadChangeDeg != null && (
                  <>。角度幅は前回比<b className="font-mono tabular-nums">{fmtDeg(field.spreadChangeDeg)}</b>({field.spreadChangeDeg > 0 ? '広がる' : field.spreadChangeDeg < 0 ? '狭まる' : '変わらず'})</>
                )}
              </p>
            )}
          </div>
        </SheetRow>

        <SheetRow label="MA" note="短期 → 長期">
          <table className="w-full max-w-[720px] table-fixed border-collapse text-left" aria-label="移動平均線の傾きと終値の位置(短期→長期)">
            <thead>
              <tr className="border-b border-[var(--color-border-soft)]">
                <th scope="col" className="w-10 pb-1 sm:w-14"><span className="sr-only">項目</span></th>
                {MA_SHEET_COLUMNS.map(({ heading }) => (
                  <th key={heading} scope="col" className="pb-1 pr-2 text-[11px] font-bold text-[var(--color-text-tertiary)]">{heading}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row" className="py-1.5 text-[11px] font-bold text-[var(--color-text-tertiary)]">傾き</th>
                {MA_SHEET_COLUMNS.map(({ angleKey, angleLabel }) => {
                  const deg = angles?.[angleKey] ?? null
                  const color = angleDirectionColor(deg)
                  return (
                    <td key={angleKey} className="py-1.5 pr-2" title={`${angleLabel} ${angleDirectionLabel(deg)}${deg == null ? '' : ` ${deg.toFixed(1)}°`}`}>
                      <span className="inline-flex items-baseline gap-0.5 whitespace-nowrap font-mono text-[12px] font-bold tabular-nums xl:text-[13px]" style={{ color }}>
                        <span aria-hidden="true" className="text-[11px]">{angleDirectionArrow(deg)}</span>
                        <span className="sr-only">{angleLabel} {angleDirectionLabel(deg)} </span>
                        {deg == null ? '—' : fmtDeg(deg)}
                      </span>
                    </td>
                  )
                })}
              </tr>
              <tr className="border-t border-[var(--color-border-soft)]">
                <th scope="row" className="py-1.5 text-[11px] font-bold text-[var(--color-text-tertiary)]">終値</th>
                {priceVsMa.length === 0 ? (
                  <td colSpan={4} className="py-1.5 text-[11px] font-semibold text-[var(--color-text-tertiary)]">{combinedLoading ? '読み込み中' : '未取得'}</td>
                ) : priceVsMa.map(({ label, position }) => (
                  <td
                    key={label}
                    className="py-1.5 pr-2"
                    title={`終値は${label}MAの${position === 'above' ? '上' : position === 'below' ? '下' : position === 'equal' ? '同値' : '—'}`}
                  >
                    <b
                      className="text-[13px] font-bold"
                      style={{ color: position === 'above' ? 'var(--price-up)' : position === 'below' ? 'var(--price-down)' : 'var(--color-text-tertiary)' }}
                    >
                      <span className="sr-only">{label}MAの</span>
                      {position === 'above' ? '上' : position === 'below' ? '下' : position === 'equal' ? '同値' : '—'}
                    </b>
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
          <p className="m-0 mt-1 text-[10px] font-medium leading-4 text-[var(--color-text-tertiary)]">
            傾きは5・25・75・200MA、終値の位置は5・25・75・300日MA(長期列のみ期間が異なる)
          </p>
        </SheetRow>

        <SheetRow label="6ステージ" note={latestStage?.date ?? undefined}>
          {latestStage ? (
            <StageRibbon stage={latestStage} />
          ) : (
            <p className="m-0 text-[11px] font-medium text-[var(--color-text-tertiary)]">{combinedLoading ? '最新ステージを確認しています。' : '最新ステージデータがありません。'}</p>
          )}
        </SheetRow>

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

        <SheetRow label="52週の位置" note="高値・安値レンジ">
          {quote?.fiftyTwoWeekHigh == null && quote?.fiftyTwoWeekLow == null ? (
            <p className="m-0 text-[11px] font-medium text-[var(--color-text-tertiary)]">---</p>
          ) : (
            <div className="max-w-[720px]">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-[11px] font-medium text-[var(--color-text-tertiary)]">
                <span>安値 <b className="font-mono text-[13px] font-semibold tabular-nums text-[var(--color-text-primary)]">{fiftyTwoWeekLowText}</b></span>
                {rangePosition != null && (
                  <span>レンジ内の位置 <b className="font-mono text-[15px] font-black tabular-nums text-[var(--color-text-primary)]">{rangePosition.toFixed(0)}%</b></span>
                )}
                <span>高値 <b className="font-mono text-[13px] font-semibold tabular-nums text-[var(--color-text-primary)]">{fiftyTwoWeekHighText}</b></span>
              </div>
              {rangePosition != null && quote?.fiftyTwoWeekLow != null && quote.fiftyTwoWeekHigh != null && (
                <span
                  className="relative mt-1.5 block h-3"
                  role="img"
                  aria-label={`52週安値${quote.fiftyTwoWeekLow}円から高値${quote.fiftyTwoWeekHigh}円の間での現在価格の位置 ${rangePosition.toFixed(0)}%`}
                >
                  <span className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 bg-[var(--color-surface-subtle)] ring-1 ring-[var(--color-border-soft)]" />
                  <span className="absolute top-0 h-3 w-[3px] -translate-x-1/2 bg-[var(--color-brand-900)]" style={{ left: `${rangePosition}%` }} />
                </span>
              )}
              <div className="mt-1 flex flex-wrap justify-between gap-x-4 font-mono text-[11px] font-medium tabular-nums text-[var(--color-text-tertiary)]">
                <span>安値比 {lowDistance == null ? '---' : fmtPct(lowDistance)}</span>
                <span>高値比 {highDistance == null ? '---' : fmtPct(highDistance)}</span>
              </div>
            </div>
          )}
        </SheetRow>

        {earnings && (
          <SheetRow label="次回決算" note="前回発表を併記">
            {earnings}
          </SheetRow>
        )}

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

      <section
        className="@container mt-2 min-w-0 border-t border-[var(--color-border-default)] pt-3"
        aria-labelledby={`overview-market-title-${rowId}`}
        data-overview-market-column
      >
        <h3 id={`overview-market-title-${rowId}`} className="text-[13px] font-bold text-[var(--color-text-primary)]">市場データ・需給</h3>
        <div className="mt-1">
          <SheetRow level={4} label="市場データ">
            <dl className="m-0 grid grid-cols-2 gap-x-6 gap-y-2.5 @[46rem]:grid-cols-4">
              {items.map(({ label, value, detail, color }) => (
                <LedgerItem key={label} label={label} value={value} detail={detail} color={color} />
              ))}
            </dl>
          </SheetRow>
          {marketSnapshot}
        </div>
      </section>
    </div>
  )
}

/** 傾き(physical のMA角度)と終値の位置(stage-history のMA値)を同じ列で読む列定義。長期列だけ両者の期間が異なる */
const MA_SHEET_COLUMNS: Array<{ heading: string; angleKey: keyof MaAngleSet; angleLabel: string }> = [
  { heading: '5日', angleKey: 'ma5', angleLabel: '5MA' },
  { heading: '25日', angleKey: 'ma25', angleLabel: '25MA' },
  { heading: '75日', angleKey: 'ma75', angleLabel: '75MA' },
  { heading: '長期', angleKey: 'ma200', angleLabel: '200MA' },
]

/** 6軸Stageを日足・週足・月足の順に1本の連続リボンで並べる(区画の間は1px、時間軸の間だけ少し空ける) */
function StageRibbon({ stage }: { stage: StageEntry }) {
  return (
    <div className="grid max-w-[720px] grid-cols-3 gap-1" role="group" aria-label="6ステージ(日足・週足・月足 × A・B)" data-overview-stage-ribbon>
      {[0, 2, 4].map((start) => (
        <div key={start} role="group" aria-label={STAGE_TIMEFRAME_LABELS[start / 2]} className="min-w-0">
          <span className="mb-1 block text-[11px] font-bold text-[var(--color-text-secondary)]">{STAGE_TIMEFRAME_LABELS[start / 2]}</span>
          <div className="grid grid-cols-2 gap-px">
            {STAGE_KEYS.slice(start, start + 2).map(({ key, label }) => (
              <SixStageCell key={key} label={label} stage={stage[key]} />
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

function SixStageCell({ label, stage }: { label: string; stage: number | null }) {
  const validStage = normalizeStage(stage)
  const color = validStage ? STAGE_BORDER_COLORS[validStage] : 'var(--color-border-default)'
  const bg = validStage ? STAGE_BG_COLORS[validStage] : 'var(--color-surface-subtle)'
  const title = validStage ? STAGE_LABELS[validStage] : '未判定'
  return (
    <div
      title={`${label}: ${title}`}
      className="min-w-0 px-1 pb-1.5 pt-2 text-center"
      style={{ background: bg, boxShadow: `inset 0 3px 0 ${color}` }}
    >
      <span className="block text-[10px] font-bold leading-4 text-[var(--color-text-secondary)]">{label}</span>
      <strong className="block font-mono text-[15px] font-black leading-5 text-[var(--color-text-primary)]">
        {validStage ? `S${validStage}` : '-'}
      </strong>
      <span className="block text-[10px] font-semibold leading-tight text-[var(--color-text-secondary)] [word-break:keep-all]">
        <span className="sr-only">{title} </span>
        <span aria-hidden="true">{validStage ? shortStageLabel(validStage) : '不足'}</span>
      </span>
    </div>
  )
}

export { BasicInfoCard }
