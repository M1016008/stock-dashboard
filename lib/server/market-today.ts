// lib/server/market-today.ts
// 「日本株の今日の数」（計画 05 の M2）の読み出し。今ある表（daily_snapshots・ohlcv_daily・ticker_universe・historical_universe）
// だけを読む。新しい表・書き込み・定期処理は無い。数え方は lib/market-today.ts。
// 読む行：その日・前の日・21 営業日前の daily_snapshots（date の索引）と同じ日の終値（主キー）、前の 52 週の高値・安値（date の索引の範囲）。

import { execAll } from '@/lib/db/client'
import { getPreviousJpTradingDate } from '@/lib/server/jp-market-calendar'
import {
  buildMarketToday,
  MARKET_TODAY_MA_KEYS,
  marketComparisonDates,
  type MarketTodayExtremeRow,
  type MarketTodayResult,
  type MarketTodayRow,
} from '@/lib/market-today'
import { isStageDistributionExcluded, type TickerClassification } from '@/lib/stage-distribution'

/** 21 営業日前（今日を 0 として 21 番目の日） */
export const MARKET_TODAY_BASE_OFFSET = 21
/** 5 営業日前（6 ステージの内訳の前週） */
export const MARKET_TODAY_WEEK_OFFSET = 5
/** 売買代金の平均の日数（その日を入れて 20 営業日。「今日」の下限と同じ） */
export const MARKET_TODAY_TURNOVER_SESSIONS = 20

/** 日の並び（新しい順）から、売買代金の平均の最初の日（20 営業日に足りなければいちばん古い日） */
export function turnoverWindowStart(dates: readonly string[]): string | null {
  return dates[MARKET_TODAY_TURNOVER_SESSIONS - 1] ?? dates.at(-1) ?? null
}

type SnapshotRow = {
  ticker: string
  close: number | null
  ma_5: number | null; ma_25: number | null; ma_75: number | null; ma_150: number | null; ma_300: number | null
  daily_a_stage: number | null; daily_b_stage: number | null; weekly_a_stage: number | null
  weekly_b_stage: number | null; monthly_a_stage: number | null; monthly_b_stage: number | null
}

const STAGE_COLUMNS = ['daily_a_stage', 'daily_b_stage', 'weekly_a_stage', 'weekly_b_stage', 'monthly_a_stage', 'monthly_b_stage'] as const

function stageCode(row: SnapshotRow): string | null {
  const digits = STAGE_COLUMNS.map((column) => row[column])
  return digits.every((value) => value != null && Number.isInteger(value) && value >= 1 && value <= 6) ? digits.join('') : null
}

async function loadClassifications(): Promise<{
  classes: Map<string, TickerClassification>
  names: Map<string, string | null>
  sectors: Map<string, { code: string; name: string }>
}> {
  // 6 ステージの分布の作り方（scripts/batch-stage-distribution.ts）と同じ：ticker_universe を先に、無い銘柄は historical_universe
  const rows = await execAll<{ ticker: string; sector33: string | null; sector33_name: string | null; name: string | null }>(`
    WITH tickers AS (SELECT ticker FROM ticker_universe UNION SELECT ticker FROM historical_universe)
    SELECT t.ticker AS ticker, COALESCE(tu.sector33_code, hu.sector33_code) AS sector33,
      COALESCE(NULLIF(tu.sector33_name, ''), NULLIF(hu.sector33_name, '')) AS sector33_name, COALESCE(tu.name, hu.name) AS name
    FROM tickers AS t
    LEFT JOIN ticker_universe AS tu ON tu.ticker = t.ticker
    LEFT JOIN historical_universe AS hu ON hu.ticker = t.ticker
  `)
  return {
    classes: new Map(rows.map((row) => [row.ticker, { sector33: row.sector33, class60: null }])),
    names: new Map(rows.map((row) => [row.ticker, row.name])),
    // 業種の表（M6）：33 業種のコードと名前。名前が無い行はコードを名前にする（除く銘柄はもう今日の行に入らない）
    sectors: new Map(rows.flatMap((row) => row.sector33 ? [[row.ticker, { code: row.sector33, name: row.sector33_name ?? row.sector33 }] as const] : [])),
  }
}

async function loadDay(date: string): Promise<SnapshotRow[]> {
  return execAll<SnapshotRow>(
    `SELECT snap.ticker, px.close, ${MARKET_TODAY_MA_KEYS.map((key) => `snap.${key}`).join(', ')}, ${STAGE_COLUMNS.map((column) => `snap.${column}`).join(', ')}
       FROM daily_snapshots AS snap
       LEFT JOIN ohlcv_daily AS px ON px.ticker = snap.ticker AND px.date = snap.date
      WHERE snap.date = ?`,
    [date],
  )
}

function toRow(row: SnapshotRow): MarketTodayRow {
  return {
    ticker: row.ticker,
    close: row.close == null ? null : Number(row.close),
    code: stageCode(row),
    stages: STAGE_COLUMNS.map((column) => (row[column] == null ? null : Number(row[column]))),
    ma: Object.fromEntries(MARKET_TODAY_MA_KEYS.map((key) => [key, row[key] == null ? null : Number(row[key])])) as MarketTodayRow['ma'],
  }
}

/** 52 週前の日（暦で 364 日前）。日付の字だけで計算する */
export function marketToday52wStart(date: string): string {
  const day = new Date(`${date}T00:00:00Z`)
  day.setUTCDate(day.getUTCDate() - 364)
  return day.toISOString().slice(0, 10)
}

async function loadExtremes(date: string, tickers: ReadonlySet<string>): Promise<MarketTodayExtremeRow[]> {
  // 前の 52 週は、その日の daily_snapshots にある銘柄だけを読む（上場をやめた銘柄の行を読まない。Codex M2 1 周目）。
  // 銘柄ごとに主キー (ticker, date) の範囲を読む形
  const [today, prior] = await Promise.all([
    execAll<{ ticker: string; high: number | null; low: number | null }>(`SELECT ticker, high, low FROM ohlcv_daily WHERE date = ?`, [date]),
    execAll<{ ticker: string; prior_high: number | null; prior_low: number | null; sessions: number }>(
      `SELECT px.ticker, MAX(px.high) AS prior_high, MIN(px.low) AS prior_low, COUNT(*) AS sessions
         FROM ohlcv_daily AS px
        WHERE px.ticker IN (SELECT snap.ticker FROM daily_snapshots AS snap WHERE snap.date = ?)
          AND px.date >= ? AND px.date < ?
        GROUP BY px.ticker`,
      [date, marketToday52wStart(date), date],
    ),
  ])
  const priorMap = new Map(prior.map((row) => [row.ticker, row]))
  return today
    .filter((row) => tickers.has(row.ticker))
    .map((row) => {
      const before = priorMap.get(row.ticker)
      return {
        ticker: row.ticker,
        high: row.high == null ? null : Number(row.high),
        low: row.low == null ? null : Number(row.low),
        priorHigh: before?.prior_high == null ? null : Number(before.prior_high),
        priorLow: before?.prior_low == null ? null : Number(before.prior_low),
        priorSessions: Number(before?.sessions ?? 0),
      }
    })
}

/**
 * date を指定したときは、その日まででいちばん新しい daily_snapshots の日（休日は前の営業日）。null なら表のいちばん新しい日。
 * 前の営業日・5・21 営業日前は休場を除いた暦（jp-market-calendar）で決め、その日の daily_snapshots が無ければ比べない（オーナー 1/1）。
 */
export async function getMarketToday({ date }: { date: string | null }): Promise<MarketTodayResult> {
  // 欠けた日があっても 21 営業日前まで届くように、日の並びは多めに読む（42 日）
  const dates = (await execAll<{ date: string }>(
    `SELECT DISTINCT date FROM daily_snapshots WHERE date <= ? ORDER BY date DESC LIMIT ?`,
    [date ?? '9999-12-31', MARKET_TODAY_BASE_OFFSET * 2],
  )).map((row) => row.date)
  const target = dates[0]
  if (!target) return { status: 'no_data', market: 'JP', requestedDate: date }
  // 比べる日は休場を除いた暦で決め、その日の行が無ければ比べない（さらに前の日と黙って比べない。オーナー 1/1）
  const { previousDate, weekDate, baseDate, missingPreviousDate } = marketComparisonDates(
    target, dates, getPreviousJpTradingDate, { week: MARKET_TODAY_WEEK_OFFSET, base: MARKET_TODAY_BASE_OFFSET },
  )

  const { classes: classifications, names, sectors } = await loadClassifications()
  const keep = (rows: SnapshotRow[]) => rows.filter((row) => !isStageDistributionExcluded(row.ticker, classifications.get(row.ticker)))
  const [todayRaw, previousRaw, baseRaw, weekRaw] = await Promise.all([
    loadDay(target),
    previousDate ? loadDay(previousDate) : Promise.resolve(null),
    baseDate ? loadDay(baseDate) : Promise.resolve(null),
    weekDate ? loadDay(weekDate) : Promise.resolve(null),
  ])
  const today = keep(todayRaw).map(toRow)
  const [extremes, previousCloses, turnovers] = await Promise.all([
    loadExtremes(target, new Set(today.map((row) => row.ticker))),
    // 値上がり・値下がりは、前の日の snapshot の有無と別に、前の日の終値で比べる（Codex M2 1 周目）
    previousDate
      ? execAll<{ ticker: string; close: number | null }>(`SELECT ticker, close FROM ohlcv_daily WHERE date = ?`, [previousDate])
      : Promise.resolve([]),
    // 売買代金：その日と、その日を入れた 20 営業日の平均（終値×出来高。lib/queries/stage-transition-scanner.ts の avg_turnover と同じ式）。date の索引の範囲
    execAll<{ ticker: string; turnover: number | null; avg_turnover: number | null }>(
      `SELECT ticker, MAX(CASE WHEN date = ? THEN close * volume END) AS turnover, AVG(close * volume) AS avg_turnover
         FROM ohlcv_daily WHERE date >= ? AND date <= ? GROUP BY ticker`,
      [target, turnoverWindowStart(dates) ?? target, target],
    ),
  ])
  return buildMarketToday({
    date: target,
    previousDate,
    missingPreviousDate,
    baseDate,
    weekDate,
    excluded: todayRaw.length - today.length,
    today,
    previous: previousRaw ? keep(previousRaw).map(toRow) : null,
    base: baseRaw ? keep(baseRaw).map(toRow) : null,
    week: weekRaw ? keep(weekRaw).map(toRow) : null,
    extremes,
    previousCloses: new Map(previousCloses.map((row) => [row.ticker, row.close == null ? null : Number(row.close)])),
    names,
    sectors,
    turnovers: new Map(turnovers.map((row) => [row.ticker, { turnover: num(row.turnover), avgTurnover: num(row.avg_turnover) }])),
  })
}

const num = (value: unknown): number | null => (value == null ? null : Number.isFinite(Number(value)) ? Number(value) : null)

type CacheEntry = { at: number; value: MarketTodayResult }
const CACHE_TTL_MS = 10 * 60 * 1000
const globalForMarketToday = globalThis as unknown as { marketTodayCache?: Map<string, CacheEntry> }

/**
 * 同じ日の数は 10 分だけ手元に持つ（52 週の集計を開くたびに読まない。Codex M2 1 周目）。
 * 持つのはこのプロセスの中だけで、書き込みは無い。日（date 引数）ごとに持ち、10 分を過ぎたら読み直す。
 */
export async function getMarketTodayCached({ date }: { date: string | null }, now = Date.now()): Promise<MarketTodayResult> {
  return cachedMarketToday(`JP:${date ?? 'latest'}`, () => getMarketToday({ date }), now)
}

/** 日本株・米国株で同じ持ち方（key は「市場:日」）。米国株は lib/server/market-us-today.ts が使う */
export async function cachedMarketToday(key: string, load: () => Promise<MarketTodayResult>, now = Date.now()): Promise<MarketTodayResult> {
  const cache = (globalForMarketToday.marketTodayCache ??= new Map())
  const hit = cache.get(key)
  if (hit && now - hit.at < CACHE_TTL_MS) return hit.value
  const value = await load()
  if (value.status !== 'ok') return value // まだ無い日は持たない（取り込みの後すぐ出るように）
  cache.set(key, { at: now, value })
  if (cache.size > 16) cache.delete(cache.keys().next().value!)
  return value
}
