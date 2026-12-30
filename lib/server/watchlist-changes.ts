// ウォッチリストの銘柄だけを読む、読み取りだけの読み出し（GET /api/watchlist/changes）。
// 市場全体は読まない：6 ステージ・条件・決算を、監視の銘柄 × 2 日だけ主キーと索引で引く。
// 株価と前日比は画面が今の quote から読む（ここでは株価の計算をしない）。
// 「変わった」の決め方は lib/watchlist-changes.ts。
import { execAll, execGet, type Args } from '@/lib/db/client'
import type { MarketCode } from '@/lib/markets'
import { addCalendarDays, evaluateUsEarningsCoverage } from '@/lib/queries/us-earnings'
import type { StageTransitionQueryExecutor } from '@/lib/queries/stage-transition-scanner'
import {
  WATCHLIST_EARNINGS_WINDOW_DAYS,
  stageCodeFromDigits,
  type WatchlistChangesResult,
  type WatchlistConditionDefinition,
  type WatchlistConditionHit,
  type WatchlistEarningsTimeBucket,
  type WatchlistSource,
  type WatchlistSourceStatus,
} from '@/lib/watchlist-changes'

/** 試験では使い捨ての DB を渡す（形は「今日」の読み出しと同じ）。 */
export type WatchlistQueryExecutor = StageTransitionQueryExecutor

const defaultExecutor: WatchlistQueryExecutor = {
  all: (sql, args = []) => execAll(sql, args as Args),
  get: (sql, args = []) => execGet(sql, args as Args),
}

type DateRow = { date: string | null }
type StageRow = {
  ticker: string
  date: string
  daily_a_stage: number | null
  daily_b_stage: number | null
  weekly_a_stage: number | null
  weekly_b_stage: number | null
  monthly_a_stage: number | null
  monthly_b_stage: number | null
}

const STAGE_COLUMNS = 'ticker, date, daily_a_stage, daily_b_stage, weekly_a_stage, weekly_b_stage, monthly_a_stage, monthly_b_stage'

function placeholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(',')
}

function stageCode(row: StageRow | undefined): string | null {
  if (!row) return null
  return stageCodeFromDigits([
    row.daily_a_stage, row.daily_b_stage, row.weekly_a_stage,
    row.weekly_b_stage, row.monthly_a_stage, row.monthly_b_stage,
  ])
}

async function readStages(executor: WatchlistQueryExecutor, market: MarketCode, tickers: readonly string[]) {
  const table = market === 'US' ? 'market_daily_snapshots' : 'daily_snapshots'
  const marketWhere = market === 'US' ? "market='US' AND " : ''
  const latest = await executor.get<DateRow>(
    market === 'US' ? `SELECT MAX(date) AS date FROM ${table} WHERE market='US'` : `SELECT MAX(date) AS date FROM ${table}`,
  )
  const stageDate = latest?.date ?? null
  if (!stageDate) return { stageDate: null, previousStageDate: null, computedAt: null, rows: new Map<string, StageRow[]>() }
  const [previous, computed] = await Promise.all([
    executor.get<DateRow>(`SELECT MAX(date) AS date FROM ${table} WHERE ${marketWhere}date < ?`, [stageDate]),
    executor.get<{ computedAt: number | null }>(`SELECT MAX(computed_at) AS computedAt FROM ${table} WHERE ${marketWhere}date = ?`, [stageDate]),
  ])
  const previousStageDate = previous?.date ?? null
  const dates = previousStageDate ? [stageDate, previousStageDate] : [stageDate]
  const rows = tickers.length === 0 ? [] : await executor.all<StageRow>(
    `SELECT ${STAGE_COLUMNS} FROM ${table}
     WHERE ${marketWhere}date IN (${placeholders(dates.length)}) AND ticker IN (${placeholders(tickers.length)})`,
    [...dates, ...tickers],
  )
  const byTicker = new Map<string, StageRow[]>()
  for (const row of rows) byTicker.set(row.ticker, [...(byTicker.get(row.ticker) ?? []), row])
  return { stageDate, previousStageDate, computedAt: computed?.computedAt ?? null, rows: byTicker }
}

async function readPriceDate(executor: WatchlistQueryExecutor, market: MarketCode): Promise<string | null> {
  const row = market === 'US'
    ? await executor.get<DateRow>("SELECT MAX(date) AS date FROM market_ohlcv_daily WHERE market='US'")
    : await executor.get<DateRow>('SELECT MAX(date) AS date FROM ohlcv_daily')
  return row?.date ?? null
}

function savedStatus(value: string | null): WatchlistSourceStatus {
  if (value === 'completed') return 'ok'
  if (value === 'running') return 'running'
  if (value == null) return 'not_run'
  return 'failed'
}

function triggerStatus(value: string | null): WatchlistSourceStatus {
  if (value === 'COMPLETED') return 'ok'
  if (value === 'RUNNING') return 'running'
  if (value == null) return 'not_run'
  return 'failed'
}

/** 日本株だけ：保存した条件（saved_screening_*）と条件トリガー（trigger_*、market='JP'）の最新の当てはめ。 */
async function readConditions(executor: WatchlistQueryExecutor, tickers: readonly string[]) {
  // 日付と当てはまった銘柄は、今の版の最新の「済んだ」当てはめから読む（失敗・途中の回があっても前の済んだ回を見せ、遅れとして出す）。
  // 状態は、今の版の最新の当てはめ（済んだかどうかを問わない）から読む。
  const [saved, triggers] = await Promise.all([
    executor.all<{ id: string; name: string; evaluation_id: string | null; as_of: string | null; previous_evaluation_id: string | null; previous_as_of: string | null; latest_status: string | null }>(`
      SELECT d.id, d.name, e.evaluation_id, e.as_of, e.previous_evaluation_id, e.previous_as_of,
        (SELECT e3.status FROM saved_screening_evaluations e3
         WHERE e3.definition_id = d.id AND e3.definition_version = d.definition_version
         ORDER BY e3.as_of DESC, e3.evaluated_at DESC LIMIT 1) AS latest_status
      FROM saved_screening_definitions d
      LEFT JOIN saved_screening_evaluations e ON e.evaluation_id = (
        SELECT e2.evaluation_id FROM saved_screening_evaluations e2
        WHERE e2.definition_id = d.id AND e2.definition_version = d.definition_version AND e2.status = 'completed'
        ORDER BY e2.as_of DESC, e2.evaluated_at DESC LIMIT 1
      )
      WHERE d.active = 1
      ORDER BY d.name, d.id
    `),
    executor.all<{ id: string; name: string; evaluation_id: string | null; resolved_as_of: string | null; latest_status: string | null }>(`
      SELECT d.id, d.name, e.id AS evaluation_id, e.resolved_as_of,
        (SELECT e3.status FROM trigger_evaluations e3
         WHERE e3.market = 'JP' AND e3.definition_id = d.id AND e3.evaluation_version = d.evaluation_version
         ORDER BY e3.resolved_as_of DESC, e3.created_at DESC LIMIT 1) AS latest_status
      FROM trigger_definitions d
      LEFT JOIN trigger_evaluations e ON e.id = (
        SELECT e2.id FROM trigger_evaluations e2
        WHERE e2.market = 'JP' AND e2.definition_id = d.id AND e2.evaluation_version = d.evaluation_version AND e2.status = 'COMPLETED'
        ORDER BY e2.resolved_as_of DESC, e2.created_at DESC LIMIT 1
      )
      WHERE d.market = 'JP' AND d.archived_at IS NULL
      ORDER BY d.name, d.id
    `),
  ])
  const definitions: WatchlistConditionDefinition[] = [
    ...saved.map((row) => ({
      kind: 'saved_screening' as const, id: row.id, name: row.name, asOf: row.as_of, status: savedStatus(row.latest_status),
      baseline: row.evaluation_id != null && row.previous_evaluation_id == null, previousAsOf: row.previous_as_of,
    })),
    ...triggers.map((row) => ({
      kind: 'trigger' as const, id: row.id, name: row.name, asOf: row.resolved_as_of, status: triggerStatus(row.latest_status),
      baseline: false, previousAsOf: null,
    })),
  ]
  const hits = new Map<string, WatchlistConditionHit[]>()
  const push = (ticker: string, hit: WatchlistConditionHit) => hits.set(ticker, [...(hits.get(ticker) ?? []), hit])
  const savedDone = saved.filter((row) => row.evaluation_id && row.as_of)
  const triggerDone = triggers.filter((row) => row.evaluation_id && row.resolved_as_of)
  if (tickers.length > 0 && savedDone.length > 0) {
    const ids = savedDone.map((row) => row.evaluation_id as string)
    const members = await executor.all<{ evaluation_id: string; ticker: string; status: string }>(`
      SELECT evaluation_id, ticker, status FROM saved_screening_evaluation_members
      WHERE evaluation_id IN (${placeholders(ids.length)}) AND ticker IN (${placeholders(tickers.length)})
        AND status IN ('NEW', 'STAY')
    `, [...ids, ...tickers])
    const byEvaluation = new Map(savedDone.map((row) => [row.evaluation_id as string, row]))
    for (const member of members) {
      const definition = byEvaluation.get(member.evaluation_id)
      if (!definition) continue
      push(member.ticker, {
        kind: 'saved_screening', id: definition.id, name: definition.name,
        membership: member.status === 'NEW' ? 'new' : 'stay', asOf: definition.as_of as string,
      })
    }
  }
  if (tickers.length > 0 && triggerDone.length > 0) {
    const ids = triggerDone.map((row) => row.evaluation_id as string)
    const [members, events] = await Promise.all([
      executor.all<{ evaluation_id: string; ticker: string }>(`
        SELECT evaluation_id, ticker FROM trigger_evaluation_members
        WHERE evaluation_id IN (${placeholders(ids.length)}) AND ticker IN (${placeholders(tickers.length)})
      `, [...ids, ...tickers]),
      executor.all<{ current_evaluation_id: string; ticker: string }>(`
        SELECT current_evaluation_id, ticker FROM trigger_lifecycle_events
        WHERE current_evaluation_id IN (${placeholders(ids.length)}) AND ticker IN (${placeholders(tickers.length)})
          AND event_type IN ('NEW', 'RE_ENTRY')
      `, [...ids, ...tickers]),
    ])
    const entered = new Set(events.map((event) => `${event.current_evaluation_id}\u0000${event.ticker}`))
    const byEvaluation = new Map(triggerDone.map((row) => [row.evaluation_id as string, row]))
    for (const member of members) {
      const definition = byEvaluation.get(member.evaluation_id)
      if (!definition) continue
      push(member.ticker, {
        kind: 'trigger', id: definition.id, name: definition.name,
        membership: entered.has(`${member.evaluation_id}\u0000${member.ticker}`) ? 'new' : 'stay',
        asOf: definition.resolved_as_of as string,
      })
    }
  }
  return { definitions, hits }
}

function conditionsSource(definitions: readonly WatchlistConditionDefinition[], tradeDate: string | null): WatchlistSource {
  if (definitions.length === 0) return { status: 'unavailable', valueDate: null, finishedAt: null, reason: 'no_definitions' }
  const dates = definitions.map((definition) => definition.asOf).filter((date): date is string => date != null)
  const oldest = dates.length === definitions.length ? [...dates].sort()[0] : null
  const failed = definitions.some((definition) => definition.status === 'failed')
  const running = definitions.some((definition) => definition.status === 'running')
  const notRun = definitions.some((definition) => definition.status === 'not_run')
  const status: WatchlistSourceStatus = failed ? 'failed' : running ? 'running' : notRun ? 'not_run' : 'ok'
  const behind = tradeDate != null && definitions.some((definition) => definition.asOf !== tradeDate)
  return { status, valueDate: oldest, finishedAt: null, reason: behind ? 'not_current' : null }
}

async function readEarnings(executor: WatchlistQueryExecutor, market: MarketCode, tickers: readonly string[], tradeDate: string | null) {
  const nextByTicker = new Map<string, { date: string; timeBucket: WatchlistEarningsTimeBucket | null }>()
  if (market === 'US') {
    const run = await executor.get<{ fromDate: string | null; toDate: string | null; finishedAt: number | null }>(`
      SELECT json_extract(payload_json, '$.from') AS fromDate, json_extract(payload_json, '$.to') AS toDate,
        finished_at AS finishedAt
      FROM market_data_runs
      WHERE market = 'US' AND job_type = 'finnhub_earnings' AND status = 'success'
      ORDER BY id DESC LIMIT 1
    `)
    // 予定を出さない時も、最後に済んだ回の日（米国の日付）は返す（更新の帯がいつの取り込みかを出せるように）
    const lastDone = { valueDate: dateInZone(run?.finishedAt ?? null, 'America/New_York'), finishedAt: run?.finishedAt ?? null }
    if (!tradeDate) return { source: { status: 'unavailable' as const, ...lastDone, reason: 'no_trade_date' }, nextByTicker }
    const coverage = evaluateUsEarningsCoverage(run, { from: tradeDate, to: addCalendarDays(tradeDate, WATCHLIST_EARNINGS_WINDOW_DAYS) })
    if (!coverage.ok) {
      return { source: { status: 'unavailable' as const, ...lastDone, reason: coverage.reason }, nextByTicker }
    }
    if (tickers.length > 0) {
      const rows = await executor.all<{ ticker: string; date: string; timeBucket: WatchlistEarningsTimeBucket | null }>(`
        SELECT e.ticker, e.report_date AS date, COALESCE(e.time_bucket, 'unknown') AS timeBucket
        FROM market_earnings_calendar e
        WHERE e.market = 'US' AND e.source = 'finnhub' AND e.ticker IN (${placeholders(tickers.length)})
          AND e.report_date = (
            SELECT MIN(e2.report_date) FROM market_earnings_calendar e2
            WHERE e2.market = 'US' AND e2.source = 'finnhub' AND e2.ticker = e.ticker AND e2.report_date >= ?
          )
      `, [...tickers, tradeDate])
      for (const row of rows) nextByTicker.set(row.ticker, { date: row.date, timeBucket: row.timeBucket })
    }
    return { source: { status: 'ok' as const, ...lastDone, reason: null }, nextByTicker }
  }
  const [run, success] = await Promise.all([
    executor.get<{ status: string | null }>(`
      SELECT status FROM batch_runs WHERE job_type = 'earnings_calendar' ORDER BY started_at DESC LIMIT 1
    `),
    executor.get<{ finishedAt: number | null }>(`
      SELECT finished_at AS finishedAt FROM batch_runs
      WHERE job_type = 'earnings_calendar' AND status = 'success' ORDER BY started_at DESC LIMIT 1
    `),
  ])
  if (tradeDate && tickers.length > 0) {
    const rows = await executor.all<{ ticker: string; date: string }>(`
      SELECT ticker, MIN(announce_date) AS date FROM earnings_calendar
      WHERE ticker IN (${placeholders(tickers.length)}) AND announce_date >= ?
      GROUP BY ticker
    `, [...tickers, tradeDate])
    for (const row of rows) nextByTicker.set(row.ticker, { date: row.date, timeBucket: null })
  }
  const status: WatchlistSourceStatus = !run ? 'not_run' : run.status === 'success' ? 'ok' : run.status === 'running' ? 'running' : 'failed'
  const finishedAt = success?.finishedAt ?? null
  return { source: { status, valueDate: dateInZone(finishedAt, 'Asia/Tokyo'), finishedAt, reason: null }, nextByTicker }
}

/** 済んだ時刻（unix 秒）を、その市場の日付にする（更新の帯が取引日と比べる）。 */
function dateInZone(seconds: number | null, timeZone: 'Asia/Tokyo' | 'America/New_York'): string | null {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return null
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date(seconds * 1000))
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? ''
  return `${value('year')}-${value('month')}-${value('day')}`
}

export async function getWatchlistChanges(
  input: { market: MarketCode; tickers: readonly string[] },
  executor: WatchlistQueryExecutor = defaultExecutor,
): Promise<WatchlistChangesResult> {
  const { market, tickers } = input
  const [tradeDate, stages] = await Promise.all([readPriceDate(executor, market), readStages(executor, market, tickers)])
  const [conditions, earnings] = await Promise.all([
    market === 'JP' ? readConditions(executor, tickers) : Promise.resolve(null),
    readEarnings(executor, market, tickers, tradeDate),
  ])
  const conditionDefinitions = conditions?.definitions ?? []
  const conditionSource: WatchlistSource = market === 'US'
    ? { status: 'unavailable', valueDate: null, finishedAt: null, reason: 'us_conditions_not_evaluated_daily' }
    : conditionsSource(conditionDefinitions, tradeDate)
  return {
    market,
    tradeDate,
    stageDate: stages.stageDate,
    previousStageDate: stages.previousStageDate,
    sources: {
      price: { status: tradeDate ? 'ok' : 'unavailable', valueDate: tradeDate, finishedAt: null, reason: tradeDate ? null : 'no_prices' },
      stage: {
        status: stages.stageDate ? 'ok' : 'unavailable', valueDate: stages.stageDate, finishedAt: stages.computedAt,
        reason: stages.stageDate ? (tradeDate && stages.stageDate !== tradeDate ? 'not_current' : null) : 'no_snapshots',
      },
      conditions: conditionSource,
      earnings: earnings.source,
      // ML の列は WL3（#205 の読む部品）で足す。それまでは「表がまだ無い」。
      ml: { status: 'unavailable', valueDate: null, finishedAt: null, reason: 'no_table' },
    },
    conditionDefinitions,
    conditionsCurrent: market === 'JP' && tradeDate != null && conditionDefinitions.length > 0 && conditionDefinitions.every(
      (definition) => definition.asOf === tradeDate,
    ),
    tickers: tickers.map((ticker) => {
      const rows = stages.rows.get(ticker) ?? []
      const current = rows.find((row) => row.date === stages.stageDate)
      const previous = rows.find((row) => row.date === stages.previousStageDate)
      return {
        ticker,
        stage: current
          ? { date: current.date, currentCode: stageCode(current), previousDate: previous ? previous.date : null, previousCode: stageCode(previous) }
          : null,
        conditions: conditions?.hits.get(ticker) ?? [],
        nextEarnings: earnings.nextByTicker.get(ticker) ?? null,
      }
    }),
  }
}
