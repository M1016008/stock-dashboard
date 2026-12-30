// scripts/practice-us-weekly-tail.ts
//
// report-15 10-4・10-5・13: practise the last part of the US full-history weekly (from the derived_* records to the US DB
// maintenance) on copies under a practice root. The weekly, the daily and the LaunchAgent installers never call it (13-3).
//   PRACTICE_ROOT=<root> npm run -s practice:us-weekly-tail -- --root <root> --analytics-db <file> --building-db <file> \
//     --analog-db <file> --source-db <file> --expected-date YYYY-MM-DD --record <new file>
// The package.json line runs it in the isolated development runtime with <root> as its root. Every argument is required (no
// default places). The backups are beside the databases under the root, so there is no --backup-dir (F9).
// The places are the ones the runtime pins (data/stockboard-us.db, its .building, data/analog-us.db, data/stockboard.db): the
// tail's children read their places from the pinned settings, and only the two .building copies may differ
// (lib/runtime/isolation.ts, owner 12/30 ②-9 plan 1).
import { execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { assertIsolatedRuntimeEnvironment, createIsolatedRuntimeEnvironment, PRACTICE_ROOT_MARKER, practiceRootMark } from '@/lib/runtime/isolation'
import { expectedLatestUsTradingDate } from '@/lib/server/us-data-freshness'
import { openExistingGuardedClient } from '@/lib/storage/guarded-libsql-client'
import { US_ADJUSTED_PRICE_BASIS } from '@/lib/us-adjusted-ohlcv'
import { assertUsTradingDate, checkPracticePlaces, PRACTICE_ENTRY_SOURCE } from '@/lib/us-weekly-practice'
import { pruneBackupFamilies } from '@/lib/us-weekly-paths'

const OPTIONS = {
  '--root': 'root', '--analytics-db': 'analytics', '--building-db': 'building', '--analog-db': 'analog', '--source-db': 'source',
  '--expected-date': 'expectedDate', '--record': 'record',
} as const
type Name = (typeof OPTIONS)[keyof typeof OPTIONS]

function parseArguments(argv: string[]): Record<Name, string> {
  const given: Partial<Record<Name, string>> = {}
  for (let index = 0; index < argv.length; index += 2) {
    const name = OPTIONS[argv[index] as keyof typeof OPTIONS]
    if (!name) {
      throw new Error(argv[index] === '--backup-dir'
        ? '--backup-dir is gone (F9): the backups are beside the databases, under the root'
        : `unknown argument ${argv[index]}`)
    }
    if (!argv[index + 1] || given[name]) throw new Error(`${argv[index]} takes one value, once`)
    given[name] = argv[index + 1]
  }
  const missing = (Object.keys(OPTIONS) as Array<keyof typeof OPTIONS>).filter((option) => !given[OPTIONS[option]])
  if (missing.length > 0) throw new Error(`required: ${missing.join(' ')} (no default places)`)
  return given as Record<Name, string>
}

async function rows(file: string, sql: string): Promise<Array<Record<string, unknown>>> {
  const client = openExistingGuardedClient(file, 'us-weekly-practice')
  try {
    // The entry only reads the copies so far (Codex 12/30, #219).
    await client.execute('PRAGMA query_only=ON')
    return (await client.execute(sql)).rows as unknown as Array<Record<string, unknown>>
  } finally {
    client.close()
  }
}

/**
 * An APFS clone of a database and its -wal, as the foundation makes its copies (ensure-us-adjusted-foundation.ts cloneFile);
 * never over a file. Codex 12/30 (#219 round 2): the whole family at the destination is looked at first; a link, a hard link
 * or anything but a regular file stops it with nothing touched, and old companions go, so the copy never sits beside a stale one.
 */
function cloneDb(from: string, to: string): void {
  const companions = ['-wal', '-shm', '-journal'].map((suffix) => `${to}${suffix}`)
  for (const file of [to, ...companions]) {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    if (stat && (!stat.isFile() || stat.nlink > 1)) throw new Error(`${file} is not a file of its own: the practice copies nothing there`)
  }
  if (fs.existsSync(to)) throw new Error(`${to} exists; the practice makes its copies only where nothing is`)
  for (const file of companions) fs.rmSync(file, { force: true })
  // Each file is copied to a new name beside its place and renamed onto it: a link put there after the check is replaced, never
  // written through (Codex 12/30, #219). The test runtime can put that link there (the race, made certain).
  const planted = process.env.STOCKBOARD_RUNTIME_SCOPE === 'test' ? process.env.STOCKBOARD_PRACTICE_TEST_LINK_AFTER_CHECK : undefined
  for (const suffix of fs.existsSync(`${from}-wal`) ? ['', '-wal'] : ['']) {
    const temp = `${to}${suffix}.${randomBytes(6).toString('hex')}.tmp`
    if (planted && suffix === '') fs.symlinkSync(planted, to)
    try {
      if (process.platform === 'darwin') execFileSync('/bin/cp', ['-c', `${from}${suffix}`, temp], { stdio: 'inherit' })
      else fs.copyFileSync(`${from}${suffix}`, temp, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE)
      fs.renameSync(temp, `${to}${suffix}`)
    } catch (error) {
      fs.rmSync(temp, { force: true })
      throw error
    }
  }
}

/** `npm run <script>` from the practice's own folder, as the weekly starts its children; the output is shown and returned. */
function npm(cwd: string, script: string, env: Record<string, string | undefined>): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('npm', ['run', script], { cwd, env: env as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'inherit'] })
    let out = ''
    child.stdout.on('data', (chunk: Buffer) => { out += chunk; process.stdout.write(chunk) })
    child.on('error', reject)
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`npm run ${script} failed: code=${code}`))))
  })
}

async function main(): Promise<void> {
  const args = parseArguments(process.argv.slice(2))
  assertUsTradingDate(args.expectedDate)
  const places = checkPracticePlaces(args)
  const record = fs.openSync(places.record, 'wx', 0o600)
  const wallClock = expectedLatestUsTradingDate()
  const steps: Array<{ step: string; result: string }> = []
  let failure: string | null = null
  let result: 'passed' | 'not_practised' | 'failed' = 'failed'
  // Owner 12/30 (②-9, 「練習のときの .building の場所だけ」): the .building exception needs this run's token in the mark and in the
  // children's settings. The mark (made by hand) is replaced by a copy with the token, and put back without it at the end.
  const markFile = path.join(places.root, PRACTICE_ROOT_MARKER)
  const writeMark = (mark: object) => {
    fs.writeFileSync(`${markFile}.${process.pid}`, JSON.stringify(mark), { flag: 'wx', mode: 0o600 })
    fs.renameSync(`${markFile}.${process.pid}`, markFile)
  }
  let mark: Record<string, unknown> | null = null
  console.log(`US weekly tail practice: expected date ${args.expectedDate} from the practice entry (--expected-date); wall clock ${wallClock}`)
  try {
    // 13-5: a lock that was live in production when the copy was made would stop the foundation or the maintenance: stop here,
    // and never remove it quietly.
    const locks = await rows(places.source, `SELECT job_type, owner, lease_expires_at FROM update_locks
      WHERE status = 'running' AND lease_expires_at > unixepoch() ORDER BY job_type`)
    steps.push({ step: 'live locks in the source copy', result: locks.map((lock) => String(lock.job_type)).join(', ') || 'none' })
    if (locks.length > 0) throw new Error(`live locks in the source copy: ${steps.at(-1)!.result}`)
    // 13-2: the date is the copy's own; an older one would loosen the validate, a newer one only fails it.
    const [latest] = await rows(places.building, 'SELECT MAX(date) AS value FROM ohlcv_daily')
    const copyDate = latest?.value == null ? null : String(latest.value)
    if (copyDate !== args.expectedDate) {
      throw new Error(`--expected-date ${args.expectedDate} is not the latest price date of the .building copy (${copyDate ?? 'none'})`)
    }
    steps.push({ step: 'expected date', result: `${copyDate}, the .building copy's latest price date` })
    // P1: the tail on the places the isolated runtime pins (13-5).
    const scope = assertIsolatedRuntimeEnvironment()
    const suffix = `.${US_ADJUSTED_PRICE_BASIS}.building`
    const pinned = { analytics: process.env.US_ANALYTICS_DB_PATH!, building: `${process.env.US_ANALYTICS_DB_PATH}${suffix}`,
      analog: process.env.ANALOG_US_DB_PATH!, source: process.env.STOCKBOARD_DB_PATH! }
    for (const [name, place] of Object.entries(pinned)) {
      if (places[name as keyof typeof pinned] !== place) throw new Error(`--${name}-db must be the pinned ${place}: the tail's children read the pinned places`)
    }
    // B2 (② 12/30): the children's npm lines load .env.local from where they start; the practice starts them from a folder of
    // its own under the root, holding the code by links and an empty .env.local. The pinned settings win over the file.
    const project = path.join(places.root, 'practice-project')
    fs.mkdirSync(project)
    for (const entry of ['package.json', 'tsconfig.json', 'node_modules', 'app', 'components', 'lib', 'scripts', 'types']) {
      fs.symlinkSync(fs.realpathSync(entry), path.join(project, entry))
    }
    fs.writeFileSync(path.join(project, '.env.local'), '', { flag: 'wx', mode: 0o600 })
    // C: the source copy under both pinned names (the foundation reads STOCKBOARD_DB_PATH, us-ml-health STOCKBOARD_SOURCE_DB_PATH;
    // the weekly gives both the same file).
    cloneDb(places.source, process.env.STOCKBOARD_SOURCE_DB_PATH!)
    const { token: _stale, ...handMade } = practiceRootMark(places.root)!
    const token = randomBytes(16).toString('hex')
    writeMark({ ...handMade, token })
    mark = handMade
    // npm's update check is off: the runtime's fresh home would make every child ask the registry.
    const env = { ...process.env, US_ANALYTICS_EXPECTED_DATE: args.expectedDate, US_ANALYTICS_EXPECTED_DATE_SOURCE: PRACTICE_ENTRY_SOURCE,
      npm_config_update_notifier: 'false', STOCKBOARD_PRACTICE_TOKEN: token }
    const step = async (name: string, script: string, extra: Record<string, string | undefined> = {}) => {
      const out = await npm(project, script, { ...env, ...extra })
      steps.push({ step: name, result: 'passed' })
      return out
    }
    const identity = (file: string) => fs.statSync(file, { throwIfNoEntry: false })?.ino
    const before = { building: identity(places.building), analog: identity(places.analog) }
    await step('foundation: derived_* check, analog index, strict validate, promotion', 'batch:us-adjusted-foundation')
    // Codex 12/30 (#219 round 1): the foundation also exits 0 when it finds the generation current. The tail is practised only
    // when this run promoted both: the .building became the analytics file (a rename keeps its identity) and the analog file
    // was replaced. Otherwise nothing after it runs, and nothing is pruned.
    if (identity(places.analytics) !== before.building || identity(places.building) !== undefined || identity(places.analog) === before.analog) {
      steps.at(-1)!.result = 'not practised: this run promoted no new generation (the foundation found it current)'
      result = 'not_practised'
      throw new Error('the foundation promoted no new generation: not practised')
    }
    await step('validate', 'batch:us-analytics-validate')
    // A2 (② 12/30): the deterioration and accuracy checks read the database the role names, which the runtime pins; they run
    // in a second runtime under the root on a clone of the promoted generation (their records go to the clone).
    const checks = path.join(places.root, 'practice-checks')
    fs.mkdirSync(checks)
    for (const sub of ['data', 'fixtures', 'artifacts', 'storage-incidents', 'home', 'tmp', 'cache']) fs.mkdirSync(path.join(checks, sub))
    const checksEnv: Record<string, string | undefined> = { ...createIsolatedRuntimeEnvironment(scope, checks, process.env), TMPDIR: process.env.TMPDIR }
    cloneDb(places.analytics, checksEnv.STOCKBOARD_DB_PATH!)
    await step('deterioration (on the clone)', 'batch:ml-model-deterioration', { ...checksEnv, ML_MODEL_DETERIORATION_STRICT: '1' })
    await step('us-ml-health', 'batch:us-ml-health', { US_ML_HEALTH_WRITE: '1' })
    await step('accuracy (on the clone)', 'batch:ml-accuracy-health', { ...checksEnv, ML_ACCURACY_STRICT: '1' })
    // F9: the backups removed are checked to be files of their own under the root first; their names go to the record.
    const keep = Number(process.env.US_PROMOTED_BACKUP_RETENTION ?? 0)
    const removed = pruneBackupFamilies([places.analytics, places.analog], Number.isInteger(keep) && keep >= 0 ? keep : 0, places.root).files
    steps.push({ step: 'backups removed', result: removed.map((file) => path.basename(file)).join(', ') || 'none' })
    const maintenance = await step('US DB maintenance', 'db:maintenance', { DB_MAINT_TARGETS: 'us' })
    if (/"skipped":\s*true/.test(maintenance)) {
      steps.at(-1)!.result = 'not practised: skipped (another writer)'
      result = 'not_practised'
      throw new Error('the US DB maintenance was skipped: not practised')
    }
    result = 'passed'
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error)
    throw error
  } finally {
    fs.writeSync(record, `${JSON.stringify({
      expectedDate: args.expectedDate, wallClockDate: wallClock, root: places.root, result, steps, failure, finishedAt: new Date().toISOString(),
    }, null, 2)}\n`)
    fs.closeSync(record)
    if (mark) writeMark(mark)
  }
}

main().catch((error) => {
  console.error('US weekly tail practice stopped:', error instanceof Error ? error.message : error)
  process.exit(1)
})
