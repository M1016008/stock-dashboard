// その日の 6 ステージの分布（計画書 (a) plan-stage-distribution-20261220.md）。
// daily_snapshots の 6 本の線のステージを、日 × 線 × (市場全体・業種) ごとに数える。株価は読まない。
// 数え方はここ（DB を読まない部分）にまとめ、scripts/batch-stage-distribution.ts が読み書きを受け持つ。

import { JP_SPLIT_EXCLUDED_TICKERS } from './research/discovery-period'

// 数え方を変えたら版を上げ、過去分を作り直す（basis 列に入る。古い版の行が混ざっていないかを画面の側で見分けられる）。
export const STAGE_DISTRIBUTION_BASIS = 'current_classification_v1'

// 過去分の処理の batch_runs の job_type。最後の過去分が success のときだけ、毎日の分が動き、画面も表を読む
// （流し直しの途中は、年ごとに古い行と新しい行が混ざるため）。
export const STAGE_DISTRIBUTION_BACKFILL_JOB_TYPE = 'stage_distribution_backfill'

// 表と索引。lib/db/migrate.ts と、作る処理（本番では SKIP_SCHEMA_ENSURE=1 で migrate が動かない）の両方が使う。
export const STAGE_DISTRIBUTION_DDL = [
  `CREATE TABLE IF NOT EXISTS stage_distribution_daily (
    market TEXT NOT NULL,
    date TEXT NOT NULL,
    axis TEXT NOT NULL,
    taxonomy TEXT NOT NULL,
    group_key TEXT NOT NULL,
    total INTEGER NOT NULL,
    s1 INTEGER NOT NULL,
    s2 INTEGER NOT NULL,
    s3 INTEGER NOT NULL,
    s4 INTEGER NOT NULL,
    s5 INTEGER NOT NULL,
    s6 INTEGER NOT NULL,
    unknown INTEGER NOT NULL,
    excluded INTEGER NOT NULL,
    basis TEXT NOT NULL,
    computed_at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY (market, date, axis, taxonomy, group_key)
  )`,
  `CREATE INDEX IF NOT EXISTS stage_distribution_series_idx
    ON stage_distribution_daily(market, taxonomy, group_key, axis, date)`,
] as const

export const STAGE_DISTRIBUTION_AXES = [
  { key: 'DA', column: 'daily_a_stage' },
  { key: 'DB', column: 'daily_b_stage' },
  { key: 'WA', column: 'weekly_a_stage' },
  { key: 'WB', column: 'weekly_b_stage' },
  { key: 'MA', column: 'monthly_a_stage' },
  { key: 'MB', column: 'monthly_b_stage' },
] as const

export type StageDistributionAxis = (typeof STAGE_DISTRIBUTION_AXES)[number]['key']

// sector33 は 33 業種（今の分類）。class60 は stock_classification の大分類（レポート「業種の回り方」で使う 60 分類）で、
// 読む口だけを用意している（STAGE_DISTRIBUTION_TAXONOMIES=sector33,class60 で足せる。既定は sector33 だけ）。
export const STAGE_DISTRIBUTION_TAXONOMIES = ['sector33', 'class60'] as const
export type StageDistributionTaxonomy = (typeof STAGE_DISTRIBUTION_TAXONOMIES)[number]
export const DEFAULT_STAGE_DISTRIBUTION_TAXONOMIES: readonly StageDistributionTaxonomy[] = ['sector33']

export const ALL_GROUP_KEY = 'all'
// 33 業種の「その他」（ETF・REIT など）。コードの無い銘柄と合わせて集計から除き、excluded に数える。
const SECTOR33_EXCLUDED_CODES = new Set(['9999'])
const SPLIT_EXCLUDED = new Set<string>(JP_SPLIT_EXCLUDED_TICKERS)

export type TickerClassification = { sector33: string | null; class60: string | null }

export type StageDistributionRow = {
  market: string
  date: string
  axis: StageDistributionAxis
  taxonomy: 'all' | StageDistributionTaxonomy
  groupKey: string
  total: number
  s1: number; s2: number; s3: number; s4: number; s5: number; s6: number
  unknown: number
  excluded: number
}

export function parseStageDistributionTaxonomies(value: string | undefined): StageDistributionTaxonomy[] {
  if (!value?.trim()) return [...DEFAULT_STAGE_DISTRIBUTION_TAXONOMIES]
  const names = [...new Set(value.split(',').map((name) => name.trim()).filter(Boolean))]
  for (const name of names) {
    if (!STAGE_DISTRIBUTION_TAXONOMIES.includes(name as StageDistributionTaxonomy)) throw new Error(`unknown stage distribution taxonomy: ${name}`)
  }
  return STAGE_DISTRIBUTION_TAXONOMIES.filter((name) => names.includes(name))
}

/** 集計に入れない銘柄: 分割の補正漏れの 19 銘柄と、33 業種のコードが無い・「その他」の銘柄。 */
export function isStageDistributionExcluded(ticker: string, classification: TickerClassification | undefined): boolean {
  const sector33 = classification?.sector33 ?? null
  return SPLIT_EXCLUDED.has(ticker) || sector33 == null || sector33 === '' || SECTOR33_EXCLUDED_CODES.has(sector33)
}

function groupKeyFor(taxonomy: StageDistributionTaxonomy, classification: TickerClassification | undefined): string | null {
  const value = taxonomy === 'sector33' ? classification?.sector33 : classification?.class60
  if (value == null || value === '') return null
  if (taxonomy === 'sector33' && SECTOR33_EXCLUDED_CODES.has(value)) return null
  return value
}

// 1 つの (日, 区分) の数: [total, excluded, 線ごとに s1..s6]。決まらない数は total から引いて出す。
const COUNTERS = 2 + STAGE_DISTRIBUTION_AXES.length * 6

export class StageDistributionAccumulator {
  private readonly byDate = new Map<string, Map<string, Int32Array>>()

  constructor(
    private readonly taxonomies: readonly StageDistributionTaxonomy[],
    private readonly classifications: ReadonlyMap<string, TickerClassification>,
  ) {}

  private counters(date: string, taxonomy: string, groupKey: string): Int32Array {
    let groups = this.byDate.get(date)
    if (!groups) { groups = new Map(); this.byDate.set(date, groups) }
    const id = `${taxonomy}\u0000${groupKey}`
    let counts = groups.get(id)
    if (!counts) { counts = new Int32Array(COUNTERS); groups.set(id, counts) }
    return counts
  }

  /** stages は STAGE_DISTRIBUTION_AXES の順。1〜6 以外（NULL を含む）は決まらない銘柄として数える。 */
  add(date: string, ticker: string, stages: ReadonlyArray<number | null>): void {
    const classification = this.classifications.get(ticker)
    const excluded = isStageDistributionExcluded(ticker, classification)
    const targets = [this.counters(date, 'all', ALL_GROUP_KEY)]
    for (const taxonomy of this.taxonomies) {
      const key = groupKeyFor(taxonomy, classification)
      if (key != null) targets.push(this.counters(date, taxonomy, key))
    }
    for (const counts of targets) {
      if (excluded) { counts[1] += 1; continue }
      counts[0] += 1
      stages.forEach((stage, axisIndex) => {
        if (stage != null && Number.isInteger(stage) && stage >= 1 && stage <= 6) counts[2 + axisIndex * 6 + stage - 1] += 1
      })
    }
  }

  dates(): string[] {
    return [...this.byDate.keys()].sort()
  }

  /** 1 日分の行（区分・線の順に並べる。比べるときに順番が揃うように）。 */
  rowsForDate(market: string, date: string): StageDistributionRow[] {
    const groups = this.byDate.get(date)
    if (!groups) return []
    const rows: StageDistributionRow[] = []
    for (const id of [...groups.keys()].sort()) {
      const [taxonomy, groupKey] = id.split('\u0000') as [StageDistributionRow['taxonomy'], string]
      const counts = groups.get(id)!
      STAGE_DISTRIBUTION_AXES.forEach((axis, axisIndex) => {
        const base = 2 + axisIndex * 6
        const stages = Array.from(counts.subarray(base, base + 6))
        rows.push({
          market, date, axis: axis.key, taxonomy, groupKey,
          total: counts[0],
          s1: stages[0], s2: stages[1], s3: stages[2], s4: stages[3], s5: stages[4], s6: stages[5],
          unknown: counts[0] - stages.reduce((sum, value) => sum + value, 0),
          excluded: counts[1],
        })
      })
    }
    return rows
  }
}

/** 保存した行と作った行が同じかを比べるための文字列（列の順は固定）。 */
export function stageDistributionRowsSignature(rows: readonly StageDistributionRow[]): string {
  return rows
    .map((row) => [row.taxonomy, row.groupKey, row.axis, row.total, row.s1, row.s2, row.s3, row.s4, row.s5, row.s6, row.unknown, row.excluded].join(','))
    .sort()
    .join('\n')
}
