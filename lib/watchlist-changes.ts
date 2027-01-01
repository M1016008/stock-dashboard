// ウォッチリストの「変わった」の決め方（DB を読まない。画面と、後で日次の引けのレポートが使う）。
// 読み出しは lib/server/watchlist-changes.ts、API は app/api/watchlist/changes/route.ts。
// 決まり（オーナー 12/30 13:08、⑤-6）：ステージ・条件に新しく入った・急変 ±5%・決算 7 日以内。ML の変化は数えない。
// その種類の値の日が取引日と違う時は数えず「遅れ」にする（0 件と「まだ」を混ぜない）。決算は先の予定なので、取り込みの日では遅れにしない
// （米国株は取り込みの範囲と鮮度の確かめが通らない時に数えない。日本株の取り込みの古さは更新の帯が出す）。
import { getStageTransitionDirection, getStageTransitionTone } from '@/lib/hex-stage'
import { isValidTickerForMarket, normalizeTickerForMarket, type MarketCode } from '@/lib/markets'
import { STAGE_CODE_AXES, changedStageCodeAxes, isStageCode } from '@/lib/stage-transition-scanner'

/** 1 回に読む銘柄の上限。超えた分は読まず、truncated と全部の数を返す（黙って落とさない）。 */
export const WATCHLIST_CHANGES_MAX_TICKERS = 100
/** 急変の線：前日比が +5.00% 以上か −5.00% 以下（画面に出す小数 2 桁と同じ丸めで比べる）。 */
export const WATCHLIST_SURGE_PERCENT = 5
/** 決算の線：取引日から 0〜7 暦日（今の決算の一覧と同じく暦日で数える）。 */
export const WATCHLIST_EARNINGS_WINDOW_DAYS = 7

export type WatchlistArea = 'jp' | 'us'
export type WatchlistChangeKind = 'stage' | 'condition' | 'surge' | 'earnings'
export const WATCHLIST_CHANGE_KINDS: readonly WatchlistChangeKind[] = ['stage', 'condition', 'surge', 'earnings']

/** counted＝数えた／unchanged＝値は今日の分で、変わっていない／late＝値の日が取引日と違う／unavailable＝値が無い。 */
export type WatchlistSignalState = 'counted' | 'unchanged' | 'late' | 'unavailable'

/** 市場は area で受ける（market は日本株の画面では市場区分の絞りの意味なので使わない）。読めない値は null。 */
export function parseWatchlistArea(value: string | null): WatchlistArea | null {
  if (value == null || value === '') return 'jp'
  return value === 'jp' || value === 'us' ? value : null
}

export function watchlistAreaMarket(area: WatchlistArea): MarketCode {
  return area === 'us' ? 'US' : 'JP'
}

export interface ParsedWatchlistTickers {
  /** 読めた銘柄（重複を除き、登録した順）。上限を超えた分は入らない。 */
  tickers: string[]
  /** 読めなかった値（そのまま返す。画面が「読めない銘柄」と出す）。 */
  invalid: string[]
  /** 読めた銘柄の全部の数（上限で切る前）。 */
  requestedCount: number
  truncated: boolean
}

export function parseWatchlistTickers(raw: string | null, market: MarketCode): ParsedWatchlistTickers {
  const seen = new Set<string>()
  const valid: string[] = []
  const invalid: string[] = []
  for (const part of (raw ?? '').split(',')) {
    if (part.trim() === '') continue
    let ticker: string
    try {
      ticker = normalizeTickerForMarket(part, market)
    } catch {
      invalid.push(part.trim())
      continue
    }
    if (!isValidTickerForMarket(ticker, market)) {
      invalid.push(part.trim())
      continue
    }
    const key = ticker.toUpperCase()
    if (seen.has(key)) continue
    seen.add(key)
    valid.push(market === 'JP' ? key : ticker)
  }
  return {
    tickers: valid.slice(0, WATCHLIST_CHANGES_MAX_TICKERS),
    invalid,
    requestedCount: valid.length,
    truncated: valid.length > WATCHLIST_CHANGES_MAX_TICKERS,
  }
}

/** 6 本の値（日A 日B 週A 週B 月A 月B の順）から 6 桁を作る。1 つでも無ければ null。 */
export function stageCodeFromDigits(digits: ReadonlyArray<number | null | undefined>): string | null {
  if (digits.length !== STAGE_CODE_AXES.length) return null
  const code = digits.map((digit) => (digit == null ? '' : String(digit))).join('')
  return isStageCode(code) ? code : null
}

export type StageCodeChangeDirection = 'improved' | 'worsened' | 'mixed' | 'unchanged'

export interface StageCodeChange {
  /** 変わった桁の位置（0 = 日A … 5 = 月B）。 */
  changed: number[]
  direction: StageCodeChangeDirection
  /** 良くなった側で、どれかの桁が 1 に入った。 */
  enteredOne: boolean
  /** 悪くなった側で、どれかの桁が 4 に入った。 */
  enteredFour: boolean
}

/**
 * 前の 6 桁と今の 6 桁から、変わった桁と向きを返す。どちらかが 6 桁でなければ null。
 * 向きは lib/hex-stage.ts の遷移の決まり（隣りの表と、飛び越しは強さの差）を桁ごとに見て、
 * 良くなった桁と悪くなった桁が両方あれば「混在」（「今日」① の #227 summarizeTodayStageChanges と同じ考え）。
 */
export function classifyStageCodeChange(fromCode: string | null, toCode: string | null): StageCodeChange | null {
  if (fromCode == null || toCode == null || !isStageCode(fromCode) || !isStageCode(toCode)) return null
  const axes = changedStageCodeAxes(fromCode, toCode)
  if (axes.length === 0) return { changed: [], direction: 'unchanged', enteredOne: false, enteredFour: false }
  const tones = axes.map((axis) => getStageTransitionTone(getStageTransitionDirection(axis.from, axis.to)))
  const better = tones.filter((tone) => tone === 'up').length
  const worse = tones.filter((tone) => tone === 'down').length
  const direction: StageCodeChangeDirection = better > 0 && worse > 0 ? 'mixed' : better > 0 ? 'improved' : 'worsened'
  return {
    changed: axes.map((axis) => STAGE_CODE_AXES.findIndex((entry) => entry.key === axis.key)),
    direction,
    enteredOne: direction === 'improved' && axes.some((axis) => axis.to === 1),
    enteredFour: direction === 'worsened' && axes.some((axis) => axis.to === 4),
  }
}

function isIsoDate(value: string | null | undefined): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
}

/** from から to までの暦日（to が前なら負）。どちらかが日付でなければ null。 */
export function calendarDaysBetween(from: string | null, to: string | null): number | null {
  if (!isIsoDate(from) || !isIsoDate(to)) return null
  const start = Date.parse(`${from}T00:00:00Z`)
  const end = Date.parse(`${to}T00:00:00Z`)
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null
  return Math.round((end - start) / 86_400_000)
}

/** 前日比（%）が急変の線に当たるか。画面と同じ toFixed(2) で丸めてから比べる（「+5.00%」と出る値は入り、「+4.99%」は入らない）。 */
export function isWatchlistSurge(changePercent: number | null | undefined): boolean {
  if (changePercent == null || !Number.isFinite(changePercent)) return false
  return Math.abs(Number(changePercent.toFixed(2))) >= WATCHLIST_SURGE_PERCENT
}

export interface WatchlistKindInput {
  /** その市場の取引日（いちばん新しい株価の日）。 */
  tradeDate: string | null
  /** 6 ステージ。行が無ければ null。date はその行の日（取引日と違えば遅れ）。 */
  stage: { date: string | null; previousCode: string | null; currentCode: string | null } | null
  /**
   * 条件。available＝その市場で毎日当てはめている条件がある。
   * current＝全部の条件の最新の当てはめが取引日の分で、済んでいる。newHits＝取引日の当てはめで新しく入った数。
   */
  condition: { available: boolean; current: boolean; newHits: number }
  /** 決算。available＝予定の表を信じてよい（米国株は取り込みの範囲と鮮度の確かめが通った）。 */
  earnings: { available: boolean; nextDate: string | null }
  /** 前日比は画面が quote から渡す（WL1 は株価の計算を持たない）。priceDate はその値の日。 */
  price: { changePercent: number | null; priceDate: string | null }
}

export interface WatchlistKindResult {
  kinds: WatchlistChangeKind[]
  states: Record<WatchlistChangeKind, WatchlistSignalState>
  stageChange: StageCodeChange | null
  /** 取引日から決算までの暦日（予定が無い・読めない時は null）。 */
  earningsInDays: number | null
}

export function decideWatchlistChangeKinds(input: WatchlistKindInput): WatchlistKindResult {
  const tradeDate = isIsoDate(input.tradeDate) ? input.tradeDate : null
  const stageChange = input.stage ? classifyStageCodeChange(input.stage.previousCode, input.stage.currentCode) : null
  const stageState: WatchlistSignalState = (() => {
    if (!input.stage || input.stage.currentCode == null || tradeDate == null) return 'unavailable'
    if (input.stage.date !== tradeDate) return 'late'
    if (!stageChange) return 'unavailable'
    return stageChange.direction === 'unchanged' ? 'unchanged' : 'counted'
  })()
  const conditionState: WatchlistSignalState = !input.condition.available || tradeDate == null
    ? 'unavailable'
    : input.condition.newHits > 0 ? 'counted' : input.condition.current ? 'unchanged' : 'late'
  const surgeState: WatchlistSignalState = (() => {
    const { changePercent, priceDate } = input.price
    if (changePercent == null || !Number.isFinite(changePercent) || tradeDate == null) return 'unavailable'
    if (priceDate !== tradeDate) return 'late'
    return isWatchlistSurge(changePercent) ? 'counted' : 'unchanged'
  })()
  const earningsInDays = input.earnings.available ? calendarDaysBetween(tradeDate, input.earnings.nextDate) : null
  const earningsState: WatchlistSignalState = !input.earnings.available || tradeDate == null
    ? 'unavailable'
    : earningsInDays != null && earningsInDays >= 0 && earningsInDays <= WATCHLIST_EARNINGS_WINDOW_DAYS ? 'counted' : 'unchanged'
  const states: Record<WatchlistChangeKind, WatchlistSignalState> = {
    stage: stageState,
    condition: conditionState,
    surge: surgeState,
    earnings: earningsState,
  }
  return {
    kinds: WATCHLIST_CHANGE_KINDS.filter((kind) => states[kind] === 'counted'),
    states,
    stageChange,
    earningsInDays,
  }
}

// ---- API の返す形（lib/server/watchlist-changes.ts が作り、画面が読む） ----

export type WatchlistSourceStatus = 'ok' | 'running' | 'failed' | 'not_run' | 'unavailable'

/** 更新の帯（P5）が読む形：いつの値か・いつ済んだか・状態。 */
export interface WatchlistSource {
  status: WatchlistSourceStatus
  /** その値の日（取引日と比べる）。決算の予定は、最後に済んだ取り込みの日（日本株は日本の日付、米国株は米国の日付）。 */
  valueDate: string | null
  /** 済んだ時刻（unix 秒）。 */
  finishedAt: number | null
  reason: string | null
}

export type WatchlistConditionKind = 'saved_screening' | 'trigger'

export interface WatchlistConditionDefinition {
  kind: WatchlistConditionKind
  id: string
  name: string
  /** 今の版の最新の済んだ当てはめの日。まだ一度も済んでいなければ null。 */
  asOf: string | null
  /** 今の版の最新の当てはめ（済んだかを問わない。対象の日が新しい回、同じ日なら後の回）の状態。失敗・途中なら asOf は前の済んだ回の日のまま。
   *  古い日をやり直した回の失敗は出さない（画面が見せる日の値には関わらないため）。 */
  status: WatchlistSourceStatus
  /** 前回の当てはめが無い（保存した条件を直した後の初回）。この回は全部「続けて」で「新しく」が出ない。 */
  baseline: boolean
  /** 前回の当てはめの日（保存した条件だけ。前の営業日と違う時に「比べた日」として出す）。 */
  previousAsOf: string | null
}

export interface WatchlistConditionHit {
  kind: WatchlistConditionKind
  id: string
  name: string
  /** new＝新しく入った（保存した条件は NEW、条件トリガーは NEW・RE_ENTRY）／stay＝続けて。 */
  membership: 'new' | 'stay'
  asOf: string
}

export type WatchlistEarningsTimeBucket = 'before_open' | 'market_hours' | 'after_close' | 'unknown'

export interface WatchlistTickerChange {
  ticker: string
  /** 6 ステージ。その日に行が無い銘柄は null（「変わらない」にしない）。 */
  stage: { date: string; currentCode: string | null; previousDate: string | null; previousCode: string | null } | null
  conditions: WatchlistConditionHit[]
  /** 取引日以降の最初の決算の予定（timeBucket は米国株だけ）。予定の表を信じられない時は null（sources.earnings を見る）。 */
  nextEarnings: { date: string; timeBucket: WatchlistEarningsTimeBucket | null } | null
}

export interface WatchlistChangesResult {
  market: MarketCode
  /** その市場の取引日（いちばん新しい株価の日。米国株は米国の日付）。 */
  tradeDate: string | null
  stageDate: string | null
  previousStageDate: string | null
  sources: Record<'price' | 'stage' | 'conditions' | 'earnings' | 'ml', WatchlistSource>
  conditionDefinitions: WatchlistConditionDefinition[]
  /** 全部の条件に、取引日の済んだ当てはめがある（日本株だけ。取引日が無い時と米国株はいつも false）。状態は見ない。 */
  conditionsCurrent: boolean
  tickers: WatchlistTickerChange[]
}

/** API の 1 銘柄分と quote の前日比から、decideWatchlistChangeKinds の入力を作る（画面とレポートで同じ作り方にする）。 */
export function buildWatchlistKindInput(
  result: Pick<WatchlistChangesResult, 'tradeDate' | 'sources' | 'conditionDefinitions' | 'conditionsCurrent'>,
  change: WatchlistTickerChange,
  price: { changePercent: number | null; priceDate: string | null },
): WatchlistKindInput {
  return {
    tradeDate: result.tradeDate,
    stage: change.stage
      ? { date: change.stage.date, previousCode: change.stage.previousCode, currentCode: change.stage.currentCode }
      : null,
    condition: {
      available: result.sources.conditions.status !== 'unavailable' && result.conditionDefinitions.length > 0,
      current: result.conditionsCurrent,
      // 取引日の当てはめで新しく入ったものだけ（前の日の当てはめの NEW は数えない）。
      newHits: change.conditions.filter((hit) => hit.membership === 'new' && hit.asOf === result.tradeDate).length,
    },
    earnings: {
      available: result.sources.earnings.status !== 'unavailable',
      nextDate: change.nextEarnings?.date ?? null,
    },
    price,
  }
}

/**
 * 並び：変わった銘柄は「当たった種類の多い順 → 前日比の絶対値の大きい順」、変わらない銘柄は登録した順（計画 04 の WL1）。
 * 変わった銘柄の並びは日次の引けのレポートの監視の欄（lib/server/daily-close-report-core.ts:391）と同じ。
 * レポートは変わらない銘柄も前日比の順に並べるが、画面は登録した順のまま（そろえるかは WL4、⑤-29 で決める）。
 */
export function sortWatchlistRows<T extends { kinds: readonly WatchlistChangeKind[]; changePercent: number | null }>(
  rows: readonly T[],
): T[] {
  const indexed = rows.map((row, index) => ({ row, index }))
  const magnitude = (value: number | null) => (value != null && Number.isFinite(value) ? Math.abs(value) : -1)
  indexed.sort((a, b) => {
    const changedA = a.row.kinds.length > 0
    const changedB = b.row.kinds.length > 0
    if (changedA !== changedB) return changedA ? -1 : 1
    if (changedA) {
      if (a.row.kinds.length !== b.row.kinds.length) return b.row.kinds.length - a.row.kinds.length
      const diff = magnitude(b.row.changePercent) - magnitude(a.row.changePercent)
      if (diff !== 0) return diff
    }
    return a.index - b.index
  })
  return indexed.map((entry) => entry.row)
}
