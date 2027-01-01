// lib/server/market-us-today.ts
// マーケットの米国株の「今日の市場」の箱（見本 05-market-v2、M4）の読み出し。今ある表（market_daily_snapshots・market_ohlcv_daily・
// market_universe）だけを読む。新しい表・書き込み・定期処理は無い。数え方は日本株と同じ lib/market-today.ts の buildMarketToday。
// - 対象は株だけ（「今日」の米国株と同じ loadUsTodayStockFilter：ETF・投信・ワラントなどを除く）。
// - 終値は COALESCE(adj_close, close)。移動平均線（ma_5〜ma_300）は scripts/build-us-snapshots.ts が補正後の終値で作るので、同じ基準で比べる。
// - 日は 6 ステージの最新の日（market_daily_snapshots）。前の日・5 営業日前・21 営業日前は SPY の取引日の並びで決める。
// - 52 週の高値・安値は補正後の高値・安値（COALESCE(adj_high, high)）で比べる。

import { execAll, execGet } from '@/lib/db/client'
import { buildMarketToday, MARKET_TODAY_MA_KEYS, marketComparisonDates, type MarketTodayExtremeRow, type MarketTodayResult, type MarketTodayRow } from '@/lib/market-today'
import { cachedMarketToday, MARKET_TODAY_BASE_OFFSET, MARKET_TODAY_WEEK_OFFSET, marketToday52wStart, turnoverWindowStart } from '@/lib/server/market-today'
import { getPreviousUsTradingDate } from '@/lib/server/us-data-freshness'
import { loadUsTodayStockFilter } from '@/lib/server/us-today-stock-only'

type UsSnapshotRow = {
  ticker: string
  close: number | null
  ma_5: number | null; ma_25: number | null; ma_75: number | null; ma_150: number | null; ma_300: number | null
  daily_a_stage: number | null; daily_b_stage: number | null; weekly_a_stage: number | null
  weekly_b_stage: number | null; monthly_a_stage: number | null; monthly_b_stage: number | null
}

const STAGE_COLUMNS = ['daily_a_stage', 'daily_b_stage', 'weekly_a_stage', 'weekly_b_stage', 'monthly_a_stage', 'monthly_b_stage'] as const
const num = (value: unknown): number | null => (value == null ? null : Number.isFinite(Number(value)) ? Number(value) : null)

function toRow(row: UsSnapshotRow): MarketTodayRow {
  const digits = STAGE_COLUMNS.map((column) => row[column])
  return {
    ticker: row.ticker,
    close: num(row.close),
    code: digits.every((value) => value != null && Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 6) ? digits.join('') : null,
    stages: digits.map((value) => (value == null ? null : Number(value))),
    ma: Object.fromEntries(MARKET_TODAY_MA_KEYS.map((key) => [key, num(row[key])])) as MarketTodayRow['ma'],
  }
}

async function loadDay(date: string): Promise<UsSnapshotRow[]> {
  return execAll<UsSnapshotRow>(
    `SELECT s.ticker, COALESCE(o.adj_close, o.close) AS close, ${MARKET_TODAY_MA_KEYS.map((key) => `s.${key}`).join(', ')}, ${STAGE_COLUMNS.map((column) => `s.${column}`).join(', ')}
       FROM market_daily_snapshots AS s
       LEFT JOIN market_ohlcv_daily AS o ON o.market = 'US' AND o.ticker = s.ticker AND o.date = s.date
      WHERE s.market = 'US' AND s.date = ?`,
    [date],
  )
}

async function loadExtremes(date: string, keep: (ticker: string) => boolean): Promise<MarketTodayExtremeRow[]> {
  // 前の 52 週は、その日の 6 ステージの行がある銘柄だけを、銘柄ごとの (market, ticker, date) の範囲で読む（日本株と同じ形）
  const [today, prior] = await Promise.all([
    execAll<{ ticker: string; high: number | null; low: number | null }>(
      `SELECT ticker, COALESCE(adj_high, high) AS high, COALESCE(adj_low, low) AS low FROM market_ohlcv_daily WHERE market = 'US' AND date = ?`,
      [date],
    ),
    execAll<{ ticker: string; prior_high: number | null; prior_low: number | null; sessions: number }>(
      `SELECT o.ticker, MAX(COALESCE(o.adj_high, o.high)) AS prior_high, MIN(COALESCE(o.adj_low, o.low)) AS prior_low, COUNT(*) AS sessions
         FROM market_ohlcv_daily AS o
        WHERE o.market = 'US'
          AND o.ticker IN (SELECT s.ticker FROM market_daily_snapshots AS s WHERE s.market = 'US' AND s.date = ?)
          AND o.date >= ? AND o.date < ?
        GROUP BY o.ticker`,
      [date, marketToday52wStart(date), date],
    ),
  ])
  const priorMap = new Map(prior.map((row) => [row.ticker, row]))
  return today.filter((row) => keep(row.ticker)).map((row) => {
    const before = priorMap.get(row.ticker)
    return {
      ticker: row.ticker,
      high: num(row.high),
      low: num(row.low),
      priorHigh: num(before?.prior_high),
      priorLow: num(before?.prior_low),
      priorSessions: Number(before?.sessions ?? 0),
    }
  })
}

/** date（米国の日付）までの、6 ステージのいちばん新しい日の数。null なら表のいちばん新しい日 */
export async function getUsMarketToday({ date }: { date: string | null }): Promise<MarketTodayResult> {
  const latest = await execGet<{ date: string | null }>(
    `SELECT MAX(date) AS date FROM market_daily_snapshots WHERE market = 'US' AND date <= ?`,
    [date ?? '9999-12-31'],
  )
  const target = latest?.date ?? null
  if (!target) return { status: 'no_data', market: 'US', requestedDate: date }
  // 値のある日は SPY の行で見る（欠けた日があっても 21 営業日前まで届くように 42 日読む）
  const dates = (await execAll<{ date: string }>(
    `SELECT date FROM market_ohlcv_daily WHERE market = 'US' AND ticker = 'SPY' AND date <= ? ORDER BY date DESC LIMIT ?`,
    [target, MARKET_TODAY_BASE_OFFSET * 2],
  )).map((row) => row.date)
  // 比べる日は休場を除いた暦（us-data-freshness）で決め、その日の SPY が無ければ比べない（さらに前の日と黙って比べない。オーナー 1/1）
  const { previousDate, weekDate, baseDate, missingPreviousDate } = marketComparisonDates(
    target, dates, getPreviousUsTradingDate, { week: MARKET_TODAY_WEEK_OFFSET, base: MARKET_TODAY_BASE_OFFSET },
  )

  const [filter, names] = await Promise.all([
    loadUsTodayStockFilter(),
    execAll<{ ticker: string; name: string | null }>(`SELECT ticker, name FROM market_universe WHERE market = 'US'`),
  ])
  const keep = (rows: UsSnapshotRow[]) => rows.filter((row) => filter.allows(row.ticker))
  const [todayRaw, previousRaw, weekRaw, baseRaw] = await Promise.all([
    loadDay(target),
    previousDate ? loadDay(previousDate) : Promise.resolve(null),
    weekDate ? loadDay(weekDate) : Promise.resolve(null),
    baseDate ? loadDay(baseDate) : Promise.resolve(null),
  ])
  const today = keep(todayRaw).map(toRow)
  const [extremes, previousCloses, turnovers] = await Promise.all([
    loadExtremes(target, (ticker) => filter.allows(ticker)),
    previousDate
      ? execAll<{ ticker: string; close: number | null }>(
        `SELECT ticker, COALESCE(adj_close, close) AS close FROM market_ohlcv_daily WHERE market = 'US' AND date = ?`,
        [previousDate],
      )
      : Promise.resolve([]),
    // 売買代金（ドル）：補正後の終値×補正後の出来高（/api/us/daily-close と同じ基準）。その日を入れた 20 営業日の平均。(market, date) の索引の範囲
    execAll<{ ticker: string; turnover: number | null; avg_turnover: number | null }>(
      `SELECT ticker,
              MAX(CASE WHEN date = ? THEN COALESCE(adj_close, close) * COALESCE(adj_volume, volume) END) AS turnover,
              AVG(COALESCE(adj_close, close) * COALESCE(adj_volume, volume)) AS avg_turnover
         FROM market_ohlcv_daily WHERE market = 'US' AND date >= ? AND date <= ? GROUP BY ticker`,
      [target, turnoverWindowStart(dates[0] === target ? dates : [target, ...dates]) ?? target, target],
    ),
  ])
  return buildMarketToday({
    market: 'US',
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
    previousCloses: new Map(previousCloses.map((row) => [row.ticker, num(row.close)])),
    names: new Map(names.map((row) => [row.ticker, row.name])),
    turnovers: new Map(turnovers.map((row) => [row.ticker, { turnover: num(row.turnover), avgTurnover: num(row.avg_turnover) }])),
  })
}

/** 同じ日の数は 10 分だけ手元に持つ（日本株と同じ。52 週の集計を開くたびに読まない） */
export async function getUsMarketTodayCached({ date }: { date: string | null }, now = Date.now()): Promise<MarketTodayResult> {
  return cachedMarketToday(`US:${date ?? 'latest'}`, () => getUsMarketToday({ date }), now)
}
