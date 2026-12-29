// その日の 6 ステージの分布を stage_distribution_daily に作る（計画書 (a) plan-stage-distribution-20261220.md）。
//
//   毎日の分（既定）: 直近 STAGE_DISTRIBUTION_RECENT_DATES 日（10 日）を数え直し、保存した行と違う日だけ書き直す。
//                     取り直しで過去の日が変わることがあるため。過去分（--backfill）が済むまでは何もしない。
//   過去分（--backfill）: daily_snapshots を行の番号（rowid）の順に 1 万行ずつ 1 回だけ読み、全部の日を数え、
//                     年ごとに 1 つの取引で書き直す。もう一度流しても同じ結果になる。読む速さに上限を付ける。
//
// 数える銘柄は、その日に daily_snapshots の行がある銘柄（ticker_universe.active では絞らない）。業種は今の分類。
// 分割の補正漏れの 19 銘柄と、33 業種のコードが無い・「その他」の銘柄は除き、excluded に数える。

import { db, ensureReady, execAll, execBatch, execGet, execRun } from '@/lib/db/client'
import { batchRuns } from '@/lib/db/schema'
import { acquireExclusiveUpdateLock, type UpdateLockHandle } from '@/lib/server/update-lock'
import { eq } from 'drizzle-orm'
import {
  STAGE_DISTRIBUTION_AXES,
  STAGE_DISTRIBUTION_BACKFILL_JOB_TYPE,
  STAGE_DISTRIBUTION_BASIS,
  STAGE_DISTRIBUTION_DDL,
  StageDistributionAccumulator,
  parseStageDistributionTaxonomies,
  stageDistributionRowsSignature,
  type StageDistributionRow,
  type StageDistributionTaxonomy,
  type TickerClassification,
} from '@/lib/stage-distribution'

const MARKET = 'JP'
const JOB_TYPE = 'stage_distribution'
const BACKFILL_JOB_TYPE = STAGE_DISTRIBUTION_BACKFILL_JOB_TYPE
const RECENT_DATES = Math.max(1, Math.min(60, Number(process.env.STAGE_DISTRIBUTION_RECENT_DATES ?? 10) || 10))
const BACKFILL_CHUNK_ROWS = Math.max(1, Number(process.env.STAGE_DISTRIBUTION_CHUNK_ROWS ?? 10_000) || 10_000)
// 読む速さの上限（MB/秒）。1 行あたりの大きさは、計画書 4 章の見積もり（約 170 バイト）を使う。0 なら上限なし（試験用）。
const BACKFILL_MAX_MBPS = Number(process.env.STAGE_DISTRIBUTION_MAX_MBPS ?? 30)
const ESTIMATED_ROW_BYTES = 170
const STAGE_COLUMNS = STAGE_DISTRIBUTION_AXES.map((axis) => axis.column).join(', ')

type SnapshotRow = { ticker: string; date: string } & Record<(typeof STAGE_DISTRIBUTION_AXES)[number]['column'], number | null>

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

async function loadClassifications(): Promise<Map<string, TickerClassification>> {
  // 今の分類: ticker_universe を先に、無い銘柄は historical_universe。60 分類は stock_classification の大分類。
  const rows = await execAll<{ ticker: string; sector33: string | null; class60: string | null }>(`
    WITH tickers AS (
      SELECT ticker FROM ticker_universe
      UNION
      SELECT ticker FROM historical_universe
    )
    SELECT t.ticker AS ticker,
           COALESCE(tu.sector33_code, hu.sector33_code) AS sector33,
           sc.major_category AS class60
    FROM tickers AS t
    LEFT JOIN ticker_universe AS tu ON tu.ticker = t.ticker
    LEFT JOIN historical_universe AS hu ON hu.ticker = t.ticker
    LEFT JOIN stock_classification AS sc ON sc.ticker = t.ticker
  `)
  return new Map(rows.map((row) => [row.ticker, { sector33: row.sector33, class60: row.class60 }]))
}

function addRow(accumulator: StageDistributionAccumulator, row: SnapshotRow): void {
  accumulator.add(row.date, row.ticker, STAGE_DISTRIBUTION_AXES.map((axis) => row[axis.column]))
}

// 行は JSON にまとめ、5,000 行ごとに 1 つの文（json_each）で入れる。1 行 1 文や 100 行 1 文だと、準備した文が
// GC まで残り、過去分の 1 年ごとに 0.15〜0.5 GB ずつ増えたため（合成データ 100 万〜160 万行で測った）。
const INSERT_ROWS_PER_STATEMENT = 5_000
const INSERT_SQL = `
  INSERT INTO stage_distribution_daily (
    market, date, axis, taxonomy, group_key, total, s1, s2, s3, s4, s5, s6, unknown, excluded, basis, computed_at
  )
  SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]'),
         json_extract(value, '$[4]'), json_extract(value, '$[5]'), json_extract(value, '$[6]'), json_extract(value, '$[7]'),
         json_extract(value, '$[8]'), json_extract(value, '$[9]'), json_extract(value, '$[10]'), json_extract(value, '$[11]'),
         json_extract(value, '$[12]'), json_extract(value, '$[13]'), ?, unixepoch()
  FROM json_each(?)`

function insertStatements(rows: readonly StageDistributionRow[]) {
  const statements: { sql: string; args: string[] }[] = []
  for (let start = 0; start < rows.length; start += INSERT_ROWS_PER_STATEMENT) {
    const part = rows.slice(start, start + INSERT_ROWS_PER_STATEMENT).map((row) => [row.market, row.date, row.axis,
      row.taxonomy, row.groupKey, row.total, row.s1, row.s2, row.s3, row.s4, row.s5, row.s6, row.unknown, row.excluded])
    statements.push({ sql: INSERT_SQL, args: [STAGE_DISTRIBUTION_BASIS, JSON.stringify(part)] })
  }
  return statements
}

function taxonomyPlaceholders(taxonomies: readonly StageDistributionTaxonomy[]): { sql: string; args: string[] } {
  const names = ['all', ...taxonomies]
  return { sql: names.map(() => '?').join(', '), args: names }
}

/**
 * 消す文と、日ごとの行を入れる文を 1 つの取引で流す。消す範囲は呼ぶ側が決める（毎日の分は書き直す日、
 * 過去分は年の全体）。無くなった区分・日の行も残らない。
 */
async function writeDates(
  accumulator: StageDistributionAccumulator,
  dates: readonly string[],
  deletion: { sql: string; args: (string | number)[] },
  lock: UpdateLockHandle | null,
): Promise<number> {
  const rows = dates.flatMap((date) => accumulator.rowsForDate(MARKET, date))
  await execBatch([deletion, ...insertStatements(rows)])
  await lock?.heartbeat()
  return rows.length
}

async function storedSignature(date: string, taxonomies: readonly StageDistributionTaxonomy[]): Promise<string> {
  const taxonomy = taxonomyPlaceholders(taxonomies)
  const rows = await execAll<StageDistributionRow & { group_key: string }>(`
    SELECT market, date, axis, taxonomy, group_key, total, s1, s2, s3, s4, s5, s6, unknown, excluded
    FROM stage_distribution_daily
    WHERE market = ? AND date = ? AND taxonomy IN (${taxonomy.sql}) AND basis = ?
  `, [MARKET, date, ...taxonomy.args, STAGE_DISTRIBUTION_BASIS])
  return stageDistributionRowsSignature(rows.map((row) => ({ ...row, groupKey: row.group_key })))
}

async function runDaily(taxonomies: readonly StageDistributionTaxonomy[], lock: UpdateLockHandle | null) {
  // 最後の過去分が成功しているときだけ。流し直しが途中で止まった（failed・running のまま）間は、年ごとに古い行と
  // 新しい行が混ざっているので、毎日の分も止めて、過去分の流し直しを待つ。
  const latestBackfill = await execGet<{ status: string }>(
    `SELECT status FROM batch_runs WHERE job_type = ? ORDER BY id DESC LIMIT 1`, [BACKFILL_JOB_TYPE])
  if (latestBackfill?.status !== 'success') {
    console.log(`stage distribution: the backfill has not finished yet (latest: ${latestBackfill?.status ?? 'none'}); the daily update does nothing until it has`)
    return { status: 'waiting_for_backfill' as const, dates: 0, changed: 0, rows: 0 }
  }
  const dates = (await execAll<{ date: string }>(
    `SELECT DISTINCT date FROM daily_snapshots ORDER BY date DESC LIMIT ?`, [RECENT_DATES])).map((row) => row.date).sort()
  if (dates.length === 0) return { status: 'no_snapshots' as const, dates: 0, changed: 0, rows: 0 }
  const accumulator = new StageDistributionAccumulator(taxonomies, await loadClassifications())
  const snapshots = await execAll<SnapshotRow>(
    `SELECT ticker, date, ${STAGE_COLUMNS} FROM daily_snapshots WHERE date >= ? AND date <= ?`, [dates[0], dates.at(-1)!])
  for (const row of snapshots) addRow(accumulator, row)
  const changed: string[] = []
  for (const date of dates) {
    const next = stageDistributionRowsSignature(accumulator.rowsForDate(MARKET, date))
    if (next !== await storedSignature(date, taxonomies)) changed.push(date)
  }
  // 窓の最初の日より後で daily_snapshots から日ごと消えた日は、どの分類の行も消す（入れる行は無い）。
  const vanished = (await execAll<{ date: string }>(
    `SELECT DISTINCT date FROM stage_distribution_daily WHERE market = ? AND date >= ?`, [MARKET, dates[0]]))
    .map((row) => row.date).filter((date) => !dates.includes(date))
  const taxonomy = taxonomyPlaceholders(taxonomies)
  const marks = (values: readonly string[]) => values.map(() => '?').join(', ')
  const rows = changed.length + vanished.length === 0 ? 0 : await writeDates(accumulator, changed, {
    sql: `DELETE FROM stage_distribution_daily WHERE market = ? AND ((taxonomy IN (${taxonomy.sql}) AND date IN (${marks(changed)})) OR date IN (${marks(vanished)}))`,
    args: [MARKET, ...taxonomy.args, ...changed, ...vanished],
  }, lock)
  console.log(`stage distribution: read ${snapshots.length} snapshot rows over ${dates[0]}..${dates.at(-1)}; `
    + `rewrote ${changed.length} of ${dates.length} dates (${rows} rows)${changed.length ? `: ${changed.join(', ')}` : ''}`
    + `${vanished.length ? `; removed ${vanished.length} dates no longer in daily_snapshots: ${vanished.join(', ')}` : ''}`)
  return { status: 'ok' as const, dates: dates.length, changed: changed.length + vanished.length, rows }
}

async function runBackfill(taxonomies: readonly StageDistributionTaxonomy[], lock: UpdateLockHandle | null) {
  const accumulator = new StageDistributionAccumulator(taxonomies, await loadClassifications())
  const startedAt = Date.now()
  let lastRowid = 0
  let readRows = 0
  for (;;) {
    const chunk = await execAll<SnapshotRow & { rid: number }>(
      `SELECT rowid AS rid, ticker, date, ${STAGE_COLUMNS} FROM daily_snapshots WHERE rowid > ? ORDER BY rowid LIMIT ?`,
      [lastRowid, BACKFILL_CHUNK_ROWS])
    if (chunk.length === 0) break
    for (const row of chunk) addRow(accumulator, row)
    lastRowid = Number(chunk.at(-1)!.rid)
    readRows += chunk.length
    if (BACKFILL_MAX_MBPS > 0) {
      const earliestMs = (readRows * ESTIMATED_ROW_BYTES) / (BACKFILL_MAX_MBPS * 1_000_000) * 1_000
      const waitMs = earliestMs - (Date.now() - startedAt)
      if (waitMs > 0) await sleep(waitMs)
    }
    if (readRows % (BACKFILL_CHUNK_ROWS * 20) < chunk.length) {
      console.log(`stage distribution backfill: read ${readRows} rows (${Math.round((Date.now() - startedAt) / 1000)} s)`)
      await lock?.heartbeat()
    }
  }
  const dates = accumulator.dates()
  // 元が空のとき（読む DB の取り違えなど）は、前の行を残したまま成功にしない。
  if (dates.length === 0) throw new Error('stage distribution backfill: daily_snapshots has no rows; nothing was rewritten')
  const taxonomy = taxonomyPlaceholders(taxonomies)
  const years = [...new Set(dates.map((date) => date.slice(0, 4)))]
  let rows = 0
  for (const year of years) {
    // 年ごとに 1 つの取引。その年の前の行（今は daily_snapshots に無い日の行も）を消してから入れる。
    const yearDates = dates.filter((date) => date.startsWith(year))
    rows += await writeDates(accumulator, yearDates, {
      sql: `DELETE FROM stage_distribution_daily WHERE market = ? AND taxonomy IN (${taxonomy.sql}) AND date >= ? AND date <= ?`,
      args: [MARKET, ...taxonomy.args, `${year}-01-01`, `${year}-12-31`],
    }, lock)
    console.log(`stage distribution backfill: wrote ${year} (${yearDates.length} dates)`)
  }
  // daily_snapshots に無い日（年ごと・日ごと消えた日）は、どの分類の行も消す（年のループは今の分類の行しか消さない）。
  await execRun(`DELETE FROM stage_distribution_daily WHERE market = ? AND date NOT IN (${dates.map(() => '?').join(', ')})`,
    [MARKET, ...dates])
  console.log(`stage distribution backfill: ${readRows} snapshot rows, ${dates.length} dates, ${rows} rows `
    + `(${dates[0] ?? '-'}..${dates.at(-1) ?? '-'}, ${Math.round((Date.now() - startedAt) / 1000)} s)`)
  return { status: 'ok' as const, dates: dates.length, changed: dates.length, rows }
}

async function main(): Promise<void> {
  await ensureReady()
  const backfill = process.argv.includes('--backfill')
  // 本番は SKIP_SCHEMA_ENSURE=1 で migrate が動かないので、表は過去分（承認された塊で流す）がここで作る（無ければ）。
  // 毎日の分は、過去分が済むまで表に触れない（runDaily）。
  if (backfill) for (const statement of STAGE_DISTRIBUTION_DDL) await execRun(statement)
  const taxonomies = parseStageDistributionTaxonomies(process.env.STAGE_DISTRIBUTION_TAXONOMIES)
  const skipLock = !backfill && process.env.STAGE_DISTRIBUTION_SKIP_LOCK === '1'
  const lock = skipLock ? null : await acquireExclusiveUpdateLock(JOB_TYPE)
  if (!skipLock && !lock) throw new Error('stage distribution deferred: another update writer is active')
  const [run] = await db.insert(batchRuns).values({
    jobType: backfill ? BACKFILL_JOB_TYPE : JOB_TYPE,
    startedAt: new Date(),
    status: 'running',
  }).returning({ id: batchRuns.id })
  try {
    const result = backfill ? await runBackfill(taxonomies, lock) : await runDaily(taxonomies, lock)
    await db.update(batchRuns).set({
      finishedAt: new Date(), status: 'success', succeeded: result.changed, rowsInserted: result.rows, errorSummary: null,
    }).where(eq(batchRuns.id, run.id))
  } catch (error) {
    await db.update(batchRuns).set({
      finishedAt: new Date(), status: 'failed', failed: 1, errorSummary: error instanceof Error ? error.message : String(error),
    }).where(eq(batchRuns.id, run.id))
    throw error
  } finally {
    await lock?.release()
  }
}

main().catch((error) => {
  console.error('Fatal:', error)
  process.exit(1)
})
