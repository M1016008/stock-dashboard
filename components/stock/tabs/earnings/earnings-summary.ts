import { useEffect, useState } from 'react'
import type {
  EarningsPredictionConfidence,
  EarningsTimeBucket,
  EarningsTimeKind,
} from '@/lib/earnings-time'

// 決算日の読み込みと計算（元は components/stock/EarningsCard.tsx の中。決算・材料のタブの要点が使う）

interface SnapshotInfo {
  ticker: string
  date: string | null
  earningsLastDate: string | null
  earningsNextDate: string | null
  earningsLastSource?: string | null
  earningsLastFiscalPeriod?: string | null
  earningsLastActualDate?: string | null
  earningsLastActualTime?: string | null
  earningsLastActualSource?: string | null
  earningsLastScheduledTime?: string | null
  earningsNextSource?: string | null
  earningsNextFiscalPeriod?: string | null
  earningsNextDateKind?: 'confirmed' | 'estimated' | 'cached' | 'not_announced' | 'not_applicable' | 'no_history' | null
  earningsNextNote?: string | null
  earningsNextTime?: string | null
  earningsNextTimeKind?: EarningsTimeKind | null
  earningsNextTimeBucket?: EarningsTimeBucket | null
  earningsNextScheduledTime?: string | null
  earningsNextScheduledTimeKind?: string | null
  earningsNextScheduledTimeSource?: string | null
  earningsNextPredictedTime?: string | null
  earningsNextPredictionConfidence?: EarningsPredictionConfidence | null
  earningsNextPredictionSampleCount?: number | null
  earningsNextPredictionModeCount?: number | null
  earningsCalendarLatestKnownDate?: string | null
  earningsCalendarLatestImportedAt?: number | null
  earningsScheduleLatestKnownDate?: string | null
  earningsScheduleLatestImportedAt?: number | null
}

/** /api/stock-snapshot を 1 回読む。ticker が null（過去の日）は読まない */
function useEarningsSnapshot(ticker: string | null) {
  const [data, setData] = useState<SnapshotInfo | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!ticker) return
    let cancelled = false
    setLoading(true)
    setFailed(false)
    // 読み直す前の値・HTTP の失敗の中身を残さない（前の銘柄の決算日を出し続けない。Codex 12/30）
    setData(null)
    fetch(`/api/stock-snapshot/${encodeURIComponent(ticker)}`, { cache: 'no-store' })
      .then((r) => r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)))
      .then((d) => { if (!cancelled) setData(d) })
      .catch(() => { if (!cancelled) setFailed(true) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [ticker])

  return { data, loading, failed }
}

/** 次回・前回の決算の日数（暦日）・確定か推定か・時刻と根拠 */
function summarizeEarnings(data: SnapshotInfo, today = todayIsoJst()) {
  const daysToNext = data.earningsNextDate ? daysBetween(today, data.earningsNextDate) : null
  const daysSinceLast = data.earningsLastDate ? daysBetween(data.earningsLastDate, today) : null
  const nextKind = data.earningsNextDateKind
    ?? (data.earningsNextSource === 'estimated_from_previous_earnings' ? 'estimated' : data.earningsNextDate ? 'confirmed' : null)
  const nextTone = nextKind === 'confirmed'
    ? { color: 'var(--accent-primary)', bg: 'rgba(37,99,235,0.08)', border: 'rgba(37,99,235,0.24)' }
    : nextKind === 'estimated' || nextKind === 'cached'
      ? { color: '#b45309', bg: 'rgba(245,158,11,0.10)', border: 'rgba(245,158,11,0.32)' }
      : { color: 'var(--text-muted)', bg: 'var(--bg-elevated)', border: 'var(--border-subtle)' }
  const lastDisplayDate = data.earningsLastActualDate ?? data.earningsLastDate
  const timeKind = data.earningsNextTimeKind ?? 'unknown'
  const timeLabel = timeKind === 'predicted'
    ? `${data.earningsNextTime ?? '--:--'}頃`
    : data.earningsNextTime ?? '時刻未定'
  const timeBadge = timeKind === 'confirmed'
    ? '確定予定時刻'
    : timeKind === 'scheduled'
      ? '予定時刻'
      : timeKind === 'predicted'
        ? '予想時刻'
        : '時刻未定'
  const predictionEvidence =
    timeKind === 'predicted' &&
    data.earningsNextPredictionSampleCount != null &&
    data.earningsNextPredictionModeCount != null
      ? `過去${data.earningsNextPredictionSampleCount}回のうち${data.earningsNextPredictionModeCount}回が${data.earningsNextPredictedTime}前後に開示`
      : null
  return { daysToNext, daysSinceLast, nextKind, nextTone, lastDisplayDate, timeKind, timeLabel, timeBadge, predictionEvidence }
}

function todayIsoJst(): string {
  const now = new Date()
  const jst = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Tokyo' }))
  return [
    jst.getFullYear(),
    String(jst.getMonth() + 1).padStart(2, '0'),
    String(jst.getDate()).padStart(2, '0'),
  ].join('-')
}

function daysBetween(a: string, b: string): number | null {
  try {
    const ms = new Date(b).getTime() - new Date(a).getTime()
    return Math.round(ms / (1000 * 60 * 60 * 24))
  } catch {
    return null
  }
}

/** 要点の日付は M/D（見本どおり。大口投資家のタブも使う） */
const monthDay = (iso: string | null | undefined) =>
  iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}` : '—'

export { useEarningsSnapshot, summarizeEarnings, todayIsoJst, monthDay }
export type { SnapshotInfo }
