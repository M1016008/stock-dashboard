// 米国株の日次更新の状態。状態の画面（/api/status/overview の us.dailyUpdate）と、
// 「今日」の画面の更新の帯（P5）が同じものを読む。
import { execGet } from '@/lib/db/client'
import { execUsAnalyticsAll, hasUsAnalyticsDb } from '@/lib/db/us-analytics'
import { expectedLatestUsTradingDate } from '@/lib/server/us-data-freshness'
import { loadUsDailyCoverageSla } from '@/lib/server/us-source-availability-store'
import {
  US_DAILY_UPDATE_COMPLETE_AT_KEY,
  US_DAILY_UPDATE_COMPLETE_DATE_KEY,
  US_DAILY_UPDATE_DONE_DATE_KEY,
  US_DAILY_UPDATE_FAILED_DATE_KEY,
  usDailyUpdateStatus,
  type UsDailyUpdateStatus,
} from '@/lib/server/us-update-schedule'

type UsDailyUpdateCompletion = {
  completeExpectedDate: string | null; completedAt: string | null; doneExpectedDate: string | null; failedExpectedDate: string | null
}
const NO_COMPLETION: UsDailyUpdateCompletion = { completeExpectedDate: null, completedAt: null, doneExpectedDate: null, failedExpectedDate: null }

export async function loadUsDailyUpdateCompletion(): Promise<UsDailyUpdateCompletion> {
  if (!hasUsAnalyticsDb()) return NO_COMPLETION
  const rows = await execUsAnalyticsAll<{ key: string; value: string }>(
    'SELECT key, value FROM us_analytics_metadata WHERE key IN (?, ?, ?, ?)',
    [US_DAILY_UPDATE_COMPLETE_DATE_KEY, US_DAILY_UPDATE_COMPLETE_AT_KEY, US_DAILY_UPDATE_DONE_DATE_KEY, US_DAILY_UPDATE_FAILED_DATE_KEY],
  )
  const value = (key: string) => rows.find((row) => row.key === key)?.value ?? null
  return {
    completeExpectedDate: value(US_DAILY_UPDATE_COMPLETE_DATE_KEY),
    completedAt: value(US_DAILY_UPDATE_COMPLETE_AT_KEY),
    doneExpectedDate: value(US_DAILY_UPDATE_DONE_DATE_KEY),
    failedExpectedDate: value(US_DAILY_UPDATE_FAILED_DATE_KEY),
  }
}

export async function loadUsDailyUpdateStatus(now = new Date()): Promise<UsDailyUpdateStatus> {
  const expected = expectedLatestUsTradingDate(now)
  const [latest, coverage, completion] = await Promise.all([
    execGet<{ date: string | null }>(
      `SELECT date
       FROM market_ohlcv_daily INDEXED BY market_ohlcv_market_date_idx
       WHERE market = 'US'
       ORDER BY date DESC
       LIMIT 1`,
    ),
    loadUsDailyCoverageSla(expected).catch(() => null),
    loadUsDailyUpdateCompletion().catch(() => NO_COMPLETION),
  ])
  return usDailyUpdateStatus({
    now,
    expected,
    latestPriceDate: latest?.date ?? null,
    priceCoveragePct: coverage?.effectivePercent ?? null,
    completedExpectedDate: completion.completeExpectedDate,
    completedAt: completion.completedAt,
  })
}
