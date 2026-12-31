// 「次の 6 ステージの見込み」の 2 つの表（stage_code_outlook_summary・stage_code_outlook_next）を、画面のために読むだけ。
// 表は scripts/build-stage-outlook.ts が 1 回だけ作る（本番で流すのは別の承認）。表が無い・まだ空の間は not_ready。
// 書かない・表も作らない（読む文だけ）。

import { execAll, execGet } from '@/lib/db/client'
import { STAGE_OUTLOOK_DEFINITION, type StageOutlookNextRow, type StageOutlookSummaryRow } from '@/lib/stage-outlook'
import type { StageOutlookResponse } from '@/lib/stage-outlook-view'

const CODE_PATTERN = /^[1-6-]{6}$/

export function isStageOutlookCode(value: string): boolean {
  return CODE_PATTERN.test(value)
}

function isMissingTableError(error: unknown): boolean {
  return /no such table/i.test(error instanceof Error ? error.message : String(error))
}

export async function getStageOutlook(code: string): Promise<StageOutlookResponse> {
  // 決まらない桁がある日は場面に数えていないので、引かない
  if (code.includes('-')) return { status: 'undetermined', code }
  try {
    const built = await execGet<{ one: number }>(
      `SELECT 1 AS one FROM stage_code_outlook_summary WHERE definition = ? LIMIT 1`,
      [STAGE_OUTLOOK_DEFINITION],
    )
    if (!built) return { status: 'not_ready', code }
    const summary = await execAll<{
      horizon_days: number; n_up: number; n_down: number; n_flat: number
      n_tickers_up: number; n_tickers_down: number; n_dates: number; n_excluded: number
    }>(
      `SELECT horizon_days, n_up, n_down, n_flat, n_tickers_up, n_tickers_down, n_dates, n_excluded
         FROM stage_code_outlook_summary WHERE definition = ? AND code = ? ORDER BY horizon_days`,
      [STAGE_OUTLOOK_DEFINITION, code],
    )
    // 比べる基準：同じ版の全部のコードの上がった・下がったの件数を、期間ごとに足す（新しい表は作らない）
    const baseline = await execAll<{ horizon_days: number; n_up: number; n_down: number }>(
      `SELECT horizon_days, SUM(n_up) AS n_up, SUM(n_down) AS n_down
         FROM stage_code_outlook_summary WHERE definition = ? GROUP BY horizon_days ORDER BY horizon_days`,
      [STAGE_OUTLOOK_DEFINITION],
    )
    const next = await execAll<{ horizon_days: number; direction: string; next_code: string; n: number; n_tickers: number }>(
      `SELECT horizon_days, direction, next_code, n, n_tickers
         FROM stage_code_outlook_next WHERE definition = ? AND code = ?`,
      [STAGE_OUTLOOK_DEFINITION, code],
    )
    return {
      status: 'ready',
      code,
      baseline: baseline.map((row) => ({ horizonDays: Number(row.horizon_days), nUp: Number(row.n_up ?? 0), nDown: Number(row.n_down ?? 0) })),
      summary: summary.map((row): StageOutlookSummaryRow => ({
        code,
        horizonDays: Number(row.horizon_days),
        nUp: Number(row.n_up),
        nDown: Number(row.n_down),
        nFlat: Number(row.n_flat),
        nTickersUp: Number(row.n_tickers_up),
        nTickersDown: Number(row.n_tickers_down),
        nDates: Number(row.n_dates),
        nExcluded: Number(row.n_excluded),
      })),
      next: next
        .filter((row) => row.direction === 'up' || row.direction === 'down')
        .map((row): StageOutlookNextRow => ({
          code,
          horizonDays: Number(row.horizon_days),
          direction: row.direction as 'up' | 'down',
          nextCode: row.next_code,
          n: Number(row.n),
          nTickers: Number(row.n_tickers),
        })),
    }
  } catch (error) {
    if (isMissingTableError(error)) return { status: 'not_ready', code }
    throw error
  }
}
