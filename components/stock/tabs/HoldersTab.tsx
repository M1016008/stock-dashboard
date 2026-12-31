'use client'

import { useCallback, useState } from 'react'
import { StockLargeHolders, stockLargeHolderFailureMessage, type StockLargeHolderSummary } from '@/components/large-holders/StockLargeHolders'
import type { StockLargeHolderAvailability } from '@/lib/large-holders/stock-overview-availability'
import { KeyPoints, TabHeading, type KeyPoint } from '@/components/stock/tabs/StockTabFrame'
import { CurrentOnlyDataNotice } from '@/components/stock/tabs/shared'
import { useStockTabRead, type StockTabRead } from '@/components/stock/tabs/useStockTabData'
import type { StockMarginInfo, StockTabContext } from '@/components/stock/tabs/types'
import { monthDay } from '@/components/stock/tabs/earnings/earnings-summary'
import { CLASS_LABEL } from '@/lib/large-holders/ui'
import { formatLargeJp, signedTextTone } from '@/lib/stock-summary'

/** 株数の増減：万株（決まり 2.4）、増は +。0 に丸まる値は符号なし */
function signedShares(value: number | null | undefined): string {
  const text = formatLargeJp(value)
  return value != null && value > 0 && !/^0(?:\.0+)?$/.test(text) ? `+${text}` : text
}

/** 大口投資家の要点 4 つ（信用残は前の MarginInfoCard と同じ週次の値、大口保有は StockLargeHolders が読んだ数）。過去の日は「—」と理由 */
function holderKeyPoints({ analysisDate, margin, fallbackType, holders, holderFailure }: {
  analysisDate: string | null
  margin: StockTabRead<StockMarginInfo | null>
  fallbackType: string | null
  holders: StockLargeHolderSummary | null
  holderFailure?: StockLargeHolderAvailability | null
}): KeyPoint[] {
  const latest = margin.data?.latest ?? null
  const week = margin.data?.history?.[0] ?? null
  const hasMargin = !analysisDate && (latest != null || week != null)
  const marginReason = analysisDate ? '信用残は現在情報のため'
    : margin.loading ? '読み込み中' : margin.error ? '信用残を読み込めなかった' : '信用残のデータが無い'
  const weekDate = latest?.asOfDate ?? week?.date
  const longChange = signedShares(latest?.longChange ?? week?.longChange)
  const shortChange = signedShares(latest?.shortChange ?? week?.shortChange)
  const noChange = (latest?.longChange ?? week?.longChange) == null && (latest?.shortChange ?? week?.shortChange) == null
  const shown = analysisDate ? null : holders
  // 読めない時は下の欄と同じ言葉（設定されていない・まだ無い・読めなかった）
  const holderReason = analysisDate ? '大口保有は現在情報のため' : holderFailure ? stockLargeHolderFailureMessage(holderFailure) : '読み込み中'
  const counts = shown?.activityCounts
  const noActivity = shown?.totalObservedHolders === 0 && !Object.values(counts ?? {}).some(Boolean)
  const classes = shown && (['INSTITUTIONAL', 'INDIVIDUAL', 'OTHER', 'UNCLASSIFIED'] as const)
    .filter((kind) => kind !== 'UNCLASSIFIED' || (shown.holderCountByClass[kind] ?? 0) > 0)
    .map((kind) => `${CLASS_LABEL[kind]} ${shown.holderCountByClass[kind] ?? 0}`)
    .join('・')
  return [
    {
      label: '信用倍率',
      value: hasMargin && latest?.creditRatio != null ? <><span className="num">{latest.creditRatio.toFixed(2)}</span> 倍</> : null,
      sub: [latest?.marginType ?? fallbackType, weekDate && `基準週 ${monthDay(weekDate)}`].filter(Boolean).join('・'),
      reason: hasMargin ? '信用倍率は未算出' : marginReason,
    },
    {
      label: '買残・売残の増減',
      value: hasMargin && !noChange
        ? <span className="num"><span className={signedTextTone(longChange)}>{longChange}</span>・<span className={signedTextTone(shortChange)}>{shortChange}</span> 株</span>
        : null,
      sub: `前の週から・残高 買 ${formatLargeJp(latest?.longMargin ?? week?.longMargin)}・売 ${formatLargeJp(latest?.shortMargin ?? week?.shortMargin)} 株`,
      reason: hasMargin ? '前の週の値が無い' : marginReason,
    },
    {
      label: '大口保有',
      value: shown ? (shown.totalObservedHolders === 0 ? '無し' : <><span className="num">{shown.totalObservedHolders}</span> 人・社</>) : null,
      sub: shown && (
        <>
          {shown.totalObservedHolders === 0 ? `大量保有の報告が無い（EDINET・開示基準 ${monthDay(shown.certificationAsOf)}）` : `${classes}（0 株を除く）`}
          {shown.currentState === 'CURRENT_STATE_BLOCKED_BY_SOURCE' && <span className="block text-[#92400e]">更新を保留中の数</span>}
        </>
      ),
      reason: holderReason,
    },
    {
      label: '直近 90 日の動き',
      value: counts && !noActivity ? `NEW ${counts.NEW_5PCT ?? 0}・買増 ${counts.INCREASE ?? 0}・減少 ${counts.DECREASE ?? 0}` : null,
      sub: shown && `EXIT ${counts?.EXIT_5PCT ?? 0}・${monthDay(shown.activityWindowEnd)} まで`,
      reason: noActivity ? '報告が無いので数えられない' : holderReason,
    },
  ]
}

/** 大口投資家：要点（信用残・大口保有）→ 大口保有の表 → 大株主・政策保有（財務の会社情報）への 1 行 */
function HoldersTab({ ctx }: { ctx: StockTabContext }) {
  const { ticker, analysisDate } = ctx
  const marginRead = useStockTabRead(ctx.load, 'margin')
  const [holders, setHolders] = useState<StockLargeHolderSummary | null>(null)
  const [holderFailure, setHolderFailure] = useState<StockLargeHolderAvailability | null>(null)
  const onHolderData = useCallback((summary: StockLargeHolderSummary | null, failure: StockLargeHolderAvailability | null) => {
    setHolders(summary)
    setHolderFailure(failure)
  }, [])
  const weekDate = marginRead.data?.latest?.asOfDate ?? marginRead.data?.history?.[0]?.date
  const asOf = analysisDate ? null
    : [weekDate && `信用残 ${monthDay(weekDate)} の週`, holders && `大口 ${monthDay(holders.certificationAsOf)} の開示まで`].filter(Boolean).join('・') || null

  return (
    <>
      <TabHeading tab="holders" asOf={asOf} />
      <KeyPoints items={holderKeyPoints({ analysisDate, margin: marginRead, fallbackType: ctx.marginType, holders, holderFailure })} />
      {analysisDate
        ? <CurrentOnlyDataNotice label="信用残は現在情報のため、過去の短期判断には含めていません。" />
        : marginRead.error && (
          <p role="status" className="m-0 text-[12px] text-[var(--color-text-secondary)]" data-margin-error>
            信用残を読み込めませんでした（{marginRead.error}）。大口投資家のタブを開き直すと読み直します。
          </p>
        )}
      <StockLargeHolders ticker={ticker} analysisDate={analysisDate}
        analysisParamsReady={ctx.analysisParamsReady} showCounts={false} onData={onHolderData} />
      <p className="m-0 text-[12px] text-[var(--color-text-secondary)]">
        <b className="text-[var(--color-text-primary)]">大株主・政策保有（有報）</b>は、財務のタブの「会社情報」にある。
        <a href="#company" className="ml-1 font-bold text-[var(--color-brand-700)] hover:underline">財務 › 会社情報へ →</a>
      </p>
    </>
  )
}

export { HoldersTab, holderKeyPoints }
