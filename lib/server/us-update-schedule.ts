// 米国株の日次更新の時刻の枠、始めるかどうかの判断、遅れの知らせ（2026-12-30 オーナー決定 ②-6）。
//
// - 06:30 の回はやめた（Q1 A）。期待する日付の切り替え（06:30、us-data-freshness.ts）は変えない。
// - 07:30〜10:15 は 15 分おきの軽い確かめ。数銘柄だけ Tiingo に聞き、新しい日が無ければすぐ抜ける（Q2 c）。
// - 10:30 は確かめを飛ばして全銘柄を取りに行く最後の回。
// - 期待する日付の更新がもう終わっていれば、どの回もすぐ抜ける。
// - 11:30 に値が無ければ「届いていない」、13:30 に終わっていなければ「終わっていない」（Q3）。
// どれも JST の時計で決める（米国の夏時間・冬時間で枠は動かない）。

const JST_OFFSET_MS = 9 * 60 * 60 * 1000

export const US_UPDATE_LIGHT_CHECK_FIRST_MINUTE_JST = 7 * 60 + 30
export const US_UPDATE_LIGHT_CHECK_LAST_MINUTE_JST = 10 * 60 + 15
export const US_UPDATE_SLOT_INTERVAL_MINUTES = 15
export const US_UPDATE_FULL_RUN_MINUTE_JST = 10 * 60 + 30
export const US_UPDATE_NOT_ARRIVED_MINUTE_JST = 11 * 60 + 30
export const US_UPDATE_NOT_FINISHED_MINUTE_JST = 13 * 60 + 30
export const US_UPDATE_LIGHT_CHECK_SAMPLE_SIZE = 5
// launchd の Weekday（1=月 … 6=土）。JST の火〜土が、米国の月〜金の取引の分。
export const US_UPDATE_LAUNCHD_WEEKDAYS = [2, 3, 4, 5, 6] as const
export const US_UPDATE_SCHEDULE_TEXT = 'Tue-Sat 07:30-10:15 JST every 15 min (light check), 10:30 JST (full fetch)'
// 終わりの印（us_analytics_metadata）。
// - complete: 最後の段まで、どの段も失敗せずに終わった（価格の取得は partial のこともある）。13:30 の知らせはこれを見る。
// - done: complete で、価格の取得も complete（status=success）。これがあれば後の枠はすぐ抜ける。
//   partial のままなら done にしない。後の枠がまだ無い銘柄を聞き、10:30 の回がやり直す。
export const US_DAILY_UPDATE_COMPLETE_DATE_KEY = 'daily_update_complete_expected_date'
export const US_DAILY_UPDATE_COMPLETE_AT_KEY = 'daily_update_complete_at'
export const US_DAILY_UPDATE_DONE_DATE_KEY = 'daily_update_done_expected_date'
// - failed: 段が失敗した回（失敗しても先へ進んだ段・止まった段）。complete・done を消し、軽い枠は 10:30 まで待つ。
export const US_DAILY_UPDATE_FAILED_DATE_KEY = 'daily_update_failed_expected_date'
export const US_DAILY_UPDATE_FAILED_AT_KEY = 'daily_update_failed_at'
export const US_DAILY_UPDATE_FAILED_STAGES_KEY = 'daily_update_failed_stages'

export type UsUpdateRunMode = 'light' | 'full'
type Env = Record<string, string | undefined>

function jstMinuteOfDay(now: Date): number {
  const shifted = new Date(now.getTime() + JST_OFFSET_MS)
  return shifted.getUTCHours() * 60 + shifted.getUTCMinutes()
}

// YYYY-MM-DD の JST の日付の、その日の minute 分の時刻。
function jstInstant(date: string, minuteOfDay: number): Date {
  return new Date(Date.parse(`${date}T00:00:00Z`) + minuteOfDay * 60_000 - JST_OFFSET_MS)
}

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

export function usUpdateScheduleTimes(): Array<readonly [hour: number, minute: number]> {
  const times: Array<readonly [number, number]> = []
  for (
    let minute = US_UPDATE_LIGHT_CHECK_FIRST_MINUTE_JST;
    minute <= US_UPDATE_LIGHT_CHECK_LAST_MINUTE_JST;
    minute += US_UPDATE_SLOT_INTERVAL_MINUTES
  ) {
    times.push([Math.floor(minute / 60), minute % 60])
  }
  times.push([Math.floor(US_UPDATE_FULL_RUN_MINUTE_JST / 60), US_UPDATE_FULL_RUN_MINUTE_JST % 60])
  return times
}

// 回の形は始まった時刻で決める（launchd は 1 つの定義で全部の枠を回すため）。
// 10:30 より前は軽い確かめ、10:30 以降（寝ていて遅れて動いた回・手で動かした回も）は全銘柄。
// US_UPDATE_RUN_MODE=full|light で手で決められる。US_FORCE_* は終わりの印も見ずに回す。
export function usUpdateRunOptions(now: Date, env: Env = {}): { mode: UsUpdateRunMode; rerunWhenDone: boolean } {
  const forced = env.US_FORCE_OHLCV_REFRESH === '1' || env.US_FORCE_SNAPSHOT_REFRESH === '1'
  const configured = env.US_UPDATE_RUN_MODE?.trim()
  const mode: UsUpdateRunMode = configured === 'light' || configured === 'full'
    ? configured
    : forced || jstMinuteOfDay(now) >= US_UPDATE_FULL_RUN_MINUTE_JST ? 'full' : 'light'
  return { mode, rerunWhenDone: forced || env.US_UPDATE_RERUN_WHEN_DONE === '1' }
}

export type UsUpdateStartReason =
  | 'already_complete'
  | 'stage_failed_wait_1030'
  | 'full_slot'
  | 'downstream_pending'
  | 'heavy_ml_active'
  | 'no_sample'
  | 'tiingo_has_expected'
  | 'not_yet'

export type UsUpdateStartDecision = {
  action: 'run' | 'skip'
  reason: UsUpdateStartReason
  mode: UsUpdateRunMode
  expected: string
  checked: string[]
  found: string[]
  errors: number
}

export type UsUpdateStartDeps = {
  completion: () => Promise<{ completeExpectedDate: string | null; doneExpectedDate: string | null; failedExpectedDate: string | null }>
  // 期待する日付の価格の被覆（effective、%）。
  priceCoveragePct: (date: string) => Promise<number>
  // 前の取引日に行があり、期待する日の行がまだ無い銘柄（売買代金の大きい順）。
  staleSampleTickers: (expected: string, limit: number) => Promise<string[]>
  tiingoHasDate: (ticker: string, date: string) => Promise<boolean>
  heavyMlActive: () => boolean
}

export async function decideUsUpdateStart(
  input: { mode: UsUpdateRunMode; rerunWhenDone: boolean; expected: string; minimumCoveragePct: number },
  deps: UsUpdateStartDeps,
): Promise<UsUpdateStartDecision> {
  const result = (action: 'run' | 'skip', reason: UsUpdateStartReason, checked: string[] = [], found: string[] = [], errors = 0) => ({
    action, reason, mode: input.mode, expected: input.expected, checked, found, errors,
  })
  const reached = (date: string | null) => Boolean(date && date >= input.expected)
  const completion = input.rerunWhenDone
    ? { completeExpectedDate: null, doneExpectedDate: null, failedExpectedDate: null }
    : await deps.completion()
  if (reached(completion.doneExpectedDate)) return result('skip', 'already_complete')
  if (input.mode === 'full') return result('run', 'full_slot')
  // 段が失敗した日は、軽い枠で後ろの段を何度も回さない（1 日の全部の回は今と同じく多くて 10:30 の 1 回）。
  if (reached(completion.failedExpectedDate)) return result('skip', 'stage_failed_wait_1030')

  // 最後の段まで終わったが価格が partial の日は、後ろの段をやり直さない。まだ無い銘柄に新しい日が出たときだけ回す。
  const finishedPartial = reached(completion.completeExpectedDate)
  // 値はもう届いている（前の回が後ろの段で見送り・失敗した）。Tiingo に聞かずに後ろの段をやり直す。
  if (!finishedPartial && await deps.priceCoveragePct(input.expected) >= input.minimumCoveragePct) {
    return deps.heavyMlActive() ? result('skip', 'heavy_ml_active') : result('run', 'downstream_pending')
  }
  // 被覆の関所で見送った後も、まだ無い銘柄だけを聞くので、次の枠でやり直せる。
  const tickers = await deps.staleSampleTickers(input.expected, US_UPDATE_LIGHT_CHECK_SAMPLE_SIZE)
  if (tickers.length === 0) return finishedPartial ? result('skip', 'not_yet') : result('run', 'no_sample')
  const checked: string[] = []
  let errors = 0
  for (const ticker of tickers) {
    checked.push(ticker)
    try {
      if (await deps.tiingoHasDate(ticker, input.expected)) return result('run', 'tiingo_has_expected', checked, [ticker], errors)
    } catch {
      // 回数の上限や通信の失敗は「まだ」と同じに扱う。10:30 の回が最後に取りに行く。
      errors += 1
    }
  }
  return result('skip', 'not_yet', checked, [], errors)
}

// 「US OHLCV complete:」「US latest update complete:」とは別の行にする（配置の証明や手順書が読む行を変えない）。
export function formatUsUpdateStartLine(decision: UsUpdateStartDecision): string {
  return `US latest update check: mode=${decision.mode}, expected=${decision.expected}, `
    + `action=${decision.action}, reason=${decision.reason}, checked=${decision.checked.join('/') || '-'}, `
    + `found=${decision.found.join('/') || '-'}, errors=${decision.errors}`
}

export type UsDailyUpdateMarkerPlan = { write: Array<[key: string, value: string]>; remove: string[] }

// 段が失敗した回: その日の complete・done を消し、失敗の印を書く。
export function usDailyUpdateFailedPlan(expected: string, failedStages: readonly string[], now: Date): UsDailyUpdateMarkerPlan {
  return {
    write: [
      [US_DAILY_UPDATE_FAILED_DATE_KEY, expected],
      [US_DAILY_UPDATE_FAILED_AT_KEY, now.toISOString()],
      [US_DAILY_UPDATE_FAILED_STAGES_KEY, failedStages.join(',')],
    ],
    remove: [US_DAILY_UPDATE_COMPLETE_DATE_KEY, US_DAILY_UPDATE_COMPLETE_AT_KEY, US_DAILY_UPDATE_DONE_DATE_KEY],
  }
}

// 回の出口（lock を放す直前）: 段が失敗していて、まだ印を書いていなければ失敗の印を書く。
// 失敗の後の早い return（重い ML・被覆の見送りなど）や例外でも、古い complete を残さない。
export function usDailyUpdateExitPlan(
  input: { expected: string; failedStages: readonly string[]; markersWritten: boolean; now: Date },
): UsDailyUpdateMarkerPlan | null {
  return input.failedStages.length > 0 && !input.markersWritten
    ? usDailyUpdateFailedPlan(input.expected, input.failedStages, input.now)
    : null
}

// 最後まで終わった回だけ、終わりの印を書き、失敗の印を消す。被覆の関所で見送った回・古い日付のまま進めた回・
// ML を飛ばした回は何も変えない（次の枠がやり直す）。価格の取得が partial なら done は書かない。
export function usDailyUpdateMarkerPlan(input: {
  expected: string
  finalOhlcv: string | null
  coveragePct: number
  minimumCoveragePct: number
  mlSkipped: boolean
  ohlcvComplete: boolean
  failedStages: readonly string[]
  now: Date
}): UsDailyUpdateMarkerPlan | null {
  if (input.failedStages.length > 0) return usDailyUpdateFailedPlan(input.expected, input.failedStages, input.now)
  if (!input.finalOhlcv || input.finalOhlcv < input.expected) return null
  if (input.coveragePct < input.minimumCoveragePct || input.mlSkipped) return null
  return {
    write: [
      [US_DAILY_UPDATE_COMPLETE_DATE_KEY, input.expected],
      [US_DAILY_UPDATE_COMPLETE_AT_KEY, input.now.toISOString()],
      ...(input.ohlcvComplete ? [[US_DAILY_UPDATE_DONE_DATE_KEY, input.expected] as [string, string]] : []),
    ],
    remove: [US_DAILY_UPDATE_FAILED_DATE_KEY, US_DAILY_UPDATE_FAILED_AT_KEY, US_DAILY_UPDATE_FAILED_STAGES_KEY],
  }
}

export type UsDailyUpdateState = 'complete' | 'pending' | 'not_arrived' | 'not_finished'
export type UsDailyUpdateNotice = '届いていない' | '終わっていない'

export type UsDailyUpdateStatus = {
  expected: string
  state: UsDailyUpdateState
  notice: UsDailyUpdateNotice | null
  priceArrived: boolean
  notArrived: boolean
  notFinished: boolean
  notArrivedAt: string
  notFinishedAt: string
  completedExpectedDate: string | null
  completedAt: string | null
}

// 期待する日付 D は、JST の D の翌日 06:30 から期待される。締め切りはその日の 11:30・13:30。
// 翌朝の 06:30 より前（まだ D が期待する日付のうち）も、締め切りを過ぎたままなら知らせを出し続ける。
export function usDailyUpdateStatus(input: {
  now: Date
  expected: string
  latestPriceDate: string | null
  priceCoveragePct: number | null
  minimumCoveragePct?: number
  completedExpectedDate: string | null
  completedAt?: string | null
}): UsDailyUpdateStatus {
  const dueDate = addDays(input.expected, 1)
  const notArrivedAt = jstInstant(dueDate, US_UPDATE_NOT_ARRIVED_MINUTE_JST)
  const notFinishedAt = jstInstant(dueDate, US_UPDATE_NOT_FINISHED_MINUTE_JST)
  const complete = Boolean(input.completedExpectedDate && input.completedExpectedDate >= input.expected)
  const priceArrived = Boolean(
    input.latestPriceDate
    && input.latestPriceDate >= input.expected
    && (input.priceCoveragePct ?? 0) >= (input.minimumCoveragePct ?? 95),
  )
  const notArrived = !complete && !priceArrived && input.now >= notArrivedAt
  const notFinished = !complete && input.now >= notFinishedAt
  // 13:30 を過ぎても値が届いていなければ、知らせは原因の「届いていない」にする（わざと）。notFinished も true で返す。
  const state: UsDailyUpdateState = complete ? 'complete' : notArrived ? 'not_arrived' : notFinished ? 'not_finished' : 'pending'
  return {
    expected: input.expected,
    state,
    notice: notArrived ? '届いていない' : notFinished ? '終わっていない' : null,
    priceArrived,
    notArrived,
    notFinished,
    notArrivedAt: notArrivedAt.toISOString(),
    notFinishedAt: notFinishedAt.toISOString(),
    completedExpectedDate: input.completedExpectedDate,
    completedAt: input.completedAt ?? null,
  }
}
