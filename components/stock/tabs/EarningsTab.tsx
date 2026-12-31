'use client'

import { useEffect, useState } from 'react'
import { FinancialPerformanceTimeline, type ForecastRevisionState } from '@/components/stock/FinancialPerformanceTimeline'
import { FoldedPart, KeyPoints, TabHeading, type KeyPoint } from '@/components/stock/tabs/StockTabFrame'
import { CurrentOnlyDataNotice } from '@/components/stock/tabs/shared'
import { ShikihoOverviewSection } from '@/components/stock/tabs/shikiho/ShikihoParts'
import { monthDay, summarizeEarnings, useEarningsSnapshot, type SnapshotInfo } from '@/components/stock/tabs/earnings/earnings-summary'
import type { ShikihoInfo, StockTabContext } from '@/components/stock/tabs/types'
import { formatSignedPercent, signedTextTone } from '@/lib/stock-summary'

function Rate({ value }: { value: number | null }) {
  const text = formatSignedPercent(value)
  return <span className={`num ${signedTextTone(text)}`}>{text}</span>
}

/** 決算・材料の要点 4 つ。日数は今の部品のまま暦日。決算予定・四季報は今の値しか無いので、過去の日は「—」と理由 */
function earningsKeyPoints({ analysisDate, snapshot, revisions, shikiho, shikihoLoading }: {
  analysisDate: string | null
  snapshot: { data: SnapshotInfo | null; loading: boolean; failed: boolean }
  revisions: ForecastRevisionState
  shikiho: ShikihoInfo | null
  shikihoLoading: boolean
}): KeyPoint[] {
  const data = analysisDate || snapshot.loading ? null : snapshot.data
  const summary = data && (data.earningsLastDate || data.earningsNextDate) ? summarizeEarnings(data) : null
  const reason = analysisDate ? '決算予定は現在情報のため' : snapshot.loading ? '読み込み中' : snapshot.failed ? '決算日を読めなかった' : '決算日情報は未取得'
  const days = summary?.daysToNext
  const [first, ...rest] = revisions.revisions
  const profile = analysisDate ? null : shikiho?.profile ?? null
  const headlines = [profile?.headline1, profile?.headline2].filter(Boolean)
  return [
    {
      label: '次回決算',
      value: summary && data?.earningsNextDate ? (
        <>
          {monthDay(data.earningsNextDate)}
          {summary.nextKind && (
            <span className="ml-1.5 rounded-[3px] border px-1.5 py-0.5 align-middle text-[10px] font-bold" style={{ borderColor: summary.nextTone.border, background: summary.nextTone.bg, color: summary.nextTone.color }}>
              {summary.nextKind === 'confirmed' ? '確定' : summary.nextKind === 'estimated' ? '推定' : summary.nextKind === 'cached' ? '参考' : '未発表'}
            </span>
          )}
        </>
      ) : null,
      sub: summary && [
        days == null ? null : days === 0 ? '本日' : days > 0 ? `あと ${days} 日（暦日）` : `${-days} 日経過（暦日）`,
        summary.timeKind === 'unknown' ? '時刻未定' : `${summary.timeLabel}（${summary.timeBadge}）`,
        summary.predictionEvidence,
      ].filter(Boolean).join('・'),
      reason: summary ? '次回の日付は未発表' : reason,
    },
    {
      label: '前回の発表',
      value: summary?.lastDisplayDate ? monthDay(summary.lastDisplayDate) : null,
      sub: summary && [
        summary.daysSinceLast != null && summary.daysSinceLast >= 0 && `${summary.daysSinceLast} 日前（暦日）`,
        data?.earningsLastActualTime && `${data.earningsLastActualTime} に開示`,
      ].filter(Boolean).join('・'),
      reason: summary ? '前回の日付は未取得' : reason,
    },
    {
      label: '直近の予想修正',
      value: revisions.status !== 'ready' || revisions.compared === 0 ? null : first ? <>{first.metric} <Rate value={first.ratePercent} /></> : '修正なし',
      // 「修正なし」は比べられた予想がある時だけ（予想が無い・前の予想が無い時は「—」と理由。Codex 12/30）
      sub: !first ? `会社の予想 ${revisions.compared} 項目の最新を、その前の予想と比べた` : (
        <>
          {first.period}・{monthDay(first.publishedAt)} 公表
          {rest.map((item) => (
            <span key={`${item.period}:${item.metric}`}>・{item.period === first.period ? '' : `${item.period} `}{item.metric} <Rate value={item.ratePercent} /></span>
          ))}
          （会社の予想）
        </>
      ),
      reason: revisions.status === 'loading' ? '読み込み中' : revisions.status === 'ready' ? '比べる前の予想が無い' : '業績タイムラインを取得できなかった',
    },
    {
      label: '四季報の見出し',
      value: headlines.length > 0 ? headlines.join('・') : null,
      sub: profile?.issueLabel,
      reason: analysisDate ? '四季報は現在情報のため' : profile ? '見出しは未収録' : shikihoLoading ? '読み込み中' : '未収録',
    },
  ]
}

/** 決算・材料：要点（決算日・予想修正・四季報の見出し）→ 四季報の記事（たたむ）→ 業績タイムライン */
function EarningsTab({ ctx }: { ctx: StockTabContext }) {
  const { ticker, analysisDate, focus, onFocused } = ctx
  const snapshot = useEarningsSnapshot(analysisDate ? null : ticker)
  const [revisions, setRevisions] = useState<ForecastRevisionState>({ status: 'loading', revisions: [], compared: 0 })
  const profile = analysisDate ? null : ctx.shikihoInfo?.profile ?? null
  const lastDate = analysisDate ? null : snapshot.data?.earningsLastActualDate ?? snapshot.data?.earningsLastDate
  const asOf = [profile?.issueLabel && `四季報 ${profile.issueLabel}`, lastDate && `決算 ${monthDay(lastDate)} 発表まで`].filter(Boolean).join('・') || null

  // 古い #shikiho・?tab=shikiho から来たとき：四季報の記事を開いて動かす
  useEffect(() => {
    if (focus !== 'shikiho') return
    const target = document.getElementById('stock-shikiho')
    const details = target?.querySelector('details')
    if (details) details.open = true
    target?.scrollIntoView({ behavior: 'auto', block: 'start' })
    onFocused()
  }, [focus, onFocused])

  return (
    <>
      <TabHeading tab="earnings" asOf={asOf} />
      <KeyPoints items={earningsKeyPoints({ analysisDate, snapshot, revisions, shikiho: ctx.shikihoInfo, shikihoLoading: ctx.loading })} />
      {analysisDate
        ? <CurrentOnlyDataNotice label="決算予定は現在情報のため、過去分析モードでは非表示にしています。" compact />
        : null}
      <div id="stock-shikiho" className="scroll-mt-32">
        {analysisDate
          ? <CurrentOnlyDataNotice label="会社四季報の数字と記事は現在情報のため、過去分析モードでは表示していません。分類は現在属性として表示しています。" compact />
          : (
            <FoldedPart title="四季報：業績展望・注目点" summary={profile?.issueLabel ?? undefined}>
              <ShikihoOverviewSection info={ctx.shikihoInfo} loading={ctx.loading} part="articles" />
            </FoldedPart>
          )}
      </div>
      <FinancialPerformanceTimeline ticker={ticker} analysisDate={analysisDate} onRevisions={setRevisions} />
    </>
  )
}

export { EarningsTab, earningsKeyPoints }
