// 「次の 6 ステージの見込み」の画面の形（見本 03 の案 A＋上に 10日後・20日後の帯）を、表の行から作るだけ。
// DB・定期処理は使わない（画面と試験から使う）。数え方は lib/stage-outlook.ts。

import type {
  StageOutlookDefinition,
  StageOutlookDirection,
  StageOutlookNextRow,
  StageOutlookReturnSummaryRow,
  StageOutlookSummaryRow,
} from '@/lib/stage-outlook'

/** 騰落率の分布（v2 のときだけ）。code はこのコードと 'ALL'（同じ定義・同じ期間の全部の場面） */
export interface StageOutlookDistributionRow {
  horizonDays: number
  code: StageOutlookReturnSummaryRow
  all: StageOutlookReturnSummaryRow
  /** 区間（bin）ごとの件数 */
  codeBins: { bin: number; n: number }[]
  allBins: { bin: number; n: number }[]
}

export type StageOutlookResponse =
  | {
      status: 'ready'; code: string
      /** 帯・次の 6 桁・山は、すべてこの版の数（v1 と v2 を混ぜない） */
      definition: StageOutlookDefinition
      baseline: StageOutlookBaselineRow[]; summary: StageOutlookSummaryRow[]; next: StageOutlookNextRow[]
      /** v2 のときだけ。v1 だけのときは null（山は「準備中」） */
      distribution: StageOutlookDistributionRow[] | null
    }
  | { status: 'not_ready'; code: string }
  | { status: 'undetermined'; code: string }

/** 全部のコードを足した件数（期間ごと）。帯の下の「比べる基準」の 1 行に使う */
export interface StageOutlookBaselineRow {
  horizonDays: number
  nUp: number
  nDown: number
}

export interface StageOutlookBaselineView {
  /** 全部のコードの上がった・下がったの割合（変わらずは入れない） */
  upShare: number
  downShare: number
  /** このコードの上がった割合と平均の差（ポイント）。画面に出す丸めた % どうしの差。データ不足の側がある・割合が無いときは null */
  diffPt: number | null
}

/** 比べる基準。全部のコードの件数が無ければ null。差は観測で、売買のサインではない */
export function buildStageOutlookBaseline(
  baseline: readonly StageOutlookBaselineRow[],
  view: StageOutlookHorizonView | null,
  horizonDays: number,
): StageOutlookBaselineView | null {
  const row = baseline.find((item) => item.horizonDays === horizonDays)
  const total = row ? row.nUp + row.nDown : 0
  if (!row || total <= 0) return null
  const upShare = row.nUp / total
  const comparable = view != null && view.up.share != null && !view.up.shortage && !view.down.shortage
  return {
    upShare,
    downShare: row.nDown / total,
    diffPt: comparable ? Math.round(view.up.share! * 100) - Math.round(upShare * 100) : null,
  }
}

/** データ不足の目安（それぞれの側で、50 件未満か 20 銘柄未満。12/20 オーナーの決定） */
export const STAGE_OUTLOOK_MIN_SCENES = 50
export const STAGE_OUTLOOK_MIN_TICKERS = 20
/** 行き先のコードは多い順に 8 つ＋その他 */
export const STAGE_OUTLOOK_TOP_CODES = 8

export interface StageOutlookSideView {
  direction: StageOutlookDirection
  n: number
  nTickers: number
  /** 上がった＋下がった（変わらずは入れない）の中の割合。場面が無ければ null */
  share: number | null
  /** データ不足の理由（足りていれば null） */
  shortage: string | null
  rows: { nextCode: string; n: number; nTickers: number; share: number }[]
  /** 9 つ目からの合計（銘柄の数は重なるので出さない）。無ければ null */
  other: { n: number; share: number } | null
}

export interface StageOutlookHorizonView {
  horizonDays: number
  /** 同じ 6 桁の場面（上がった＋下がった＋変わらず。除いた場面は入らない） */
  nScenes: number
  nDates: number
  nFlat: number
  nExcluded: number
  up: StageOutlookSideView
  down: StageOutlookSideView
}

export function stageOutlookShortage(n: number, nTickers: number): string | null {
  const reasons: string[] = []
  if (n < STAGE_OUTLOOK_MIN_SCENES) reasons.push(`${n.toLocaleString('ja-JP')} 件（${STAGE_OUTLOOK_MIN_SCENES} 件未満）`)
  if (nTickers < STAGE_OUTLOOK_MIN_TICKERS) reasons.push(`${nTickers.toLocaleString('ja-JP')} 銘柄（${STAGE_OUTLOOK_MIN_TICKERS} 銘柄未満）`)
  return reasons.length > 0 ? reasons.join('・') : null
}

function buildSide(
  direction: StageOutlookDirection,
  n: number,
  nTickers: number,
  total: number,
  next: readonly StageOutlookNextRow[],
): StageOutlookSideView {
  const sorted = next
    .filter((row) => row.direction === direction)
    .sort((a, b) => b.n - a.n || b.nTickers - a.nTickers || a.nextCode.localeCompare(b.nextCode))
  const share = (value: number) => (n > 0 ? value / n : 0)
  const top = sorted.slice(0, STAGE_OUTLOOK_TOP_CODES)
  const rest = sorted.slice(STAGE_OUTLOOK_TOP_CODES).reduce((sum, row) => sum + row.n, 0)
  return {
    direction,
    n,
    nTickers,
    share: total > 0 ? n / total : null,
    shortage: stageOutlookShortage(n, nTickers),
    rows: top.map((row) => ({ nextCode: row.nextCode, n: row.n, nTickers: row.nTickers, share: share(row.n) })),
    other: rest > 0 ? { n: rest, share: share(rest) } : null,
  }
}

/** その期間（10・20 日後）の形。その期間の行が無ければ null（同じコードの場面が無い） */
export function buildStageOutlookHorizon(
  summary: readonly StageOutlookSummaryRow[],
  next: readonly StageOutlookNextRow[],
  horizonDays: number,
): StageOutlookHorizonView | null {
  const row = summary.find((item) => item.horizonDays === horizonDays)
  if (!row) return null
  const total = row.nUp + row.nDown
  const rows = next.filter((item) => item.horizonDays === horizonDays)
  return {
    horizonDays,
    nScenes: total + row.nFlat,
    nDates: row.nDates,
    nFlat: row.nFlat,
    nExcluded: row.nExcluded,
    up: buildSide('up', row.nUp, row.nTickersUp, total, rows),
    down: buildSide('down', row.nDown, row.nTickersDown, total, rows),
  }
}

// ─── 騰落率の山（見本 06、v2 のときだけ） ───

/** 山のデータ不足（このコードの場面を上下に分けず全体で数える。帯と同じ 50 件・20 銘柄） */
export function stageOutlookDistributionShortage(row: { n: number; nTickers: number }): string | null {
  return stageOutlookShortage(row.n, row.nTickers)
}

export interface StageOutlookHistogramBar {
  /** 区間の下の端（%）。−30% 未満は null */
  lo: number | null
  /** 区間の上の端（%）。+30% 以上は null */
  hi: number | null
  /** その側の件数で割った割合（件数が違う 2 つを重ねるため） */
  codeShare: number
  allShare: number
}

/**
 * 区間（bin −31..30）を図の棒にする。step 1 は 62 本、step 2（狭い画面）は −30% 未満・2% きざみ 30 本・+30% 以上の 32 本
 * （2 つの区間の割合を足す）。件数が 0 の側は割合 0。
 */
export function buildStageOutlookHistogram(
  codeBins: readonly { bin: number; n: number }[],
  allBins: readonly { bin: number; n: number }[],
  step: 1 | 2,
): StageOutlookHistogramBar[] {
  const total = (bins: readonly { n: number }[]) => bins.reduce((sum, row) => sum + row.n, 0)
  const codeTotal = total(codeBins)
  const allTotal = total(allBins)
  const slot = (bin: number) => (bin < -30 ? 0 : bin >= 30 ? 1 + 60 / step : 1 + Math.floor((bin + 30) / step))
  const bars: StageOutlookHistogramBar[] = [{ lo: null, hi: -30, codeShare: 0, allShare: 0 }]
  for (let lo = -30; lo < 30; lo += step) bars.push({ lo, hi: lo + step, codeShare: 0, allShare: 0 })
  bars.push({ lo: 30, hi: null, codeShare: 0, allShare: 0 })
  for (const row of codeBins) if (codeTotal > 0) bars[slot(row.bin)].codeShare += row.n / codeTotal
  for (const row of allBins) if (allTotal > 0) bars[slot(row.bin)].allShare += row.n / allTotal
  return bars
}

/** 騰落率（%）の書き方。+1.7%・−4.0%・±0.0% */
export function formatStageOutlookReturn(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '—'
  const rounded = Math.round(value * 10) / 10
  return `${rounded > 0 ? '+' : rounded < 0 ? '−' : '±'}${Math.abs(rounded).toFixed(1)}%`
}
