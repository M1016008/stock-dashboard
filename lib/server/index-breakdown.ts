// 日経平均の内訳の要点（設計書 7-1）を、ホームのために読む。PR B のくわしいページと API も、これを使う。
// 表がまだ無い（配置の後、道具を流すまで）ときは not_ready。係数と除数は返さない。日経のファイルそのものも返さない。
// 業種は 60 分類（stock_classification.major_category、今の分類で束ねる）。ステージは daily_snapshots の日足 A。
import { execAll, execGet } from '@/lib/db/client'
import { INDEX_BREAKDOWN_BASIS, INDEX_BREAKDOWN_INDEX_ID as ID } from '@/lib/index-breakdown/ddl'
import { listDifference, type ListDifference } from '@/lib/index-breakdown/membership'
import { INDEX_BREAKDOWN_NAME, INDEX_BREAKDOWN_NOTICE } from '@/lib/index-breakdown/notice'
import { isStageDistributionExcluded } from '@/lib/stage-distribution'

export interface Contributor { ticker: string; name: string; points: number; returnPct: number | null }
export interface SectorPoints { groupKey: string; groupName: string; members: number; points: number }
export interface StageCounts { s: [number, number, number, number, number, number]; unknown: number; excluded: number }

export type IndexBreakdownSummary =
  | { status: 'not_ready' | 'no_data'; indexId: string; name: string; notice: typeof INDEX_BREAKDOWN_NOTICE }
  | {
    status: 'ok'; indexId: string; name: string; date: string; previousDate: string
    official: { close: number; change: number; changePct: number } | null
    calc: { sumContribution: number; diffFromOfficial: number | null }
    breadth: { up: number; down: number; flat: number }
    topContributors: Contributor[]; bottomContributors: Contributor[]
    sectors: { top: SectorPoints[]; bottom: SectorPoints[] }
    stage: { axis: 'DA'; counts: StageCounts; previousDay: StageCounts | null }
    stageChanges: null // 良くなった・悪くなったの決まり（1-4）が決まるまで出さない
    quality: { members: number; carried: number; noBase: number; provisionalFactors: number; fixedListDifference: ListDifference; pendingReview: string | null; rebuildPendingFrom: string | null }
    sources: {
      pricesAsOf: string; stagesAsOf: string | null; constituentsAsOf: string | null; factorsAsOf: string | null; officialAsOf: string | null
      lastFetch: { status: string; at: number } | null; stale: boolean
    }
    notice: typeof INDEX_BREAKDOWN_NOTICE
  }

type Row = { ticker: string; price: number | null; base_price: number | null; price_status: string; contribution_points: number | null }

const base = { indexId: ID, name: INDEX_BREAKDOWN_NAME, notice: INDEX_BREAKDOWN_NOTICE }

async function stageCounts(date: string, tickers: string[], sector33: Map<string, string | null>): Promise<StageCounts | null> {
  const marks = tickers.map(() => '?').join(', ')
  const rows = await execAll<{ ticker: string; stage: number | null }>(
    `SELECT ticker, daily_a_stage AS stage FROM daily_snapshots WHERE date = ? AND ticker IN (${marks})`, [date, ...tickers])
  if (rows.length === 0) return null
  const stages = new Map(rows.map((row) => [row.ticker, row.stage]))
  const counts: StageCounts = { s: [0, 0, 0, 0, 0, 0], unknown: 0, excluded: 0 }
  for (const ticker of tickers) {
    if (isStageDistributionExcluded(ticker, { sector33: sector33.get(ticker) ?? null, class60: null })) { counts.excluded += 1; continue }
    const stage = Number(stages.get(ticker))
    if (Number.isInteger(stage) && stage >= 1 && stage <= 6) counts.s[stage - 1] += 1
    else counts.unknown += 1
  }
  return counts
}

/** date（過去日の表示）までの、いちばん新しい計算済みの日の要点。date が null なら最新。 */
export async function getIndexBreakdownSummary(date: string | null): Promise<IndexBreakdownSummary> {
  const table = await execGet<{ n: number }>(`SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'index_constituent_daily'`)
  if (!Number(table?.n)) return { status: 'not_ready', ...base }
  const latest = await execGet<{ date: string | null }>(`SELECT MAX(date) AS date FROM index_constituent_daily
    WHERE index_id = ? AND basis = ?${date ? ' AND date <= ?' : ''}`, date ? [ID, INDEX_BREAKDOWN_BASIS, date] : [ID, INDEX_BREAKDOWN_BASIS])
  const day = latest?.date
  if (!day) return { status: 'no_data', ...base }

  const rows = await execAll<Row>(`SELECT ticker, price, base_price, price_status, contribution_points FROM index_constituent_daily
    WHERE index_id = ? AND date = ? AND basis = ?`, [ID, day, INDEX_BREAKDOWN_BASIS])
  const officials = await execAll<{ date: string; close: number }>(`SELECT date, close FROM index_official_daily
    WHERE index_id = ? AND date <= ? ORDER BY date DESC LIMIT 2`, [ID, day])
  const previous = officials.find((row) => row.date < day)
  const todayOfficial = officials.find((row) => row.date === day)
  const tickers = rows.map((row) => row.ticker)
  const marks = tickers.map(() => '?').join(', ')
  const info = new Map((await execAll<{ ticker: string; name: string | null; major: string | null; sector33: string | null }>(
    `SELECT u.ticker, COALESCE(p.source_name, u.name) AS name, c.major_category AS major, u.sector33_code AS sector33
     FROM ticker_universe u LEFT JOIN stock_classification c ON c.ticker = u.ticker
     LEFT JOIN index_constituent_periods p ON p.index_id = ? AND p.ticker = u.ticker AND p.valid_from <= ? AND (p.valid_to IS NULL OR ? < p.valid_to)
     WHERE u.ticker IN (${marks})`, [ID, day, day, ...tickers])).map((row) => [row.ticker, row]))

  const priced = rows.filter((row) => row.price_status !== 'no_base')
  const sumContribution = priced.reduce((sum, row) => sum + Number(row.contribution_points ?? 0), 0)
  const computed = previous ? Number(previous.close) + sumContribution : null
  const contributors: Contributor[] = priced.map((row) => ({
    ticker: row.ticker, name: info.get(row.ticker)?.name ?? row.ticker, points: Number(row.contribution_points ?? 0),
    returnPct: row.base_price ? (Number(row.price) / Number(row.base_price) - 1) * 100 : null,
  }))
  const byPoints = [...contributors].sort((a, b) => b.points - a.points || a.ticker.localeCompare(b.ticker))
  const groups = new Map<string, SectorPoints>()
  for (const item of contributors) {
    const key = info.get(item.ticker)?.major ?? '分類なし'
    const group = groups.get(key) ?? { groupKey: key, groupName: key, members: 0, points: 0 }
    group.members += 1
    group.points += item.points
    groups.set(key, group)
  }
  const sectors = [...groups.values()].sort((a, b) => b.points - a.points || a.groupKey.localeCompare(b.groupKey))
  const sector33 = new Map(tickers.map((ticker) => [ticker, info.get(ticker)?.sector33 ?? null]))

  const periods = await execAll<{ ticker: string; valid_from: string; factor_basis: string }>(`SELECT ticker, valid_from, factor_basis
    FROM index_constituent_periods WHERE index_id = ? AND valid_from <= ? AND (valid_to IS NULL OR ? < valid_to)`, [ID, day, day])
  const fetches = await execAll<{ source_kind: string; status: string; requested_at: number; data_as_of: string | null; error: string | null }>(
    `SELECT source_kind, status, requested_at, data_as_of, error FROM index_source_fetches WHERE index_id = ? ORDER BY id DESC LIMIT 200`, [ID])
  const factorsAsOf = fetches.find((row) => row.source_kind.includes('factor') && ['success', 'unchanged'].includes(row.status))?.data_as_of ?? null
  const lastFactorFetch = fetches.find((row) => row.source_kind === 'factor_csv' || row.source_kind === 'manual_factor_csv' || row.source_kind === 'manual_effective_date')
  const rebuildPendingFrom = (await execGet<{ d: string | null }>(`SELECT MIN(data_as_of) AS d FROM index_source_fetches
    WHERE index_id = ? AND source_kind = 'rebuild_request' AND status = 'pending_review'`, [ID]))?.d ?? null
  const officialAsOf = (await execGet<{ date: string | null }>('SELECT MAX(date) AS date FROM index_official_daily WHERE index_id = ?', [ID]))?.date ?? null
  const stagesAsOf = (await execGet<{ date: string | null }>('SELECT MAX(date) AS date FROM daily_snapshots WHERE date <= ?', [day]))?.date ?? null
  const current = await stageCounts(day, tickers, sector33)

  return {
    status: 'ok', ...base, date: day, previousDate: previous?.date ?? day,
    official: todayOfficial && previous ? {
      close: Number(todayOfficial.close), change: Number(todayOfficial.close) - Number(previous.close),
      changePct: (Number(todayOfficial.close) / Number(previous.close) - 1) * 100,
    } : null,
    calc: { sumContribution, diffFromOfficial: todayOfficial && computed !== null ? computed - Number(todayOfficial.close) : null },
    breadth: {
      up: contributors.filter((item) => item.points > 0).length,
      down: contributors.filter((item) => item.points < 0).length,
      flat: contributors.filter((item) => item.points === 0).length,
    },
    topContributors: byPoints.slice(0, 3).filter((item) => item.points > 0),
    bottomContributors: byPoints.slice(-3).reverse().filter((item) => item.points < 0),
    sectors: { top: sectors.slice(0, 3), bottom: sectors.slice(-3).reverse() },
    stage: { axis: 'DA', counts: current ?? { s: [0, 0, 0, 0, 0, 0], unknown: tickers.length, excluded: 0 },
      previousDay: previous ? await stageCounts(previous.date, tickers, sector33) : null },
    stageChanges: null,
    quality: {
      members: rows.length, carried: rows.filter((row) => row.price_status === 'carried').length,
      noBase: rows.length - priced.length, provisionalFactors: periods.filter((row) => row.factor_basis === 'split_provisional').length,
      fixedListDifference: listDifference(periods.map((row) => row.ticker)),
      // 要確認の係数の CSV（定期見直しの日でも分割でもない変更）。足す・外す銘柄は取り込みの記録の文から
      pendingReview: lastFactorFetch?.status === 'pending_review' ? (lastFactorFetch.error ?? '') : null,
      rebuildPendingFrom, // 取り込みの記録の件数の上限とは別に読む
    },
    sources: {
      pricesAsOf: day, stagesAsOf, constituentsAsOf: periods.map((row) => row.valid_from).sort().at(-1) ?? null, factorsAsOf, officialAsOf,
      lastFetch: lastFactorFetch ? { status: lastFactorFetch.status, at: Number(lastFactorFetch.requested_at) } : null,
      stale: factorsAsOf === null || factorsAsOf < (previous?.date ?? day),
    },
  }
}
