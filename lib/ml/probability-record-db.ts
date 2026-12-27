// lib/ml/probability-record-db.ts
//
// 全銘柄の上昇・下落確率を ml_probability_daily に書く（③ T5a）。表の作りと決まりは lib/ml/probability-record.ts。
// 特徴量の抜けの数え方は scripts/run-ml-serving-fast.ts から移した（毎日の処理と同じ数え方で「そろった日」を決める）。

import { execBatch, execGet } from '@/lib/db/client'
import { ohlcvHistoryAtLeastSql } from '@/lib/db/ohlcv-history-sql'
import { ML_PHYSICS_FEATURE_SET } from '@/lib/backtest/ml-physics'
import {
  ML_PROBABILITY_FAMILY,
  coverageStatus,
  isProbabilityHorizon,
  probabilityRows,
  type MlProbabilityCoverage,
  type MlProbabilityFamily,
  type MlProbabilityRunStatus,
  type MlProbabilityScore,
} from '@/lib/ml/probability-record'

type CountRow = { count: number | null }

export async function countMissingModelFeatures(priceDate: string, minHistoryDays: number): Promise<number> {
  const row = await execGet<CountRow>(
    `
    SELECT COUNT(*) AS count
    FROM ohlcv_daily o
    WHERE o.date = ?
      AND NOT EXISTS (
        SELECT 1
        FROM ml_feature_vectors f
        WHERE f.ticker = o.ticker AND f.date = o.date
      )
      AND ${ohlcvHistoryAtLeastSql('o.ticker', minHistoryDays)}
    `,
    [priceDate],
  )
  return Number(row?.count ?? 0)
}

export async function countMissingPhysicsFeatures(priceDate: string, minHistoryDays: number): Promise<number> {
  const row = await execGet<CountRow>(
    `
    SELECT COUNT(*) AS count
    FROM daily_snapshots d
    WHERE d.date = ?
      AND NOT EXISTS (
        SELECT 1
        FROM ml_feature_vectors_v2 f
        WHERE f.feature_set = ?
          AND f.ticker = d.ticker
          AND f.date = d.date
      )
      AND ${ohlcvHistoryAtLeastSql('d.ticker', minHistoryDays)}
    `,
    [priceDate, ML_PHYSICS_FEATURE_SET],
  )
  return Number(row?.count ?? 0)
}

function minHistoryDays(family: MlProbabilityFamily): number {
  // run-ml-serving-fast.ts と同じ環境変数と既定値
  const value = Number(process.env[family === 'classic' ? 'ML_DAILY_MIN_HISTORY_DAYS' : 'ML_PHYSICS_DAILY_MIN_HISTORY_DAYS'])
  return Number.isFinite(value) && value > 0 ? value : 220
}

export async function probabilityCoverage(date: string, family: MlProbabilityFamily): Promise<MlProbabilityCoverage> {
  const [expected, prices, featureMissing] = await Promise.all([
    execGet<{ expectedRows: number | null }>(`SELECT expected_rows AS expectedRows FROM jquants_daily_coverage WHERE date = ?`, [date]),
    execGet<CountRow>(`SELECT COUNT(*) AS count FROM ohlcv_daily WHERE date = ?`, [date]),
    family === 'classic'
      ? countMissingModelFeatures(date, minHistoryDays(family))
      : countMissingPhysicsFeatures(date, minHistoryDays(family)),
  ])
  return {
    priceExpected: expected?.expectedRows == null ? null : Number(expected.expectedRows),
    priceRows: Number(prices?.count ?? 0),
    featureMissing,
  }
}

export type RecordProbabilitiesInput = {
  asOfDate: string
  family: MlProbabilityFamily
  horizon: number
  // モデルが無い向きは undefined（代わりの点数は渡さない）
  upModelName: string | undefined
  downModelName: string | undefined
  scores: MlProbabilityScore[]
  nowSeconds?: number
}

export type RecordProbabilitiesResult =
  | { recorded: false; reason: 'us_db' | 'horizon' | 'no_model' | 'model_changed' }
  // dayStatus は、その日に最初に行を書いた時の状態（後の回でそろっても変わらない）
  | { recorded: true; dayStatus: Exclude<MlProbabilityRunStatus, 'no_model'>; inserted: number; total: number; late: boolean }

type RunRow = { status: MlProbabilityRunStatus; up_model_name: string | null; down_model_name: string | null; written_rows: number }

const INSERT_CHUNK = 250

export async function recordDailyProbabilities(input: RecordProbabilitiesInput): Promise<RecordProbabilitiesResult> {
  // 米国株の DB（run-us-ml-job も同じバッチを使う）には書かない
  if (process.env.STOCKBOARD_DB_ROLE === 'us-analytics') return { recorded: false, reason: 'us_db' }
  if (!isProbabilityHorizon(input.horizon)) return { recorded: false, reason: 'horizon' }
  const family = ML_PROBABILITY_FAMILY[input.family]
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000)
  const key = [input.asOfDate, family, input.horizon]

  if (!input.upModelName || !input.downModelName) {
    // その日の記録がまだ無いときだけ「モデルが無い」と残す（後でモデルができた回は、ふつうに書く）
    await execBatch([{
      sql: `INSERT OR IGNORE INTO ml_probability_runs
              (as_of_date, model_family, horizon_days, status, first_recorded_at, last_recorded_at)
            VALUES (?, ?, ?, 'no_model', ?, ?)`,
      args: [...key, now, now],
    }])
    return { recorded: false, reason: 'no_model' }
  }

  // 1 日に 1 つのモデルだけ。最初に書いたモデルと違うモデル（週次の作り直しなど）では、抜けた銘柄も足さない
  const existing = await execGet<RunRow>(
    `SELECT status, up_model_name, down_model_name, written_rows FROM ml_probability_runs WHERE as_of_date = ? AND model_family = ? AND horizon_days = ?`,
    key,
  )
  if (existing && existing.status !== 'no_model' && Number(existing.written_rows) > 0
    && (existing.up_model_name !== input.upModelName || existing.down_model_name !== input.downModelName)) {
    return { recorded: false, reason: 'model_changed' }
  }

  const coverage = await probabilityCoverage(input.asOfDate, input.family)
  const status = coverageStatus(coverage)
  const laterPrice = await execGet<{ date: string | null }>(`SELECT MAX(date) AS date FROM ohlcv_daily WHERE date > ?`, [input.asOfDate])
  const late = laterPrice?.date != null
  const rows = probabilityRows(input.scores)
  const before = await countRows(key)

  const statements: { sql: string; args: Array<string | number | null> }[] = []
  for (let start = 0; start < rows.length; start += INSERT_CHUNK) {
    const chunk = rows.slice(start, start + INSERT_CHUNK)
    statements.push({
      sql: `INSERT OR IGNORE INTO ml_probability_daily
              (as_of_date, model_family, horizon_days, ticker, up_prob_pm, down_prob_pm, recorded_at, late_record)
            VALUES ${chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}`,
      args: chunk.flatMap((row) => [...key, row.ticker, row.upPm, row.downPm, now, late ? 1 : 0]),
    })
  }
  // 行と日の記録を 1 つの取引で書く。日の状態とそろい方の数は、最初に行を書いた回（日の記録が無い・no_model・行が 0）の値のまま変えない
  const firstWrite = `(ml_probability_runs.status = 'no_model' OR ml_probability_runs.written_rows = 0)`
  const keepFirst = (column: string) => `${column} = CASE WHEN ${firstWrite} THEN excluded.${column} ELSE ml_probability_runs.${column} END`
  statements.push({
    sql: `INSERT INTO ml_probability_runs
            (as_of_date, model_family, horizon_days, status, up_model_name, down_model_name,
             price_expected, price_rows, feature_missing, written_rows, first_recorded_at, last_recorded_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?,
                  (SELECT COUNT(*) FROM ml_probability_daily WHERE as_of_date = ? AND model_family = ? AND horizon_days = ?), ?, ?)
          ON CONFLICT(as_of_date, model_family, horizon_days) DO UPDATE SET
            ${['status', 'price_expected', 'price_rows', 'feature_missing', 'first_recorded_at'].map(keepFirst).join(',\n            ')},
            up_model_name = excluded.up_model_name,
            down_model_name = excluded.down_model_name,
            written_rows = excluded.written_rows,
            last_recorded_at = excluded.last_recorded_at`,
    args: [...key, status, input.upModelName, input.downModelName,
      coverage.priceExpected, coverage.priceRows, coverage.featureMissing, ...key, now, now],
  })
  await execBatch(statements)
  const day = await execGet<{ status: Exclude<MlProbabilityRunStatus, 'no_model'>; written_rows: number }>(
    `SELECT status, written_rows FROM ml_probability_runs WHERE as_of_date = ? AND model_family = ? AND horizon_days = ?`,
    key,
  )
  const total = Number(day?.written_rows ?? 0)
  return { recorded: true, dayStatus: day?.status ?? status, inserted: total - before, total, late }
}

async function countRows(key: Array<string | number>): Promise<number> {
  const row = await execGet<CountRow>(
    `SELECT COUNT(*) AS count FROM ml_probability_daily WHERE as_of_date = ? AND model_family = ? AND horizon_days = ?`,
    key,
  )
  return Number(row?.count ?? 0)
}

// バッチの中で呼ぶ。記録に失敗しても候補の作成（画面の表示）は止めない。失敗は記録の無い日として残り、ログに出る
export async function recordDailyProbabilitiesSafely(input: RecordProbabilitiesInput): Promise<void> {
  try {
    const result = await recordDailyProbabilities(input)
    const label = `ml probability ${input.family} ${input.asOfDate} h${input.horizon}`
    if (result.recorded) {
      console.log(`${label}: day=${result.dayStatus} inserted=${result.inserted} total=${result.total}${result.late ? ' late_record' : ''}`)
    } else if (result.reason !== 'us_db' && result.reason !== 'horizon') {
      console.log(`${label}: not recorded (${result.reason})`)
    }
  } catch (error) {
    console.error(`ml probability ${input.family} ${input.asOfDate} h${input.horizon}: record failed`, error)
  }
}
