// 「今日」の米国株（U-T2）：① の 6 ステージが変わった銘柄を株だけにする絞りと、本体 DB の日付・条件トリガーの数。
// ① の変化（P2）は分析用 DB を読むが、分析用 DB の ticker_universe には asset_type の列が無い
// （scripts/build-us-analytics-db.ts:379-393）。だから株かどうかは本体 DB の market_universe で決める。
// 決まりは米国株のホームの値動きの欄（app/us/page.tsx:180-191）と同じ。market_universe に行が無い銘柄も除く。
// オーナー 12/30 14:1x：米国株の「今日」の ① も株だけにし、除いた数を小さく出す（数えるのは P2 の excludedByFilter）。
import { execAll, execGet, type Args } from '@/lib/db/client'
import type { StageTransitionQueryExecutor } from '@/lib/queries/stage-transition-scanner'
import { usInvestableSymbolSql } from '@/lib/us-symbol-quality'

/** 試験では使い捨ての DB を渡す（形は「今日」の読み出しと同じ）。 */
export type UsTodayQueryExecutor = StageTransitionQueryExecutor

const defaultExecutor: UsTodayQueryExecutor = {
  all: (sql, args = []) => execAll(sql, args as Args),
  get: (sql, args = []) => execGet(sql, args as Args),
}

/** P2 の `onlyTickers` にそのまま渡す形。 */
export interface UsTodayStockFilter {
  allows(ticker: string): boolean
  /** 株として残る銘柄の数（1 以上。空の時は loadUsTodayStockFilter が投げる）。 */
  stockCount: number
}

/** 株の一覧が空。絞らずに出すと ETF が上に並ぶので、呼ぶ側は「読めなかった」にする（オーナー 12/30：U-T2 は P4 と必ず同じ配置）。 */
export class UsTodayStockListEmptyError extends Error {
  constructor() {
    super('market_universe に米国株の株の行が無い')
    this.name = 'UsTodayStockListEmptyError'
  }
}

/** 株だけの決まり（app/us/page.tsx:185-190 と同じ）。ETF・Mutual Fund と、5 文字以上で末尾 W・U・R（ワラント・ユニット・権利）を除く。 */
function usStockOnlySql(column: string): string {
  return `COALESCE(asset_type, 'Stock') = 'Stock'
    AND ${usInvestableSymbolSql(column)}
    AND NOT (LENGTH(${column}) >= 5 AND SUBSTR(${column}, -1, 1) IN ('W', 'U', 'R'))`
}

export async function loadUsTodayStockFilter(executor: UsTodayQueryExecutor = defaultExecutor): Promise<UsTodayStockFilter> {
  const rows = await executor.all<{ ticker: string }>(
    `SELECT ticker FROM market_universe WHERE market = 'US' AND ${usStockOnlySql('ticker')}`,
  )
  // ホームと同じく ticker はそのままの形で照らす。大文字にそろえると、`spy`（Stock）と `SPY`（ETF）の 2 行がある時に SPY が通る（Codex 12/30 2 周目）。
  // 分析用 DB の ticker は market_universe の ticker をそのまま写している（scripts/build-us-analytics-db.ts:497-519）
  const stocks = new Set(rows.map((row) => row.ticker))
  if (stocks.size === 0) throw new UsTodayStockListEmptyError()
  return {
    allows: (ticker) => stocks.has(ticker),
    stockCount: stocks.size,
  }
}

/**
 * 本体 DB の米国株の株価の最新の日と、6 ステージの最新の日（lib/us-status.ts:186-195 と同じ読み方）。
 * 分析用 DB の 6 ステージの日（P2 の date）と比べ、「株価は届いた・分析用の公開がまだ」を出すために使う。
 */
export async function getUsTodayDates(
  executor: UsTodayQueryExecutor = defaultExecutor,
): Promise<{ priceDate: string | null; stageDate: string | null }> {
  const [price, stage] = await Promise.all([
    executor.get<{ date: string | null }>(
      `SELECT date FROM market_ohlcv_daily INDEXED BY market_ohlcv_market_date_idx WHERE market = 'US' ORDER BY date DESC LIMIT 1`,
    ),
    executor.get<{ date: string | null }>(
      `SELECT date FROM market_daily_snapshots INDEXED BY market_snapshots_market_date_idx WHERE market = 'US' ORDER BY date DESC LIMIT 1`,
    ),
  ])
  return { priceDate: price?.date ?? null, stageDate: stage?.date ?? null }
}

/** 保存した米国株の条件トリガーの数（lib/server/saved-trigger-definitions.ts:132-136 の一覧と同じ条件を数えるだけ）。 */
export async function countUsSavedTriggers(executor: UsTodayQueryExecutor = defaultExecutor): Promise<number> {
  const row = await executor.get<{ count: number | null }>(
    `SELECT COUNT(*) AS count FROM trigger_definitions WHERE market = 'US' AND archived_at IS NULL`,
  )
  return Number(row?.count ?? 0)
}
