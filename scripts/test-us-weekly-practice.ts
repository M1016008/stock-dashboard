// scripts/test-us-weekly-practice.ts
//
// report-15 13-4 の P2〜P8（P1 は最後の部分の段ができてから）。npm run test:us-weekly-practice（隔離した試験の実行）で動かす。
// - 小さな米国株の分析 DB を作る。表の形は本物の定義から: lib/db/migrate.ts の ensureSchema と、
//   scripts/build-us-analytics-db.ts:412-429（us_analytics_copy_state・us_analytics_metadata）。値は作ったもの（2 銘柄 × 6 日）。
// - 「本番の場所」は試験の中の偽物だけ（STOCKBOARD_PRACTICE_TEST_PRODUCTION_PLACES、試験の scope でだけ足せる）。
//   本当の本番の場所（/Volumes）は、試験の中では stat もしない。
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createClient } from '@libsql/client'

import { ensureSchema } from '@/lib/db/migrate'
import { assertIsolatedRuntimeEnvironment, createIsolatedRuntimeEnvironment } from '@/lib/runtime/isolation'
import { expectedLatestUsTradingDate } from '@/lib/server/us-data-freshness'
import { US_ADJUSTED_PRICE_BASIS } from '@/lib/us-adjusted-ohlcv'
import { PRACTICE_ROOT_MARKER } from '@/lib/us-weekly-practice'

// It deletes and rewrites the database at US_ANALYTICS_DB_PATH and a folder beside it: only inside the temporary root of the
// isolated test runtime, compared by real paths (a link inside the root cannot lead out).
const isolationRoot = process.env.STOCKBOARD_ISOLATION_ROOT?.trim() ?? ''
const pinned = process.env.US_ANALYTICS_DB_PATH ?? ''
if (assertIsolatedRuntimeEnvironment() !== 'test' || !path.basename(isolationRoot).startsWith('stockboard-test-') || !pinned
  || !path.resolve(pinned).startsWith(path.resolve(isolationRoot) + path.sep)) {
  throw new Error('Run with npm run test:us-weekly-practice (the isolated test runtime)')
}
fs.mkdirSync(path.dirname(pinned), { recursive: true })
if (!fs.realpathSync(path.dirname(pinned)).startsWith(fs.realpathSync(isolationRoot) + path.sep)) {
  throw new Error(`test:us-weekly-practice refuses ${pinned}: outside the isolated test root`)
}
const root = process.cwd()
const folder = path.join(path.dirname(pinned), 'us-weekly-practice')
fs.rmSync(folder, { recursive: true, force: true })
fs.mkdirSync(folder)

const D = '2026-12-24' // the copy's latest price date (12/25 is a US holiday)
const DATES = ['2026-12-16', '2026-12-17', '2026-12-18', '2026-12-21', '2026-12-22', '2026-12-23', D]
const CLOCK = expectedLatestUsTradingDate()
const LOW = { US_ANALYTICS_MIN_COPY_DONE: '1', US_ANALYTICS_MIN_OHLCV_TICKERS: '1', US_ANALYTICS_MIN_SNAPSHOT_TICKERS: '1',
  US_ANALYTICS_MIN_OHLCV_ROWS: '1', US_ANALYTICS_MIN_SNAPSHOT_ROWS: '1' }

async function buildAnalytics(file: string): Promise<void> {
  const client = createClient({ url: `file:${file}` })
  await ensureSchema(client)
  await client.executeMultiple(`
    CREATE TABLE IF NOT EXISTS us_analytics_copy_state (ticker TEXT PRIMARY KEY, status TEXT NOT NULL, ohlcv_rows INTEGER NOT NULL DEFAULT 0,
      snapshot_rows INTEGER NOT NULL DEFAULT 0, price_basis TEXT, updated_at INTEGER NOT NULL DEFAULT (unixepoch()));
    CREATE TABLE IF NOT EXISTS us_analytics_metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL DEFAULT (unixepoch()));`)
  const statements: Array<{ sql: string; args: Array<string | number> }> = [
    { sql: `INSERT INTO us_analytics_metadata (key, value) VALUES ('ohlcv_price_basis', ?)`, args: [US_ADJUSTED_PRICE_BASIS] }]
  for (const ticker of ['AAPL', 'MSFT']) {
    statements.push({ sql: `INSERT INTO ticker_universe (ticker, active) VALUES (?, 1)`, args: [ticker] },
      { sql: `INSERT INTO us_analytics_copy_state (ticker, status, ohlcv_rows, snapshot_rows) VALUES (?, 'done', ?, ?)`, args: [ticker, DATES.length, DATES.length] })
    DATES.forEach((date, i) => statements.push(
      { sql: `INSERT INTO ohlcv_daily (ticker, date, open, high, low, close, volume) VALUES (?, ?, ?, ?, ?, ?, 1000)`, args: [ticker, date, 50 + i, 51 + i, 49 + i, 50 + i] },
      { sql: `INSERT INTO daily_snapshots (ticker, date) VALUES (?, ?)`, args: [ticker, date] }))
  }
  await client.batch(statements, 'write')
  await client.execute('PRAGMA journal_mode = DELETE')
  client.close()
}

async function sql(file: string, statements: string): Promise<void> {
  const client = createClient({ url: `file:${file}` })
  try { await client.executeMultiple(statements) } finally { client.close() }
}

/** A file's content and modification time, and its -wal/-shm, to show that nothing opened it. */
function fingerprint(file: string): string {
  const companions = ['-wal', '-shm', '-journal'].filter((suffix) => fs.existsSync(file + suffix))
  if (!fs.existsSync(file)) return `absent ${companions.join(',')}`
  return `${createHash('sha256').update(fs.readFileSync(file)).digest('hex')} ${fs.statSync(file).mtimeMs} ${companions.join(',')}`
}

function run(script: string, args: string[], env: Record<string, string | undefined>) {
  const merged: NodeJS.ProcessEnv = { ...process.env, ...env }
  for (const name of Object.keys(merged)) if (merged[name] === undefined) delete merged[name]
  const result = spawnSync(path.join(root, 'node_modules', '.bin', 'tsx'), [script, ...args], {
    cwd: root, env: merged, encoding: 'utf8', timeout: 120_000,
  })
  return { status: result.status, out: `${result.stdout}\n${result.stderr}` }
}

async function testValidate(base: string): Promise<void> {
  for (const suffix of ['', '-wal', '-shm', '-journal']) fs.rmSync(pinned + suffix, { force: true })
  fs.copyFileSync(base, pinned)
  const validate = (env: Record<string, string | undefined>) => run('scripts/validate-us-analytics-db.ts', [], { ...LOW, ...env })
  // P7: the daily's call (US_ANALYTICS_DB_PATH and a timeout only, update-us-latest.ts): the wall clock, an old DB fails as before.
  let result = validate({})
  assert.equal(result.status, 1, result.out)
  assert.match(result.out, new RegExp(`us analytics validate: expected date ${CLOCK} from the wall clock`))
  assert.match(result.out, new RegExp(`ohlcvMaxDate: ${D} < ${CLOCK}`))
  // P5: a date without its source stops before the database is opened (18130fc used it as given and passed).
  result = validate({ US_ANALYTICS_EXPECTED_DATE: D })
  assert.equal(result.status, 1, result.out)
  assert.match(result.out, /needs US_ANALYTICS_EXPECTED_DATE_SOURCE=practice-entry \(given: none\); not falling back to the wall clock/)
  assert.doesNotMatch(result.out, /US analytics validation:/, 'P5: stopped before opening')
  // The same DB with the source passes: the rule, not the fixture, stopped P5.
  result = validate({ US_ANALYTICS_EXPECTED_DATE: D, US_ANALYTICS_EXPECTED_DATE_SOURCE: 'practice-entry' })
  assert.equal(result.status, 0, result.out)
  assert.match(result.out, new RegExp(`expected date ${D} from the practice entry \\(--expected-date\\); wall clock ${CLOCK}`))
  assert.match(result.out, /US analytics validation passed/)
  // P4 (validate): a date after the copy's latest fails the validate itself.
  result = validate({ US_ANALYTICS_EXPECTED_DATE: '2026-12-28', US_ANALYTICS_EXPECTED_DATE_SOURCE: 'practice-entry' })
  assert.equal(result.status, 1, result.out)
  assert.match(result.out, new RegExp(`ohlcvMaxDate: ${D} < 2026-12-28`))
  for (const [name, env, message] of [
    ['weekly-frozen is not accepted yet', { US_ANALYTICS_EXPECTED_DATE: D, US_ANALYTICS_EXPECTED_DATE_SOURCE: 'weekly-frozen' }, /given: weekly-frozen/],
    ['a source without a date', { US_ANALYTICS_EXPECTED_DATE_SOURCE: 'practice-entry' }, /US_ANALYTICS_EXPECTED_DATE=\(none\) needs/],
    ['a holiday', { US_ANALYTICS_EXPECTED_DATE: '2026-12-25', US_ANALYTICS_EXPECTED_DATE_SOURCE: 'practice-entry' }, /2026-12-25 is not a US trading date/],
    ['no such day', { US_ANALYTICS_EXPECTED_DATE: '2026-02-30', US_ANALYTICS_EXPECTED_DATE_SOURCE: 'practice-entry' }, /2026-02-30 is not a US trading date/],
    ['not a date', { US_ANALYTICS_EXPECTED_DATE: '20261224', US_ANALYTICS_EXPECTED_DATE_SOURCE: 'practice-entry' }, /20261224 is not a US trading date/],
    // Outside the isolated runtime (where production runs), practice-entry is refused before anything is opened.
    ['outside the isolated runtime', { US_ANALYTICS_EXPECTED_DATE: D, US_ANALYTICS_EXPECTED_DATE_SOURCE: 'practice-entry', STOCKBOARD_RUNTIME_SCOPE: undefined },
      /practice-entry is accepted inside the isolated runtime only/],
  ] as const) {
    const before = fingerprint(pinned)
    result = validate(env)
    assert.equal(result.status, 1, `${name}\n${result.out}`)
    assert.match(result.out, message, name)
    assert.equal(fingerprint(pinned), before, `${name}: not opened`)
  }
  // P6: practice-entry on a production place stops before opening it (the place itself, and a hard link to it elsewhere).
  const link = path.join(folder, 'production-link.db')
  fs.linkSync(pinned, link)
  for (const place of [pinned, link]) {
    const before = fingerprint(pinned)
    result = validate({ US_ANALYTICS_EXPECTED_DATE: D, US_ANALYTICS_EXPECTED_DATE_SOURCE: 'practice-entry', STOCKBOARD_PRACTICE_TEST_PRODUCTION_PLACES: JSON.stringify([place]) })
    assert.equal(result.status, 1, result.out)
    assert.match(result.out, /practice-entry on a production place .*: refused before opening/)
    assert.equal(fingerprint(pinned), before, 'P6: not opened')
  }
}

let roots = 0
/** A practice root with its mark and copies (the analog index and the record are not opened before the tail). */
async function practiceRoot(base: string, mark: 'own' | 'none' | 'copied' = 'own') {
  const dir = path.join(folder, `practice-${roots += 1}`)
  fs.mkdirSync(dir)
  const real = fs.realpathSync(dir)
  if (mark !== 'none') {
    fs.writeFileSync(path.join(dir, PRACTICE_ROOT_MARKER), JSON.stringify({
      createdAt: new Date().toISOString(), createdBy: 'test', root: mark === 'own' ? real : path.join(real, 'elsewhere'),
    }))
  }
  const files = { analytics: path.join(dir, 'stockboard-us.db'), building: path.join(dir, `stockboard-us.db.${US_ADJUSTED_PRICE_BASIS}.building`),
    analog: path.join(dir, 'analog-us.db'), source: path.join(dir, 'stockboard.db') }
  fs.copyFileSync(base, files.analytics)
  fs.copyFileSync(base, files.building)
  fs.writeFileSync(files.analog, '')
  const source = createClient({ url: `file:${files.source}` })
  await ensureSchema(source)
  await source.execute('PRAGMA journal_mode = DELETE')
  source.close()
  return { dir, ...files }
}

type Root = Awaited<ReturnType<typeof practiceRoot>>
let records = 0
function practise(practice: Root, change: Record<string, string | null> = {}, env: Record<string, string> = {}) {
  const values: Record<string, string | null> = { '--root': practice.dir, '--analytics-db': practice.analytics, '--building-db': practice.building,
    '--analog-db': practice.analog, '--source-db': practice.source, '--expected-date': D,
    '--record': path.join(practice.dir, `record-${records += 1}.json`), ...change }
  const args = Object.entries(values).flatMap(([option, value]) => value == null ? [] : [option, value])
  return { ...run('scripts/practice-us-weekly-tail.ts', args, env), record: values['--record'] }
}

async function testEntry(base: string): Promise<void> {
  const practice = await practiceRoot(base)
  // Everything before the tail passes: the two dates, the locks, the copy's date, and the record (written, never overwritten).
  let result = practise(practice)
  assert.equal(result.status, 1, result.out)
  assert.match(result.out, new RegExp(`expected date ${D} from the practice entry \\(--expected-date\\); wall clock ${CLOCK}`))
  assert.match(result.out, /the tail steps are not built in this commit/)
  const record = JSON.parse(fs.readFileSync(result.record!, 'utf8'))
  assert.deepEqual([record.expectedDate, record.wallClockDate, record.steps.map((step: { result: string }) => step.result)],
    [D, CLOCK, ['none', `${D}, the .building copy's latest price date`]])
  const kept = fs.readFileSync(result.record!, 'utf8')
  const again = practise(practice, { '--record': result.record })
  assert.match(again.out, /--record .* exists; a record is never overwritten/)
  assert.equal(fs.readFileSync(result.record!, 'utf8'), kept)

  // P2: each place in turn is a production place (a fake one): refused before any database is opened, nothing changed.
  const production = path.join(folder, 'production')
  fs.mkdirSync(production)
  fs.copyFileSync(base, path.join(production, 'stockboard-us.db'))
  for (const name of ['analytics', 'building', 'analog', 'source', 'record', 'analog building', 'hard link'] as const) {
    const fresh = await practiceRoot(base)
    const record = path.join(fresh.dir, 'record.json')
    const place = name === 'record' ? record : name === 'analog building' ? `${fresh.analog}.${US_ADJUSTED_PRICE_BASIS}.building`
      : name === 'hard link' ? path.join(production, 'stockboard-us.db') : fresh[name]
    if (name === 'hard link') { fs.rmSync(fresh.analytics); fs.linkSync(place, fresh.analytics) }
    const watched = [fresh.analytics, fresh.building, fresh.analog, fresh.source, place]
    const before = watched.map(fingerprint)
    result = practise(fresh, { '--record': record }, { STOCKBOARD_PRACTICE_TEST_PRODUCTION_PLACES: JSON.stringify([place]) })
    assert.equal(result.status, 1, `${name}\n${result.out}`)
    assert.match(result.out, /is a production place .*; nothing opened/, name)
    assert.deepEqual(watched.map(fingerprint), before, `${name}: nothing opened or changed`)
    assert.equal(fs.existsSync(record), false, `${name}: no record`)
  }
  // The production folder holds a place: a root that holds it is refused too.
  result = practise(practice, {}, { STOCKBOARD_PRACTICE_TEST_PRODUCTION_PLACES: JSON.stringify([path.join(practice.dir, 'nested', 'live.db')]) })
  assert.match(result.out, /the practice root .* meets a production place/)

  // P3: no mark, a mark copied from another root, a place outside the root, a link.
  const other = await practiceRoot(base)
  for (const [name, target, change, message] of [
    ['no mark', await practiceRoot(base, 'none'), {}, /has no \.stockboard-practice-root: not a practice root/],
    ['copied mark', await practiceRoot(base, 'copied'), {}, /names .*elsewhere, not .* \(a copied mark is refused\)/],
    ['outside the root', practice, { '--source-db': other.source }, /source .* is not under the practice root/],
    ['the same file twice', practice, { '--building-db': practice.analytics }, /building .* is the same file as analytics/],
  ] as const) {
    result = practise(target, change)
    assert.equal(result.status, 1, `${name}\n${result.out}`)
    assert.match(result.out, message, name)
  }
  const linked = path.join(practice.dir, 'linked.db')
  fs.symlinkSync(practice.analytics, linked)
  assert.match(practise(practice, { '--analytics-db': linked }).out, /analytics .*linked\.db is a link/)
  // A second name for a file (a hard link) is refused for the file itself (Codex 12/30, #219): analytics is checked first.
  const twin = path.join(practice.dir, 'twin.db')
  fs.linkSync(practice.analytics, twin)
  assert.match(practise(practice, { '--building-db': twin }).out, /analytics .*stockboard-us\.db is a hard link \(the file has another name\); a copy is needed/)
  fs.rmSync(twin)

  // Codex 12/30 (#219): a hard link to a production file that is not listed (a .pre-* backup beside the source), and a link
  // as a database's companion, are refused before anything is opened.
  const backup = path.join(production, 'stockboard.db.pre-20261226')
  fs.copyFileSync(practice.source, backup)
  for (const [name, prepare, message] of [
    ['a hard link to an unlisted production backup', (fresh: Root) => { fs.rmSync(fresh.source); fs.linkSync(backup, fresh.source) }, /source .*stockboard\.db is a hard link/],
    ['a link as the -wal of analytics', (fresh: Root) => fs.symlinkSync(backup, `${fresh.analytics}-wal`), /analytics .*stockboard-us\.db-wal is a symbolic link/],
  ] as const) {
    const fresh = await practiceRoot(base)
    prepare(fresh)
    const before = fingerprint(backup)
    result = practise(fresh)
    assert.equal(result.status, 1, `${name}\n${result.out}`)
    assert.match(result.out, message, name)
    assert.equal(fingerprint(backup), before, `${name}: the production file is not opened`)
  }

  // Codex 12/30 (#219): the package.json line checks the root before the isolated launcher makes anything in it.
  const launcherEntries = ['data', 'fixtures', 'artifacts', 'storage-incidents', 'home', 'tmp', 'cache', '.runtime-owner.json']
  const outsideMark = path.join(folder, 'owner-target.json')
  fs.writeFileSync(outsideMark, 'kept')
  const marked = await practiceRoot(base)
  const linkedMark = await practiceRoot(base)
  fs.symlinkSync(outsideMark, path.join(linkedMark.dir, '.runtime-owner.json'))
  for (const [name, dir, env, message] of [
    ['a folder with no mark (a production folder)', production, {}, /has no \.stockboard-practice-root: not a practice root/],
    ['a marked root that is a production place', marked.dir, { STOCKBOARD_PRACTICE_TEST_PRODUCTION_PLACES: JSON.stringify([marked.dir]) }, /the practice root .* meets a production place/],
    ['a root whose owner mark is a link', linkedMark.dir, {}, /the practice root's \.runtime-owner\.json is a symbolic link: the launcher would write through it/],
  ] as const) {
    const made = () => launcherEntries.filter((entry) => entry !== '.runtime-owner.json' || dir !== linkedMark.dir).filter((entry) => fs.existsSync(path.join(dir, entry)))
    const merged: NodeJS.ProcessEnv = { ...process.env, ...env, PRACTICE_ROOT: dir }
    const npm = spawnSync('npm', ['run', '-s', 'practice:us-weekly-tail', '--', '--root', dir], { cwd: root, env: merged, encoding: 'utf8', timeout: 120_000 })
    const out = `${npm.stdout}\n${npm.stderr}`
    assert.notEqual(npm.status, 0, `${name}\n${out}`)
    assert.match(out, /US weekly tail practice stopped before the launcher:/, name)
    assert.match(out, message, name)
    assert.doesNotMatch(out, /\[runtime-isolation\]/, `${name}: the launcher did not start`)
    assert.deepEqual(made(), [], `${name}: nothing made in the root`)
  }
  assert.equal(fs.readFileSync(outsideMark, 'utf8'), 'kept', 'the file the owner mark links to is unchanged')
  // Codex 12/30 (#219, round 2): the test scope is not believed for a root outside the isolated test root (an inherited scope
  // would skip the OWC rule), and a mark that is a link, a hard link or a pipe is not read.
  const outsideRoot = fs.mkdtempSync(path.join(path.dirname(fs.realpathSync(isolationRoot)), 'practice-outside-'))
  try {
    const real = fs.realpathSync(outsideRoot)
    fs.writeFileSync(path.join(real, PRACTICE_ROOT_MARKER), JSON.stringify({ createdBy: 'test', root: real }))
    const result = run('scripts/check-practice-root.ts', [real], {})
    assert.equal(result.status, 1, result.out)
    assert.match(result.out, /is outside the isolated test root: a test scope is not believed for it/)
    assert.deepEqual(fs.readdirSync(real), [PRACTICE_ROOT_MARKER], 'nothing made outside')
  } finally {
    fs.rmSync(outsideRoot, { recursive: true, force: true })
  }
  for (const [name, prepare] of [
    ['a link', (file: string) => fs.symlinkSync(outsideMark, file)],
    ['a hard link', (file: string) => fs.linkSync(outsideMark, file)],
    ['a pipe', (file: string) => execFileSync('mkfifo', [file])],
  ] as const) {
    const dir = fs.mkdtempSync(path.join(folder, 'mark-'))
    prepare(path.join(dir, PRACTICE_ROOT_MARKER))
    const result = run('scripts/check-practice-root.ts', [dir], {})
    assert.equal(result.status, 1, `${name}\n${result.out}`)
    assert.match(result.out, /is not a small regular file of its own: not read/, name)
    fs.rmSync(dir, { recursive: true, force: true })
  }

  // P4: a malformed date or a holiday stops before anything; an earlier or a later date than the copy's stops at the entry.
  for (const [date, message] of [
    ['2026/12/24', /2026\/12\/24 is not a US trading date/], ['2026-12-25', /2026-12-25 is not a US trading date/],
    ['2026-12-23', /--expected-date 2026-12-23 is not the latest price date of the \.building copy \(2026-12-24\)/],
    ['2026-12-28', /--expected-date 2026-12-28 is not the latest price date of the \.building copy \(2026-12-24\)/],
  ] as const) {
    result = practise(practice, { '--expected-date': date })
    assert.equal(result.status, 1, result.out)
    assert.match(result.out, message, date)
  }
  // The arguments: all required, --backup-dir is gone (F9), nothing unknown.
  assert.match(practise(practice, { '--record': null }).out, /required: --record \(no default places\)/)
  assert.match(practise(practice, { '--backup-dir': practice.dir }).out, /--backup-dir is gone \(F9\)/)
  assert.match(practise(practice, { '--force': '1' }).out, /unknown argument --force/)

  // 13-5: a live lock in the source copy stops the practice (and is left); an expired one does not.
  await sql(practice.source, `INSERT INTO update_locks (job_type, status, owner, lease_expires_at) VALUES ('us_adjusted_foundation', 'running', 'x', unixepoch() + 3600)`)
  result = practise(practice)
  assert.match(result.out, /live locks in the source copy: us_adjusted_foundation/)
  await sql(practice.source, `UPDATE update_locks SET lease_expires_at = unixepoch() - 1`)
  assert.match(practise(practice).out, /the tail steps are not built in this commit/)
}

/** P8: no production path (weekly, daily, LaunchAgent installers, anything in scripts/ and lib/) uses the practice. */
function testNoProductionUse(): void {
  const files: string[] = []
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(file)
      else if (/\.(ts|tsx|mjs|js|sh)$/.test(entry.name)) files.push(file)
    }
  }
  walk('scripts')
  walk('lib')
  const practiceFiles = ['lib/us-weekly-practice.ts', 'scripts/practice-us-weekly-tail.ts', 'scripts/test-us-weekly-practice.ts']
  const users = (pattern: RegExp) => files.filter((file) => pattern.test(fs.readFileSync(path.join(root, file), 'utf8'))).sort()
  assert.deepEqual(users(/practice-entry|PRACTICE_ENTRY_SOURCE/), ['lib/us-weekly-practice.ts', 'scripts/test-us-weekly-practice.ts'])
  assert.deepEqual(users(/practice-us-weekly-tail/).filter((file) => !practiceFiles.includes(file)), [])
  assert.deepEqual(users(/US_ANALYTICS_EXPECTED_DATE/).filter((file) => !practiceFiles.includes(file)), [], 'only the practice gives an expected date')
  assert.ok(users(/['"]weekly-frozen['"]/).filter((file) => !practiceFiles.includes(file)).length <= 1, 'weekly-frozen: the weekly only')
  const commands = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts as Record<string, string>
  assert.deepEqual(Object.keys(commands).filter((name) => /practice-us-weekly-tail|practice:us-weekly-tail/.test(commands[name])), ['practice:us-weekly-tail'])
  assert.match(commands['practice:us-weekly-tail'], /^tsx scripts\/check-practice-root\.ts "\$\{PRACTICE_ROOT:\?[^"]*\}" && tsx scripts\/run-isolated-runtime\.ts development --root "\$PRACTICE_ROOT" -- /)
}

/**
 * Owner 12/30 (②-9, plan 1): the one exception in lib/runtime/isolation.ts. The child is the real validate, given the
 * foundation's `.building` copies as ensure-us-adjusted-foundation.ts gives them to its validate (:640-642, :751-754) and its
 * analog index (:737-740): US_ANALYTICS_DB_PATH and ANALOG_US_DB_PATH = the pinned places + `.<basis>.building`. The copy is the
 * base DB above. Each case is its own isolated test runtime under the test root (createIsolatedRuntimeEnvironment).
 */
async function testBuildingException(base: string): Promise<void> {
  const suffix = `.${US_ADJUSTED_PRICE_BASIS}.building`
  const outside = path.join(folder, 'outside.db')
  fs.copyFileSync(base, outside)
  let runtimes = 0
  const runtime = (mark: 'data' | 'root' | 'none' | 'copied' | 'inner' = 'data', kind: 'test' | 'preview' = 'test') => {
    const dir = path.join(folder, `runtime-${runtimes += 1}`)
    for (const sub of ['data', 'tmp', 'home', 'cache', 'storage-incidents']) fs.mkdirSync(path.join(dir, sub), { recursive: true })
    const env = createIsolatedRuntimeEnvironment(kind, dir, process.env)
    const data = path.dirname(env.US_ANALYTICS_DB_PATH!)
    const marked = mark === 'root' ? path.dirname(data) : mark === 'inner' ? path.join(data, 'inner') : data
    fs.mkdirSync(marked, { recursive: true })
    if (mark !== 'none') {
      fs.writeFileSync(path.join(marked, PRACTICE_ROOT_MARKER), JSON.stringify({ createdBy: 'test', root: mark === 'copied' ? outside : marked }))
    }
    const building = env.US_ANALYTICS_DB_PATH + suffix
    fs.copyFileSync(base, building)
    // TMPDIR (not pinned) stays the test's own: tsx's socket path under this deeper root would pass the length limit.
    const child = { ...env, ...LOW, US_ANALYTICS_DB_PATH: building, ANALOG_US_DB_PATH: env.ANALOG_US_DB_PATH + suffix,
      US_ANALYTICS_EXPECTED_DATE: D, US_ANALYTICS_EXPECTED_DATE_SOURCE: 'practice-entry', TMPDIR: process.env.TMPDIR }
    return { env, data, building, child }
  }
  const validate = (env: Record<string, string | undefined>) => run('scripts/validate-us-analytics-db.ts', [], env)
  // The practice root is data/ (the test shape) or the isolation root (the development shape: the launcher's --root).
  for (const mark of ['data', 'root'] as const) {
    const result = validate(runtime(mark).child)
    assert.equal(result.status, 0, `${mark}\n${result.out}`)
    assert.match(result.out, /US analytics validation passed/, mark)
  }
  const refused = (name: string, place: string, env: Record<string, string | undefined>, watched: string[], pinnedName = 'US_ANALYTICS_DB_PATH') => {
    const before = watched.map(fingerprint)
    const result = validate(env)
    assert.equal(result.status, 1, `${name}\n${result.out}`)
    assert.match(result.out, new RegExp(`${pinnedName} must be pinned by the isolation launcher`), name)
    assert.deepEqual(watched.map(fingerprint), before, `${name}: ${place} not opened`)
  }
  // The same settings outside a practice: no mark, a copied mark, a practice root that does not hold the copy, a mark above the
  // isolation root, another name, the preview runtime.
  for (const mark of ['none', 'copied', 'inner'] as const) {
    const { building, child } = runtime(mark)
    refused(mark, building, child, [building])
  }
  const above = runtime('none')
  const aboveMark = path.join(path.dirname(path.dirname(above.data)), PRACTICE_ROOT_MARKER)
  fs.writeFileSync(aboveMark, JSON.stringify({ createdBy: 'test', root: path.dirname(aboveMark) }))
  refused('a mark above the isolation root', above.building, above.child, [above.building])
  fs.rmSync(aboveMark)
  const named = runtime()
  fs.renameSync(named.building, named.building.replace(suffix, '.other.building'))
  refused('another name', named.building, { ...named.child, US_ANALYTICS_DB_PATH: named.building.replace(suffix, '.other.building') }, [named.building.replace(suffix, '.other.building')])
  const preview = runtime('data', 'preview')
  refused('preview', preview.building, preview.child, [preview.building])
  // Links: the copy, its folder, a second name, a -wal or -shm that is a link. The file it would reach is not opened.
  for (const [name, prepare] of [
    ['a symbolic link as the copy', (building: string) => { fs.rmSync(building); fs.symlinkSync(outside, building) }],
    ['a hard link as the copy', (building: string) => { fs.rmSync(building); fs.linkSync(outside, building) }],
    ['a -wal that is a symbolic link', (building: string) => fs.symlinkSync(outside, `${building}-wal`)],
    ['a -shm that is a hard link', (building: string) => fs.linkSync(outside, `${building}-shm`)],
  ] as const) {
    const { building, child } = runtime()
    prepare(building)
    refused(name, outside, child, [outside, building])
  }
  const folderLink = runtime('none')
  const realData = path.join(path.dirname(folderLink.data), 'real-data')
  fs.renameSync(folderLink.data, realData)
  fs.symlinkSync(realData, folderLink.data)
  fs.writeFileSync(path.join(realData, PRACTICE_ROOT_MARKER), JSON.stringify({ createdBy: 'test', root: folderLink.data }))
  refused('a symbolic link as the folder', folderLink.building, folderLink.child, [folderLink.building])
  // The role and every other place stay pinned, with a practice root and its copy in place.
  const pinnedCase = runtime()
  for (const [name, value] of [
    ['STOCKBOARD_DB_ROLE', 'us-analytics'], ['STOCKBOARD_DB_PATH', pinnedCase.building],
    ['STOCKBOARD_SOURCE_DB_PATH', pinnedCase.env.STOCKBOARD_SOURCE_DB_PATH + suffix], ['ANALOG_JP_DB_PATH', pinnedCase.env.ANALOG_JP_DB_PATH + suffix],
  ] as const) refused(name, pinnedCase.building, { ...pinnedCase.child, [name]: value }, [pinnedCase.building], name)
}

async function main(): Promise<void> {
  const base = path.join(folder, 'base.db')
  await buildAnalytics(base)
  testNoProductionUse()
  await testValidate(base)
  await testEntry(base)
  await testBuildingException(base)
  fs.rmSync(folder, { recursive: true, force: true })
  console.log('ok: us-weekly-practice (P2-P8: validate 12 runs, entry 25 runs, no production use; the .building exception 17 runs; P1 waits for the tail)')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
