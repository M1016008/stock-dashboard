// 日経平均の内訳（設計書 3 章）。平日 21:10 の update-latest の任意の段（INDEX_BREAKDOWN_ENABLED=1 のときだけ）から 1 回。
//   毎日の分（引数なし）: 日経の終値の CSV と係数の CSV を、それぞれ 1 日 1 回まで取る → 取り込む → 直近 5 営業日の「まだ」を計算。
//   --factors-file <CSV> [--effective-date YYYY-MM-DD]: 手で置いた係数の CSV を読む（臨時の入れ替えは発表の有効日を入れる）。
//   --official-file <CSV>: 手で置いた終値の CSV を読む。
//   --rebuild-from YYYY-MM-DD: その日から作り直す。
// 日経に取りに行くのは毎日の分だけ（lib/index-breakdown/fetch-source.ts の決まり）。休みの日（カレンダーの目安）は取りに行かない。
// 親（update-latest）がロックを持つときは INDEX_BREAKDOWN_SKIP_LOCK=1。手で流すときは更新のロックを取る。
// 失敗しても前の値は消さない。夜の記録に INDEX_BREAKDOWN_WARN と、固定の一覧との違い（INDEX_BREAKDOWN_FIXED_LIST_DIFF）を出す。
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { ensureReady } from '@/lib/db/client'
import { fetchJQuantsDailyBarsRawByDate, fromJQuantsCode } from '@/lib/jquants'
import { acquireExclusiveUpdateLock } from '@/lib/server/update-lock'
import { isJpMarketTradingDate } from '@/lib/server/jp-market-calendar'
import { NIKKEI_SOURCES, fetchSourceFile, type FetchLike, type NikkeiSourceKind } from '@/lib/index-breakdown/fetch-source'
import { parseFactorsCsv, type FactorTable } from '@/lib/index-breakdown/factors-csv'
import { decodeCsvBytes, parseOfficialCsv } from '@/lib/index-breakdown/official-csv'
import { FIXED_LIST_DIFF_TAG, fixedListDifferenceLine, listDifference } from '@/lib/index-breakdown/membership'
import {
  ensureIndexBreakdownTables, execFinish, importFactors, importOfficial, lastModifiedOf, oldestRebuildRequest, pendingRecentDates,
  rebuildFrom, startFetchRecord, tradingDaysBetween, computeAndStoreDay, type FetchRows, type SourceKind,
} from '@/lib/index-breakdown/store'

const NIGHTLY_REBUILD_MAX_DAYS = 20 // 21:10 の回で作り直すのは 20 営業日まで（4-5）。それより古い日からは人が CLI で
const MANUAL_DIR = path.join('data', 'index-sources', 'nk225', 'manual')
export const USAGE = 'Usage: tsx scripts/batch-index-breakdown.ts [--factors-file <CSV> [--effective-date YYYY-MM-DD] | --official-file <CSV> | --rebuild-from YYYY-MM-DD]'

export interface RunContext {
  today: string
  now: () => number // unix 秒
  fetchImpl: FetchLike
  fetchRows: FetchRows
  log: (line: string) => void
  manualDir: string
  heartbeat?: () => Promise<void> // 手で流すときのロックを延ばす（親のロックで動く夜の回は親が延ばす）
}

export const jstToday = (ms = Date.now()) => new Date(ms + 9 * 3_600_000).toISOString().slice(0, 10)
const warn = (context: RunContext, text: string) => context.log(`INDEX_BREAKDOWN_WARN ${text}`)

/** 同じ日の J-Quants は 1 回だけ呼ぶ。 */
export function memoRows(fetchRows: FetchRows): FetchRows {
  const cache = new Map<string, ReturnType<FetchRows>>()
  return (date) => { if (!cache.has(date)) cache.set(date, fetchRows(date)); return cache.get(date)! }
}

function reportFactorResult(context: RunContext, table: FactorTable, result: Awaited<ReturnType<typeof importFactors>>): void {
  context.log(`index-breakdown factors ${table.asOf}: ${result.status} (足す ${result.added.length}・外す ${result.removed.length}・係数 ${result.factorChanged.length})`)
  for (const text of result.warnings) warn(context, text)
  if (result.status === 'pending_review' || result.status === 'rejected') warn(context, `係数の CSV は ${result.status}（期間に書いていない）`)
  const line = fixedListDifferenceLine(listDifference(table.factors.keys()))
  if (line) context.log(`${FIXED_LIST_DIFF_TAG} ${line}（lib/market-universe.ts を PR で直す）`)
}

async function adjustmentsOn(context: RunContext, date: string): Promise<Map<string, number>> {
  const rows = await context.fetchRows(date)
  return new Map(rows.filter((row) => typeof row.AdjFactor === 'number').map((row) => [fromJQuantsCode(row.Code), row.AdjFactor!]))
}

// 作り直しの頼みは表に残る（importFactors が期間と同じ取引で書く）。済むまで毎晩ここで続け、長いものは人に知らせ続ける。
async function rebuild(context: RunContext, from: string | null, limit: number | null): Promise<void> {
  if (!from) return
  const days = tradingDaysBetween(from, context.today)
  if (limit !== null && days > limit) {
    warn(context, `${from} から ${days} 営業日の作り直しが残っています。日次の時間帯を外して --rebuild-from ${from} を流してください`)
    return
  }
  const { statuses, complete } = await rebuildFrom(from, context.today, context.fetchRows, context.now(), context.heartbeat)
  context.log(`index-breakdown rebuilt from ${from}: ${[...statuses].map(([date, status]) => `${date} ${status}`).join(', ')}`)
  if (!complete) warn(context, `${from} からの作り直しが終わっていません（前の行は残した）。次の回で続けます`)
}

/** 1 つのファイルを、その日に 1 回だけ取って取り込む。 */
async function fetchAndImport(context: RunContext, kind: NikkeiSourceKind): Promise<string | null> {
  const url = NIKKEI_SOURCES[kind]
  const id = await startFetchRecord(kind, url, context.now(), context.today) // その日の記録が無いときだけ、1 つの文で作る
  if (id === null) { context.log(`index-breakdown ${kind}: 今日はもう取りに行った（1 日 1 回）`); return null }
  const outcome = await fetchSourceFile(url, await lastModifiedOf(kind), context.fetchImpl)
  if (outcome.status !== 'success') {
    await execFinish(id, outcome, context.now())
    if (outcome.status !== 'unchanged') warn(context, `${kind} ${outcome.status}: ${outcome.error}`)
    else context.log(`index-breakdown ${kind}: unchanged (304)`)
    return null
  }
  const end = { status: 'success' as const, httpStatus: outcome.httpStatus, contentType: outcome.contentType,
    lastModified: outcome.lastModified, bytes: outcome.bytes.byteLength, sha256: outcome.sha256 }
  try {
    const text = decodeCsvBytes(outcome.bytes)
    if (kind === 'daily_close_csv') {
      const result = await importOfficial(parseOfficialCsv(text), id, end, context.now())
      context.log(`index-breakdown official: ${result.inserted} 日を足した`)
      if (result.conflicts.length > 0) warn(context, `終値の CSV で前に入れた日の値が違う（書きかえない）: ${result.conflicts.slice(0, 10).join(', ')}`)
      return null
    }
    const table = parseFactorsCsv(text)
    const result = await importFactors(table, id, end, context.now(), { adjustments: await adjustmentsOn(context, table.asOf) })
    if (result.status === 'pending_review') { // 人が CLI で有効日を入れられるよう、中身を手のフォルダに残す（配らない）
      mkdirSync(context.manualDir, { recursive: true })
      const file = path.join(context.manualDir, `pending-factor-${table.asOf}-${outcome.sha256.slice(0, 8)}.csv`)
      try {
        writeFileSync(file, outcome.bytes, { flag: 'wx', mode: 0o600 }) // 新しく作るだけ（あるファイル・symlink は書かない）
        warn(context, `要確認の係数の CSV を ${file} に置いた。--factors-file ${file} --effective-date <発表の有効日> で入れる`)
      } catch (error) {
        warn(context, `要確認の係数の CSV を置けませんでした（${(error as NodeJS.ErrnoException).code ?? error}）: ${file}`)
      }
    }
    reportFactorResult(context, table, result)
    return result.rebuildFrom
  } catch (error) {
    await execFinish(id, { ...end, status: 'rejected', error: error instanceof Error ? error.message : String(error) }, context.now())
    warn(context, `${kind} rejected: ${error instanceof Error ? error.message : String(error)}`)
    return null
  }
}

export async function runDaily(context: RunContext): Promise<void> {
  if (!isJpMarketTradingDate(context.today)) { context.log(`index-breakdown: ${context.today} は休み（カレンダーの目安）なので何もしない`); return }
  await fetchAndImport(context, 'daily_close_csv')
  await fetchAndImport(context, 'factor_csv')
  await rebuild(context, await oldestRebuildRequest(), NIGHTLY_REBUILD_MAX_DAYS)
  const pending = await pendingRecentDates(context.today)
  for (const date of pending) context.log(`index-breakdown ${date}: ${await computeAndStoreDay(date, context.fetchRows, context.now())}`)
}

export async function runManual(context: RunContext, argv: string[]): Promise<void> {
  const option = (name: string) => { const index = argv.indexOf(name); return index >= 0 ? argv[index + 1] : undefined }
  const isDate = (value: string | undefined) => value !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(value)
  const factorsFile = option('--factors-file')
  const officialFile = option('--official-file')
  const rebuildDate = option('--rebuild-from')
  const effectiveDate = option('--effective-date')
  if ([factorsFile, officialFile, rebuildDate].filter(Boolean).length !== 1 || (effectiveDate !== undefined && (!factorsFile || !isDate(effectiveDate)))
    || (rebuildDate !== undefined && !isDate(rebuildDate))) throw new Error(USAGE)
  if (rebuildDate) {
    const requested = await oldestRebuildRequest()
    return rebuild(context, requested && requested < rebuildDate ? requested : rebuildDate, null)
  }
  const bytes = readFileSync((factorsFile ?? officialFile)!)
  const kind: SourceKind = officialFile ? 'manual_official_csv' : effectiveDate ? 'manual_effective_date' : 'manual_factor_csv'
  const id = (await startFetchRecord(kind, null, context.now()))!
  const end = { status: 'success' as const, bytes: bytes.byteLength }
  try {
    const text = decodeCsvBytes(bytes)
    if (officialFile) {
      const result = await importOfficial(parseOfficialCsv(text), id, end, context.now())
      context.log(`index-breakdown official (manual): ${result.inserted} 日を足した`)
      return
    }
    const table = parseFactorsCsv(text)
    const result = await importFactors(table, id, end, context.now(), {
      adjustments: effectiveDate ? undefined : await adjustmentsOn(context, table.asOf), effectiveDate,
    })
    reportFactorResult(context, table, result)
  } catch (error) {
    await execFinish(id, { ...end, status: 'rejected', error: error instanceof Error ? error.message : String(error) }, context.now())
    throw error
  }
  // 作り直しは取り込みの外（取り込みは済んで記録も書いた。ロックを失って止まっても、取り込みの記録は書きかえない）
  await rebuild(context, await oldestRebuildRequest(), null)
}

async function main(argv: string[]): Promise<void> {
  // 本番の定期処理（update-latest の子）は USE_LOCAL_DB=1。手で流すときも同じ（Turso に表を作らない・書かない）
  if (process.env.USE_LOCAL_DB !== '1') throw new Error('USE_LOCAL_DB=1 で動かしてください（npm run batch:index-breakdown）')
  await ensureReady()
  await ensureIndexBreakdownTables()
  const skipLock = argv.length === 0 && process.env.INDEX_BREAKDOWN_SKIP_LOCK === '1'
  const lock = skipLock ? null : await acquireExclusiveUpdateLock('index_breakdown')
  if (!skipLock && !lock) throw new Error('index breakdown deferred: another update writer is active')
  const context: RunContext = {
    today: jstToday(), now: () => Math.floor(Date.now() / 1000), fetchImpl: fetch,
    fetchRows: memoRows(fetchJQuantsDailyBarsRawByDate), log: console.log, manualDir: MANUAL_DIR,
    heartbeat: lock ? () => lock.heartbeat() : undefined,
  }
  try {
    if (argv.length === 0) await runDaily(context)
    else await runManual(context, argv)
  } finally {
    await lock?.release()
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    console.error('Fatal:', error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
