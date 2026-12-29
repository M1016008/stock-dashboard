// その日の 6 ステージの分布（stage_distribution_daily、PR-1 の表）を、ホームと /api/stage-distribution のために読む。
// 表は過去分の処理（batch-stage-distribution.ts --backfill）が作る。本番では配置の後にそれを流すまで表が無い。
// 表が無い・最後の過去分が成功していない・数え方の版（basis）が違う間は、数を出さずに not_ready を返す。
// 割合は「決まる銘柄」（total − unknown）を分母にする（決まらない銘柄は数だけ出す。計画書 (a) 2 章）。

import { execAll, execGet } from '@/lib/db/client'
import {
  ALL_GROUP_KEY,
  STAGE_DISTRIBUTION_AXES,
  STAGE_DISTRIBUTION_BACKFILL_JOB_TYPE,
  STAGE_DISTRIBUTION_BASIS,
  type StageDistributionAxis,
} from '@/lib/stage-distribution'

export const STAGE_DISTRIBUTION_MARKETS = ['JP'] as const
export type StageDistributionMarket = (typeof STAGE_DISTRIBUTION_MARKETS)[number]

export type StageDistributionCounts = {
  date: string
  /** 数えた銘柄（除いた銘柄は入らない）。決まらない銘柄を含む */
  total: number
  /** ステージ 1〜6 の銘柄の数 */
  stages: [number, number, number, number, number, number]
  unknown: number
  excluded: number
}

export type StageDistributionAxisView = {
  axis: StageDistributionAxis
  current: StageDistributionCounts
  previousDay: StageDistributionCounts | null
  previousWeek: StageDistributionCounts | null
}

export type StageDistributionNotReadyReason = 'no_table' | 'backfill_pending' | 'basis_mismatch' | 'incomplete'

export type StageDistributionSnapshot =
  | {
    status: 'ok'
    market: StageDistributionMarket
    date: string
    previousDayDate: string | null
    /** 前の週の最後の営業日（その日の週の月曜より前で、いちばん新しい日） */
    previousWeekDate: string | null
    axes: StageDistributionAxisView[]
  }
  | { status: 'not_ready'; market: StageDistributionMarket; reason: StageDistributionNotReadyReason }
  | { status: 'no_data'; market: StageDistributionMarket; requestedDate: string | null }

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

export function isStageDistributionDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

/** その日の週の月曜（YYYY-MM-DD）。曜日は暦の日付だけで決める（時刻・時差は使わない） */
export function stageDistributionWeekStart(date: string): string {
  const day = new Date(`${date}T00:00:00Z`)
  const sinceMonday = (day.getUTCDay() + 6) % 7
  day.setUTCDate(day.getUTCDate() - sinceMonday)
  return day.toISOString().slice(0, 10)
}

type StoredRow = {
  date: string
  axis: string
  total: number
  s1: number; s2: number; s3: number; s4: number; s5: number; s6: number
  unknown: number
  excluded: number
  basis: string
}

// 日付は線・区分を決めずに探す（主キー (market, date, …) の順に読むので 1 行で決まる）。ある線だけが欠けた日も
// 「その日」として選び、下の線の確かめで incomplete にする（欠けた日を飛ばして前の日を出さない）
const DATE_AT_OR_BEFORE_SQL = `
  SELECT date FROM stage_distribution_daily WHERE market = ? AND date <= ? ORDER BY date DESC LIMIT 1`
const DATE_BEFORE_SQL = `
  SELECT date FROM stage_distribution_daily WHERE market = ? AND date < ? ORDER BY date DESC LIMIT 1`

// 最後の過去分の batch_runs の行。job_type に索引が無いので、行を探すのはプロセスで 1 回だけにし、その後は
// 前に見た所より新しい行（id の範囲）だけを探して、見つけた行の status を主キーで読み直す（ホームを開くたびに
// batch_runs を後ろから読み続けないため）。行が消えた・DB が替わった（id が戻った）ときは最初から探す。
type BackfillState = { id: number | null; status: string | null }
let backfillScan: { readonly scannedUpTo: number; readonly id: number | null } | null = null

async function latestBackfillState(): Promise<BackfillState> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const maxId = Number((await execGet<{ id: number | null }>(`SELECT MAX(id) AS id FROM batch_runs`))?.id ?? 0)
    // 同時に来た読み込みが途中で書き換えても壊れないよう、覚えている値は置き換えるだけにする（中を書き換えない）
    let scan = backfillScan && maxId >= backfillScan.scannedUpTo ? backfillScan : { scannedUpTo: 0, id: null }
    if (maxId > scan.scannedUpTo) {
      const newer = await execGet<{ id: number }>(
        `SELECT id FROM batch_runs WHERE id > ? AND id <= ? AND job_type = ? ORDER BY id DESC LIMIT 1`,
        [scan.scannedUpTo, maxId, STAGE_DISTRIBUTION_BACKFILL_JOB_TYPE],
      )
      scan = { scannedUpTo: maxId, id: newer ? Number(newer.id) : scan.id }
    }
    backfillScan = scan
    if (scan.id == null) return { id: null, status: null }
    const row = await execGet<{ status: string }>(`SELECT status FROM batch_runs WHERE id = ?`, [scan.id])
    if (row) return { id: scan.id, status: row.status }
    backfillScan = null
  }
  return { id: null, status: null }
}

function isMissingTableError(error: unknown): boolean {
  return /no such table/i.test(error instanceof Error ? error.message : String(error))
}

function toCounts(row: StoredRow): StageDistributionCounts {
  return {
    date: row.date,
    total: Number(row.total),
    stages: [Number(row.s1), Number(row.s2), Number(row.s3), Number(row.s4), Number(row.s5), Number(row.s6)],
    unknown: Number(row.unknown),
    excluded: Number(row.excluded),
  }
}

/**
 * date を指定したときは、その日まででいちばん新しい日の分布を返す（休日・取り込み前の日は前の営業日になる）。
 * date が null なら表のいちばん新しい日。
 */
export async function getStageDistributionSnapshot(
  { market, date }: { market: StageDistributionMarket; date: string | null },
): Promise<StageDistributionSnapshot> {
  try {
    // 過去分の流し直しの途中（running）や失敗の後は、年ごとに古い行と新しい行が混ざるので出さない（毎日の分と同じ決まり）
    const backfill = await latestBackfillState()
    if (backfill.status !== 'success') return { status: 'not_ready', market, reason: 'backfill_pending' }

    const target = (await execGet<{ date: string }>(DATE_AT_OR_BEFORE_SQL, [market, date ?? '9999-12-31']))?.date
    if (!target) return { status: 'no_data', market, requestedDate: date }
    const [previousDay, previousWeek] = await Promise.all([
      execGet<{ date: string }>(DATE_BEFORE_SQL, [market, target]),
      execGet<{ date: string }>(DATE_BEFORE_SQL, [market, stageDistributionWeekStart(target)]),
    ])
    const previousDayDate = previousDay?.date ?? null
    const previousWeekDate = previousWeek?.date ?? null
    const dates = [...new Set([target, previousDayDate, previousWeekDate].filter((value): value is string => value != null))]
    // 索引 stage_distribution_series_idx の 5 つの列をすべて決めて読む（線 6 × 日 3 の 18 行だけ。線を決めないと、
    // 市場全体の全期間の行を読んでから日で絞ることになる）
    const axisKeys = STAGE_DISTRIBUTION_AXES.map((item) => item.key)
    const rows = await execAll<StoredRow>(
      `SELECT date, axis, total, s1, s2, s3, s4, s5, s6, unknown, excluded, basis
         FROM stage_distribution_daily
        WHERE market = ? AND taxonomy = 'all' AND group_key = ?
          AND axis IN (${axisKeys.map(() => '?').join(', ')}) AND date IN (${dates.map(() => '?').join(', ')})`,
      [market, ALL_GROUP_KEY, ...axisKeys, ...dates],
    )
    if (rows.some((row) => row.basis !== STAGE_DISTRIBUTION_BASIS)) return { status: 'not_ready', market, reason: 'basis_mismatch' }
    const find = (rowDate: string | null, axis: StageDistributionAxis) => {
      const row = rowDate == null ? undefined : rows.find((item) => item.date === rowDate && item.axis === axis)
      return row ? toCounts(row) : null
    }
    const axes: StageDistributionAxisView[] = []
    for (const { key } of STAGE_DISTRIBUTION_AXES) {
      const current = find(target, key)
      if (!current) return { status: 'not_ready', market, reason: 'incomplete' }
      axes.push({ axis: key, current, previousDay: find(previousDayDate, key), previousWeek: find(previousWeekDate, key) })
    }
    // 読んでいる間に過去分の流し直しが始まった（新しい行ができた・status が変わった）ときも出さない
    const after = await latestBackfillState()
    if (after.id !== backfill.id || after.status !== 'success') return { status: 'not_ready', market, reason: 'backfill_pending' }
    return { status: 'ok', market, date: target, previousDayDate, previousWeekDate, axes }
  } catch (error) {
    if (isMissingTableError(error)) return { status: 'not_ready', market, reason: 'no_table' }
    throw error
  }
}
