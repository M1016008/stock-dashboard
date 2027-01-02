// lib/market-today.ts
// マーケットの画面の「日本株の今日の数」（計画 05 の M2）の数え方。DB を読まない（読み出しは lib/server/market-today.ts）。
// 対象は 6 ステージの分布と同じ：33 業種の「その他」・業種の無い銘柄・分割の補正が合わない 19 銘柄を除く（isStageDistributionExcluded）。
// 値はその日の観測で、売買のサインではない（オーナー 1/1）。

import { getStageTransitionDirection, getStageTransitionTone } from '@/lib/hex-stage'
import { countStagesByAxis, MARKET_HERO_AXES, type MarketHeroStageAxis } from '@/lib/market-hero'
import { changedStageCodeAxes, isStageCode } from '@/lib/stage-transition-scanner'
import { formatTodayDate } from '@/lib/today-status'

export const MARKET_TODAY_MA_KEYS = ['ma_5', 'ma_25', 'ma_75', 'ma_150', 'ma_300'] as const
export type MarketTodayMaKey = (typeof MARKET_TODAY_MA_KEYS)[number]
/** 6 桁の並びの上位の数（計画 05 の 1-3） */
export const MARKET_TODAY_TOP_CODES = 14
/** 52 週の高値・安値を比べるのに要る、前の 52 週の中の最少の取引日（上場して間もない銘柄は数えない） */
export const MARKET_TODAY_MIN_52W_SESSIONS = 200
/** 値上がり率・値下がり率の上位の数 */
export const MARKET_TODAY_MOVERS = 5

/** その日の 1 銘柄（除く銘柄はもう外してある） */
export type MarketTodayRow = {
  ticker: string
  close: number | null
  /** ステージの 6 桁（日A 日B 週A 週B 月A 月B）。どれかが無ければ null */
  code: string | null
  /** 6 本の線のステージ（同じ順、決まらない線は null）。内訳は線ごとに数える */
  stages: (number | null)[]
  ma: Record<MarketTodayMaKey, number | null>
}

export type MarketTodayExtremeRow = {
  ticker: string
  high: number | null
  low: number | null
  /** 前の 52 週（その日を含まない）の高値・安値と取引日の数 */
  priorHigh: number | null
  priorLow: number | null
  priorSessions: number
}

export type MarketMaShare = { above: number; counted: number; share: number | null }

export type MarketTodayBody = {
  status: 'ok'
  market: 'JP' | 'US'
  date: string
  previousDate: string | null
  /** 21 営業日前（移動平均線より上の割合の比べる日） */
  baseDate: string | null
  /** 5 営業日前（6 ステージの内訳の前週の比べる日） */
  weekDate: string | null
  /** 前の営業日の値が無いとき、その日（比べる日は null になる） */
  missingPreviousDate: string | null
  /** 前の日の 6 ステージの行がある日。前の日の行が丸ごと無ければ null（改善・悪化と並びの増減は「—」にする。Codex M3〜M6 1 周目） */
  previousSnapshotDate: string | null
  /** 数えた銘柄（除いた銘柄は入らない） */
  universe: number
  excluded: number
  breadth: { advances: number; declines: number; unchanged: number; unobserved: number }
  aboveMa: Record<MarketTodayMaKey, { today: MarketMaShare; previousDay: MarketMaShare | null; base: MarketMaShare | null }>
  highsLows: { newHighs: number; newLows: number; counted: number }
  /** 前の日の 6 ステージの行が丸ごと無い日は null（0 件と区別する。Codex M3〜M6 2 周目） */
  stageChanges: { improved: number; worsened: number; mixed: number; unchanged: number; uncounted: number } | null
  topCodes: Array<{ code: string; count: number; previousCount: number | null }>
  /** 6 本の線ごとのステージ 1〜6 の数（今日と 5 営業日前）。6 ステージの分布と同じ除き方で、daily_snapshots から数える */
  stageAxes: MarketHeroStageAxis[]
  /**
   * 値上がり率・値下がり率の上位の元（前の日と比べられる銘柄すべて）。下限は画面の ?floor= で変わるので、ここでは絞らない（M5）。
   * API では返さない（app/api/market/today/route.ts が既定の下限の上位だけにする）
   */
  moverPool: MarketTodayMover[]
  /** 33 業種ごとの日足A の上昇（1）−下降（4）（日本株だけ、M6）。米国株は空（業種の分け方を決めてから） */
  sectors: MarketSectorStage[]
}

export type MarketSectorStage = {
  code: string
  name: string
  /** 日足A のステージが決まった銘柄の数 */
  decided: number
  /** 上昇（1）の割合 − 下降（4）の割合（0〜1 の単位）。決まった銘柄が 0 なら null */
  spread: number | null
}

export type MarketTodayMover = {
  ticker: string
  name: string | null
  changePercent: number
  /** 6 桁。無ければ null */
  code: string | null
  /** その日の売買代金（終値×出来高。米国株は補正後）と、その日を入れた 20 営業日の平均（「今日」の下限と同じ式） */
  turnover: number | null
  avgTurnover: number | null
}

/** 銘柄ごとの売買代金（その日と 20 営業日の平均） */
export type MarketTodayTurnover = { turnover: number | null; avgTurnover: number | null }

export type MarketTodayResult =
  | MarketTodayBody
  | { status: 'no_data'; market: 'JP' | 'US'; requestedDate: string | null }

const finite = (value: number | null | undefined): number | null => (value != null && Number.isFinite(value) ? value : null)

/** 値上がり・値下がり・変わらず。前の日の終値が無い銘柄は unobserved。前の日の終値は ticker → 終値 */
export function countBreadth(today: readonly MarketTodayRow[], previousCloses: ReadonlyMap<string, number | null>): MarketTodayBody['breadth'] {
  const result = { advances: 0, declines: 0, unchanged: 0, unobserved: 0 }
  for (const row of today) {
    const close = finite(row.close)
    const before = finite(previousCloses.get(row.ticker))
    if (close == null || before == null || before <= 0) result.unobserved += 1
    else if (close > before) result.advances += 1
    else if (close < before) result.declines += 1
    else result.unchanged += 1
  }
  return result
}

/** 終値が移動平均線より上の割合。分母は終値と線の両方がある銘柄。線と同じ値は「上」に入れない */
export function maShare(rows: readonly MarketTodayRow[], key: MarketTodayMaKey): MarketMaShare {
  let above = 0
  let counted = 0
  for (const row of rows) {
    const close = finite(row.close)
    const ma = finite(row.ma[key])
    if (close == null || ma == null || ma <= 0) continue
    counted += 1
    if (close > ma) above += 1
  }
  return { above, counted, share: counted > 0 ? above / counted : null }
}

/** 52 週の新高値・新安値。その日の高値が前の 52 週の高値を超えた（安値は下回った）銘柄。前の取引日が少ない銘柄は数えない */
export function countHighsLows(rows: readonly MarketTodayExtremeRow[]): MarketTodayBody['highsLows'] {
  const result = { newHighs: 0, newLows: 0, counted: 0 }
  for (const row of rows) {
    const high = finite(row.high)
    const low = finite(row.low)
    const priorHigh = finite(row.priorHigh)
    const priorLow = finite(row.priorLow)
    if (row.priorSessions < MARKET_TODAY_MIN_52W_SESSIONS || high == null || low == null || priorHigh == null || priorLow == null) continue
    result.counted += 1
    if (high > priorHigh) result.newHighs += 1
    if (low < priorLow) result.newLows += 1
  }
  return result
}

/**
 * 6 桁の変わり方：改善・悪化・混在。決め方は「今日」① と同じ（lib/today-stage-changes.ts の summarizeTodayStageChanges：
 * 良くなった線と悪くなった線の両方があれば混在、良くなった線だけなら改善、ほかは悪化）。売買代金の下限はかけない。
 */
export function classifyStageChange(fromCode: string, toCode: string): 'improved' | 'worsened' | 'mixed' | 'unchanged' | null {
  if (!isStageCode(fromCode) || !isStageCode(toCode)) return null
  const axes = changedStageCodeAxes(fromCode, toCode)
  if (axes.length === 0) return 'unchanged'
  const better = axes.filter((axis) => getStageTransitionTone(getStageTransitionDirection(axis.from, axis.to)) === 'up').length
  if (better > 0 && better < axes.length) return 'mixed'
  return better > 0 ? 'improved' : 'worsened'
}

export function countStageChanges(today: readonly MarketTodayRow[], previous: ReadonlyMap<string, MarketTodayRow>): NonNullable<MarketTodayBody['stageChanges']> {
  const result = { improved: 0, worsened: 0, mixed: 0, unchanged: 0, uncounted: 0 }
  for (const row of today) {
    const before = previous.get(row.ticker)?.code
    const kind = row.code && before ? classifyStageChange(before, row.code) : null
    if (kind == null) result.uncounted += 1
    else result[kind] += 1
  }
  return result
}

/** 6 桁の並びの上位（数の多い順、同じ数は並びの字の順）。前の日の数も付ける */
export function topStageCodes(today: readonly MarketTodayRow[], previous: readonly MarketTodayRow[] | null, limit = MARKET_TODAY_TOP_CODES): MarketTodayBody['topCodes'] {
  const tally = (rows: readonly MarketTodayRow[]) => {
    const map = new Map<string, number>()
    for (const row of rows) if (row.code) map.set(row.code, (map.get(row.code) ?? 0) + 1)
    return map
  }
  const now = tally(today)
  const before = previous ? tally(previous) : null
  return [...now.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .slice(0, limit)
    .map(([code, count]) => ({ code, count, previousCount: before ? before.get(code) ?? 0 : null }))
}

/** 前の日と比べられる銘柄の前日比と売買代金。前の日の終値が無い・0 以下の銘柄は外す */
export function moverPoolOf(
  today: readonly MarketTodayRow[],
  previousCloses: ReadonlyMap<string, number | null>,
  names: ReadonlyMap<string, string | null>,
  turnovers: ReadonlyMap<string, MarketTodayTurnover>,
): MarketTodayMover[] {
  const rows: MarketTodayMover[] = []
  for (const row of today) {
    const close = finite(row.close)
    const before = finite(previousCloses.get(row.ticker))
    if (close == null || before == null || before <= 0) continue
    const money = turnovers.get(row.ticker)
    rows.push({
      ticker: row.ticker,
      name: names.get(row.ticker) ?? null,
      changePercent: (close / before - 1) * 100,
      code: row.code,
      turnover: finite(money?.turnover),
      avgTurnover: finite(money?.avgTurnover),
    })
  }
  return rows
}

export type MarketMovers = { up: MarketTodayMover[]; down: MarketTodayMover[]; eligible: number }

/**
 * 値上がり率・値下がり率の上位（オーナー 1/1：スクリーナーを呼ばず、今日の数と同じ読み出しから出す）。
 * 下限は 20 営業日の平均の売買代金（その日だけ売買が増えた小さな銘柄が下限をすり抜けないように。見本 05-market-v2 の 2 章）。
 * 平均が無い銘柄は入れない。同じ率なら銘柄コードの順。上がっていない銘柄は値上がりに入れない（下がりも同じ）。eligible は下限を満たす銘柄の数
 */
export function marketMovers(pool: readonly MarketTodayMover[], minAvgTurnover: number, limit = MARKET_TODAY_MOVERS): MarketMovers {
  const rows = pool.filter((row) => row.avgTurnover != null && row.avgTurnover >= minAvgTurnover)
  const byTicker = (a: MarketTodayMover, b: MarketTodayMover) => (a.ticker < b.ticker ? -1 : a.ticker > b.ticker ? 1 : 0)
  return {
    up: rows.filter((row) => row.changePercent > 0).sort((a, b) => b.changePercent - a.changePercent || byTicker(a, b)).slice(0, limit),
    down: rows.filter((row) => row.changePercent < 0).sort((a, b) => a.changePercent - b.changePercent || byTicker(a, b)).slice(0, limit),
    eligible: rows.length,
  }
}

/** 20 営業日の平均に対するその日の売買代金の倍。どちらかが無い・平均が 0 なら null */
export function turnoverRatio(row: Pick<MarketTodayMover, 'turnover' | 'avgTurnover'>): number | null {
  return row.turnover != null && row.avgTurnover != null && row.avgTurnover > 0 ? row.turnover / row.avgTurnover : null
}

/**
 * 33 業種ごとの日足A の上昇（1）−下降（4）。業種は ticker → { code, name }。業種の無い銘柄は数えない。
 * 並びは差の大きい順（無い業種は最後）、同じ差は業種コードの順
 */
export function sectorStagesOf(today: readonly MarketTodayRow[], sectors: ReadonlyMap<string, { code: string; name: string }>): MarketSectorStage[] {
  const tally = new Map<string, { name: string; decided: number; up: number; down: number }>()
  for (const row of today) {
    const sector = sectors.get(row.ticker)
    if (!sector) continue
    const entry = tally.get(sector.code) ?? { name: sector.name, decided: 0, up: 0, down: 0 }
    tally.set(sector.code, entry)
    // 日足A だけを見る（ほかの線が決まらない銘柄も数える。6 ステージの分布と同じ）
    const stage = row.stages[0]
    if (stage == null || !Number.isInteger(stage) || stage < 1 || stage > 6) continue
    entry.decided += 1
    if (stage === 1) entry.up += 1
    if (stage === 4) entry.down += 1
  }
  return [...tally.entries()]
    .map(([code, entry]) => ({ code, name: entry.name, decided: entry.decided, spread: entry.decided > 0 ? (entry.up - entry.down) / entry.decided : null }))
    .sort((a, b) => (b.spread ?? -Infinity) - (a.spread ?? -Infinity) || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0))
}

export type MarketComparisonDates = {
  previousDate: string | null
  weekDate: string | null
  baseDate: string | null
  /** 前の営業日の値が無いとき、その日（「前の営業日（…）の値が無い」と出す） */
  missingPreviousDate: string | null
}

/**
 * 比べる日（前の営業日・5 営業日前・21 営業日前）。休場を除いた暦で数え、その日の値が無ければ null（古い日と比べない。オーナー 1/1）。
 * previousTradingDate は日本株 getPreviousJpTradingDate・米国株 getPreviousUsTradingDate。available は値のある日
 */
export function marketComparisonDates(
  target: string,
  available: Iterable<string>,
  previousTradingDate: (date: string) => string | null,
  offsets: { week: number; base: number },
): MarketComparisonDates {
  const has = new Set(available)
  const expected: (string | null)[] = [target]
  for (let index = 1; index <= Math.max(offsets.week, offsets.base); index += 1) {
    const before = expected[index - 1]
    expected.push(before ? previousTradingDate(before) : null)
  }
  const pick = (index: number) => (expected[index] && has.has(expected[index]!) ? expected[index]! : null)
  const previousDate = pick(1)
  return { previousDate, weekDate: pick(offsets.week), baseDate: pick(offsets.base), missingPreviousDate: previousDate ? null : expected[1] }
}

/**
 * 前の日と比べられないときの理由。previousReason：前の営業日が丸ごと無い。
 * breadthReason：それに加え、前の営業日の行はあるが終値が 1 つも比べられない（0 件と区別する。Codex 前の営業日の直しの確かめ）
 */
export function marketCompareReasons(
  body: Pick<MarketTodayBody, 'previousDate' | 'missingPreviousDate' | 'breadth'> & { previousSnapshotDate?: string | null },
): { previousReason: string | null; breadthReason: string | null; lineReason: string | null } {
  const previousReason = body.previousDate ? null : previousMissingText(body.missingPreviousDate)
  const compared = body.breadth.advances + body.breadth.declines + body.breadth.unchanged
  const breadthReason = previousReason ?? (compared === 0 ? `前の営業日（${formatTodayDate(body.previousDate!)}）と比べられる終値が無い` : null)
  // 線より上の割合の前日差：前の営業日の終値はあっても、6 ステージ・線の行が無い日（米国株で起きうる）
  const lineReason = previousReason ?? (body.previousSnapshotDate ? null : `前の営業日（${formatTodayDate(body.previousDate!)}）の 6 ステージ・線の値が無い`)
  return { previousReason, breadthReason, lineReason }
}

/** 前の日の値が無いときの理由の文 */
export function previousMissingText(missingPreviousDate: string | null | undefined): string {
  return missingPreviousDate ? `前の営業日（${formatTodayDate(missingPreviousDate)}）の値が無い` : '前の日の値が無い'
}

/** 6 本の線ごとのステージの数（今日と 5 営業日前） */
export function stageAxesOf(today: readonly MarketTodayRow[], week: readonly MarketTodayRow[] | null): MarketHeroStageAxis[] {
  const now = countStagesByAxis(today.map((row) => row.stages))
  const before = week ? countStagesByAxis(week.map((row) => row.stages)) : null
  // 5 営業日前の行があっても、その線でステージが決まった銘柄が 0 なら、その線の前週は無いことにする（空の日と比べた差を出さない。④ 1/1）
  return MARKET_HERO_AXES.map((axis, index) => ({
    axis,
    today: now[index],
    week: before && before[index].some((count) => count > 0) ? before[index] : null,
  }))
}

export function buildMarketToday(input: {
  /** 既定は日本株。米国株（M4）も同じ数え方を使う */
  market?: 'JP' | 'US'
  date: string
  previousDate: string | null
  /** 前の営業日の値が無いとき、その日 */
  missingPreviousDate?: string | null
  baseDate: string | null
  weekDate?: string | null
  excluded: number
  today: readonly MarketTodayRow[]
  previous: readonly MarketTodayRow[] | null
  base: readonly MarketTodayRow[] | null
  /** 5 営業日前の行 */
  week?: readonly MarketTodayRow[] | null
  extremes: readonly MarketTodayExtremeRow[]
  /** 前の日の終値（ohlcv_daily）。無ければ前の日の snapshot の行の終値を使う */
  previousCloses?: ReadonlyMap<string, number | null>
  /** 銘柄名（上位の一覧に出す） */
  names?: ReadonlyMap<string, string | null>
  /** 売買代金（上位の下限と列に使う）。無い銘柄は下限を満たさない */
  turnovers?: ReadonlyMap<string, MarketTodayTurnover>
  /** 33 業種（日本株だけ）。無ければ業種の表は空 */
  sectors?: ReadonlyMap<string, { code: string; name: string }>
}): MarketTodayBody {
  // 行が 1 つも無い日（その日の 6 ステージが丸ごと欠けた）は、無い日として扱う。0 や増減にしない（Codex M3〜M6 1 周目）
  const previous = input.previous?.length ? input.previous : null
  const base = input.base?.length ? input.base : null
  const previousMap = new Map((previous ?? []).map((row) => [row.ticker, row]))
  // 前の日の行があっても 6 桁が 1 つも決まらない日（日次が途中で止まった日など）は、6 桁の比べる値が無いことにする（「+N」を出さない。④ 1/1）
  const previousCoded = previous?.some((row) => row.code != null) ? previous : null
  const previousCloses = input.previousCloses ?? new Map([...previousMap].map(([ticker, row]) => [ticker, row.close]))
  const aboveMa = Object.fromEntries(MARKET_TODAY_MA_KEYS.map((key) => [key, {
    today: maShare(input.today, key),
    previousDay: previous ? maShare(previous, key) : null,
    base: base ? maShare(base, key) : null,
  }])) as MarketTodayBody['aboveMa']
  return {
    status: 'ok',
    market: input.market ?? 'JP',
    date: input.date,
    previousDate: input.previousDate,
    baseDate: input.baseDate,
    // 5 営業日前の行が 1 つも無ければ（6 ステージの行が欠けた日）、前週は無いことにする
    weekDate: input.week?.length ? input.weekDate ?? null : null,
    previousSnapshotDate: previous ? input.previousDate : null,
    missingPreviousDate: input.missingPreviousDate ?? null,
    universe: input.today.length,
    excluded: input.excluded,
    breadth: countBreadth(input.today, previousCloses),
    aboveMa,
    highsLows: countHighsLows(input.extremes),
    stageChanges: previousCoded ? countStageChanges(input.today, previousMap) : null,
    topCodes: topStageCodes(input.today, previousCoded),
    stageAxes: stageAxesOf(input.today, input.week?.length ? input.week : null),
    sectors: input.sectors ? sectorStagesOf(input.today, input.sectors) : [],
    moverPool: input.previousDate ? moverPoolOf(input.today, previousCloses, input.names ?? new Map(), input.turnovers ?? new Map()) : [],
  }
}
