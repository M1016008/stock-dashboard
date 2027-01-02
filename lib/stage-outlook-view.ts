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
