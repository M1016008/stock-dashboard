// 「次の 6 ステージの見込み」の 2 つの表（stage_code_outlook_summary・stage_code_outlook_next）を、画面のために読むだけ。
// 表は scripts/build-stage-outlook.ts が 1 回だけ作る（本番で流すのは別の承認）。表が無い・まだ空の間は not_ready。
// 書かない・表も作らない（読む文だけ）。

import { execAll, execGet } from '@/lib/db/client'
import {
  STAGE_OUTLOOK_ALL_CODE,
  STAGE_OUTLOOK_DEFINITION,
  STAGE_OUTLOOK_V2_DEFINITION,
  type StageOutlookDefinition,
  type StageOutlookNextRow,
  type StageOutlookReturnSummaryRow,
  type StageOutlookSummaryRow,
} from '@/lib/stage-outlook'
import type { StageOutlookDistributionRow, StageOutlookResponse } from '@/lib/stage-outlook-view'

const CODE_PATTERN = /^[1-6-]{6}$/

export function isStageOutlookCode(value: string): boolean {
  return CODE_PATTERN.test(value)
}

function isMissingTableError(error: unknown): boolean {
  return /no such table/i.test(error instanceof Error ? error.message : String(error))
}

/** v2 の上下の表と分布の 2 表（分位・区間）のすべてに行があれば v2、無ければ v1。同じ画面に v1 と v2 の数を混ぜない */
async function readyDefinition(): Promise<StageOutlookDefinition | null> {
  const has = async (table: string, definition: string) => {
    try {
      return Boolean(await execGet<{ one: number }>(`SELECT 1 AS one FROM ${table} WHERE definition = ? LIMIT 1`, [definition]))
    } catch (error) {
      if (isMissingTableError(error)) return false
      throw error
    }
  }
  if (await has('stage_code_outlook_summary', STAGE_OUTLOOK_V2_DEFINITION)
    && await has('stage_code_outlook_return_summary', STAGE_OUTLOOK_V2_DEFINITION)
    && await has('stage_code_outlook_return_bins', STAGE_OUTLOOK_V2_DEFINITION)) return STAGE_OUTLOOK_V2_DEFINITION
  if (await has('stage_code_outlook_summary', STAGE_OUTLOOK_DEFINITION)) return STAGE_OUTLOOK_DEFINITION
  return null
}

type ReturnSummaryDbRow = {
  code: string; horizon_days: number; n: number; n_tickers: number
  p10: number | null; p25: number | null; p50: number | null; p75: number | null; p90: number | null
}

function returnSummary(row: ReturnSummaryDbRow | undefined, code: string, horizonDays: number): StageOutlookReturnSummaryRow {
  const num = (value: number | null | undefined) => (value == null ? null : Number(value))
  return {
    code, horizonDays, n: Number(row?.n ?? 0), nTickers: Number(row?.n_tickers ?? 0),
    p10: num(row?.p10), p25: num(row?.p25), p50: num(row?.p50), p75: num(row?.p75), p90: num(row?.p90),
  }
}

async function readDistribution(code: string): Promise<StageOutlookDistributionRow[]> {
  const codes = [code, STAGE_OUTLOOK_ALL_CODE]
  const summaries = await execAll<ReturnSummaryDbRow>(
    `SELECT code, horizon_days, n, n_tickers, p10, p25, p50, p75, p90
       FROM stage_code_outlook_return_summary WHERE definition = ? AND code IN (?, ?)`,
    [STAGE_OUTLOOK_V2_DEFINITION, ...codes],
  )
  const bins = await execAll<{ code: string; horizon_days: number; bin: number; n: number }>(
    `SELECT code, horizon_days, bin, n FROM stage_code_outlook_return_bins
      WHERE definition = ? AND code IN (?, ?) ORDER BY horizon_days, bin`,
    [STAGE_OUTLOOK_V2_DEFINITION, ...codes],
  )
  const horizons = [...new Set(summaries.filter((row) => row.code === STAGE_OUTLOOK_ALL_CODE).map((row) => Number(row.horizon_days)))].sort((a, b) => a - b)
  const binsOf = (target: string, horizonDays: number) => bins
    .filter((row) => row.code === target && Number(row.horizon_days) === horizonDays)
    .map((row) => ({ bin: Number(row.bin), n: Number(row.n) }))
  return horizons.map((horizonDays) => ({
    horizonDays,
    // このコードの場面が無い期間は、件数 0 の行（画面はデータ不足にする）
    code: returnSummary(summaries.find((row) => row.code === code && Number(row.horizon_days) === horizonDays), code, horizonDays),
    all: returnSummary(summaries.find((row) => row.code === STAGE_OUTLOOK_ALL_CODE && Number(row.horizon_days) === horizonDays), STAGE_OUTLOOK_ALL_CODE, horizonDays),
    codeBins: binsOf(code, horizonDays),
    allBins: binsOf(STAGE_OUTLOOK_ALL_CODE, horizonDays),
  }))
}

export async function getStageOutlook(code: string): Promise<StageOutlookResponse> {
  // 決まらない桁がある日は場面に数えていないので、引かない
  if (code.includes('-')) return { status: 'undetermined', code }
  try {
    const definition = await readyDefinition()
    if (!definition) return { status: 'not_ready', code }
    const summary = await execAll<{
      horizon_days: number; n_up: number; n_down: number; n_flat: number
      n_tickers_up: number; n_tickers_down: number; n_dates: number; n_excluded: number
    }>(
      `SELECT horizon_days, n_up, n_down, n_flat, n_tickers_up, n_tickers_down, n_dates, n_excluded
         FROM stage_code_outlook_summary WHERE definition = ? AND code = ? ORDER BY horizon_days`,
      [definition, code],
    )
    // 比べる基準：同じ版の全部のコードの上がった・下がったの件数を、期間ごとに足す（新しい表は作らない）
    const baseline = await execAll<{ horizon_days: number; n_up: number; n_down: number }>(
      `SELECT horizon_days, SUM(n_up) AS n_up, SUM(n_down) AS n_down
         FROM stage_code_outlook_summary WHERE definition = ? GROUP BY horizon_days ORDER BY horizon_days`,
      [definition],
    )
    const next = await execAll<{ horizon_days: number; direction: string; next_code: string; n: number; n_tickers: number }>(
      `SELECT horizon_days, direction, next_code, n, n_tickers
         FROM stage_code_outlook_next WHERE definition = ? AND code = ?`,
      [definition, code],
    )
    return {
      status: 'ready',
      code,
      definition,
      distribution: definition === STAGE_OUTLOOK_V2_DEFINITION ? await readDistribution(code) : null,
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
