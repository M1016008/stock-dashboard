// scripts/test-us-weekly-practice.ts
//
// report-15 13-4 の P1〜P8 と、部品 6（週次が固定する期待する日付、weekly-frozen）。npm run test:us-weekly-practice（隔離した試験の実行）で動かす。
// 部品 6 では、週次（scripts/run-weekly-optimization.ts）は本物のまま、段だけを試験の中の偽の package.json の偽の段（渡された日付を書くだけ）
// にして動かす。週次の状態は隔離した HOME の下に書く。
// - 小さな米国株の分析 DB を作る。表の形は本物の定義から: lib/db/migrate.ts の ensureSchema と、
//   scripts/build-us-analytics-db.ts:412-429（us_analytics_copy_state・us_analytics_metadata）。値は作ったもの（2 銘柄 × 6 日）。
// - 「本番の場所」は試験の中の偽物だけ（STOCKBOARD_PRACTICE_TEST_PRODUCTION_PLACES、試験の scope でだけ足せる）。
//   本当の本番の場所（/Volumes）は、試験の中では stat もしない。
// - P1（testTail）: 最後の部分の本物のコードを、練習の根（試験の隔離の中の小さな隔離）の固定の場所で通す。
//   偽の .building は上の DB に、週次の厳しい validate・deterioration・accuracy が読む行を足したもの（表の形は ensureSchema、
//   値は作ったもの。ステージの軸の名前は lib/queries/us-trade-workbench.ts:330）。derived_* の記録は先に入れておく（② 12/30 の D）:
//   ml-full-history の直後に記録を書く段（ensure-us-adjusted-foundation.ts:719-724）は通らない（#221 の帳面を待つ）。
//   偽の DB が小さいので、件数の下限（LOW）・accuracy の期間（5 日だけ）・us-ml-health の合否（US_ML_HEALTH_ALLOW_NON_OK）は緩める。
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createClient } from '@libsql/client'

import { ensureSchema } from '@/lib/db/migrate'
import { assertIsolatedRuntimeEnvironment, createIsolatedRuntimeEnvironment } from '@/lib/runtime/isolation'
import { expectedLatestUsTradingDate, getNextUsTradingDate, getPreviousUsTradingDate } from '@/lib/server/us-data-freshness'
import { US_ADJUSTED_PRICE_BASIS } from '@/lib/us-adjusted-ohlcv'
import { ML_PHYSICS_FEATURE_SET, ML_PHYSICS_MODEL_TYPE } from '@/lib/backtest/ml-physics'
import { currentJstWeek, PRACTICE_ROOT_MARKER, weeklyStatePath } from '@/lib/us-weekly-practice'
import { pruneBackupFamilies } from '@/lib/us-weekly-paths'
import { assertIsolatedTestFile } from './lib/isolated-test-guard'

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
// #221 9: a child run that only writes the weekly's state (testStateGuard gives it a HOME outside the root). Before the folder below.
if (process.env.PRACTICE_TEST_ONLY_WRITE_STATE === '1') {
  writeState({ probe: true })
  process.exit(0)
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

async function buildAnalytics(file: string, dates = DATES): Promise<void> {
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
      { sql: `INSERT INTO us_analytics_copy_state (ticker, status, ohlcv_rows, snapshot_rows) VALUES (?, 'done', ?, ?)`, args: [ticker, dates.length, dates.length] })
    dates.forEach((date, i) => statements.push(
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

function run(script: string, args: string[], env: Record<string, string | undefined>, timeout = 120_000) {
  const merged: NodeJS.ProcessEnv = { ...process.env, ...env }
  for (const name of Object.keys(merged)) if (merged[name] === undefined) delete merged[name]
  const result = spawnSync(path.join(root, 'node_modules', '.bin', 'tsx'), [script, ...args], {
    cwd: root, env: merged, encoding: 'utf8', timeout,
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
  assert.match(result.out, /needs US_ANALYTICS_EXPECTED_DATE_SOURCE=practice-entry or weekly-frozen \(given: none\); not falling back to the wall clock/)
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
    ['weekly-frozen without the weekly\'s state', { US_ANALYTICS_EXPECTED_DATE: D, US_ANALYTICS_EXPECTED_DATE_SOURCE: 'weekly-frozen' },
      /weekly-frozen 2026-12-24 refused \(the weekly's state holds no frozen date\); not falling back/],
    ['another source', { US_ANALYTICS_EXPECTED_DATE: D, US_ANALYTICS_EXPECTED_DATE_SOURCE: 'manual' }, /given: manual/],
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
  assert.match(result.out, /--analytics-db must be the pinned .*: the tail's children read the pinned places/)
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
  assert.match(practise(practice).out, /--analytics-db must be the pinned/)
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
  assert.deepEqual(users(/practice-entry|PRACTICE_ENTRY_SOURCE/), practiceFiles.slice().sort())
  assert.deepEqual(users(/practice-us-weekly-tail/).filter((file) => !practiceFiles.includes(file)), [])
  const weekly = ['scripts/run-weekly-optimization.ts']
  assert.deepEqual(users(/US_ANALYTICS_EXPECTED_DATE/).filter((file) => !practiceFiles.includes(file)), weekly, 'only the practice and the weekly give a date')
  assert.deepEqual(users(/WEEKLY_FROZEN_SOURCE|['"]weekly-frozen['"]/).filter((file) => !practiceFiles.includes(file)), weekly, 'weekly-frozen: the weekly only')
  const commands = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts as Record<string, string>
  assert.deepEqual(Object.keys(commands).filter((name) => /practice-us-weekly-tail|practice:us-weekly-tail/.test(commands[name])), ['practice:us-weekly-tail'])
  assert.match(commands['practice:us-weekly-tail'], /^tsx scripts\/check-practice-root\.ts "\$\{PRACTICE_ROOT:\?[^"]*\}" && tsx scripts\/run-isolated-runtime\.ts development --root "\$PRACTICE_ROOT" -- /)
}

/** The weekly's state under HOME (the weekly child writes there too): only inside the isolated root (#221 9). */
function writeState(state: object | null): void {
  const file = assertIsolatedTestFile(weeklyStatePath(), 'test:us-weekly-practice')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  assertIsolatedTestFile(file, 'test:us-weekly-practice')
  if (state) fs.writeFileSync(file, JSON.stringify(state))
  else fs.rmSync(file, { force: true })
}

/** #221 9: with HOME outside the isolated root, the state is refused before anything is made there (a folder of the test's own). */
function testStateGuard(): void {
  const outside = fs.mkdtempSync(path.join(path.dirname(fs.realpathSync(isolationRoot)), 'stockboard-outside-'))
  try {
    const result = spawnSync(path.join(root, 'node_modules', '.bin', 'tsx'), ['scripts/test-us-weekly-practice.ts'], {
      cwd: root, env: { ...process.env, HOME: outside, PRACTICE_TEST_ONLY_WRITE_STATE: '1' }, encoding: 'utf8', timeout: 60_000 })
    const out = `${result.stdout}\n${result.stderr}`
    assert.equal(result.status, 1, `#221 9: a HOME outside the isolated root is refused\n${out}`)
    assert.match(out, /refuses .*weekly-optimization-state\.json: outside the isolated test root/)
    assert.deepEqual(fs.readdirSync(outside), [], 'nothing was made outside')
  } finally {
    fs.rmSync(outside, { recursive: true, force: true })
  }
}
const daysBefore = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10)

/** report-15 part 6: validate with the date the weekly froze (13-3 4). The copy is one trading day behind the wall clock. */
async function testWeeklyFrozenValidate(): Promise<void> {
  const latest = getPreviousUsTradingDate(CLOCK)!
  const old = getPreviousUsTradingDate(daysBefore(CLOCK, 7))!
  const base = path.join(folder, 'frozen-base.db')
  const dates = [latest]
  while (dates.length < 5) dates.unshift(getPreviousUsTradingDate(dates[0])!)
  await buildAnalytics(base, dates)
  for (const suffix of ['', '-wal', '-shm', '-journal']) fs.rmSync(pinned + suffix, { force: true })
  fs.copyFileSync(base, pinned)
  const frozen = (date: string) => ({ week: currentJstWeek(), date, frozenAt: '2026-12-27T15:30:00.000Z' })
  const validate = (date: string) => run('scripts/validate-us-analytics-db.ts', [], { ...LOW, US_ANALYTICS_EXPECTED_DATE: date, US_ANALYTICS_EXPECTED_DATE_SOURCE: 'weekly-frozen' })
  writeState({ usExpectedDate: frozen(latest) })
  let result = validate(latest)
  assert.equal(result.status, 0, result.out)
  assert.match(result.out, new RegExp(`expected date ${latest} frozen by the weekly at 2026-12-27T15:30:00.000Z; wall clock ${CLOCK}`))
  assert.match(result.out, /US analytics validation passed/)
  // By the wall clock the same copy fails (what a run past the next 06:30 met before part 6).
  assert.match(run('scripts/validate-us-analytics-db.ts', [], LOW).out, new RegExp(`ohlcvMaxDate: ${latest} < ${CLOCK}`))
  for (const [name, state, date, message] of [
    ['the state holds another date', frozen(CLOCK), latest, new RegExp(`refused \\(the weekly's state holds ${CLOCK}\\)`)],
    ['more than 7 days before the clock', frozen(old), old, /days before the wall clock's .* \(0 to 7\)/],
    ['after the clock', frozen(getNextUsTradingDate(CLOCK)!), getNextUsTradingDate(CLOCK)!, /-\d+ days before the wall clock's/],
  ] as const) {
    writeState({ usExpectedDate: state })
    const before = fingerprint(pinned)
    result = validate(date)
    assert.equal(result.status, 1, `${name}\n${result.out}`)
    assert.match(result.out, message, name)
    assert.equal(fingerprint(pinned), before, `${name}: not opened`)
  }
}

/** report-15 5-1 and Codex 5: the weekly freezes the date at the week's first start and keeps it under another run key. */
function testWeeklyFreezes(): void {
  const work = path.join(folder, 'weekly')
  fs.mkdirSync(work)
  const given = path.join(work, 'given.txt')
  const steps = ['batch:ml-learning-daily', 'batch:us-ml-weekly-efficient', 'batch:analog-index:jp', 'batch:analog-index:us', 'batch:dashboard-cache', 'db:maintenance:all']
  const scripts = Object.fromEntries(steps.map((step) => [step, 'node -e 0']))
  scripts['batch:us-ml-weekly-efficient'] = `node -e "require('fs').writeFileSync(process.env.FAKE_GIVEN, process.env.US_ANALYTICS_EXPECTED_DATE + ' ' + process.env.US_ANALYTICS_EXPECTED_DATE_SOURCE)"`
  fs.writeFileSync(path.join(work, 'package.json'), JSON.stringify({ name: 'fake-weekly', private: true, scripts }))
  const weekly = (state: object | null) => {
    writeState(state)
    fs.rmSync(given, { force: true })
    const result = spawnSync(path.join(root, 'node_modules', '.bin', 'tsx'), ['--tsconfig', path.join(root, 'tsconfig.json'), path.join(root, 'scripts', 'run-weekly-optimization.ts')], {
      cwd: work, env: { ...process.env, STOCKBOARD_MEMORY_GUARD: '0', FAKE_GIVEN: given }, encoding: 'utf8', timeout: 120_000 })
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
    return { given: fs.readFileSync(given, 'utf8'), out: String(result.stdout), state: JSON.parse(fs.readFileSync(weeklyStatePath(), 'utf8')) }
  }
  const week = currentJstWeek()
  const earlier = getPreviousUsTradingDate(CLOCK)!
  let result = weekly(null)
  assert.equal(result.given, `${CLOCK} weekly-frozen`)
  assert.match(result.out, new RegExp(`US expected date ${CLOCK} frozen now from the wall clock \\(none frozen\\)`))
  assert.deepEqual([result.state.usExpectedDate.week, result.state.usExpectedDate.date], [week, CLOCK])
  // Codex 5: started again in the same week under another run key (a daily moved a price date): the frozen date is kept.
  const kept = { week, date: earlier, frozenAt: '2026-12-27T15:30:00.000Z' }
  result = weekly({ runKey: 'another', steps: [], usExpectedDate: kept })
  assert.equal(result.given, `${earlier} weekly-frozen`)
  assert.match(result.out, new RegExp(`US expected date ${earlier} frozen at 2026-12-27T15:30:00.000Z \\(this week's first start\\); wall clock ${CLOCK}`))
  assert.deepEqual(result.state.usExpectedDate, kept)
  // Another week, or more than 7 days before the clock: the clock's date again.
  for (const [state, why] of [[{ ...kept, week: daysBefore(week, 7) }, `frozen in the week of ${daysBefore(week, 7)}`],
    [{ ...kept, date: getPreviousUsTradingDate(daysBefore(CLOCK, 7))! }, `before the wall clock's ${CLOCK} (0 to 7))`]] as const) {
    result = weekly({ runKey: 'another', steps: [], usExpectedDate: state })
    assert.equal(result.given, `${CLOCK} weekly-frozen`)
    assert.ok(result.out.includes(`US expected date ${CLOCK} frozen now from the wall clock (`) && result.out.includes(why), result.out)
  }
  writeState(null)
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
  // The practice entry's token for this run, in the mark and in the child's settings (only during the practice).
  const token = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'
  const runtime = (mark: 'data' | 'root' | 'none' | 'copied' | 'inner' = 'data', kind: 'test' | 'preview' = 'test', markToken: string | null = token) => {
    const dir = path.join(folder, `runtime-${runtimes += 1}`)
    for (const sub of ['data', 'tmp', 'home', 'cache', 'storage-incidents']) fs.mkdirSync(path.join(dir, sub), { recursive: true })
    const env = createIsolatedRuntimeEnvironment(kind, dir, process.env)
    const data = path.dirname(env.US_ANALYTICS_DB_PATH!)
    const marked = mark === 'root' ? path.dirname(data) : mark === 'inner' ? path.join(data, 'inner') : data
    fs.mkdirSync(marked, { recursive: true })
    if (mark !== 'none') {
      fs.writeFileSync(path.join(marked, PRACTICE_ROOT_MARKER), JSON.stringify({ createdBy: 'test', root: mark === 'copied' ? outside : marked,
        ...(markToken === null ? {} : { token: markToken }) }))
    }
    const building = env.US_ANALYTICS_DB_PATH + suffix
    fs.copyFileSync(base, building)
    // TMPDIR (not pinned) stays the test's own: tsx's socket path under this deeper root would pass the length limit.
    const child = { ...env, ...LOW, US_ANALYTICS_DB_PATH: building, ANALOG_US_DB_PATH: env.ANALOG_US_DB_PATH + suffix,
      US_ANALYTICS_EXPECTED_DATE: D, US_ANALYTICS_EXPECTED_DATE_SOURCE: 'practice-entry', TMPDIR: process.env.TMPDIR, STOCKBOARD_PRACTICE_TOKEN: token }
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
  fs.writeFileSync(aboveMark, JSON.stringify({ createdBy: 'test', root: path.dirname(aboveMark), token }))
  refused('a mark above the isolation root', above.building, above.child, [above.building])
  fs.rmSync(aboveMark)
  const named = runtime()
  fs.renameSync(named.building, named.building.replace(suffix, '.other.building'))
  refused('another name', named.building, { ...named.child, US_ANALYTICS_DB_PATH: named.building.replace(suffix, '.other.building') }, [named.building.replace(suffix, '.other.building')])
  const preview = runtime('data', 'preview')
  refused('preview', preview.building, preview.child, [preview.building])
  // Not during the practice (owner 「練習のときの」): a mark with the right place but no token, no token or another one in the
  // settings, an empty token in both.
  const untokened = runtime('data', 'test', null)
  refused('a mark with no token', untokened.building, untokened.child, [untokened.building])
  for (const [name, given] of [['no token in the settings', undefined], ['another token in the settings', 'wrong']] as const) {
    const { building, child } = runtime()
    refused(name, building, { ...child, STOCKBOARD_PRACTICE_TOKEN: given }, [building])
  }
  const empty = runtime('data', 'test', '')
  refused('an empty token in both', empty.building, { ...empty.child, STOCKBOARD_PRACTICE_TOKEN: '' }, [empty.building])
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
  fs.writeFileSync(path.join(realData, PRACTICE_ROOT_MARKER), JSON.stringify({ createdBy: 'test', root: folderLink.data, token }))
  refused('a symbolic link as the folder', folderLink.building, folderLink.child, [folderLink.building])
  // The role and every other place stay pinned, with a practice root and its copy in place.
  const pinnedCase = runtime()
  for (const [name, value] of [
    ['STOCKBOARD_DB_ROLE', 'us-analytics'], ['STOCKBOARD_DB_PATH', pinnedCase.building],
    ['STOCKBOARD_SOURCE_DB_PATH', pinnedCase.env.STOCKBOARD_SOURCE_DB_PATH + suffix], ['ANALOG_JP_DB_PATH', pinnedCase.env.ANALOG_JP_DB_PATH + suffix],
  ] as const) refused(name, pinnedCase.building, { ...pinnedCase.child, [name]: value }, [pinnedCase.building], name)
}

/** F9: with the practice root given, a backup that is a link or lies outside it stops the prune before anything goes. */
function testPrune(): void {
  const dir = fs.mkdtempSync(path.join(folder, 'prune-'))
  const base = path.join(dir, 'stockboard-us.db')
  const analog = path.join(dir, 'analog-us.db')
  const backup = (file: string, n: number) => `${file}.pre-${US_ADJUSTED_PRICE_BASIS}-${n}`
  const refused = (name: string, within: string) => {
    assert.throws(() => pruneBackupFamilies([base, analog], 0, within), /is not a file of its own under the practice root .*: nothing removed/, name)
    assert.ok(fs.existsSync(backup(base, 1)) && fs.existsSync(`${backup(base, 1)}.promoted-shadow-wal`), `${name}: nothing removed`)
  }
  fs.writeFileSync(backup(base, 1), 'a')
  fs.writeFileSync(`${backup(base, 1)}.promoted-shadow-wal`, 'b')
  const outsideFile = path.join(folder, 'prune-outside.db')
  fs.writeFileSync(outsideFile, 'kept')
  fs.symlinkSync(outsideFile, backup(base, 2))
  refused('a link among the backups', dir)
  refused('a root that does not hold them', path.join(folder, 'elsewhere'))
  fs.unlinkSync(backup(base, 2))
  // Codex 12/30 (#219 round 1): a broken link as a companion is found and refused; a bad analog backup keeps the analytics ones.
  fs.symlinkSync(path.join(folder, 'prune-missing'), `${backup(base, 1)}-wal`)
  refused('a broken link as a companion', dir)
  fs.unlinkSync(`${backup(base, 1)}-wal`)
  fs.symlinkSync(outsideFile, backup(analog, 1))
  refused('a link among the analog backups', dir)
  fs.unlinkSync(backup(analog, 1))
  const removed = pruneBackupFamilies([base, analog], 0, dir).files.map((file) => path.basename(file))
  assert.deepEqual(removed, [path.basename(backup(base, 1)), `${path.basename(backup(base, 1))}.promoted-shadow-wal`])
  assert.equal(fs.readFileSync(outsideFile, 'utf8'), 'kept')
}

/** Codex 12/30 (#219 round 2): the weekly's own prune (no root): a broken-link companion, a link primary, an unreadable family. */
function testWeeklyPrune(): void {
  const dir = fs.mkdtempSync(path.join(folder, 'weekly-prune-'))
  const base = path.join(dir, 'stockboard-us.db')
  const backup = (n: number) => `${base}.pre-${US_ADJUSTED_PRICE_BASIS}-${n}`
  const missing = path.join(folder, 'weekly-missing')
  fs.writeFileSync(backup(1), 'a')
  fs.symlinkSync(missing, `${backup(1)}-wal`)
  pruneBackupFamilies([base], 0)
  assert.equal(fs.lstatSync(`${backup(1)}-wal`, { throwIfNoEntry: false }), undefined, 'the broken link went')
  assert.equal(fs.existsSync(missing), false, 'its target was not made')
  // keep=1 goes by the link's own time: the link (older) goes, the regular backup (newer) stays, the link's target stays.
  const target = path.join(folder, 'weekly-target')
  fs.writeFileSync(target, 'target')
  fs.writeFileSync(backup(2), 'b')
  fs.symlinkSync(target, backup(3))
  const now = Date.now() / 1000
  fs.utimesSync(backup(2), now - 100, now - 100)
  fs.lutimesSync(backup(3), now - 200, now - 200)
  assert.deepEqual(pruneBackupFamilies([base], 1).files, [backup(3)])
  assert.ok(fs.existsSync(backup(2)) && fs.readFileSync(target, 'utf8') === 'target')
  // An analog family that cannot be read keeps every analytics backup.
  assert.throws(() => pruneBackupFamilies([base, path.join(folder, 'weekly-no-folder', 'analog-us.db')], 0), /ENOENT/)
  assert.ok(fs.existsSync(backup(2)), 'the analytics backups were kept')
}

/** A practice root that is a small test runtime of its own; the places are the ones it pins. */
function tailRuntime(name: string) {
  const dir = path.join(folder, name)
  for (const sub of ['data', 'fixtures', 'artifacts', 'storage-incidents', 'home', 'tmp', 'cache']) fs.mkdirSync(path.join(dir, sub), { recursive: true })
  const env = createIsolatedRuntimeEnvironment('test', dir, process.env)
  const real = env.STOCKBOARD_ISOLATION_ROOT!
  fs.writeFileSync(path.join(real, PRACTICE_ROOT_MARKER), JSON.stringify({ createdBy: 'test', root: real }))
  const places = { analytics: env.US_ANALYTICS_DB_PATH!, building: `${env.US_ANALYTICS_DB_PATH}.${US_ADJUSTED_PRICE_BASIS}.building`,
    analog: env.ANALOG_US_DB_PATH!, source: env.STOCKBOARD_DB_PATH! }
  return { env, real, places }
}

function runTail({ env, real, places }: ReturnType<typeof tailRuntime>) {
  const args = ['--root', real, '--analytics-db', places.analytics, '--building-db', places.building, '--analog-db', places.analog,
    '--source-db', places.source, '--expected-date', D, '--record', path.join(real, 'record.json')]
  // TMPDIR (not pinned) stays the test's own (the socket path limit); the knobs for the small fake are in the header.
  const result = run('scripts/practice-us-weekly-tail.ts', args, { ...env, ...LOW, TMPDIR: process.env.TMPDIR,
    ML_ACCURACY_REQUIRED_HORIZONS: '5', US_ML_HEALTH_ALLOW_NON_OK: '1' }, 900_000)
  return { ...result, record: JSON.parse(fs.readFileSync(path.join(real, 'record.json'), 'utf8')) }
}

/** P1: the tail's real code (the foundation, the 4 checks, the prune, the maintenance) on the pinned places of a practice root. */
async function testTail(base: string): Promise<void> {
  const tail = tailRuntime('stockboard-test-tail')
  const { env, real, places } = tail
  fs.copyFileSync(base, places.analytics) // the generation before: no derived_* records
  fs.copyFileSync(base, places.building)
  fs.writeFileSync(places.analog, '')
  await sql(places.building, `
    INSERT INTO us_analytics_metadata (key, value) VALUES ('derived_price_basis', '${US_ADJUSTED_PRICE_BASIS}'), ('derived_price_date', '${D}');
    INSERT INTO model_features (ticker, date) VALUES ('AAPL', '${D}');
    INSERT INTO pattern_stats (pattern_code, horizon_days, count) VALUES ('P1', 5, 1);
    INSERT INTO stage_transitions (axis, from_stage, to_stage, count) VALUES ('日A', 1, 2, 1), ('日B', 1, 2, 1), ('週A', 1, 2, 1), ('週B', 1, 2, 1), ('月A', 1, 2, 1), ('月B', 1, 2, 1);
    INSERT INTO serving_backtest_dates (date, total_tickers, signal_tickers) VALUES ('${D}', 2, 1);
    INSERT INTO ml_model_evaluations (model_name, model_type, direction, horizon_days, evaluation_date, train_end_date, sample_count, precision_at_50, metrics_json)
      VALUES ('classic-up-5', 'logistic_regression_v1', 'up', 5, '${D}', '2026-12-16', 10, 0.6, '{}');
    INSERT INTO ml_physics_status_evaluations (evaluation_id, evaluation_date, feature_set, status_label, target_direction, horizon_days, end_date, sample_count, metrics_json)
      VALUES ('e1', '${D}', '${ML_PHYSICS_FEATURE_SET}', 'trend', 'up', 5, '${D}', 1, '{}');
    INSERT INTO ml_models (model_name, model_type, direction, horizon_days, feature_names_json, weights_json, metrics_json) VALUES
      ('classic-up-5', 'logistic_regression_v1', 'up', 5, '[]', '[]', '{}'), ('classic-down-5', 'logistic_regression_v1', 'down', 5, '[]', '[]', '{}'),
      ('physics-up-5', '${ML_PHYSICS_MODEL_TYPE}', 'up', 5, '[]', '[]', '{}'), ('physics-down-5', '${ML_PHYSICS_MODEL_TYPE}', 'down', 5, '[]', '[]', '{}'),
      ('physics-wait-5', '${ML_PHYSICS_MODEL_TYPE}', 'wait', 5, '[]', '[]', '{}');
    INSERT INTO forward_extrema (ticker, date, horizon_days) VALUES ('AAPL', '2026-12-16', 5);
    INSERT INTO serving_ml_candidates (as_of_date, direction, rank, ticker, candidate_score, model_name, feature_json, reason_json, explanation_json)
      VALUES ('${D}', 'up', 1, 'AAPL', 1, 'ma_stage_up_5', '{}', '{}', '{}');`)
  const source = createClient({ url: `file:${places.source}` })
  await ensureSchema(source)
  await source.execute(`INSERT INTO market_data_runs (market, job_type, status, finished_at, payload_json)
    VALUES ('US', 'us_snapshot_price_basis', 'success', unixepoch(), '{"priceBasis":"${US_ADJUSTED_PRICE_BASIS}"}')`)
  for (const ticker of ['AAPL', 'MSFT']) {
    for (const date of DATES) await source.execute({ sql: `INSERT INTO market_ohlcv_daily (market, ticker, date, open, high, low, close, volume, source) VALUES ('US', ?, ?, 50, 51, 49, 50, 1000, 'tiingo')`, args: [ticker, date] })
  }
  await source.execute('PRAGMA journal_mode = DELETE')
  source.close()
  const result = runTail(tail)
  assert.equal(result.status, 0, result.out)
  assert.match(result.out, new RegExp(`us analytics validate: expected date ${D} from the practice entry \\(--expected-date\\); wall clock ${CLOCK}`))
  const record = result.record
  assert.equal(record.failure, null)
  assert.equal(record.result, 'passed')
  assert.deepEqual(record.steps.map((step: { step: string }) => step.step).slice(2), ['foundation: derived_* check, analog index, strict validate, promotion',
    'validate', 'deterioration (on the clone)', 'us-ml-health', 'accuracy (on the clone)', 'backups removed', 'US DB maintenance'])
  const removed = record.steps.find((step: { step: string }) => step.step === 'backups removed').result
  assert.match(removed, new RegExp(`stockboard-us\\.db\\.pre-${US_ADJUSTED_PRICE_BASIS}-.*analog-us\\.db\\.pre-${US_ADJUSTED_PRICE_BASIS}-`))
  // The building was promoted, the analog index built and promoted, the backups removed, all under the root.
  assert.equal(fs.existsSync(places.building), false)
  assert.deepEqual(fs.readdirSync(path.dirname(places.analytics)).filter((name) => name.includes('.pre-')), [])
  const one = async (file: string, query: string) => {
    const client = createClient({ url: `file:${file}` })
    try { return String((await client.execute(query)).rows[0]?.value ?? '') } finally { client.close() }
  }
  assert.equal(await one(places.analytics, `SELECT value FROM us_analytics_metadata WHERE key = 'analog_index_price_date'`), D)
  assert.equal(await one(places.analog, `SELECT value FROM analog_sequence_meta WHERE key = 'source_date'`), D)
  // A2: the two checks wrote to the clone, us-ml-health to the promoted generation.
  const clone = path.join(real, 'practice-checks', 'data', 'stockboard.db')
  assert.equal(await one(clone, `SELECT COUNT(*) AS value FROM ml_feature_health_checks WHERE check_key LIKE 'model_deterioration.%'`), '1')
  assert.notEqual(await one(clone, `SELECT COUNT(*) AS value FROM ml_feature_health_checks WHERE check_key LIKE 'accuracy_readiness.%'`), '0')
  assert.equal(await one(places.analytics, `SELECT COUNT(*) AS value FROM ml_feature_health_checks WHERE check_key LIKE 'accuracy_readiness.%'`), '0')
  assert.notEqual(await one(places.analytics, `SELECT COUNT(*) AS value FROM ml_feature_health_checks WHERE check_key LIKE 'us_%'`), '0')
  // B2 and C: the empty .env.local only in the practice's own folder, the source under its second pinned name.
  assert.equal(fs.readFileSync(path.join(real, 'practice-project', '.env.local'), 'utf8'), '')
  assert.ok(fs.statSync(env.STOCKBOARD_SOURCE_DB_PATH!).isFile())
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(real, PRACTICE_ROOT_MARKER), 'utf8')), { createdBy: 'test', root: real }, 'the mark is put back')
  // Codex 12/30 (#219 round 1): on copies that are already current (the ones P1 promoted) the foundation exits 0 having promoted
  // nothing: the practice records not_practised, runs nothing after it, and removes no backup.
  const currentCopy = async (name: string) => {
    const copy = tailRuntime(name)
    for (const which of ['analytics', 'analog', 'source'] as const) {
      for (const suffix of ['', '-wal']) if (fs.existsSync(`${places[which]}${suffix}`)) fs.copyFileSync(`${places[which]}${suffix}`, `${copy.places[which]}${suffix}`)
    }
    fs.copyFileSync(places.analytics, copy.places.building)
    await sql(copy.places.source, 'PRAGMA journal_mode = DELETE') // the source has no -wal
    return copy
  }
  const again = await currentCopy('stockboard-test-tail-current')
  const kept = `${again.places.analytics}.pre-${US_ADJUSTED_PRICE_BASIS}-kept`
  fs.writeFileSync(kept, 'a backup')
  // Codex 12/30 (#219 round 2): a stale -wal beside the source's second name goes when the source (with no -wal) is copied there.
  const staleWal = `${again.env.STOCKBOARD_SOURCE_DB_PATH}-wal`
  fs.writeFileSync(staleWal, 'stale')
  const current = runTail(again)
  assert.equal(current.status, 1, current.out)
  assert.match(current.out, /US adjusted foundation is current/)
  assert.equal(current.record.result, 'not_practised')
  assert.deepEqual(current.record.steps.slice(2), [{ step: 'foundation: derived_* check, analog index, strict validate, promotion',
    result: 'not practised: this run promoted no new generation (the foundation found it current)' }])
  assert.ok(fs.existsSync(kept) && fs.existsSync(again.places.building), 'nothing removed, nothing promoted')
  assert.equal(fs.existsSync(staleWal), false, 'the stale -wal went with the copy')
  // ... and a -wal there that is a link to a file outside stops the practice before the copy, with nothing touched.
  const linked = await currentCopy('stockboard-test-tail-link')
  const outsideWal = path.join(folder, 'outside-source-wal')
  fs.writeFileSync(outsideWal, 'outside')
  fs.symlinkSync(outsideWal, `${linked.env.STOCKBOARD_SOURCE_DB_PATH}-wal`)
  const link = runTail(linked)
  assert.equal(link.status, 1, link.out)
  assert.match(link.out, /source\.db-wal is not a file of its own: the practice copies nothing there/)
  assert.equal(fs.readFileSync(outsideWal, 'utf8'), 'outside')
  assert.equal(fs.existsSync(linked.env.STOCKBOARD_SOURCE_DB_PATH!), false)
  // A link put where the copy goes after that check (the test hook makes the race certain) is replaced by the rename, not written
  // through; no temporary name is left.
  const raced = await currentCopy('stockboard-test-tail-race')
  const outsideMain = path.join(folder, 'outside-source-main')
  fs.writeFileSync(outsideMain, 'outside')
  const race = runTail({ ...raced, env: { ...raced.env, STOCKBOARD_PRACTICE_TEST_LINK_AFTER_CHECK: outsideMain } })
  assert.equal(race.record.result, 'not_practised', race.out)
  assert.equal(fs.readFileSync(outsideMain, 'utf8'), 'outside')
  assert.ok(fs.lstatSync(raced.env.STOCKBOARD_SOURCE_DB_PATH!).isFile())
  assert.deepEqual(fs.readdirSync(path.dirname(raced.env.STOCKBOARD_SOURCE_DB_PATH!)).filter((name) => name.endsWith('.tmp')), [])
}

async function main(): Promise<void> {
  const base = path.join(folder, 'base.db')
  await buildAnalytics(base)
  testNoProductionUse()
  await testValidate(base)
  await testEntry(base)
  await testBuildingException(base)
  testPrune()
  testWeeklyPrune()
  await testTail(base)
  testStateGuard()
  await testWeeklyFrozenValidate()
  testWeeklyFreezes()
  fs.rmSync(folder, { recursive: true, force: true })
  console.log('ok: us-weekly-practice (P2-P8: validate 13 runs, entry 25 runs, no production use; the .building exception 21 runs; '
    + 'F9 prune; P1 the tail; weekly-frozen: validate 5 runs, the weekly 4 runs)')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
