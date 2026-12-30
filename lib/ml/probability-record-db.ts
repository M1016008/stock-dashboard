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

// 「そろった日」を決めるための Physics の入力の抜け（Codex 12/30）。その日の株価がある日本株（active。daily_snapshots を作る対象と同じ）のうち、
// Physics の特徴量か daily_snapshots のどちらかが無い銘柄。毎日の処理の countMissingPhysicsFeatures は daily_snapshots から数えるので、snapshot 自体が抜けた銘柄を数えない。
// Physics は業種の順位や市場の騰落も特徴量に使うので、snapshot が抜けた日は complete にしない（毎日の処理の数え方は変えない）
export async function countMissingPhysicsInputs(priceDate: string, minHistoryDays: number): Promise<number> {
  const row = await execGet<CountRow>(
    `
    SELECT COUNT(*) AS count
    FROM ohlcv_daily o
    WHERE o.date = ?
      AND EXISTS (SELECT 1 FROM ticker_universe u WHERE u.ticker = o.ticker AND u.active = 1)
      AND (
        NOT EXISTS (
          SELECT 1
          FROM ml_feature_vectors_v2 f
          WHERE f.feature_set = ?
            AND f.ticker = o.ticker
            AND f.date = o.date
        )
        -- 特徴量は daily_snapshots を LEFT JOIN して作る（scripts/batch-ml-physics-features.ts）ので、snapshot が無くても行ができる（Codex #202 R2）
        OR NOT EXISTS (SELECT 1 FROM daily_snapshots d WHERE d.ticker = o.ticker AND d.date = o.date)
      )
      AND ${ohlcvHistoryAtLeastSql('o.ticker', minHistoryDays)}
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
      : countMissingPhysicsInputs(date, minHistoryDays(family)),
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
  const nowSeconds = () => input.nowSeconds ?? Math.floor(Date.now() / 1000)
  const key = [input.asOfDate, family, input.horizon]

  if (!input.upModelName || !input.downModelName) {
    const now = nowSeconds()
    // その日の記録がまだ無いときだけ「モデルが無い」と残す（後でモデルができた回は、ふつうに書く）
    await execBatch([{
      sql: `INSERT OR IGNORE INTO ml_probability_runs
              (as_of_date, model_family, horizon_days, status, first_recorded_at, last_recorded_at)
            VALUES (?, ?, ?, 'no_model', ?, ?)`,
      args: [...key, now, now],
    }])
    return { recorded: false, reason: 'no_model' }
  }

  // 1 日に 1 つのモデルだけ。最初に書いたモデルと違うモデル（週次の作り直しなど）では、抜けた銘柄も足さない。
  // ここは重い数えを省くための先の確かめ。決めるのは、下の書く取引の中の照らし合わせ（2 つの回が同時に流れても混ざらない）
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
  const rows = probabilityRows(input.scores)
  const before = await countRows(key)

  // 書いた時刻・後の株価（late_record）・モデルの照らし合わせは、行を書く取引の中で決める（Codex 12/30: 数えた後、書くまでの間に
  // 次の日の株価や別のモデルの回が入ることがある）。日の状態とそろい方の数は上で数えた値（後で増えても partial に寄るだけ）
  const now = nowSeconds()
  const otherModel = (run: string, up: string, down: string) =>
    `${run}.status <> 'no_model' AND ${run}.written_rows > 0 AND (${run}.up_model_name IS NOT ${up} OR ${run}.down_model_name IS NOT ${down})`
  const statements: { sql: string; args: Array<string | number | null> }[] = []
  for (let start = 0; start < rows.length; start += INSERT_CHUNK) {
    const chunk = rows.slice(start, start + INSERT_CHUNK)
    statements.push({
      sql: `INSERT OR IGNORE INTO ml_probability_daily
              (as_of_date, model_family, horizon_days, ticker, up_prob_pm, down_prob_pm, recorded_at, late_record)
            SELECT ?, ?, ?, v.column1, v.column2, v.column3, ?, EXISTS (SELECT 1 FROM ohlcv_daily WHERE date > ?)
            FROM (VALUES ${chunk.map(() => '(?, ?, ?)').join(', ')}) AS v
            WHERE NOT EXISTS (
              SELECT 1 FROM ml_probability_runs r
              WHERE r.as_of_date = ? AND r.model_family = ? AND r.horizon_days = ? AND ${otherModel('r', '?', '?')}
            )`,
      args: [...key, now, input.asOfDate, ...chunk.flatMap((row) => [row.ticker, row.upPm, row.downPm]),
        ...key, input.upModelName, input.downModelName],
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
            last_recorded_at = excluded.last_recorded_at
          WHERE NOT (${otherModel('ml_probability_runs', 'excluded.up_model_name', 'excluded.down_model_name')})`,
    args: [...key, status, input.upModelName, input.downModelName,
      coverage.priceExpected, coverage.priceRows, coverage.featureMissing, ...key, now, now],
  })
  await execBatch(statements)
  const day = await execGet<RunRow>(
    `SELECT status, up_model_name, down_model_name, written_rows FROM ml_probability_runs WHERE as_of_date = ? AND model_family = ? AND horizon_days = ?`,
    key,
  )
  // 先の確かめの後に、別のモデルの回が先に書いていた
  if (day && (day.up_model_name !== input.upModelName || day.down_model_name !== input.downModelName)) {
    return { recorded: false, reason: 'model_changed' }
  }
  const lateRow = await execGet<{ late: number | null }>(
    `SELECT MAX(late_record) AS late FROM ml_probability_daily WHERE as_of_date = ? AND model_family = ? AND horizon_days = ? AND recorded_at = ?`,
    [...key, now],
  )
  const total = Number(day?.written_rows ?? 0)
  const dayStatus = day?.status === 'complete' || day?.status === 'partial' ? day.status : status
  return { recorded: true, dayStatus, inserted: total - before, total, late: Number(lateRow?.late ?? 0) === 1 }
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
