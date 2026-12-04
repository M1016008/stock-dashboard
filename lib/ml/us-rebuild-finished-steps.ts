// Proof that the full-history Classic labels and training already finished in a US rebuild shadow DB, so a restart
// of the rebuild may skip them (opt-in, us-rebuild plist only). Read-only queries.
import type { Client } from '@libsql/client'
import { ML_PRIMARY_HORIZONS } from '@/lib/backtest/ml-horizons'

export type FinishedClassicSteps = { labels: boolean; train: boolean; reasons: string[] }

// The 14 models of one full-history run are written in one batch after the evaluate pass (scripts/batch-ml-train.ts).
const SAME_RUN_SECONDS = 60

// Labels: the shadow starts from a copy that may already hold label rows (same keys, older values), and
// scripts/batch-ml-labels.ts upserts (never deletes), so row counts alone prove nothing. A full-history label run
// (incremental_upsert=off) rewrites every forward_extrema row of each horizon with computed_at = now, and label rows
// are written only from forward_extrema. So the run finished on the final forward_extrema when, for every horizon, the
// label rows written at or after the last forward_extrema write are exactly as many as the forward_extrema rows (older
// leftover rows are what a completed run would leave too). Training: all 14 newest logistic_regression_v1 models come
// from one full-history multi-horizon run (all_paged_multi, extrema labels, the same start date, written within a
// minute of each other, with samples) that was written after the last label of these horizons.
export async function finishedClassicSteps(client: Client, startDate: string): Promise<FinishedClassicSteps> {
  const horizons = [...ML_PRIMARY_HORIZONS]
  const inHorizons = `horizon_days IN (${horizons.map(() => '?').join(', ')})`
  const reasons: string[] = []
  const extremaRows = (await client.execute({
    sql: `SELECT horizon_days, COUNT(*) AS n, MAX(computed_at) AS last_write FROM forward_extrema WHERE ${inHorizons} GROUP BY horizon_days`,
    args: horizons,
  })).rows as unknown as Array<{ horizon_days: number; n: number; last_write: number | null }>
  const extrema = new Map(extremaRows.map((row) => [Number(row.horizon_days), Number(row.n)]))
  const lastExtremaWrite = Math.max(0, ...extremaRows.map((row) => Number(row.last_write ?? 0)))
  const labelRows = (await client.execute({
    sql: `SELECT horizon_days, SUM(computed_at >= ?) AS fresh, MAX(computed_at) AS last_write
          FROM ml_training_labels WHERE ${inHorizons} GROUP BY horizon_days`,
    args: [lastExtremaWrite, ...horizons],
  })).rows as unknown as Array<{ horizon_days: number; fresh: number | null; last_write: number | null }>
  const fresh = new Map(labelRows.map((row) => [Number(row.horizon_days), Number(row.fresh ?? 0)]))
  const lastLabelWrite = Math.max(0, ...labelRows.map((row) => Number(row.last_write ?? 0)))
  if (lastExtremaWrite <= 0) reasons.push('labels:no_forward_extrema_write_time')
  for (const horizon of horizons) {
    const source = extrema.get(horizon) ?? 0
    const written = fresh.get(horizon) ?? 0
    if (source === 0) reasons.push(`labels:h${horizon}:no_forward_extrema`)
    else if (written !== source) reasons.push(`labels:h${horizon}:${written}/${source} rows written after forward_extrema`)
  }
  const labelsFinished = reasons.length === 0

  const models = (await client.execute(
    `SELECT direction, horizon_days, metrics_json, trained_at FROM ml_models
     WHERE model_type = 'logistic_regression_v1' ORDER BY trained_at DESC`,
  )).rows as unknown as Array<{ direction: string; horizon_days: number; metrics_json: string; trained_at: number }>
  const trainReasons: string[] = []
  const trainedAt: number[] = []
  for (const horizon of horizons) {
    for (const direction of ['up', 'down']) {
      const model = models.find((row) => Number(row.horizon_days) === horizon && row.direction === direction)
      if (!model) {
        trainReasons.push(`train:h${horizon}:${direction}:missing`)
        continue
      }
      let metrics: Record<string, unknown> = {}
      try {
        metrics = JSON.parse(model.metrics_json) as Record<string, unknown>
      } catch {
        // an unreadable metrics record is not a proof
      }
      trainedAt.push(Number(model.trained_at))
      const fullHistory = metrics.mode === 'all_paged_multi'
        && metrics.labelSource === 'extrema'
        && metrics.trainStartDate === startDate
        && Number(metrics.samples) > 0
      if (!fullHistory) trainReasons.push(`train:h${horizon}:${direction}:not_full_history`)
      else if (!(Number(model.trained_at) >= lastLabelWrite && lastLabelWrite > 0)) {
        trainReasons.push(`train:h${horizon}:${direction}:trained_before_labels`)
      }
    }
  }
  if (trainedAt.length > 0 && Math.max(...trainedAt) - Math.min(...trainedAt) > SAME_RUN_SECONDS) {
    trainReasons.push('train:models_from_different_runs')
  }
  return { labels: labelsFinished, train: labelsFinished && trainReasons.length === 0, reasons: [...reasons, ...trainReasons] }
}
