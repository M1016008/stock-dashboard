// lib/us-derived-generation.ts
//
// 週次を速くする直し 1a（weekly-speed-design-20261228.md の 3 章・11 章）: 米国株の週次が、全期間の作り直し（約 40 時間）に
// 入るか、短い道（batch:us-ml-weekly-replay、直近 420 本）で済ませるかを決める共通の部品。週次・土台・毎日の更新で使う。
//
// - 毎日の更新の後: 前に確かめた日の次から最新の価格の日まで、日ごとに派生データ（PMS・特徴量・物理の特徴量、最新の日は
//   予測と候補も）がそろっているかを確かめ、そろったときだけ incremental_verified_date を進める。
// - 全期間の回の終わり: full_generation_date と、計算の決まりの指紋（ファイルの中身と版の定数）を書く。
// - 週次: 価格の基準・確かめた日・似た形の索引・監査済みの土台・決まりの指紋・前の全期間の回からの日数で、短い道を
//   選べるかを決め、わけをログに出す。短い道を本当に使うのは US_WEEKLY_SHORT_PATH=1 のときだけ（既定は使わない。
//   オーナーが 1c の比べを見てから入れる）。分からないもの・無いものは、全期間の道に数える。
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Client, InValue } from '@libsql/client'

import { ML_PHYSICS_FEATURE_SET } from '@/lib/backtest/ml-physics'
import { MA_SEQUENCE_VERSION } from '@/lib/ml/ma-sequence'
import { ML_PIPELINE_GENERATION_VERSION } from '@/lib/ml/pipeline-generation'
import { US_ADJUSTED_PRICE_BASIS } from '@/lib/us-adjusted-ohlcv'

/**
 * Where the rules start (オーナー 12/28): the scripts that write per-date history which the short path recomputes only for its
 * recent window, and lib/backtest/*.ts. Everything they import is followed.
 * Note: the full path also starts from a copy of the current database, and most of these scripts recompute only their recent
 * window there too when the derived baseline exists (ensure-us-adjusted-foundation.ts:434-454, :664-708). So a changed rule
 * sends the weekly down the full path, but older rows of those tables are not rebuilt by it (pre-review 12/30).
 * scripts/run-us-ml-job.ts counts by its runFullHistory only: the steps' horizons, windows and switches, not its helpers.
 */
export const US_DERIVED_ROOTS = [
  'lib/ml/ma-sequence.ts', 'lib/us-adjusted-ohlcv.ts', 'scripts/batch-forward-extrema.ts', 'scripts/batch-forward-returns.ts',
  'scripts/batch-ml-context-features.ts', 'scripts/batch-ml-features.ts', 'scripts/batch-ml-labels.ts',
  'scripts/batch-ml-physics-features.ts', 'scripts/batch-ml-physics-status-evaluate.ts', 'scripts/batch-ml-short-labels.ts',
  'scripts/batch-physical-momentum.ts', 'scripts/batch-technical-signals.ts', 'scripts/batch-weekly-ohlcv.ts',
  'scripts/run-us-ml-job.ts', 'scripts/run-us-physical-momentum-full.ts',
]
const US_DERIVED_PARTS: Record<string, string> = { 'scripts/run-us-ml-job.ts': 'runFullHistory' }
/** Imported on the way but no part of a computation: neither hashed nor followed. */
export const US_DERIVED_NOT_RULES: Record<string, string> = {
  'lib/db/client.ts': 'the database connection',
  'lib/db/schema.ts': 'drizzle table definitions',
  'lib/storage-paths.ts': 'where the databases are',
  'lib/storage/external-storage-guard.ts': 'storage checks',
  'lib/storage/guarded-libsql-client.ts': 'a connection with storage checks',
  'lib/storage/sqlite-cli-read.ts': 'read-only queries through sqlite3',
  'lib/system/memory-guard.ts': 'the memory watch',
  'lib/us-weekly-ledger.ts': 'which steps a resumed run skips (report-15 3-2), not how a step computes',
}
export const US_GENERATION_KEYS = [
  'ohlcv_price_basis', 'derived_price_basis', 'derived_price_date', 'analog_index_price_basis', 'analog_index_price_date',
  'incremental_verified_date', 'full_generation_date', 'full_generation_rules_fp', 'full_generation_rules_json',
] as const
export type UsGenerationMeta = Partial<Record<(typeof US_GENERATION_KEYS)[number], string | null>>
export type UsDerivedRules = { fingerprint: string; files: Record<string, string> }
type Read = (sql: string, args?: InValue[]) => Promise<Array<Record<string, unknown>>>

const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')

export const IMPORT = /\b(?:import|export)\s[^'"]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\s*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)|\brequire\(\s*['"]([^'"]+)['"]\s*\)/g

/** A project file an import names ('@/…' or relative); packages and node: are left out. Not found: `<path>.ts` (it reads as missing). */
export function importedFile(root: string, from: string, spec: string): string | null {
  const base = spec.startsWith('@/') ? spec.slice(2) : spec.startsWith('.') ? path.join(path.dirname(from), spec) : null
  if (base == null) return null
  return ['.ts', '.tsx', '', '/index.ts', '.js'].map((ext) => path.normalize(base + ext)).find((file) => fs.statSync(path.join(root, file), { throwIfNoEntry: false })?.isFile()) ?? path.normalize(`${base}.ts`)
}

/** One top-level function's text, to its closing brace at the start of a line. */
function functionText(text: string, name: string): string | null {
  const start = text.search(new RegExp(`^(?:export )?(?:async )?function ${name}\\(`, 'm'))
  const end = start < 0 ? -1 : text.indexOf('\n}\n', start)
  return end < 0 ? null : text.slice(start, end + 3)
}

/**
 * The rules' fingerprint: sha256 of every file reached from the roots through imports (missing counts as a change), of
 * the npm commands that run those scripts (some carry horizons and switches), and of the version constants.
 * `skipped` lists the files left out by US_DERIVED_NOT_RULES that were reached.
 */
export function usDerivedRules(root = process.cwd()): UsDerivedRules & { skipped: string[] } {
  const found: Record<string, string> = {}
  const skipped = new Set<string>()
  let backtest: string[] = []
  try {
    backtest = fs.readdirSync(path.join(root, 'lib/backtest')).filter((name) => name.endsWith('.ts')).map((name) => `lib/backtest/${name}`)
  } catch { found['lib/backtest/'] = 'missing' } // unreadable: counts as a change (Codex 12/30)
  const pending = [...backtest, ...US_DERIVED_ROOTS]
  while (pending.length > 0) {
    const file = pending.pop()!
    if (file in found) continue
    if (file in US_DERIVED_NOT_RULES) { skipped.add(file); continue }
    let text: string
    try { text = fs.readFileSync(path.join(root, file), 'utf8') } catch { found[file] = 'missing'; continue }
    const part = US_DERIVED_PARTS[file]
    const counted = part ? functionText(text, part) : text
    found[part ? `${file}#${part}` : file] = counted == null ? 'missing' : sha256(counted)
    if (part) found[file] = 'followed'
    for (const match of text.matchAll(IMPORT)) {
      const next = importedFile(root, file, match.slice(1).find(Boolean)!)
      if (next) pending.push(next)
    }
  }
  for (const file of Object.keys(found).filter((name) => found[name] === 'followed')) delete found[file]
  try {
    const scripts = Object.entries(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts ?? {}) as Array<[string, string]>
    const runners = Object.keys(found).map((name) => name.split('#')[0]).filter((name) => name.startsWith('scripts/'))
    for (const [name, command] of scripts) if (runners.some((file) => command.includes(file))) found[`package.json#${name}`] = sha256(command)
  } catch { found['package.json'] = 'missing' }
  found['(versions)'] = sha256(JSON.stringify({ US_ADJUSTED_PRICE_BASIS, ML_PHYSICS_FEATURE_SET, ML_PIPELINE_GENERATION_VERSION, MA_SEQUENCE_VERSION }))
  const files = Object.fromEntries(Object.keys(found).sort().map((name) => [name, found[name]]))
  return { fingerprint: sha256(JSON.stringify(files)), files, skipped: [...skipped].sort() }
}

/** What a full generation writes beside derived_price_date (ensure-us-adjusted-foundation.ts). */
export function fullGenerationMetadata(priceDate: string, rules: UsDerivedRules): Array<[string, string]> {
  return [
    ['full_generation_date', priceDate],
    ['full_generation_rules_fp', rules.fingerprint],
    ['full_generation_rules_json', JSON.stringify(rules.files)],
    ['incremental_verified_date', priceDate],
  ]
}

export const ANALOG_META_KEYS = ['version', 'completed', 'source_date', 'price_completed', 'price_source_date', 'price_chunks_completed', 'price_chunks_source_date'] as const
/** As analogGenerationIsCurrent in run-us-ml-weekly-efficient.ts and ensure-us-adjusted-foundation.ts. */
export function analogDoneFor(meta: Partial<Record<(typeof ANALOG_META_KEYS)[number], string | null>>, date: string): boolean {
  return Number(meta.version) === MA_SEQUENCE_VERSION && meta.completed === '1' && meta.source_date === date
    && meta.price_completed === '1' && meta.price_source_date === date && meta.price_chunks_completed === '1' && meta.price_chunks_source_date === date
}

export async function readAnalogMeta(client: Client): Promise<Parameters<typeof analogDoneFor>[0]> {
  const rows = (await client.execute({
    sql: `SELECT key, value FROM analog_sequence_meta WHERE key IN (${ANALOG_META_KEYS.map(() => '?').join(', ')})`,
    args: [...ANALOG_META_KEYS],
  })).rows
  return Object.fromEntries(rows.map((row) => [String(row.key), row.value == null ? null : String(row.value)]))
}

export function usAnalogDbPathFor(analyticsPath: string, env: NodeJS.ProcessEnv = process.env): string {
  return env.ANALOG_US_DB_PATH?.trim() || path.join(path.dirname(analyticsPath), `analog-sequence-us-v${MA_SEQUENCE_VERSION}.db`)
}

/** Why the analytics generation is not current for priceDate without a full rebuild (none: it is). The foundation uses this too. */
export function incrementalProblems(meta: UsGenerationMeta, priceDate: string | null, analogCurrent: boolean): string[] {
  if (!priceDate) return ['no price date']
  const problems = (['ohlcv_price_basis', 'derived_price_basis', 'analog_index_price_basis'] as const)
    .filter((key) => meta[key] !== US_ADJUSTED_PRICE_BASIS).map((key) => `${key}=${meta[key] ?? 'missing'}`)
  if (meta.incremental_verified_date !== priceDate) problems.push(`verified to ${meta.incremental_verified_date ?? 'never'}, prices to ${priceDate}`)
  if (meta.analog_index_price_date !== priceDate || !analogCurrent) problems.push(`analog index not done for ${priceDate}`)
  return problems
}

export type UsWeeklyPath = { short: boolean; reasons: string[]; changedFiles: string[] }

/** Whether the weekly may take the short path, and why not. */
export function usWeeklyPath(input: {
  meta: UsGenerationMeta; priceDate: string | null; analogCurrent: boolean; auditedBaseline: boolean; rules: UsDerivedRules; now: Date
  env: Record<string, string | undefined>
}): UsWeeklyPath {
  const { meta, rules, env } = input
  const reasons = incrementalProblems(meta, input.priceDate, input.analogCurrent)
  if (!input.auditedBaseline) reasons.push('no audited full-history baseline')
  if (env.US_WEEKLY_FORCE_FULL === '1') reasons.push('US_WEEKLY_FORCE_FULL=1')
  // A rule file it could not read counts as a change: missing on both sides must not match (another working directory).
  const unreadable = Object.keys(rules.files).filter((file) => rules.files[file] === 'missing')
  if (unreadable.length > 0) reasons.push(`rules unreadable: ${unreadable.join(', ')}`)
  let changedFiles: string[] = []
  let stored: Record<string, string> | null = null
  try { stored = meta.full_generation_rules_json ? JSON.parse(meta.full_generation_rules_json) : null } catch { stored = null }
  if (!meta.full_generation_date || !stored) {
    reasons.push('no record of the last full generation')
  } else {
    changedFiles = [...new Set([...Object.keys(stored), ...Object.keys(rules.files)])].filter((file) => stored![file] !== rules.files[file]).sort()
    if (changedFiles.length > 0 || meta.full_generation_rules_fp !== rules.fingerprint) {
      reasons.push(`rules changed since the full generation of ${meta.full_generation_date}: ${changedFiles.join(', ') || 'fingerprint'}`)
    }
    const limitSetting = env.US_WEEKLY_FULL_MAX_AGE_DAYS?.trim()
    const limit = limitSetting ? Number(limitSetting) : 35
    const days = (input.now.getTime() - Date.parse(`${meta.full_generation_date}T00:00:00Z`)) / 86_400_000
    if (!(days <= limit)) reasons.push(`the full generation of ${meta.full_generation_date} is ${Number.isFinite(days) ? Math.floor(days) : '?'} days old (limit ${limit})`)
  }
  return { short: reasons.length === 0, reasons, changedFiles }
}

export const usWeeklyShortPathEnabled = (env: NodeJS.ProcessEnv = process.env) => env.US_WEEKLY_SHORT_PATH === '1'

/**
 * What is missing on one price date: prices and snapshots; PMS for every row that has its inputs, none extreme
 * (check-us-ml-health.ts us_physical_momentum_metrics); features and physics features for every active ticker with enough
 * history (its us_ml_feature_vectors_v2); on the latest date, predictions and physics candidates.
 */
export async function derivedDateProblems(read: Read, date: string, latest: boolean, minHistoryDays = 220): Promise<string[]> {
  const one = async (sql: string, args: InValue[]) => (await read(sql, args))[0] ?? {}
  const count = async (sql: string, args: InValue[]) => Number((await one(sql, args)).n ?? 0)
  const problems: string[] = []
  const prices = await count(`SELECT COUNT(*) AS n FROM ohlcv_daily INDEXED BY ohlcv_date_ticker_idx WHERE date = ?`, [date])
  const snapshots = await count(`SELECT COUNT(*) AS n FROM daily_snapshots WHERE date = ?`, [date])
  if (prices === 0 || snapshots === 0) problems.push(`prices ${prices}, snapshots ${snapshots}`)
  const pms = await one(`
    SELECT COUNT(*) AS rows,
      SUM(CASE WHEN velocity IS NOT NULL AND acceleration IS NOT NULL AND momentum IS NOT NULL AND force IS NOT NULL
        AND ma_angle_avg IS NOT NULL AND energy IS NOT NULL THEN 1 ELSE 0 END) AS eligible,
      SUM(CASE WHEN velocity IS NOT NULL AND acceleration IS NOT NULL AND momentum IS NOT NULL AND force IS NOT NULL
        AND ma_angle_avg IS NOT NULL AND energy IS NOT NULL AND physical_momentum_score IS NOT NULL
        AND physical_force_score IS NOT NULL AND physical_energy_score IS NOT NULL THEN 1 ELSE 0 END) AS covered,
      SUM(CASE WHEN ABS(physical_momentum_score) > 8 OR ABS(physical_force_score) > 8 OR ABS(physical_energy_score) > 8 THEN 1 ELSE 0 END) AS extreme
    FROM physical_momentum_metrics WHERE market = 'US' AND date = ?`, [date])
  const [eligible, covered, extreme] = [pms.eligible, pms.covered, pms.extreme].map((value) => Number(value ?? 0))
  if (eligible === 0 || covered < eligible || extreme > 0) problems.push(`PMS ${covered}/${eligible}, extreme ${extreme}`)
  for (const [name, join] of [
    ['physics features', `LEFT JOIN ml_feature_vectors_v2 f INDEXED BY ml_feature_vectors_v2_feature_ticker_date_idx
      ON f.feature_set = '${ML_PHYSICS_FEATURE_SET.replace(/'/g, "''")}' AND f.ticker = current.ticker AND f.date = current.date`],
    ['features', 'LEFT JOIN ml_feature_vectors f ON f.ticker = current.ticker AND f.date = current.date'],
  ] as const) {
    const coverage = await one(`
      SELECT COUNT(*) AS eligible, COUNT(f.ticker) AS covered
      FROM ohlcv_daily current INDEXED BY ohlcv_date_ticker_idx
      INNER JOIN ticker_universe universe ON universe.ticker = current.ticker AND universe.active = 1
      LEFT JOIN us_analytics_copy_state copy ON copy.ticker = current.ticker
      ${join}
      WHERE current.date = ?
        AND (COALESCE(copy.ohlcv_rows, 0) >= ? OR EXISTS (
          SELECT 1 FROM ohlcv_daily history INDEXED BY sqlite_autoindex_ohlcv_daily_1
          WHERE history.ticker = current.ticker ORDER BY history.date LIMIT 1 OFFSET ?))`, [date, minHistoryDays, minHistoryDays - 1])
    const [want, have] = [Number(coverage.eligible ?? 0), Number(coverage.covered ?? 0)]
    if (want === 0 || have < want) problems.push(`${name} ${have}/${want}`)
  }
  if (latest) {
    const predictions = await count(`SELECT COUNT(*) AS n FROM ml_predictions WHERE as_of_date = ?`, [date])
    const candidates = await count(`SELECT COUNT(*) AS n FROM serving_ml_physics_candidates WHERE as_of_date = ?`, [date])
    if (predictions === 0 || candidates === 0) problems.push(`predictions ${predictions}, physics candidates ${candidates}`)
  }
  return problems
}

/** The analog index's price mirror holds every positive close of the date, unchanged (its primary key, one lookup per ticker). */
export async function analogPriceProblems(read: Read, analogRead: Read, date: string): Promise<string[]> {
  const prices = await read(`SELECT ticker, close FROM ohlcv_daily INDEXED BY ohlcv_date_ticker_idx WHERE date = ? AND close > 0`, [date])
  const mirror = new Map((await analogRead(
    `SELECT p.ticker, p.close FROM json_each(?) j JOIN analog_sequence_prices p ON p.ticker = j.value AND p.date = ?`,
    [JSON.stringify(prices.map((row) => String(row.ticker))), date],
  )).map((row) => [String(row.ticker), Number(row.close)]))
  const wrong = prices.filter((row) => !(Math.abs((mirror.get(String(row.ticker)) ?? Number.NaN) - Number(row.close)) <= 1e-9)).length
  return wrong > 0 ? [`analog prices ${prices.length - wrong}/${prices.length}`] : []
}

/** Every price date after `from` up to `to`, checked; at most maxDays of them. */
export async function derivedRangeProblems(read: Read, analogRead: Read | null, from: string, to: string, maxDays = 30): Promise<string[]> {
  // At most maxDays + 1 dates are read: one more than allowed is enough to say there are too many.
  const dates = (await read(`SELECT DISTINCT date FROM ohlcv_daily INDEXED BY ohlcv_date_ticker_idx WHERE date > ? AND date <= ? ORDER BY date LIMIT ?`, [from, to, maxDays + 1]))
    .map((row) => String(row.date))
  if (dates.length > maxDays) return [`more than ${maxDays} price dates since ${from}`]
  if (dates.at(-1) !== to) return [`no prices on ${to}`]
  if (!analogRead) return ['no analog index']
  const problems: string[] = []
  for (const date of dates) {
    const found = [...await derivedDateProblems(read, date, date === to), ...await analogPriceProblems(read, analogRead, date)]
    problems.push(...found.map((problem) => `${date}: ${problem}`))
  }
  return problems
}

export async function readGenerationMeta(client: Client): Promise<UsGenerationMeta> {
  const rows = (await client.execute({
    sql: `SELECT key, value FROM us_analytics_metadata WHERE key IN (${US_GENERATION_KEYS.map(() => '?').join(', ')})`,
    args: [...US_GENERATION_KEYS],
  })).rows
  return Object.fromEntries(rows.map((row) => [String(row.key), row.value == null ? null : String(row.value)]))
}

export async function writeGenerationMeta(client: Client, entries: Array<[string, string]>): Promise<void> {
  await client.batch(entries.map(([key, value]) => ({
    sql: `INSERT INTO us_analytics_metadata (key, value, updated_at) VALUES (?, ?, unixepoch())
          ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = unixepoch()`,
    args: [key, value],
  })), 'write')
}

export async function latestPriceDate(client: Client): Promise<string | null> {
  const value = (await client.execute(`SELECT date FROM ohlcv_daily INDEXED BY ohlcv_date_ticker_idx ORDER BY date DESC LIMIT 1`)).rows[0]?.date
  return value == null ? null : String(value)
}

export const reader = (client: Client): Read => async (sql, args = []) => (await client.execute({ sql, args })).rows.map((row) => ({ ...row }))

export type UsVerification = { meta: UsGenerationMeta; priceDate: string | null; analogCurrent: boolean; note: string }

/**
 * Checks every price date after incremental_verified_date up to the latest. With write (the daily update, and the weekly
 * when the short path is on) it moves incremental_verified_date to the latest date when all of them have their derived
 * data; without, it only says whether it would. Nothing moves before a full generation has written the first verified date.
 */
export async function verifyUsDerivedRange(client: Client, analog: Client | null, write: boolean): Promise<UsVerification> {
  const [meta, priceDate] = await Promise.all([readGenerationMeta(client), latestPriceDate(client)])
  const analogCurrent = priceDate != null && analog != null && analogDoneFor(await readAnalogMeta(analog), priceDate)
  const result = (note: string, verified = meta) => ({ meta: verified, priceDate, analogCurrent, note })
  const from = meta.incremental_verified_date
  if (!priceDate) return result('no prices')
  if (!from) return result('no verified date yet (the next full generation writes the first)')
  if (from >= priceDate) return result(`already verified to ${from}`)
  const problems = incrementalProblems({ ...meta, incremental_verified_date: priceDate }, priceDate, analogCurrent)
  if (problems.length === 0) problems.push(...await derivedRangeProblems(reader(client), analog && reader(analog), from, priceDate))
  if (problems.length > 0) {
    return result(`kept ${from}, not verified to ${priceDate}: ${problems.slice(0, 8).join('; ')}${problems.length > 8 ? ` (+${problems.length - 8})` : ''}`)
  }
  if (write) await writeGenerationMeta(client, [['incremental_verified_date', priceDate]])
  return result(`${write ? 'verified' : 'would verify'} to ${priceDate}`, { ...meta, incremental_verified_date: priceDate })
}
