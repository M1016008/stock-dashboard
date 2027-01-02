// 「今日」② 条件に当てはまった銘柄を読むだけ（書かない・当てはめない）。日本株の有効な保存した条件と条件トリガーごとに、
// いちばん新しい当てはめ（途中・失敗も見る）と、新しく当てはまった銘柄を TODAY_CONDITION_NEW_LIMIT 件まで。
// 銘柄には、その当てはめの値の日の 6 桁（daily_snapshots）と前日比（ohlcv_daily の終値 2 日分）を付ける。
// 問い合わせは 条件の一覧 2 回＋条件ごとに銘柄 1 回と 6 桁・終値 1 回。どれも主キーか索引で引く（重い計算は走らない）。

import { execAll } from '@/lib/db/client'
import {
  savedConditionState,
  TODAY_CONDITION_NEW_LIMIT,
  todayConditionChangeRate,
  todayConditionCode,
  triggerConditionState,
  type TodayCondition,
  type TodayConditions,
  type TodayConditionStock,
} from '@/lib/today-conditions'

type SavedRow = {
  id: string; name: string; definition_version: number
  evaluation_id: string | null; evaluation_version: number | null; snapshot_date: string | null; status: string | null
  evaluated_at: number | null; matched_count: number | null; new_count: number | null; stay_count: number | null
}
type TriggerRow = {
  id: string; name: string; evaluation_version: number
  evaluation_id: string | null; evaluated_version: number | null; resolved_as_of: string | null; status: string | null
  completed_at: number | null; previous_id: string | null
}
type StockRow = { ticker: string; name: string }
type QuoteRow = {
  ticker: string; close: number | null; previous_close: number | null
  s1: number | null; s2: number | null; s3: number | null; s4: number | null; s5: number | null; s6: number | null
}

// いちばん新しい当てはめは、条件ごとの索引（definition_id が先頭）で 1 行だけ引く
const SAVED_SQL = `
  SELECT d.id, d.name, d.definition_version,
         e.evaluation_id, e.definition_version AS evaluation_version, e.snapshot_date, e.status, e.evaluated_at,
         e.matched_count, e.new_count, e.stay_count
  FROM saved_screening_definitions AS d
  LEFT JOIN saved_screening_evaluations AS e ON e.evaluation_id = (
    SELECT x.evaluation_id FROM saved_screening_evaluations AS x
    WHERE x.definition_id = d.id ORDER BY x.as_of DESC, x.evaluated_at DESC LIMIT 1)
  WHERE d.active = 1
  ORDER BY d.updated_at DESC, d.name`

// 前の当てはめ＝同じ条件・同じ版（評価・エンジン・点の版と設定の署名）で、値の日がより前で済んだもののうちいちばん新しい
// （lib/server/trigger-lifecycle.ts の previousEvaluation と同じ決まり。版が違う前の結果と比べて「新しく」を誤らない）。
// いちばん新しい当てはめは、失敗の後の打ち直しが同じ行の started_at を進めるので、created_at ではなく started_at で選ぶ
const TRIGGER_SQL = `
  SELECT d.id, d.name, d.evaluation_version,
         e.id AS evaluation_id, e.evaluation_version AS evaluated_version, e.resolved_as_of, e.status, e.completed_at,
         (SELECT p.id FROM trigger_evaluations AS p
           WHERE p.market = 'JP' AND p.definition_id = d.id AND p.status = 'COMPLETED' AND p.resolved_as_of < e.resolved_as_of
             AND p.evaluation_version = e.evaluation_version AND p.engine_version = e.engine_version
             AND p.score_version = e.score_version AND p.evaluation_config_signature = e.evaluation_config_signature
           ORDER BY p.resolved_as_of DESC, p.completed_at DESC, p.created_at DESC LIMIT 1) AS previous_id
  FROM trigger_definitions AS d
  LEFT JOIN trigger_evaluations AS e ON e.id = (
    SELECT x.id FROM trigger_evaluations AS x
    WHERE x.market = 'JP' AND x.definition_id = d.id ORDER BY x.resolved_as_of DESC, x.started_at DESC, x.created_at DESC LIMIT 1)
  WHERE d.market = 'JP' AND d.archived_at IS NULL
  ORDER BY d.updated_at DESC, d.name`

const QUOTES_SQL = `
  SELECT t.value AS ticker,
         (SELECT o.close FROM ohlcv_daily AS o WHERE o.ticker = t.value AND o.date = ?) AS close,
         (SELECT o.close FROM ohlcv_daily AS o WHERE o.ticker = t.value AND o.date < ? ORDER BY o.date DESC LIMIT 1) AS previous_close,
         s.daily_a_stage AS s1, s.daily_b_stage AS s2, s.weekly_a_stage AS s3, s.weekly_b_stage AS s4,
         s.monthly_a_stage AS s5, s.monthly_b_stage AS s6
  FROM json_each(?) AS t
  LEFT JOIN daily_snapshots AS s ON s.ticker = t.value AND s.date = ?`

const num = (value: number | null | undefined) => (value == null ? null : Number(value))

async function withQuotes(stocks: StockRow[], date: string | null): Promise<TodayConditionStock[]> {
  if (stocks.length === 0) return []
  const quotes = date
    ? await execAll<QuoteRow>(QUOTES_SQL, [date, date, JSON.stringify(stocks.map((stock) => stock.ticker)), date])
    : []
  const byTicker = new Map(quotes.map((row) => [row.ticker, row]))
  return stocks.map((stock) => {
    const quote = byTicker.get(stock.ticker)
    return {
      ticker: stock.ticker,
      name: stock.name || stock.ticker,
      code: quote ? todayConditionCode([quote.s1, quote.s2, quote.s3, quote.s4, quote.s5, quote.s6]) : null,
      changeRate: quote ? todayConditionChangeRate(num(quote.close), num(quote.previous_close)) : null,
    }
  })
}

async function savedConditions(): Promise<ReadCondition[]> {
  const rows = await execAll<SavedRow>(SAVED_SQL)
  return Promise.all(rows.map(async (row): Promise<ReadCondition> => {
    const state = savedConditionState({
      definitionVersion: Number(row.definition_version),
      evaluation: row.evaluation_id == null ? null : {
        definitionVersion: Number(row.evaluation_version), status: String(row.status),
        matched: Number(row.matched_count ?? 0), newCount: Number(row.new_count ?? 0), stayCount: Number(row.stay_count ?? 0),
      },
    })
    const stocks = state.newCount
      ? await execAll<StockRow>(
        `SELECT ticker, name FROM saved_screening_evaluation_members WHERE evaluation_id = ? AND status = 'NEW' ORDER BY ticker LIMIT ?`,
        [row.evaluation_id, TODAY_CONDITION_NEW_LIMIT])
      : []
    return {
      evaluationId: state.state === 'matched' ? row.evaluation_id : null,
      condition: {
        id: row.id, kind: 'saved', name: row.name, ...state, asOf: row.snapshot_date, finishedAt: num(row.evaluated_at),
        newStocks: await withQuotes(stocks, row.snapshot_date),
      },
    }
  }))
}

async function triggerConditions(): Promise<ReadCondition[]> {
  const rows = await execAll<TriggerRow>(TRIGGER_SQL)
  return Promise.all(rows.map(async (row): Promise<ReadCondition> => {
    const completed = row.evaluation_id != null && row.status === 'COMPLETED'
    // 当てはまった数は銘柄の表の行の数（新しく＝前の当てはめに無かった銘柄。NEW と RE_ENTRY の両方）
    const counts = completed
      ? (await execAll<{ matched: number; new_count: number }>(
        `SELECT COUNT(*) AS matched,
                SUM(CASE WHEN ? IS NOT NULL AND NOT EXISTS (
                  SELECT 1 FROM trigger_evaluation_members AS p WHERE p.evaluation_id = ? AND p.ticker = m.ticker) THEN 1 ELSE 0 END) AS new_count
         FROM trigger_evaluation_members AS m WHERE m.evaluation_id = ?`,
        [row.previous_id, row.previous_id, row.evaluation_id]))[0]
      : null
    const state = triggerConditionState({
      evaluationVersion: Number(row.evaluation_version),
      evaluation: row.evaluation_id == null ? null : {
        evaluationVersion: Number(row.evaluated_version), status: String(row.status),
        matched: Number(counts?.matched ?? 0), newCount: Number(counts?.new_count ?? 0), hasPrevious: row.previous_id != null,
      },
    })
    const stocks = state.newCount
      ? await execAll<StockRow>(
        `SELECT m.ticker, m.company_name AS name FROM trigger_evaluation_members AS m
          WHERE m.evaluation_id = ? AND NOT EXISTS (
            SELECT 1 FROM trigger_evaluation_members AS p WHERE p.evaluation_id = ? AND p.ticker = m.ticker)
          ORDER BY m.ticker LIMIT ?`,
        [row.evaluation_id, row.previous_id, TODAY_CONDITION_NEW_LIMIT])
      : []
    return {
      evaluationId: state.state === 'matched' ? row.evaluation_id : null,
      condition: {
        id: row.id, kind: 'trigger', name: row.name, ...state, asOf: row.resolved_as_of, finishedAt: num(row.completed_at),
        newStocks: await withQuotes(stocks, row.resolved_as_of),
      },
    }
  }))
}

type ReadCondition = { evaluationId: string | null; condition: TodayCondition }

// 当てはまった条件の銘柄を、重なりを除いて数える（保存した条件は NEW と STAY、条件トリガーは全部。1 回の問い合わせ）。
// 当てはまった条件のある種類の表だけを読む（片方の種類の表が無いときに、もう片方の数えを失敗させない）
async function distinctMatched(saved: ReadCondition[], triggers: ReadCondition[]): Promise<number> {
  const ids = (items: ReadCondition[]) => items.flatMap((item) => (item.evaluationId ? [item.evaluationId] : []))
  const parts: string[] = []
  const args: string[] = []
  if (ids(saved).length > 0) {
    parts.push(`SELECT ticker FROM saved_screening_evaluation_members
      WHERE evaluation_id IN (SELECT value FROM json_each(?)) AND status IN ('NEW', 'STAY')`)
    args.push(JSON.stringify(ids(saved)))
  }
  if (ids(triggers).length > 0) {
    parts.push('SELECT ticker FROM trigger_evaluation_members WHERE evaluation_id IN (SELECT value FROM json_each(?))')
    args.push(JSON.stringify(ids(triggers)))
  }
  if (parts.length === 0) return 0
  // 同じ種類の中でも重なる（同じ銘柄が 2 つの保存した条件に当てはまる）ので、種類の数によらず DISTINCT で数える
  const [row] = await execAll<{ n: number }>(`SELECT COUNT(DISTINCT ticker) AS n FROM (${parts.join(' UNION ALL ')})`, args)
  return Number(row?.n ?? 0)
}

/** 日本株の条件の一覧。条件の表そのものが無い種類だけ 0 個とみなす（銘柄・株価の表が欠けたときは failed にして、条件を消さない） */
export async function getTodayConditions(): Promise<TodayConditions> {
  try {
    const tables = new Set((await execAll<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('saved_screening_definitions', 'trigger_definitions')`,
    )).map((row) => row.name))
    const [saved, triggers] = await Promise.all([
      tables.has('saved_screening_definitions') ? savedConditions() : [],
      tables.has('trigger_definitions') ? triggerConditions() : [],
    ])
    return {
      conditions: [...saved, ...triggers].map((item) => item.condition),
      failed: false,
      distinctMatched: await distinctMatched(saved, triggers),
    }
  } catch (error) {
    console.error('[today] conditions read failed', error)
    return { conditions: [], failed: true }
  }
}
