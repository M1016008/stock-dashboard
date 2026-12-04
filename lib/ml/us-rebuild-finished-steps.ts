// Proof that the full-history Classic labels and training already finished in a US rebuild shadow DB, so a restart
// of the rebuild may skip them (opt-in, us-rebuild plist only). Read-only queries.
import type { Client } from '@libsql/client'
import { ML_PRIMARY_HORIZONS } from '@/lib/backtest/ml-horizons'

export type FinishedClassicSteps = { labels: boolean; train: boolean; reasons: string[] }

type CountRow = { horizon_days: number; n: number; max_date: string | null }

function byHorizon(rows: CountRow[]): Map<number, CountRow> {
  return new Map(rows.map((row) => [Number(row.horizon_days), { ...row, n: Number(row.n) }]))
}

// Labels: a full-history label run copies every forward_extrema row of each horizon into ml_training_labels
// (scripts/batch-ml-labels.ts), so the run finished when, for every horizon, both tables have the same row count
// and the same last date. Training: for every horizon and direction, the newest logistic_regression_v1 model was
// trained on the full history (all_paged mode, extrema labels, the same start date) after the last label was written.
export async function finishedClassicSteps(client: Client, startDate: string): Promise<FinishedClassicSteps> {
  const reasons: string[] = []
  const extrema = byHorizon((await client.execute(
    'SELECT horizon_days, COUNT(*) AS n, MAX(date) AS max_date FROM forward_extrema GROUP BY horizon_days',
  )).rows as unknown as CountRow[])
  const labels = byHorizon((await client.execute(
    'SELECT horizon_days, COUNT(*) AS n, MAX(date) AS max_date FROM ml_training_labels GROUP BY horizon_days',
  )).rows as unknown as CountRow[])
  for (const horizon of ML_PRIMARY_HORIZONS) {
    const source = extrema.get(horizon)
    const copied = labels.get(horizon)
    if (!source || source.n === 0) reasons.push(`labels:h${horizon}:no_forward_extrema`)
    else if (!copied || copied.n !== source.n || copied.max_date !== source.max_date) {
      reasons.push(`labels:h${horizon}:${copied?.n ?? 0}/${source.n} rows, last ${copied?.max_date ?? '-'} vs ${source.max_date}`)
    }
  }
  const labelsFinished = reasons.length === 0

  const lastLabelWrite = Number((await client.execute('SELECT MAX(computed_at) AS t FROM ml_training_labels')).rows[0]?.t ?? 0)
  const models = (await client.execute(
    `SELECT direction, horizon_days, metrics_json, trained_at FROM ml_models
     WHERE model_type = 'logistic_regression_v1' ORDER BY trained_at DESC`,
  )).rows as unknown as Array<{ direction: string; horizon_days: number; metrics_json: string; trained_at: number }>
  const trainReasons: string[] = []
  for (const horizon of ML_PRIMARY_HORIZONS) {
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
      const fullHistory = (metrics.mode === 'all_paged_multi' || metrics.mode === 'all_paged')
        && metrics.labelSource === 'extrema'
        && metrics.trainStartDate === startDate
      if (!fullHistory) trainReasons.push(`train:h${horizon}:${direction}:not_full_history`)
      else if (!(Number(model.trained_at) >= lastLabelWrite && lastLabelWrite > 0)) {
        trainReasons.push(`train:h${horizon}:${direction}:trained_before_labels`)
      }
    }
  }
  return { labels: labelsFinished, train: labelsFinished && trainReasons.length === 0, reasons: [...reasons, ...trainReasons] }
}
