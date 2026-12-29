// lib/us-weekly-ledger.ts
//
// report-15 3-2・4-2（部品 3・5）: the ledger of the steps the US full-history ML run has done (scripts/run-us-ml-job.ts
// runFullHistory, when the foundation asks for it with US_ML_STEP_LEDGER=1), so that a run started again goes on from there.
// - It is a table in the .building database itself: it moves with the generation and goes when the .building goes.
// - A step is written only after it exited 0; a step that stopped half way is never trusted.
// - A step is skipped only when its signature is the written one and no step before it ran in this run. The first step that
//   runs throws away every later record in one statement, physics-evaluate's years included, except its own years
//   (Codex 1: a step run again with the same input has the same signature, so a chain of signatures could not do this).
// - The signature: the file's generation (dbGeneration) and latest price date, the step's npm command and every file it
//   reaches (imports, the scripts and npm scripts it starts), the values of the settings those files name, and the settings
//   runFullHistory gives the step. .env.local is never read here: its values count only as the job's own process has them
//   (its npm line loads it), and keys, tokens, secrets and passwords are left out (they do not change what a step computes).
// - '(complete)' is written at the end: the foundation trusts the run by it, not by exit 0 (Codex 4: a run that finds another
//   US ML job active exits 0 without doing anything).
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Client } from '@libsql/client'

import { assertIsolatedRuntimeEnvironment } from '@/lib/runtime/isolation'
import { openExistingGuardedClient } from '@/lib/storage/guarded-libsql-client'
import { US_ADJUSTED_PRICE_BASIS } from '@/lib/us-adjusted-ohlcv'
import { IMPORT, importedFile, US_DERIVED_NOT_RULES } from '@/lib/us-derived-generation'

export const LEDGER_TABLE = 'us_ml_step_ledger'
const VERSION = 1
const COMPLETE = '(complete)'
/** #221 r2 3: the prices' generation the foundation writes each time it rewrites the prices in place. */
const PRICES = '(prices)'
/** #221 r2 1: the baselines found at the file's first start. */
const BASELINE = '(baseline)'
/** Given to each step's process: its record's key and signature (physics-evaluate writes its years with them). */
const STEP_ENV = 'US_ML_LEDGER_STEP'
const SIGNATURE_ENV = 'US_ML_LEDGER_SIGNATURE'
type Settings = Record<string, string | undefined>
const SECRET = /(?:KEY|TOKEN|SECRET|PASSWORD)$/
/** #221 3: names read as env.NAME, env?.NAME or env['NAME'] count without a _ (TICKERS); these change with the machine or shell. */
const ENV_READ = /\benv(?:\?\.|\.)([A-Z][A-Z0-9_]*)\b|\benv(?:\?\.)?\[\s*['"]([A-Z][A-Z0-9_]*)['"]\s*\]/g
const MACHINE = new Set(['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'UID', 'USER', 'LOGNAME', 'PWD', 'OLDPWD', 'SHELL', 'TERM', 'LANG'])

/** The table (in the file StepLedger.open accepts; the physics-evaluate test makes it in its own file with this). */
export const LEDGER_TABLE_SQL = `CREATE TABLE IF NOT EXISTS ${LEDGER_TABLE} (step TEXT NOT NULL, part TEXT NOT NULL DEFAULT '',
  signature TEXT NOT NULL, seconds REAL, finished_at INTEGER NOT NULL DEFAULT (unixepoch()), PRIMARY KEY (step, part))`

const sha = (text: string) => createHash('sha256').update(text).digest('hex')

/**
 * A database file's generation: its inode. A clone, a copy or a .building made again gets a new one; the same file keeps it
 * (SQLite writes in place). The device is left out: it can change when the external volume is mounted again.
 */
export function dbGeneration(dbPath: string): string {
  return `ino:${fs.statSync(dbPath, { bigint: true }).ino}`
}

/**
 * #221 r2 3: the file's generation and the prices' generation in it. The foundation rewrites the prices of a .building in place
 * (analytics_copy: same inode, maybe the same last date); then every signature, and the checkpoints keyed by it, is new.
 */
async function ledgerGeneration(dbPath: string): Promise<string> {
  const token = await withClient(dbPath, async (client) => {
    const table = await client.execute({ sql: `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`, args: [LEDGER_TABLE] })
    return table.rows.length === 0 ? undefined
      : (await client.execute({ sql: `SELECT signature FROM ${LEDGER_TABLE} WHERE step = ? AND part = ''`, args: [PRICES] })).rows[0]?.signature
  })
  return token == null ? dbGeneration(dbPath) : `${dbGeneration(dbPath)}/prices:${String(token)}`
}

/**
 * #221 5 and r2 2: the ledger is kept only in the foundation's .building (lib/us-weekly-paths.ts: `<analytics>.<basis>.building`),
 * by its real name; in an isolated runtime also the analytics file it pins. In an isolated runtime every ledger file, the
 * .building too (r2 check 3), must be really inside the root and no link or second name (nor its -wal/-shm). Never a production file.
 */
function assertLedgerFile(dbPath: string): void {
  const real = fs.realpathSync(dbPath)
  const suffix = `.${US_ADJUSTED_PRICE_BASIS}.building`
  const building = path.basename(real).endsWith(suffix)
  const refused = new Error(`US ML step ledger: ${dbPath} is not named as the foundation's .building (...${suffix}); refused`)
  if (!process.env.STOCKBOARD_RUNTIME_SCOPE) {
    if (building) return
    throw refused
  }
  assertIsolatedRuntimeEnvironment()
  const isolationRoot = process.env.STOCKBOARD_ISOLATION_ROOT?.trim()
  const pinnedPath = process.env.US_ANALYTICS_DB_PATH?.trim()
  const pinned = Boolean(pinnedPath) && fs.existsSync(pinnedPath!) && real === fs.realpathSync(pinnedPath!)
  const inside = Boolean(isolationRoot) && real.startsWith(fs.realpathSync(isolationRoot!) + path.sep)
  const noLink = [dbPath, real, `${real}-wal`, `${real}-shm`, ...(pinned ? [pinnedPath!] : [])].every((file) => {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    return !stat || (!stat.isSymbolicLink() && stat.nlink <= 1)
  })
  if ((building || pinned) && inside && noLink) return
  throw refused
}

async function withClient<T>(dbPath: string, use: (client: Client) => Promise<T>): Promise<T> {
  const client = openExistingGuardedClient(dbPath, 'us-ml-step-ledger')
  try { return await use(client) } finally { client.close() }
}

/** A step's code (its npm command, the files it runs and imports, the npm scripts they start) and the setting names in it. */
export function stepCode(root: string, script: string): { fingerprint: string; settings: string[] } {
  let commands: Record<string, string> = {}
  try { commands = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts ?? {} } catch { /* all missing */ }
  const found: Record<string, string> = {}
  const settings = new Set<string>()
  const pending = [`npm:${script}`]
  while (pending.length > 0) {
    const item = pending.pop()!
    if (item in found || item in US_DERIVED_NOT_RULES) continue
    const npm = item.startsWith('npm:')
    let text: string | undefined = npm ? commands[item.slice(4)] : undefined
    if (!npm) try { text = fs.readFileSync(path.join(root, item), 'utf8') } catch { text = undefined }
    found[item] = text == null ? 'missing' : sha(text)
    if (text == null) continue
    for (const match of text.matchAll(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g)) settings.add(match[0])
    for (const match of text.matchAll(ENV_READ)) if (!MACHINE.has(match[1] ?? match[2])) settings.add(match[1] ?? match[2])
    for (const match of text.matchAll(/['"` ](batch:[\w:-]+)/g)) pending.push(`npm:${match[1]}`)
    if (npm) for (const match of text.matchAll(/scripts\/[\w./-]+\.ts/g)) pending.push(match[0])
    else for (const match of text.matchAll(IMPORT)) {
      const next = importedFile(root, item, match.slice(1).find(Boolean)!)
      if (next) pending.push(next)
    }
  }
  return { fingerprint: sha(JSON.stringify(Object.entries(found).sort())), settings: [...settings].sort() }
}

const chunk = (given: Settings) => {
  const start = given.ML_TICKER_START ?? given.ML_PHYSICS_TICKER_START
  return start ? ` ${start}..${given.ML_TICKER_END ?? given.ML_PHYSICS_TICKER_END}` : ''
}

export class StepLedger {
  private readonly seen: string[] = []
  private ran = false
  private readonly code = new Map<string, ReturnType<typeof stepCode>>()

  private constructor(readonly dbPath: string, readonly root: string, readonly generation: string, readonly priceDate: string) {}

  static async open(dbPath: string, root: string): Promise<StepLedger> {
    assertLedgerFile(dbPath)
    const priceDate = await withClient(dbPath, async (client) => {
      await client.execute(LEDGER_TABLE_SQL)
      return String((await client.execute('SELECT MAX(date) AS date FROM ohlcv_daily')).rows[0]?.date ?? '')
    })
    const ledger = new StepLedger(dbPath, root, await ledgerGeneration(dbPath), priceDate)
    console.log(`US ML step ledger: ${dbPath} (${ledger.generation}, prices to ${priceDate || 'none'})`)
    return ledger
  }

  signature(script: string, env: Settings, given: Settings): { key: string; signature: string } {
    const code = this.code.get(script) ?? stepCode(this.root, script)
    this.code.set(script, code)
    const merged = { ...env, ...given }
    const values = code.settings.filter((name) => name !== STEP_ENV && name !== SIGNATURE_ENV && !SECRET.test(name) && merged[name] !== undefined)
      .map((name) => [name, merged[name]])
    const settings = JSON.stringify(Object.entries(given).filter(([, value]) => value !== undefined).sort())
    return {
      key: `${script} ${sha(settings).slice(0, 12)}`,
      signature: sha(JSON.stringify({ VERSION, script, generation: this.generation, priceDate: this.priceDate, code: code.fingerprint, values, settings })).slice(0, 32),
    }
  }

  /** Runs the step unless it may be skipped; `run` gets the settings that name its record. */
  async step(script: string, env: Settings, given: Settings, run: (extra: Record<string, string>) => Promise<void>): Promise<void> {
    const { key, signature } = this.signature(script, env, given)
    if (!this.ran) {
      const written = await withClient(this.dbPath, async (client) => (await client.execute({
        sql: `SELECT signature FROM ${LEDGER_TABLE} WHERE step = ? AND part = ''`, args: [key] })).rows[0]?.signature)
      if (written === signature) {
        this.seen.push(key)
        console.log(`US ML ledger: RESUME ${script}${chunk(given)} (done with the same signature)`)
        return
      }
      this.ran = true
      await withClient(this.dbPath, (client) => client.execute({
        sql: `DELETE FROM ${LEDGER_TABLE} WHERE step NOT IN (SELECT value FROM json_each(?)) AND NOT (step = ? AND part <> '')
          AND step NOT IN (?, ?)`,
        args: [JSON.stringify(this.seen), key, PRICES, BASELINE] }))
      console.log(`US ML ledger: RUN ${script}${chunk(given)} (${written ? 'signature changed' : 'not done'}) and every step after it`)
    }
    const started = Date.now()
    await run({ [STEP_ENV]: key, [SIGNATURE_ENV]: signature })
    await withClient(this.dbPath, (client) => client.execute({
      sql: `INSERT OR REPLACE INTO ${LEDGER_TABLE} (step, part, signature, seconds) VALUES (?, '', ?, ?)`,
      args: [key, signature, (Date.now() - started) / 1000] }))
  }

  async complete(): Promise<void> {
    await withClient(this.dbPath, (client) => client.execute({
      sql: `INSERT OR REPLACE INTO ${LEDGER_TABLE} (step, part, signature) VALUES (?, '', ?)`,
      args: [COMPLETE, JSON.stringify({ generation: this.generation, priceDate: this.priceDate })] }))
  }
}

/**
 * #221 r2 3: the foundation rewrote, or is about to rewrite, the prices in this .building in place: every step's record goes
 * (the baselines found at the first start stay), and a new prices generation makes every signature new. r2 check 2: 'copying'
 * before the copy and 'copied' after it, so that a start again after a stop inside the copy copies again (ledgerPricesCopying).
 */
export async function markLedgerPricesRewritten(dbPath: string, state: 'copying' | 'copied'): Promise<void> {
  assertLedgerFile(dbPath)
  await withClient(dbPath, async (client) => {
    await client.execute(LEDGER_TABLE_SQL)
    await client.batch([
      { sql: `DELETE FROM ${LEDGER_TABLE} WHERE step <> ?`, args: [BASELINE] },
      { sql: `INSERT INTO ${LEDGER_TABLE} (step, part, signature) VALUES (?, '', ?)`, args: [PRICES, `${state}:${randomUUID()}`] },
    ], 'write')
  })
}

/** #221 r2 check 2: the copy into this .building started and did not finish (the prices' latest date may be there already). */
export async function ledgerPricesCopying(dbPath: string): Promise<boolean> {
  assertLedgerFile(dbPath)
  return withClient(dbPath, async (client) => {
    const table = await client.execute({ sql: `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`, args: [LEDGER_TABLE] })
    if (table.rows.length === 0) return false
    const row = await client.execute({ sql: `SELECT signature FROM ${LEDGER_TABLE} WHERE step = ? AND part = ''`, args: [PRICES] })
    return String(row.rows[0]?.signature ?? '').startsWith('copying:')
  })
}

export type FoundationBaselines = { extrema: boolean; derived: boolean; physicsLabel: boolean }

/**
 * #221 r2 1: the baselines a .building had at its first start decide how much the job computes, for every start again of the
 * same file (its inode): rows a stopped run wrote halfway must not count as a full baseline. A new file finds them again.
 */
export async function foundationBaselines(dbPath: string, find: () => Promise<FoundationBaselines>): Promise<FoundationBaselines & { kept: boolean }> {
  assertLedgerFile(dbPath)
  const generation = dbGeneration(dbPath)
  const written = await withClient(dbPath, async (client) => {
    await client.execute(LEDGER_TABLE_SQL)
    return (await client.execute({ sql: `SELECT signature FROM ${LEDGER_TABLE} WHERE step = ? AND part = ''`, args: [BASELINE] })).rows[0]?.signature
  })
  let kept: Partial<FoundationBaselines & { generation: string }> | null = null
  try { kept = JSON.parse(String(written ?? 'null')) } catch { kept = null }
  if (kept?.generation === generation) return { extrema: kept.extrema === true, derived: kept.derived === true, physicsLabel: kept.physicsLabel === true, kept: true }
  const found = await find()
  await withClient(dbPath, (client) => client.execute({
    sql: `INSERT OR REPLACE INTO ${LEDGER_TABLE} (step, part, signature) VALUES (?, '', ?)`, args: [BASELINE, JSON.stringify({ generation, ...found })] }))
  return { ...found, kept: false }
}

/** #221 2(a): the foundation removes the end before it starts the job, so the end of a run before never passes for this one. */
export async function clearLedgerEnd(dbPath: string): Promise<void> {
  await withClient(dbPath, async (client) => {
    const table = await client.execute({ sql: `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`, args: [LEDGER_TABLE] })
    if (table.rows.length > 0) await client.execute({ sql: `DELETE FROM ${LEDGER_TABLE} WHERE step = ? AND part = ''`, args: [COMPLETE] })
  })
}

/** Why the ledger does not show a finished run in this file for this price date (null: it does). */
export async function ledgerIncomplete(dbPath: string, priceDate: string): Promise<string | null> {
  const written = await withClient(dbPath, async (client) => {
    const table = await client.execute({ sql: `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`, args: [LEDGER_TABLE] })
    return table.rows.length === 0 ? undefined
      : (await client.execute({ sql: `SELECT signature FROM ${LEDGER_TABLE} WHERE step = ? AND part = ''`, args: [COMPLETE] })).rows[0]?.signature
  })
  const expected = JSON.stringify({ generation: await ledgerGeneration(dbPath), priceDate })
  return written === expected ? null : `the ledger's end is ${written == null ? 'missing' : String(written)}, expected ${expected}`
}

/** physics-evaluate's years (report-15 4-2): the record given to the step, a year's record, and the statement that writes it. */
export function ledgerFromEnv(env: Settings = process.env): { step: string; signature: string } | null {
  const step = env[STEP_ENV]?.trim()
  const signature = env[SIGNATURE_ENV]?.trim()
  return step && signature ? { step, signature } : null
}
export const ledgerPartQuery = (ledger: { step: string }, part: string) => ({
  sql: `SELECT signature FROM ${LEDGER_TABLE} WHERE step = ? AND part = ?`, args: [ledger.step, part] })
export const ledgerPartWrite = (ledger: { step: string; signature: string }, part: string) => ({
  sql: `INSERT OR REPLACE INTO ${LEDGER_TABLE} (step, part, signature) VALUES (?, ?, ?)`, args: [ledger.step, part, ledger.signature] })
