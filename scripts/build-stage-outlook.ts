// 「次の 6 ステージの見込み」の 2 つの表（stage_code_outlook_summary・stage_code_outlook_next）を 1 回だけ作る
// （計画書 (b) plan-next-stage-outlook-20261220.md 4 章。数え方は lib/stage-outlook.ts）。毎日の処理には入れない。
//
//   - 読むのは 2016-11-01〜2022-12-30 の ohlcv_daily と daily_snapshots だけ（問い合わせに日付の範囲を書く）。
//     銘柄ごとに、主キー (ticker, date) の順に読む。読む速さに上限を付ける（STAGE_OUTLOOK_MAX_MBPS、既定 30）。
//   - 書くのは最後の 1 つの取引。同じ定義の版の行を消してから入れるので、もう一度流しても同じ結果になる。
//   - 本番で流すのは、配置の後に運用の会話でオーナーの承認をいただいた塊から。
//   - STAGE_OUTLOOK_DEFINITION_VERSION=v2 なら、1 回の読みで v2（売買代金 1 億円以上の場面だけ）の上下・次の 6 桁と、
//     騰落率の分布（区間の件数・分位）をまとめて作る。既定は v1 で、v1 の数え方と行は変えない。
//     v2 は 20 行の平均のために、銘柄ごとに期間の始まりより前の 19 行も読む（場面は 2016-11-01 から）。騰落率は読む間だけメモリに持つ（1 つ 4 バイト）。

import { db, ensureReady, execAll, execBatch, execGet, execRun } from '@/lib/db/client'
import { batchRuns } from '@/lib/db/schema'
import { acquireExclusiveUpdateLock } from '@/lib/server/update-lock'
import { eq } from 'drizzle-orm'
import {
  STAGE_OUTLOOK_BUILD_JOB_TYPE,
  STAGE_OUTLOOK_DDL,
  STAGE_OUTLOOK_DEFINITION,
  STAGE_OUTLOOK_TURNOVER_WINDOW,
  STAGE_OUTLOOK_V2_DEFINITION,
  STAGE_OUTLOOK_END,
  STAGE_OUTLOOK_EXCLUDED_TICKERS,
  STAGE_OUTLOOK_STAGE_COLUMNS,
  STAGE_OUTLOOK_START,
  StageOutlookAccumulator,
  stageOutlookCode,
  type StageOutlookDay,
} from '@/lib/stage-outlook'

// 読む速さの上限（MB/秒）。1 行あたりの大きさは、終値の行とスナップショットの行を合わせた見積もり。0 なら上限なし（試験用）。
// 数でない・負の値は、上限なしにせず止める（打ち間違いで OWC を速く読まないため）。
const MAX_MBPS_TEXT = process.env.STAGE_OUTLOOK_MAX_MBPS ?? '30'
const MAX_MBPS = Number(MAX_MBPS_TEXT)
if (MAX_MBPS_TEXT.trim() === '' || !Number.isFinite(MAX_MBPS) || MAX_MBPS < 0) {
  throw new Error(`stage outlook: STAGE_OUTLOOK_MAX_MBPS must be a number >= 0 (got "${MAX_MBPS_TEXT}")`)
}
const ESTIMATED_BYTES_PER_DAY = 280
// 作る版。打ち間違いで v1 を消さないよう、v1・v2 以外は止める
const VERSION_TEXT = (process.env.STAGE_OUTLOOK_DEFINITION_VERSION ?? 'v1').trim()
if (VERSION_TEXT !== 'v1' && VERSION_TEXT !== 'v2') {
  throw new Error(`stage outlook: STAGE_OUTLOOK_DEFINITION_VERSION must be v1 or v2 (got "${VERSION_TEXT}")`)
}
const V2 = VERSION_TEXT === 'v2'
const DEFINITION = V2 ? STAGE_OUTLOOK_V2_DEFINITION : STAGE_OUTLOOK_DEFINITION
// 騰落率を持つ v2 のメモリの上限（MB、既定 1,536）。見積もり（約 940 万個×4 バイト）より大きく増えたら、書かずに止める
const MAX_RSS_MB = Number(process.env.STAGE_OUTLOOK_MAX_RSS_MB ?? '1536')
if (!Number.isFinite(MAX_RSS_MB) || MAX_RSS_MB <= 0) throw new Error('stage outlook: STAGE_OUTLOOK_MAX_RSS_MB must be a positive number')
// 行は JSON にまとめ、5,000 行ごとに 1 つの文（json_each）で入れる（scripts/batch-stage-distribution.ts と同じ理由）。
const INSERT_ROWS_PER_STATEMENT = 5_000
// ロックの期限（45 分）を切らさないよう、読む間は時間で heartbeat を送る（銘柄の数では送らない。読むのが遅くても切れない）
const HEARTBEAT_EVERY_MS = 60_000

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

type SnapshotRow = { date: string } & Record<(typeof STAGE_OUTLOOK_STAGE_COLUMNS)[number], number | null>

function jsonInsertStatements(table: string, columns: readonly string[], rows: readonly (string | number | null)[][]) {
  const values = columns.map((_, index) => `json_extract(value, '$[${index}]')`).join(', ')
  const sql = `INSERT INTO ${table} (definition, ${columns.join(', ')}) SELECT ?, ${values} FROM json_each(?)`
  const statements: { sql: string; args: string[] }[] = []
  for (let start = 0; start < rows.length; start += INSERT_ROWS_PER_STATEMENT) {
    statements.push({ sql, args: [DEFINITION, JSON.stringify(rows.slice(start, start + INSERT_ROWS_PER_STATEMENT))] })
  }
  return statements
}

async function nextTicker(after: string): Promise<string | null> {
  // 主キーの先頭（ticker）を 1 つずつ進む（表を頭から読まない）
  return (await execGet<{ ticker: string }>(
    `SELECT ticker FROM ohlcv_daily WHERE ticker > ? ORDER BY ticker LIMIT 1`, [after]))?.ticker ?? null
}

async function build(lock: Awaited<ReturnType<typeof acquireExclusiveUpdateLock>>) {
  const startedAt = Date.now()
  const calendar = (await execAll<{ date: string }>(
    `SELECT DISTINCT date FROM ohlcv_daily WHERE date >= ? AND date <= ? ORDER BY date`,
    [STAGE_OUTLOOK_START, STAGE_OUTLOOK_END])).map((row) => row.date)
  // 元が空のとき（読む DB の取り違えなど）は、前の行を残したまま成功にしない。
  if (calendar.length === 0) throw new Error('stage outlook: ohlcv_daily has no rows in the period; nothing was rewritten')
  const dayIndex = new Map(calendar.map((date, index) => [date, index]))
  const excluded = new Set(STAGE_OUTLOOK_EXCLUDED_TICKERS)
  const accumulator = new StageOutlookAccumulator(calendar.length, { definition: DEFINITION, sceneFrom: STAGE_OUTLOOK_START })
  let tickers = 0
  let readDays = 0
  let lastHeartbeat = Date.now()
  const keepLock = async () => {
    if (Date.now() - lastHeartbeat < HEARTBEAT_EVERY_MS) return
    await lock?.heartbeat()
    lastHeartbeat = Date.now()
  }
  for (let ticker = await nextTicker(''); ticker != null; ticker = await nextTicker(ticker)) {
    await keepLock() // 飛ばす銘柄（除く銘柄・期間に値の無い銘柄）が続いても送る
    if (excluded.has(ticker)) continue
    const prices = await execAll<{ date: string; close: number; volume: number | null }>(
      `SELECT date, close${V2 ? ', volume' : ', NULL AS volume'} FROM ohlcv_daily WHERE ticker = ? AND date >= ? AND date <= ? ORDER BY date`,
      [ticker, STAGE_OUTLOOK_START, STAGE_OUTLOOK_END])
    if (prices.length === 0) continue
    // v2: 始まりの日の場面でも直近 20 行（その日を含む）で平均できるよう、始まりより前の 19 行を足す（場面にはしない）
    const before = V2 ? (await execAll<{ date: string; close: number; volume: number | null }>(
      `SELECT date, close, volume FROM ohlcv_daily WHERE ticker = ? AND date < ? ORDER BY date DESC LIMIT ${STAGE_OUTLOOK_TURNOVER_WINDOW - 1}`,
      [ticker, STAGE_OUTLOOK_START])).reverse() : []
    const snapshots = await execAll<SnapshotRow>(
      `SELECT date, ${STAGE_OUTLOOK_STAGE_COLUMNS.join(', ')} FROM daily_snapshots
        WHERE ticker = ? AND date >= ? AND date <= ? ORDER BY date`,
      [ticker, STAGE_OUTLOOK_START, STAGE_OUTLOOK_END])
    const codes = new Map(snapshots.map((row) => [row.date, stageOutlookCode(STAGE_OUTLOOK_STAGE_COLUMNS.map((column) => row[column]))]))
    const days: StageOutlookDay[] = [
      // 前の行は平均のためだけ（code なし・通し番号 −1。N 本先は場面より後の行だけを見るので、通し番号は使わない）
      ...before.map((row): StageOutlookDay => ({ dayIndex: -1, date: row.date, close: Number(row.close), code: null, volume: row.volume == null ? null : Number(row.volume) })),
      ...prices.map((row): StageOutlookDay => ({
        dayIndex: dayIndex.get(row.date)!, date: row.date, close: Number(row.close), code: codes.get(row.date) ?? null,
        volume: row.volume == null ? null : Number(row.volume),
      })),
    ]
    accumulator.addTicker(ticker, days)
    tickers += 1
    readDays += prices.length + before.length
    if (MAX_MBPS > 0) {
      const earliestMs = (readDays * ESTIMATED_BYTES_PER_DAY) / (MAX_MBPS * 1_000_000) * 1_000
      for (let waitMs = earliestMs - (Date.now() - startedAt); waitMs > 0; waitMs = earliestMs - (Date.now() - startedAt)) {
        // 待ちは次の heartbeat の時刻で区切る（60 秒ごとに送る）
        await sleep(Math.min(waitMs, Math.max(1_000, HEARTBEAT_EVERY_MS - (Date.now() - lastHeartbeat))))
        await keepLock()
      }
    }
    if (V2 && tickers % 100 === 0) {
      const rssMb = process.memoryUsage().rss / 1_048_576
      if (rssMb > MAX_RSS_MB) throw new Error(`stage outlook: memory ${Math.round(rssMb)} MB is over ${MAX_RSS_MB} MB; nothing was rewritten`)
    }
    if (tickers % 500 === 0) {
      console.log(`stage outlook: read ${tickers} tickers, ${readDays} days (${Math.round((Date.now() - startedAt) / 1000)} s)`)
    }
  }
  // スナップショットが空・ステージがすべて決まらないなどで場面が 1 つも無いときも、前の行を残したまま成功にしない。
  if (accumulator.scenes === 0) throw new Error('stage outlook: no day has all six stages in the period; nothing was rewritten')
  const summary = accumulator.summaryRows()
  const next = accumulator.nextRows()
  const returnBins = V2 ? accumulator.returnBinRows() : []
  const returnSummary = V2 ? accumulator.returnSummaryRows() : []
  const statements = [
    { sql: `DELETE FROM stage_code_outlook_summary WHERE definition = ?`, args: [DEFINITION] },
    { sql: `DELETE FROM stage_code_outlook_next WHERE definition = ?`, args: [DEFINITION] },
    ...(V2 ? [
      { sql: `DELETE FROM stage_code_outlook_return_bins WHERE definition = ?`, args: [DEFINITION] },
      { sql: `DELETE FROM stage_code_outlook_return_summary WHERE definition = ?`, args: [DEFINITION] },
    ] : []),
    ...jsonInsertStatements('stage_code_outlook_summary',
      ['code', 'horizon_days', 'n_up', 'n_down', 'n_flat', 'n_tickers_up', 'n_tickers_down', 'n_dates', 'n_excluded'],
      summary.map((row) => [row.code, row.horizonDays, row.nUp, row.nDown, row.nFlat, row.nTickersUp, row.nTickersDown, row.nDates, row.nExcluded])),
    ...jsonInsertStatements('stage_code_outlook_next',
      ['code', 'horizon_days', 'direction', 'next_code', 'n', 'n_tickers'],
      next.map((row) => [row.code, row.horizonDays, row.direction, row.nextCode, row.n, row.nTickers])),
    ...jsonInsertStatements('stage_code_outlook_return_bins',
      ['code', 'horizon_days', 'bin', 'n'],
      returnBins.map((row) => [row.code, row.horizonDays, row.bin, row.n])),
    ...jsonInsertStatements('stage_code_outlook_return_summary',
      ['code', 'horizon_days', 'n', 'n_tickers', 'p10', 'p25', 'p50', 'p75', 'p90'],
      returnSummary.map((row) => [row.code, row.horizonDays, row.n, row.nTickers, row.p10, row.p25, row.p50, row.p75, row.p90])),
  ]
  if (V2) {
    // v2 は、N 日後まで数えられた場面（上下の表と分布）が無ければ、前の v2 を消さずに止める
    if (summary.length === 0 || returnSummary.length === 0) throw new Error('stage outlook: v2 has no scene with a 10- or 20-day outcome; nothing was rewritten')
    // 行と入れる文（JSON）を作った後に見る（分位の並べ替え・行の配列・文の分も入れて、大きすぎれば書かない）
    const rssMb = process.memoryUsage().rss / 1_048_576
    if (rssMb > MAX_RSS_MB) throw new Error(`stage outlook: memory ${Math.round(rssMb)} MB is over ${MAX_RSS_MB} MB; nothing was rewritten`)
  }
  await execBatch(statements)
  console.log(`stage outlook: ${DEFINITION}: ${tickers} tickers, ${readDays} days, ${accumulator.scenes} scenes `
    + `(${calendar[0]}..${calendar.at(-1)}); wrote ${summary.length} summary rows, ${next.length} next rows`
    + `${V2 ? `, ${returnBins.length} return bin rows, ${returnSummary.length} return summary rows (${accumulator.returnValueCount} values, rss ${Math.round(process.memoryUsage().rss / 1_048_576)} MB)` : ''} `
    + `(${Math.round((Date.now() - startedAt) / 1000)} s)`)
  return { rows: summary.length + next.length + returnBins.length + returnSummary.length, scenes: accumulator.scenes }
}

async function main(): Promise<void> {
  await ensureReady()
  const lock = await acquireExclusiveUpdateLock(STAGE_OUTLOOK_BUILD_JOB_TYPE)
  if (!lock) throw new Error('stage outlook deferred: another update writer is active')
  let run: { id: number } | undefined
  try {
    // 表を作るのも、記録の行を書くのも、ロックを取った後（失敗してもロックは finally で返す）
    for (const statement of STAGE_OUTLOOK_DDL) await execRun(statement)
    ;[run] = await db.insert(batchRuns).values({
      jobType: STAGE_OUTLOOK_BUILD_JOB_TYPE, startedAt: new Date(), status: 'running',
    }).returning({ id: batchRuns.id })
    const result = await build(lock)
    await db.update(batchRuns).set({
      finishedAt: new Date(), status: 'success', succeeded: result.scenes, rowsInserted: result.rows, errorSummary: null,
    }).where(eq(batchRuns.id, run.id))
  } catch (error) {
    if (run) {
      await db.update(batchRuns).set({
        finishedAt: new Date(), status: 'failed', failed: 1, errorSummary: error instanceof Error ? error.message : String(error),
      }).where(eq(batchRuns.id, run.id))
    }
    throw error
  } finally {
    await lock.release()
  }
}

main().catch((error) => {
  console.error('Fatal:', error)
  process.exit(1)
})
