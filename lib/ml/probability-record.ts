// lib/ml/probability-record.ts
//
// 全銘柄の上昇・下落確率の記録（③ T5a。計画書 screens-20261228/t5-ml-probability-plan-20261228.md、12/28 オーナー承認）。
// ここは DB を読まない部分（表の作り・決まり）だけ。lib/db/migrate.ts が表を作るために読むので、DB の部品を import しない。
// 書く処理は lib/ml/probability-record-db.ts。
//
// 決まり（11/10・12/28 オーナー）:
// - 1 日・1 モデル・1 期間・1 銘柄につき、最初の記録だけを残す（INSERT OR IGNORE）。週次の作り直しで上書きしない
// - 期間は 10 日と 20 日。Classic と Physics の両方を同じ日から。日本株だけ
// - モデルが無い日の代わりの点数（heuristic）は確率ではないので残さない
// - その日の株価と特徴量がそろったかを、日ごとに「最初に行を書いた時」の状態で残す（complete / partial）。後でそろっても変えない
//   （Physics は業種の順位や市場の騰落も特徴量に使うので、一部の銘柄だけで計算した確率は、後で銘柄がそろっても正しくならない。12/28 オーナー）
// - 記録した時刻を残す。予測の日より後の株価が DB にもう入っていた時に書いた行は late_record = 1
// - 精度の確かめに使うのは、complete の日の late_record = 0 の行だけ（ML_PROBABILITY_ACCURACY_SELECT・usableForAccuracy）

export const ML_PROBABILITY_HORIZONS = [10, 20] as const

export const ML_PROBABILITY_FAMILY = { classic: 1, physics: 2 } as const
export type MlProbabilityFamily = keyof typeof ML_PROBABILITY_FAMILY

// 上昇・下落の意味（ラベル）。画面の見出しに出す（T5b）。Classic と Physics で違うので、2 つの大きさは比べられない。
// Classic: scripts/batch-ml-labels.ts（期間の中で一度でも +10%／−5% に届く。10 日・20 日とも同じ）
// Physics: scripts/batch-ml-short-labels.ts（10 日 +6%／−5%、20 日 +10%／−8%。先に反対側に届いたものは数えない）
export const ML_PROBABILITY_LABELS: Record<MlProbabilityFamily, Record<(typeof ML_PROBABILITY_HORIZONS)[number], { upPct: number; downPct: number; exclusive: boolean }>> = {
  classic: { 10: { upPct: 10, downPct: -5, exclusive: false }, 20: { upPct: 10, downPct: -5, exclusive: false } },
  physics: { 10: { upPct: 6, downPct: -5, exclusive: true }, 20: { upPct: 10, downPct: -8, exclusive: true } },
}

export const ML_PROBABILITY_DDL = [
  `CREATE TABLE IF NOT EXISTS ml_probability_daily (
    as_of_date TEXT NOT NULL,
    model_family INTEGER NOT NULL,
    horizon_days INTEGER NOT NULL,
    ticker TEXT NOT NULL,
    up_prob_pm INTEGER NOT NULL,
    down_prob_pm INTEGER NOT NULL,
    recorded_at INTEGER NOT NULL,
    late_record INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (as_of_date, model_family, horizon_days, ticker)
  ) WITHOUT ROWID`,
  // status・price_expected・price_rows・feature_missing・first_recorded_at は、最初に行を書いた時の値のまま変えない
  `CREATE TABLE IF NOT EXISTS ml_probability_runs (
    as_of_date TEXT NOT NULL,
    model_family INTEGER NOT NULL,
    horizon_days INTEGER NOT NULL,
    status TEXT NOT NULL,
    up_model_name TEXT,
    down_model_name TEXT,
    price_expected INTEGER,
    price_rows INTEGER NOT NULL DEFAULT 0,
    feature_missing INTEGER NOT NULL DEFAULT 0,
    written_rows INTEGER NOT NULL DEFAULT 0,
    first_recorded_at INTEGER NOT NULL,
    last_recorded_at INTEGER NOT NULL,
    PRIMARY KEY (as_of_date, model_family, horizon_days)
  )`,
]

export type MlProbabilityRunStatus = 'complete' | 'partial' | 'no_model'

export type MlProbabilityCoverage = {
  // J-Quants がその日に返した株価の行の数（jquants_daily_coverage）。記録が無い日は null
  priceExpected: number | null
  // ohlcv_daily のその日の行の数
  priceRows: number
  // その日の株価があり、履歴が足りるのに特徴量が無い銘柄の数（run-ml-serving-fast と同じ数え方）
  featureMissing: number
}

// 株価が J-Quants の数だけそろい、特徴量の抜けが 0 の日だけ complete。ほかは partial（一部の銘柄だけで終わった日）
export function coverageStatus(coverage: MlProbabilityCoverage): Exclude<MlProbabilityRunStatus, 'no_model'> {
  const pricesComplete = coverage.priceExpected != null && coverage.priceExpected > 0 && coverage.priceRows >= coverage.priceExpected
  return pricesComplete && coverage.featureMissing === 0 ? 'complete' : 'partial'
}

// 0〜1 の確率を 1000 分率の整数にする。数でない・範囲の外は null（記録しない）
export function toPerMille(probability: number | null | undefined): number | null {
  if (probability == null || !Number.isFinite(probability) || probability < 0 || probability > 1) return null
  return Math.round(probability * 1000)
}

export type MlProbabilityScore = { ticker: string; up: number | null; down: number | null }

// 上昇・下落の両方がある銘柄だけを行にする（片方だけの行は作らない）
export function probabilityRows(scores: MlProbabilityScore[]): Array<{ ticker: string; upPm: number; downPm: number }> {
  const rows: Array<{ ticker: string; upPm: number; downPm: number }> = []
  const seen = new Set<string>()
  for (const score of scores) {
    const upPm = toPerMille(score.up)
    const downPm = toPerMille(score.down)
    if (upPm == null || downPm == null || seen.has(score.ticker)) continue
    seen.add(score.ticker)
    rows.push({ ticker: score.ticker, upPm, downPm })
  }
  return rows
}

// 確率を残してよい入力か: 特徴量と重みが学習と同じ数で、どれも数（Codex 12/30）。
// 数が違うと dot が短い方で切れて、確率らしい値でも中身が違う（学習も数が違う行は使わない: batch-ml-train.ts）
export function modelInputsUsable(vector: unknown, weights: unknown, featureCount: number): boolean {
  const full = (values: unknown) => Array.isArray(values) && values.length === featureCount
    && values.every((value) => typeof value === 'number' && Number.isFinite(value))
  return featureCount > 0 && full(vector) && full(weights)
}

export function isProbabilityHorizon(horizon: number): horizon is (typeof ML_PROBABILITY_HORIZONS)[number] {
  return (ML_PROBABILITY_HORIZONS as readonly number[]).includes(horizon)
}

// 精度の確かめに使える行か。最初に行を書いた時に株価と特徴量がそろっていた日（complete）で、
// 予測の日より後の株価が入る前に書いた行（late_record = 0）だけ。partial の日は、後から足した行も含めて丸ごと使わない
export function usableForAccuracy(row: { late_record: number; day_status: string }): boolean {
  return row.day_status === 'complete' && row.late_record === 0
}

// 精度の確かめ（後の PR）が読む行。usableForAccuracy と同じ決まりを SQL にしたもの。副問い合わせとして使う
export const ML_PROBABILITY_ACCURACY_SELECT = `SELECT d.as_of_date, d.model_family, d.horizon_days, d.ticker, d.up_prob_pm, d.down_prob_pm
  FROM ml_probability_daily d
  JOIN ml_probability_runs r
    ON r.as_of_date = d.as_of_date AND r.model_family = d.model_family AND r.horizon_days = d.horizon_days
  WHERE r.status = 'complete' AND d.late_record = 0`
