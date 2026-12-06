// Proof that the full-history Classic labels and training already finished in a US rebuild shadow DB, so a restart
// of the rebuild may skip them (opt-in, us-rebuild plist only). Read-only queries.
import type { Client } from '@libsql/client'
import { ML_PRIMARY_HORIZONS } from '@/lib/backtest/ml-horizons'

export type FinishedClassicSteps = { labels: boolean; train: boolean; reasons: string[] }

// US_FOUNDATION_CLASSIC_PROOF (us-rebuild fast6 plist, 2026-12-07): 'rebuild-log' takes the Classic labels and
// training as finished on the evidence of the rebuild log, which the restart block checks before it loads the plist
// (labels synced over all chunks, training 823/823 with one set of 14 models, candidates started, all in one run),
// instead of the shadow query below: its random reads over every forward_extrema key ran past 30 hours on 2026-12-05/06.
export type ClassicProofSource = 'shadow' | 'rebuild-log'

export function classicProofSource(env: Record<string, string | undefined>): ClassicProofSource {
  const raw = env.US_FOUNDATION_CLASSIC_PROOF?.trim()
  if (!raw) return 'shadow'
  if (raw === 'rebuild-log') return 'rebuild-log'
  throw new Error(`US_FOUNDATION_CLASSIC_PROOF must be unset or rebuild-log: ${raw}`)
}

// What the foundation does with the opt-in skip of the Classic labels/training: nothing asked ('redo'), asked but this
// run touched prices or forward_extrema ('ignored'), or keep them on the rebuild log or on the shadow proof.
export type ClassicSkipPlan = 'redo' | 'ignored' | 'rebuild-log' | 'shadow-proof'

export function classicSkipPlan(options: {
  labelsRequested: boolean
  trainRequested: boolean
  pricesUntouched: boolean
  keepExtrema: boolean
  source: ClassicProofSource
}): ClassicSkipPlan {
  if (!options.labelsRequested && !options.trainRequested) return 'redo'
  if (!options.pricesUntouched || !options.keepExtrema) return 'ignored'
  return options.source === 'rebuild-log' ? 'rebuild-log' : 'shadow-proof'
}

// Training is kept only together with the labels.
export function keptClassicSteps(
  labelsRequested: boolean,
  trainRequested: boolean,
  finished: { labels: boolean; train: boolean },
): { labels: boolean; train: boolean } {
  const labels = labelsRequested && finished.labels
  return { labels, train: trainRequested && labels && finished.train }
}

// The 14 models of one full-history run are written in one batch after the evaluate pass (scripts/batch-ml-train.ts),
// named ma_stage_<direction>_h<horizon>_<version> with one version per run.
const SAME_RUN_SECONDS = 2

// Labels: the shadow starts from a copy that may already hold label rows (same keys, older values), batch-ml-labels
// upserts (never deletes), and the full-history feature step also upserts label rows of its own (without a source).
// The label step (incremental_upsert=off here) rewrites the row of every forward_extrema key with
// label_json.source = 'forward_extrema' and computed_at = now. So it finished on the final forward_extrema when every
// forward_extrema key of the 7 horizons has a label row with that source written after the last forward_extrema write.
// Training: all 14 newest logistic_regression_v1 models are one full-history multi-horizon run (same version in the
// name, written within 2 seconds, all_paged_multi, extrema labels, the same start date, with samples), written after
// the last of those label rows.
export async function finishedClassicSteps(client: Client, startDate: string): Promise<FinishedClassicSteps> {
  const horizons = [...ML_PRIMARY_HORIZONS]
  const inHorizons = `horizon_days IN (${horizons.map(() => '?').join(', ')})`
  const reasons: string[] = []
  const extremaRows = (await client.execute({
    sql: `SELECT horizon_days, COUNT(*) AS n, MAX(computed_at) AS last_write, SUM(computed_at IS NULL) AS no_time
          FROM forward_extrema WHERE ${inHorizons} GROUP BY horizon_days`,
    args: horizons,
  })).rows as unknown as Array<{ horizon_days: number; n: number; last_write: number | null; no_time: number | null }>
  const extrema = new Map(extremaRows.map((row) => [Number(row.horizon_days), Number(row.n)]))
  const lastExtremaWrite = Math.max(0, ...extremaRows.map((row) => Number(row.last_write ?? 0)))
  if (extremaRows.some((row) => Number(row.no_time ?? 0) > 0)) reasons.push('labels:forward_extrema_without_write_time')
  if (lastExtremaWrite <= 0) reasons.push('labels:no_forward_extrema_write_time')
  const labelRows = (await client.execute({
    sql: `SELECT fe.horizon_days AS horizon_days,
                 SUM(l.computed_at > ? AND json_extract(l.label_json, '$.source') = 'forward_extrema') AS fresh,
                 MAX(l.computed_at) AS last_write
          FROM forward_extrema fe
          LEFT JOIN ml_training_labels l
            ON l.ticker = fe.ticker AND l.date = fe.date AND l.horizon_days = fe.horizon_days
          WHERE fe.${inHorizons}
          GROUP BY fe.horizon_days`,
    args: [lastExtremaWrite, ...horizons],
  })).rows as unknown as Array<{ horizon_days: number; fresh: number | null; last_write: number | null }>
  const fresh = new Map(labelRows.map((row) => [Number(row.horizon_days), Number(row.fresh ?? 0)]))
  const lastLabelWrite = Math.max(0, ...labelRows.map((row) => Number(row.last_write ?? 0)))
  for (const horizon of horizons) {
    const source = extrema.get(horizon) ?? 0
    const written = fresh.get(horizon) ?? 0
    if (source === 0) reasons.push(`labels:h${horizon}:no_forward_extrema`)
    else if (written !== source) reasons.push(`labels:h${horizon}:${written}/${source} keys labelled after forward_extrema`)
  }
  const labelsFinished = reasons.length === 0

  const models = (await client.execute(
    `SELECT model_name, direction, horizon_days, metrics_json, trained_at FROM ml_models
     WHERE model_type = 'logistic_regression_v1' ORDER BY trained_at DESC, model_name DESC`,
  )).rows as unknown as Array<{ model_name: string; direction: string; horizon_days: number; metrics_json: string; trained_at: number }>
  const trainReasons: string[] = []
  const trainedAt: number[] = []
  const versions = new Set<string>()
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
      const prefix = `ma_stage_${direction}_h${horizon}_`
      versions.add(String(model.model_name).startsWith(prefix) ? String(model.model_name).slice(prefix.length) : `?${model.model_name}`)
      const fullHistory = metrics.mode === 'all_paged_multi'
        && metrics.labelSource === 'extrema'
        && metrics.trainStartDate === startDate
        && Number(metrics.samples) > 0
      if (!fullHistory) trainReasons.push(`train:h${horizon}:${direction}:not_full_history`)
      else if (!(Number(model.trained_at) > lastLabelWrite && lastLabelWrite > 0)) {
        trainReasons.push(`train:h${horizon}:${direction}:trained_before_labels`)
      }
    }
  }
  if (versions.size > 1 || [...versions].some((version) => version.startsWith('?'))
    || (trainedAt.length > 0 && Math.max(...trainedAt) - Math.min(...trainedAt) > SAME_RUN_SECONDS)) {
    trainReasons.push('train:models_from_different_runs')
  }
  return { labels: labelsFinished, train: labelsFinished && trainReasons.length === 0, reasons: [...reasons, ...trainReasons] }
}
