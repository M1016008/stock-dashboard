// 日経平均の詳しいページ（/indices/nk225）のために DB を読む。新しい表・定期処理・作り置きは作らない。
// 寄与（円）と公式の終値は、取り込みの表（index_constituent_daily・index_official_daily）から getIndexBreakdownSummary が読む。
// 表が無い・空の間（取り込みの前）も、ステージは固定の一覧（NIKKEI225_TICKERS）で出す。一覧の前日比は ohlcv_daily（J-Quants の株価）。
// 係数・除数・日経のファイルの中身は返さない。除外の決まりは lib/stage-distribution.ts のまま。
import { execAll, execGet } from '@/lib/db/client'
import { INDEX_BREAKDOWN_BASIS, INDEX_BREAKDOWN_INDEX_ID as ID } from '@/lib/index-breakdown/ddl'
import { INDEX_BREAKDOWN_NAME, INDEX_BREAKDOWN_NOTICE } from '@/lib/index-breakdown/notice'
import { NIKKEI225_TICKERS } from '@/lib/market-universe'
import { buildSectorStrength, stageOf, type Nk225Member, type Nk225Page, type StageDigits } from '@/lib/nk225-page'
export type { Nk225Page }
import { getIndexBreakdownSummary } from '@/lib/server/index-breakdown'
import { STAGE_DISTRIBUTION_AXES, isStageDistributionExcluded } from '@/lib/stage-distribution'

export const NK225_DATE = /^\d{4}-\d{2}-\d{2}$/
export const NK225_DAY_LOOKBACK = 30 // 日・前の日を探すのは 30 日前まで
const COLUMNS = STAGE_DISTRIBUTION_AXES.map((axis) => axis.column).join(', ')
const marks = (list: readonly string[]) => list.map(() => '?').join(', ')
const digitsOf = (row: Record<string, unknown> | undefined): StageDigits | null =>
  row ? STAGE_DISTRIBUTION_AXES.map((axis) => stageOf(row[axis.column])) : null

async function hasRows(table: string): Promise<boolean> {
  const found = await execGet<{ n: number }>(`SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?`, [table])
  if (!Number(found?.n)) return false
  return Boolean(await execGet(`SELECT 1 AS x FROM ${table} WHERE index_id = ? LIMIT 1`, [ID]))
}

/** date（過去日の表示）までの、いちばん新しい日。date が null なら最新 */
export async function getNk225Page(date: string | null, todayJst = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10)): Promise<Nk225Page> {
  const empty: Nk225Page = {
    status: 'no_data', name: INDEX_BREAKDOWN_NAME, date: null, previousDate: null, index: null, breakdownReady: false, cautions: [], members: [],
    sectors: [], sectorDays: 0, sources: { stagesAsOf: null, pricesAsOf: null, breakdownAsOf: null }, notice: INDEX_BREAKDOWN_NOTICE,
  }
  // 日は、構成銘柄の半分以上にステージがある、いちばん新しい日（日次の途中の日や、少しの銘柄だけの日を選ばない）。
  // 寄与はその日の行があるときだけ使う（取り込みが遅れた日は、古い日の寄与を混ぜずに「準備中」）
  const fixed: string[] = [...NIKKEI225_TICKERS]
  // 読む日は上の端から 30 日前まで（daily_snapshots は 2010 年からある。端が無いと開くたびに全部の日をまとめる）
  const dayOf = async (list: readonly string[], edge: string, inclusive: boolean) => (await execGet<{ d: string | null }>(
    `SELECT MAX(date) AS d FROM (SELECT date FROM daily_snapshots WHERE date ${inclusive ? '<=' : '<'} ? AND date >= date(?, '-${NK225_DAY_LOOKBACK} day')
     AND ticker IN (${marks(list)}) GROUP BY date HAVING COUNT(*) >= ?)`, [edge, edge, ...list, Math.ceil(list.length / 2)]))?.d ?? null
  const day = await dayOf(fixed, date ?? todayJst, true)
  if (!day) return empty
  const summary = (await hasRows('index_constituent_daily')) ? await getIndexBreakdownSummary(day) : null
  const breakdown = summary?.status === 'ok' && summary.date === day ? summary : null
  const points = new Map<string, number>()
  const returns = new Map<string, number | null>()
  let tickers = fixed
  if (breakdown) {
    const rows = await execAll<{ ticker: string; price: number | null; base_price: number | null; price_status: string; contribution_points: number | null }>(
      `SELECT ticker, price, base_price, price_status, contribution_points FROM index_constituent_daily WHERE index_id = ? AND date = ? AND basis = ?`,
      [ID, day, INDEX_BREAKDOWN_BASIS])
    tickers = rows.map((row) => row.ticker)
    for (const row of rows) {
      // 前の値が無い（no_base）・その日の株価が無く前の値のまま（carried）は、寄与を出せない銘柄にする（変わらずに数えない）
      if (row.price_status === 'no_base' || row.price_status === 'carried') continue
      points.set(row.ticker, Number(row.contribution_points ?? 0))
      returns.set(row.ticker, row.base_price ? (Number(row.price) / Number(row.base_price) - 1) * 100 : null)
    }
  }
  const previousDate = await dayOf(tickers, day, false)
  // 株価の前の営業日は株価の表から決める（ステージの前の日とは限らない。構成銘柄の半分以上に株価がある日）
  const previousPriceDate = breakdown ? null : (await execGet<{ d: string | null }>(
    `SELECT MAX(date) AS d FROM (SELECT date FROM ohlcv_daily WHERE ticker IN (${marks(tickers)}) AND date < ? AND date >= date(?, '-14 day')
     GROUP BY date HAVING COUNT(*) >= ?)`, [...tickers, day, day, Math.ceil(tickers.length / 2)]))?.d ?? null
  const cautions = breakdown ? [
    breakdown.sources.stale ? `係数が古い見込みです（係数 ${breakdown.sources.factorsAsOf ?? 'なし'}）。` : null,
    breakdown.quality.rebuildPendingFrom ? `${breakdown.quality.rebuildPendingFrom} からの作り直しが残っています。` : null,
    breakdown.quality.pendingReview !== null ? '係数の一覧が定期見直しの日でもないのに変わりました（要確認、まだ反映していません）。' : null,
  ].filter((text): text is string => text !== null) : []

  const info = new Map((await execAll<{ ticker: string; name: string | null; major: string | null; sector33: string | null }>(
    `SELECT u.ticker, u.name, c.major_category AS major, u.sector33_code AS sector33 FROM ticker_universe u
     LEFT JOIN stock_classification c ON c.ticker = u.ticker WHERE u.ticker IN (${marks(tickers)})`, tickers)).map((row) => [row.ticker, row]))
  const stageRows = async (on: string | null) => on ? new Map((await execAll<Record<string, unknown>>(
    `SELECT ticker, ${COLUMNS} FROM daily_snapshots WHERE date = ? AND ticker IN (${marks(tickers)})`, [on, ...tickers]))
    .map((row) => [String(row.ticker), row])) : new Map<string, Record<string, unknown>>()
  const today = await stageRows(day)
  const previous = await stageRows(previousDate)

  // 取り込みの前：一覧の前日比は J-Quants の株価（その日と、その前のいちばん近い日）
  let pricesAsOf: string | null = breakdown ? day : null
  if (!breakdown) {
    const closes = await execAll<{ ticker: string; date: string; close: number }>(
      `SELECT ticker, date, close FROM ohlcv_daily WHERE ticker IN (${marks(tickers)}) AND date <= ? AND date >= date(?, '-14 day') ORDER BY ticker, date DESC`,
      [...tickers, day, day])
    const byTicker = new Map<string, { date: string; close: number }[]>()
    for (const row of closes) byTicker.set(row.ticker, [...(byTicker.get(row.ticker) ?? []), row])
    for (const [ticker, list] of byTicker) {
      const base = list.find((row) => row.date === previousPriceDate)
      if (list[0]?.date !== day || !base || !(Number(base.close) > 0)) continue // 前の営業日の株価が無ければ出さない
      returns.set(ticker, (Number(list[0].close) / Number(base.close) - 1) * 100)
      pricesAsOf = day
    }
  }

  const members: Nk225Member[] = tickers.map((ticker) => {
    const row = info.get(ticker)
    return {
      ticker, name: row?.name ?? ticker, group: row?.major ?? '分類なし',
      digits: digitsOf(today.get(ticker)) ?? Array(6).fill(null), previousDigits: digitsOf(previous.get(ticker)),
      excluded: isStageDistributionExcluded(ticker, { sector33: row?.sector33 ?? null, class60: null }),
      points: points.get(ticker) ?? null, returnPct: returns.get(ticker) ?? null,
    }
  })

  // 業種：その日までの約 1 年＋1 か月（長い休みの分を足して 14 か月を読む）の日A（今の構成銘柄・今の 60 分類で計算）
  const counted = members.filter((member) => !member.excluded)
  const history = new Map<string, Map<string, number | null>>()
  const rows = await execAll<{ ticker: string; date: string; stage: number | null }>(
    `SELECT ticker, date, daily_a_stage AS stage FROM daily_snapshots WHERE date > date(?, '-14 month') AND date <= ? AND ticker IN (${marks(counted.map((m) => m.ticker))})`,
    [day, day, ...counted.map((member) => member.ticker)])
  for (const row of rows) {
    const map = history.get(row.date) ?? new Map()
    map.set(row.ticker, row.stage)
    history.set(row.date, map)
  }
  // 途中までしか作られていない日（数える銘柄の半分に足りない日）は、営業日に数えない
  for (const [on, map] of history) if (map.size < Math.ceil(counted.length / 2)) history.delete(on)
  const strength = buildSectorStrength(history, new Map(counted.map((member) => [member.ticker, member.group])), day)

  return {
    status: 'ok', name: INDEX_BREAKDOWN_NAME, date: day, previousDate,
    index: breakdown?.official ?? null, breakdownReady: Boolean(breakdown), cautions, members,
    sectors: strength.sectors, sectorDays: strength.days,
    sources: { stagesAsOf: today.size ? day : null, pricesAsOf, breakdownAsOf: summary?.status === 'ok' ? summary.date : null },
    notice: INDEX_BREAKDOWN_NOTICE,
  }
}
