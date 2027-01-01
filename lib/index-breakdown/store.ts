// 日経平均の内訳の読み書き（設計書 3〜6 章）。scripts/batch-index-breakdown.ts と試験が使う。画面は lib/server/index-breakdown.ts。
// 1 つのファイルの書き込み（取り込みの記録・期間・公式の値）と、1 つの日の書き込みは、それぞれ 1 つの取引（execBatch）で行う。
// 失敗しても前の値は消さない。日経のファイルそのものは表に入れない。
import { execAll, execBatch, execGet, execRun, type Args } from '@/lib/db/client'
import { fromJQuantsCode } from '@/lib/jquants'
import { getJpTradingDates, getPreviousJpTradingDate } from '@/lib/server/jp-market-calendar'
import { computeBreakdown, type ConstituentBar } from '@/lib/index-breakdown/compute'
import { INDEX_BREAKDOWN_BASIS, INDEX_BREAKDOWN_DDL, INDEX_BREAKDOWN_INDEX_ID as ID } from '@/lib/index-breakdown/ddl'
import type { FactorTable } from '@/lib/index-breakdown/factors-csv'
import type { OfficialCloses } from '@/lib/index-breakdown/official-csv'
import { compareFactorTables, isPeriodicReviewDate, sameFactor } from '@/lib/index-breakdown/membership'

type Statement = { sql: string; args?: Args }
// 手で置いたものは別の種類（毎日の 1 日 1 回の数に入れない）
export type SourceKind = 'daily_close_csv' | 'factor_csv' | 'manual_official_csv' | 'manual_factor_csv' | 'manual_effective_date' | 'rebuild_request'
export type FetchStatus = 'success' | 'unchanged' | 'failed' | 'blocked' | 'rejected' | 'pending_review' | 'skipped'
export type FetchRows = (date: string) => Promise<{ Code: string; C: number | null; AdjFactor: number | null }[]>

export async function ensureIndexBreakdownTables(): Promise<void> {
  for (const statement of INDEX_BREAKDOWN_DDL) await execRun(statement)
}

/** 日本の日付 date の 0 時（unix 秒）。 */
export const jstDayStart = (date: string) => Math.floor(Date.parse(`${date}T00:00:00+09:00`) / 1000)

export async function lastModifiedOf(kind: SourceKind): Promise<string | null> {
  const row = await execGet<{ last_modified: string | null }>(`SELECT last_modified FROM index_source_fetches
    WHERE index_id = ? AND source_kind = ? AND status IN ('success', 'unchanged') AND last_modified IS NOT NULL
    ORDER BY id DESC LIMIT 1`, [ID, kind])
  return row?.last_modified ?? null
}

/**
 * 取りに行く前に記録を作る（途中で落ちても、その日の記録が残るので、もう取りに行かない）。
 * onceOn（日本の日付）を渡すと、その日に同じ種類の記録が無いときだけ 1 つの文で作る。あれば null（取りに行かない）。
 */
export async function startFetchRecord(kind: SourceKind, url: string | null, nowSeconds: number, onceOn?: string): Promise<number | null> {
  const row = await execGet<{ id: number }>(`INSERT INTO index_source_fetches (index_id, source_kind, url, requested_at, status, error)
    SELECT ?, ?, ?, ?, 'failed', 'started'
    WHERE ? IS NULL OR NOT EXISTS (SELECT 1 FROM index_source_fetches WHERE index_id = ? AND source_kind = ? AND requested_at >= ? AND requested_at < ?)
    RETURNING id`, [ID, kind, url, nowSeconds, onceOn ?? null, ID, kind, onceOn ? jstDayStart(onceOn) : 0, onceOn ? jstDayStart(onceOn) + 86_400 : 0])
  return row ? Number(row.id) : null
}

// ─── 作り直しの頼み（期間を足した・直した日）。終わるまで残し、夜の回か CLI が続ける（途中で落ちても忘れない） ───
export function rebuildRequestStatement(from: string, nowSeconds: number): Statement {
  return { sql: `INSERT INTO index_source_fetches (index_id, source_kind, requested_at, status, data_as_of)
    VALUES (?, 'rebuild_request', ?, 'pending_review', ?)`, args: [ID, nowSeconds, from] }
}

export async function oldestRebuildRequest(): Promise<string | null> {
  const row = await execGet<{ d: string | null }>(`SELECT MIN(data_as_of) AS d FROM index_source_fetches
    WHERE index_id = ? AND source_kind = 'rebuild_request' AND status = 'pending_review'`, [ID])
  return row?.d ?? null
}

/** from から作り直しが済んだら、from 以後の頼みを済みにする。 */
export async function finishRebuildRequests(from: string, nowSeconds: number): Promise<void> {
  await execRun(`UPDATE index_source_fetches SET status = 'success', finished_at = ? WHERE index_id = ? AND source_kind = 'rebuild_request'
    AND status = 'pending_review' AND data_as_of >= ?`, [nowSeconds, ID, from])
}

export interface FetchRecordEnd {
  status: FetchStatus; httpStatus?: number | null; contentType?: string | null; lastModified?: string | null; bytes?: number | null
  sha256?: string | null; dataAsOf?: string | null; rows?: number | null; error?: string | null
}

export function finishFetchStatement(id: number, end: FetchRecordEnd, nowSeconds: number): Statement {
  return {
    sql: `UPDATE index_source_fetches SET finished_at = ?, status = ?, http_status = ?, content_type = ?, last_modified = ?,
      bytes = ?, sha256 = ?, data_as_of = ?, rows = ?, error = ? WHERE id = ?`,
    args: [nowSeconds, end.status, end.httpStatus ?? null, end.contentType ?? null, end.lastModified ?? null, end.bytes ?? null,
      end.sha256 ?? null, end.dataAsOf ?? null, end.rows ?? null, end.error ?? null, id],
  }
}

export async function execFinish(id: number, end: FetchRecordEnd, nowSeconds: number): Promise<void> {
  await execBatch([finishFetchStatement(id, end, nowSeconds)])
}

// ─── 公式の値（3-6）: 新しい日だけ入れる。前に入れた日の値が違えば、書きかえずに知らせる ───
export async function importOfficial(parsed: OfficialCloses, fetchId: number, end: FetchRecordEnd, nowSeconds: number):
  Promise<{ inserted: number; conflicts: string[] }> {
  const existing = new Map((await execAll<{ date: string; close: number }>(
    'SELECT date, close FROM index_official_daily WHERE index_id = ?', [ID])).map((row) => [row.date, Number(row.close)]))
  const statements: Statement[] = []
  const conflicts: string[] = []
  for (const [date, close] of parsed.closes) {
    const before = existing.get(date)
    if (before !== undefined) { if (!sameFactor(before, close)) conflicts.push(date); continue }
    const bar = parsed.bars.get(date)
    statements.push({ sql: `INSERT INTO index_official_daily (index_id, date, open, high, low, close, source_fetch_id) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      args: [ID, date, bar?.open ?? null, bar?.high ?? null, bar?.low ?? null, close, fetchId] })
  }
  const latest = [...parsed.closes.keys()].sort().at(-1) ?? null
  const error = conflicts.length > 0 ? `前に入れた日の値が違う（書きかえない）: ${conflicts.slice(0, 10).join(', ')}` : end.error ?? null
  statements.push(finishFetchStatement(fetchId, { ...end, dataAsOf: latest, rows: parsed.closes.size, error }, nowSeconds))
  await execBatch(statements)
  return { inserted: statements.length - 1, conflicts }
}

// ─── 期間（4 章） ───
export interface PeriodRow { ticker: string; valid_from: string; effective_factor: number; factor_basis: string; source_name: string | null }

export async function periodsOn(date: string): Promise<PeriodRow[]> {
  return execAll<PeriodRow>(`SELECT ticker, valid_from, effective_factor, factor_basis, source_name FROM index_constituent_periods
    WHERE index_id = ? AND valid_from <= ? AND (valid_to IS NULL OR ? < valid_to) ORDER BY ticker`, [ID, date, date])
}

async function openPeriods(): Promise<PeriodRow[]> {
  return execAll<PeriodRow>(`SELECT ticker, valid_from, effective_factor, factor_basis, source_name FROM index_constituent_periods
    WHERE index_id = ? AND valid_to IS NULL ORDER BY ticker`, [ID])
}

/**
 * ticker の期間を from で切り、新しい期間を入れる文（factor が null なら外すだけ）。
 * 入れ替えるのは from を含む期間だけ。from より後に始まる期間（後で確定した変更）は消さず、新しい期間はその手前で終わる。
 * from から始まる期間がすでにあれば、それを入れ替える。
 */
export function switchPeriodStatements(ticker: string, from: string, factor: number | null, factorBasis: string, dateBasis: string,
  name: string | null, fetchId: number | null, note: string | null): Statement[] {
  // 新しい期間の終わり = 「from を含む期間（from から始まる期間も）の元の終わり」と「from より後に始まる期間の始まり」の早いほう
  // （無ければ空。SQLite の MIN は NULL を飛ばす）。from から始まる期間は消さずに上書きするので、その元の終わりも読める。
  const end = `(SELECT MIN(boundary) FROM (
      SELECT valid_to AS boundary FROM index_constituent_periods WHERE index_id = ? AND ticker = ? AND valid_from <= ? AND valid_to > ?
      UNION ALL SELECT valid_from FROM index_constituent_periods WHERE index_id = ? AND ticker = ? AND valid_from > ?))`
  const statements: Statement[] = []
  if (factor !== null) {
    statements.push({ sql: `INSERT INTO index_constituent_periods (index_id, ticker, valid_from, valid_to, price_factor, cap_ratio,
      effective_factor, factor_basis, date_basis, source_name, source_fetch_id, note) VALUES (?, ?, ?, ${end}, ?, NULL, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(index_id, ticker, valid_from) DO UPDATE SET valid_to = excluded.valid_to, price_factor = excluded.price_factor,
      cap_ratio = NULL, effective_factor = excluded.effective_factor, factor_basis = excluded.factor_basis, date_basis = excluded.date_basis,
      source_name = excluded.source_name, source_fetch_id = excluded.source_fetch_id, note = excluded.note`,
    args: [ID, ticker, from, ID, ticker, from, from, ID, ticker, from, factor, factor, factorBasis, dateBasis, name, fetchId, note] })
  } else {
    statements.push({ sql: 'DELETE FROM index_constituent_periods WHERE index_id = ? AND ticker = ? AND valid_from = ?', args: [ID, ticker, from] })
  }
  statements.push({ sql: `UPDATE index_constituent_periods SET valid_to = ? WHERE index_id = ? AND ticker = ? AND valid_from < ?
    AND (valid_to IS NULL OR valid_to > ?)`, args: [from, ID, ticker, from, from] })
  return statements
}

export interface FactorImportResult {
  status: 'success' | 'unchanged' | 'rejected' | 'pending_review'
  rebuildFrom: string | null
  warnings: string[]
  added: string[]; removed: string[]; factorChanged: string[]
}

/**
 * 係数の CSV を期間に入れる（4-2〜4-4）。
 * - 初めて: 全銘柄を対象日付から（initial）。
 * - 仮の係数（split_provisional）の銘柄: CSV と同じなら split_confirmed、違えば CSV の値に直して、その日から作り直す。
 * - 対象日付の AdjFactor（adjustments）で「前の係数 ÷ AdjFactor」と合う変更は、分割の日として入れる。
 * - ほかの変更（入れ替え・説明のつかない係数の変更）: 定期見直しの日か、CLI の有効日（effectiveDate）があれば入れる。
 *   どちらも無ければ書かずに pending_review（人が発表の日付を CLI で入れる）。
 * - 前の一覧と半分以上違えば rejected。定期見直しの日に変わらなければ警告。
 */
export async function importFactors(table: FactorTable, fetchId: number, end: FetchRecordEnd,
  nowSeconds: number, options: { adjustments?: Map<string, number>; effectiveDate?: string; dateBasis?: string } = {}):
  Promise<FactorImportResult> {
  const names = table.names
  const current = await openPeriods()
  const currentFactors = new Map(current.map((row) => [row.ticker, Number(row.effective_factor)]))
  const change = compareFactorTables(currentFactors, table.factors)
  const result: FactorImportResult = { status: 'unchanged', rebuildFrom: null, warnings: [], ...change }
  const statements: Statement[] = []
  const finish = (status: FetchStatus, error: string | null) => finishFetchStatement(fetchId,
    { ...end, status, dataAsOf: table.asOf, rows: table.factors.size, error: error ?? end.error ?? null }, nowSeconds)
  const earliest = (date: string) => { if (!result.rebuildFrom || date < result.rebuildFrom) result.rebuildFrom = date }

  if (current.length === 0) {
    const from = options.effectiveDate ?? table.asOf
    for (const [ticker, factor] of table.factors) {
      statements.push(...switchPeriodStatements(ticker, from, factor, 'csv', 'initial', names.get(ticker) ?? null, fetchId, null))
    }
    await execBatch([...statements, rebuildRequestStatement(from, nowSeconds), finish('success', null)])
    return { ...result, status: 'success', rebuildFrom: from }
  }
  if (change.bigChange) {
    await execBatch([finish('rejected', `前の一覧と半分以上違う（足す ${change.added.length}・外す ${change.removed.length}）ので書かない`)])
    return { ...result, status: 'rejected' }
  }

  // 今の期間が CSV の対象日付より後に始まる銘柄（後の分割の仮の係数・後で確定した変更）は、古い CSV と比べない
  // 外した後・足した後の銘柄（閉じた期間を含め、対象日付より後に区切りがある銘柄）も同じ。古い CSV で後の区切りを取り消さない
  const tooOld = new Set((await execAll<{ ticker: string }>(`SELECT DISTINCT ticker FROM index_constituent_periods WHERE index_id = ?
    AND (valid_from > ? OR valid_to > ?)`, [ID, table.asOf, table.asOf])).map((row) => row.ticker))
  change.factorChanged = change.factorChanged.filter((ticker) => !tooOld.has(ticker))
  change.removed = change.removed.filter((ticker) => !tooOld.has(ticker))
  change.added = change.added.filter((ticker) => !tooOld.has(ticker))
  Object.assign(result, { factorChanged: change.factorChanged, removed: change.removed, added: change.added })
  const provisional = new Map(current.filter((row) => row.factor_basis === 'split_provisional' && !tooOld.has(row.ticker)).map((row) => [row.ticker, row]))
  for (const [ticker, row] of provisional) {
    if (!table.factors.has(ticker)) continue
    if (!change.factorChanged.includes(ticker)) {
      statements.push({ sql: `UPDATE index_constituent_periods SET factor_basis = 'split_confirmed' WHERE index_id = ? AND ticker = ? AND valid_from = ?`,
        args: [ID, ticker, row.valid_from] })
    } else if (change.added.length === 0 && change.removed.length === 0) {
      const factor = table.factors.get(ticker)!
      statements.push({ sql: `UPDATE index_constituent_periods SET price_factor = ?, effective_factor = ?, factor_basis = 'csv',
        note = '仮の係数を CSV の値に直した' WHERE index_id = ? AND ticker = ? AND valid_from = ?`, args: [factor, factor, ID, ticker, row.valid_from] })
      earliest(row.valid_from)
    }
  }
  const unexplained: string[] = []
  for (const ticker of change.factorChanged) {
    if (provisional.has(ticker) && change.added.length === 0 && change.removed.length === 0) continue
    const adjustment = options.adjustments?.get(ticker)
    const before = currentFactors.get(ticker)!
    if (!options.effectiveDate && adjustment !== undefined && adjustment !== 1 && sameFactor(before / adjustment, table.factors.get(ticker)!)) {
      statements.push(...switchPeriodStatements(ticker, table.asOf, table.factors.get(ticker)!, 'csv', 'split_ex_date',
        names.get(ticker) ?? null, fetchId, `AdjFactor ${adjustment}`))
      earliest(table.asOf)
    } else unexplained.push(ticker)
  }
  const membershipChanged = change.added.length > 0 || change.removed.length > 0 || unexplained.length > 0
  const reviewDay = isPeriodicReviewDate(table.asOf)
  if (membershipChanged) {
    const from = options.effectiveDate ?? (reviewDay ? table.asOf : null)
    if (!from) {
      await execBatch([finish('pending_review', `定期見直しの日でも分割でもない変更（足す ${change.added.join('・') || 'なし'}、`
        + `外す ${change.removed.join('・') || 'なし'}、係数 ${unexplained.join('・') || 'なし'}）。発表の日付を CLI で入れてください`)])
      return { ...result, status: 'pending_review', rebuildFrom: null }
    }
    const dateBasis = options.dateBasis ?? (options.effectiveDate ? 'announcement_cli' : 'periodic_rule')
    for (const ticker of change.removed) statements.push(...switchPeriodStatements(ticker, from, null, 'csv', dateBasis, null, fetchId, null))
    for (const ticker of [...change.added, ...unexplained]) {
      statements.push(...switchPeriodStatements(ticker, from, table.factors.get(ticker)!, options.effectiveDate ? 'manual' : 'csv',
        dateBasis, names.get(ticker) ?? null, fetchId, null))
    }
    earliest(from)
  } else if (reviewDay && !current.some((row) => row.valid_from >= table.asOf)) {
    result.warnings.push(`定期見直しの日 ${table.asOf} なのに係数の CSV が変わっていません`)
  }
  result.status = statements.length > 0 ? 'success' : 'unchanged'
  if (result.rebuildFrom) statements.push(rebuildRequestStatement(result.rebuildFrom, nowSeconds))
  await execBatch([...statements, finish(result.status, result.warnings.join(' / ') || null)])
  return result
}

// ─── 日ごとの計算（6 章） ───
export type DayStatus = 'computed' | 'computed_incomplete' | 'not_yet' | 'no_previous_official' | 'no_periods' | 'no_base_prices' | 'previous_day_missing'

/**
 * date の内訳を計算して index_constituent_daily に書く（その日の行を消して入れ直す、1 つの取引）。
 * 前の営業日 = 公式の終値がある date より前の最後の日。カレンダーの前の営業日がそれより後なら、前の日の公式がまだ無い。
 * 基準価格は、表に残した前の日の使った値（値が無かった日は carried の値）。無ければ J-Quants の前の日の終値。
 * 分割の日（AdjFactor ≠ 1）で期間がそれより前から続く銘柄は、その日から「前の係数 ÷ AdjFactor」の仮の期間を作る（4-4）。
 */
export async function computeAndStoreDay(date: string, fetchRows: FetchRows, nowSeconds: number): Promise<DayStatus> {
  const periods = await periodsOn(date)
  if (periods.length === 0) return 'no_periods'
  const previous = await execGet<{ date: string; close: number }>(
    'SELECT date, close FROM index_official_daily WHERE index_id = ? AND date < ? ORDER BY date DESC LIMIT 1', [ID, date])
  const calendarPrevious = getPreviousJpTradingDate(date)
  if (!previous || (calendarPrevious && calendarPrevious > previous.date)) return 'no_previous_official'
  const members = new Set(periods.map((row) => row.ticker))
  const todayRows = (await fetchRows(date)).filter((row) => members.has(fromJQuantsCode(row.Code)))
  if (todayRows.length === 0) return 'not_yet'
  const today = new Map<string, ConstituentBar>(todayRows.map((row) => [fromJQuantsCode(row.Code), { close: row.C, adjFactor: row.AdjFactor }]))

  const stored = new Map((await execAll<{ ticker: string; price: number | null }>(
    'SELECT ticker, price FROM index_constituent_daily WHERE index_id = ? AND date = ? AND basis = ?',
    [ID, previous.date, INDEX_BREAKDOWN_BASIS])).filter((row) => row.price !== null).map((row) => [row.ticker, Number(row.price)]))
  const base = new Map<string, ConstituentBar>([...stored].map(([ticker, price]) => [ticker, { close: price, adjFactor: 1 }]))
  if ([...members].some((ticker) => !base.has(ticker))) {
    for (const row of await fetchRows(previous.date)) {
      const ticker = fromJQuantsCode(row.Code)
      if (members.has(ticker) && !base.has(ticker)) base.set(ticker, { close: row.C, adjFactor: 1 })
    }
  }

  const statements: Statement[] = []
  const factors = new Map<string, number>()
  const laterStored = await execGet<{ n: number }>('SELECT COUNT(*) AS n FROM index_constituent_daily WHERE index_id = ? AND date > ?', [ID, date])
  for (const period of periods) {
    const adjustment = today.get(period.ticker)?.adjFactor
    let factor = Number(period.effective_factor)
    if (typeof adjustment === 'number' && adjustment > 0 && adjustment !== 1 && period.valid_from < date) {
      factor /= adjustment
      statements.push(...switchPeriodStatements(period.ticker, date, factor, 'split_provisional', 'split_ex_date', period.source_name, null,
        `前の係数 ÷ AdjFactor ${adjustment}`))
      // 後の日がもう計算済みなら（遅れて分割が分かった）、その日からの作り直しを同じ取引で頼む
      if (Number(laterStored?.n) > 0 && !statements.some((item) => item.sql.includes("'rebuild_request'"))) {
        statements.push(rebuildRequestStatement(date, nowSeconds))
      }
    }
    factors.set(period.ticker, factor)
  }
  const [day] = computeBreakdown({
    dates: [previous.date, date], bars: new Map([[previous.date, base], [date, today]]), factors, anchorIndex: 1,
    officialCloses: new Map([[previous.date, Number(previous.close)]]),
  })
  if (day.status !== 'computed' && day.status !== 'computed_incomplete') return day.status
  statements.push({ sql: 'DELETE FROM index_constituent_daily WHERE index_id = ? AND date = ?', args: [ID, date] })
  const insert = `INSERT INTO index_constituent_daily (index_id, date, ticker, price, base_price, adj_factor, price_status, factor,
    contribution_points, divisor, basis, computed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  for (const row of day.rows) {
    statements.push({ sql: insert, args: [ID, date, row.ticker, row.price, row.base, row.adjFactor, row.carried ? 'carried' : 'trade',
      row.factor, day.contributions.get(row.ticker) ?? 0, day.divisor, INDEX_BREAKDOWN_BASIS, nowSeconds] })
  }
  for (const ticker of day.noBase) {
    statements.push({ sql: insert, args: [ID, date, ticker, today.get(ticker)?.close ?? null, null, null, 'no_base', factors.get(ticker) ?? null,
      null, day.divisor, INDEX_BREAKDOWN_BASIS, nowSeconds] })
  }
  await execBatch(statements)
  return day.status
}

/** 直近 n 営業日（カレンダーの目安）のうち、まだ今の版で計算していない日（古い順）。 */
export async function pendingRecentDates(today: string, count = 5): Promise<string[]> {
  const from = new Date(Date.parse(`${today}T00:00:00Z`) - (count * 2 + 14) * 86_400_000).toISOString().slice(0, 10)
  const dates = getJpTradingDates(from, today).slice(-count)
  // 基準価格の無い銘柄を外した日（computed_incomplete）は、済みに数えずに次の回でも計算し直す
  const done = new Set((await execAll<{ date: string }>(`SELECT date FROM index_constituent_daily
    WHERE index_id = ? AND basis = ? AND date >= ? GROUP BY date HAVING SUM(price_status = 'no_base') = 0`,
  [ID, INDEX_BREAKDOWN_BASIS, dates[0] ?? today])).map((row) => row.date))
  return dates.filter((date) => !done.has(date))
}

/**
 * from から today まで作り直す。計算できない日も、前の行は消さない（失敗しても前の値を残す決まり）。
 * 全部の日が計算できた（まだ J-Quants の行が無い新しい端の日を除く）ときだけ、作り直しの頼みを済みにする。
 */
export async function rebuildFrom(from: string, today: string, fetchRows: FetchRows, nowSeconds: number,
  heartbeat: () => Promise<void> = async () => {}): Promise<{ statuses: Map<string, DayStatus>; complete: boolean }> {
  const statuses = new Map<string, DayStatus>()
  for (const date of getJpTradingDates(from, today)) {
    await heartbeat() // 長い作り直しでもロックを延ばす。ロックを失えば投げて、以後は書かない
    statuses.set(date, await computeAndStoreDay(date, fetchRows, nowSeconds))
  }
  // 新しい端の「まだ」の日は、前の行が無いときだけ済みに数える（前の行が残る日は、古い期間の値なので作り直しを続ける）
  const stored = new Set((await execAll<{ date: string }>('SELECT DISTINCT date FROM index_constituent_daily WHERE index_id = ? AND date >= ?',
    [ID, from])).map((row) => row.date))
  const entries = [...statuses]
  while (entries.length > 0 && ['not_yet', 'no_previous_official'].includes(entries.at(-1)![1]) && !stored.has(entries.at(-1)![0])) entries.pop()
  const complete = entries.some(([, status]) => status === 'computed') // 1 日も計算できなければ、頼みは残す
    && entries.every(([, status]) => status === 'computed' || status === 'no_periods')
  if (complete) await finishRebuildRequests(from, nowSeconds)
  return { statuses, complete }
}

export const tradingDaysBetween = (from: string, to: string) => getJpTradingDates(from, to).length
