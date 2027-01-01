// 「今日」② 条件に当てはまった銘柄の形（見本 01-today.html の condBody）。DB は読まない（読むのは lib/server/today-conditions.ts）。
// 条件は「保存した条件」（統合スクリーナー、毎日の更新で当てはめる）と「条件トリガー」（毎日の回で当てはめる）の日本株だけ。
// 当てはめの計算・定期処理・保存した値は使うだけで変えない。

export type TodayConditionKind = 'saved' | 'trigger'
/** matched＝1 件以上、zero＝当てはめて 0 件、pending＝まだ当てはめていない（直した後・途中も）、failed＝最後の当てはめが失敗 */
export type TodayConditionState = 'matched' | 'zero' | 'pending' | 'failed'

export const TODAY_CONDITION_KIND_LABELS: Record<TodayConditionKind, string> = { saved: '保存した条件', trigger: '条件トリガー' }
/** 条件ごとに新しく当てはまった銘柄を何件まで出すか（残りは数と条件の画面への入口） */
export const TODAY_CONDITION_NEW_LIMIT = 5

export type TodayConditionStock = { ticker: string; name: string; code: string | null; changeRate: number | null }

export type TodayCondition = {
  id: string
  kind: TodayConditionKind
  name: string
  state: TodayConditionState
  /** 値の日（保存した条件は snapshot_date、条件トリガーは resolved_as_of）。まだ・失敗でも最後の行の日があれば入る */
  asOf: string | null
  /** 済んだ時刻（unix 秒）。帯の「済み」の時刻 */
  finishedAt: number | null
  /** 当てはまった数・そのうち新しく・続けて。まだ・失敗は null（0 にしない） */
  matched: number | null
  newCount: number | null
  stayCount: number | null
  /** 新しく当てはまった銘柄（コードの順に TODAY_CONDITION_NEW_LIMIT 件まで） */
  newStocks: TodayConditionStock[]
  /** まだ・失敗の理由 */
  reason: string | null
}

export type TodayConditions = {
  conditions: TodayCondition[]
  failed: boolean
  /** 当てはまった条件をまとめて、重なりを除いた銘柄の数（数えられなかったときは null・無い） */
  distinctMatched?: number | null
}

export type SavedEvaluationInput = {
  definitionVersion: number
  evaluation: { definitionVersion: number; status: string; matched: number; newCount: number; stayCount: number } | null
}
export type TriggerEvaluationInput = {
  evaluationVersion: number
  evaluation: { evaluationVersion: number; status: string; matched: number; newCount: number; hasPrevious: boolean } | null
}

type StateOf = Pick<TodayCondition, 'state' | 'matched' | 'newCount' | 'stayCount' | 'reason'>
const pending = (reason: string): StateOf => ({ state: 'pending', matched: null, newCount: null, stayCount: null, reason })
const failed = (): StateOf => ({ state: 'failed', matched: null, newCount: null, stayCount: null, reason: '最後の当てはめが失敗した' })
const counted = (matched: number, newCount: number): StateOf => ({
  state: matched > 0 ? 'matched' : 'zero', matched, newCount, stayCount: Math.max(0, matched - newCount), reason: null,
})

/** 保存した条件の最後の当てはめ（状態を問わずいちばん新しい行）から状態を決める */
export function savedConditionState(input: SavedEvaluationInput): StateOf {
  const e = input.evaluation
  if (!e) return pending('まだ当てはめていない')
  if (e.status === 'running') return pending('当てはめの途中')
  if (e.status !== 'completed') return failed()
  if (e.definitionVersion < input.definitionVersion) return pending('条件を直した後、まだ当てはめていない')
  return counted(e.matched, e.newCount)
}

/** 条件トリガーの最後の当てはめから状態を決める。前の当てはめが無い最初の回は、全部を「続けて」に数える（保存した条件と同じ） */
export function triggerConditionState(input: TriggerEvaluationInput): StateOf {
  const e = input.evaluation
  if (!e) return pending('まだ当てはめていない')
  if (e.status === 'RUNNING') return pending('当てはめの途中')
  if (e.status !== 'COMPLETED') return failed()
  if (e.evaluationVersion < input.evaluationVersion) return pending('条件を直した後、まだ当てはめていない')
  return counted(e.matched, e.hasPrevious ? e.newCount : 0)
}

/** 6 つのステージを「123456」に。決まらない桁は「-」、全部無ければ null */
export function todayConditionCode(stages: readonly (number | null | undefined)[]): string | null {
  const digits = stages.map((value) => (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 6 ? String(value) : '-'))
  return digits.every((digit) => digit === '-') ? null : digits.join('')
}

/** 前日比。どちらかが無い・前が 0 以下なら null */
export function todayConditionChangeRate(close: number | null, previousClose: number | null): number | null {
  if (close == null || previousClose == null || !Number.isFinite(close) || !Number.isFinite(previousClose) || previousClose <= 0) return null
  return close / previousClose - 1
}

export type TodayConditionsBandInput = { valueDate: string | null; finishedAt: number | null; noneReason: string }

/** 更新の帯の「条件の当てはめ」：数えられた条件のいちばん新しい値の日と、その日の最後に済んだ時刻 */
export function todayConditionsBand(data: TodayConditions | null): TodayConditionsBandInput {
  if (!data || data.failed) return { valueDate: null, finishedAt: null, noneReason: '読めなかった' }
  if (data.conditions.length === 0) return { valueDate: null, finishedAt: null, noneReason: '条件が無い' }
  const done = data.conditions.filter((item) => (item.state === 'matched' || item.state === 'zero') && item.asOf)
  if (done.length === 0) return { valueDate: null, finishedAt: null, noneReason: 'まだ当てはめていない' }
  const valueDate = done.reduce((latest, item) => (item.asOf! > latest ? item.asOf! : latest), done[0].asOf!)
  const times = done.filter((item) => item.asOf === valueDate && item.finishedAt != null).map((item) => item.finishedAt!)
  return { valueDate, finishedAt: times.length > 0 ? Math.max(...times) : null, noneReason: 'まだ当てはめていない' }
}

/** 条件の画面への入口 */
export const TODAY_CONDITION_HREFS: Record<TodayConditionKind, string> = { saved: '/explore/saved', trigger: '/explore/ma?view=trigger' }
