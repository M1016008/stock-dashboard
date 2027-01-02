// The shared guard of the tests that write the isolated test runtime's database (12/30 ②-3): what it lets through, what it
// refuses without making or deleting anything, that the refusal of a path outside the root is the guard's own doing, and
// the tests that must import it first (scripts/lib/require-isolated-test-db.ts).
import './lib/require-isolated-test-db'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createIsolatedRuntimeEnvironment } from '@/lib/runtime/isolation'
import { assertIsolatedTestDatabase } from './lib/isolated-test-guard'

// Every test that writes the database the runtime hands it (rows, or the schema that ensureReady and every exec* helper of
// @/lib/db/client make), and so imports the guard first. A new one: add it here.
const APPLIED = ['company-information', 'detailed-financial-foundation', 'financial-detail', 'financial-foundation-derived-rewrite',
  'financial-import-fixes', 'financial-overview-read-model', 'financial-performance-detail', 'financial-performance-timeline', 'historical-sector-universe',
  'integrated-screener', 'integrated-screener-past-date', 'integrated-screener-reasons', 'isolated-test-guard', 'market-dates', 'nk225-page',
  'period-explorer', 'release-fix-2', 'saved-screening-evaluations', 'saved-trigger-api', 'saved-trigger-definitions',
  'saved-trigger-search-equivalence', 'sector-constituent-filters', 'sector-structure-universe', 'shareholder-returns',
  'similarity-comparison', 'stage-distribution-read', 'stage-outlook', 'stock-sector-context', 'trigger-daily-evaluations',
  'trigger-discovery-historical', 'trigger-discovery-historical-scan', 'trigger-discovery-historical-scan-jobs',
  'trigger-discovery-mini-charts-integration', 'trigger-discovery-outcome-robustness', 'trigger-discovery-outcome-segments',
  'trigger-discovery-outcomes', 'trigger-evaluation-integration', 'trigger-evaluations', 'trigger-gmail-delivery',
  'trigger-lifecycle-integration', 'trigger-lifecycle-real-integration', 'trigger-notification-api', 'trigger-notifications',
  'trigger-path-research-worker', 'trigger-worker-recovery', 'us-dashboard-pit', 'us-trigger-persistence', 'valuation-detail',
  'valuation-serving'].map((name) => `test-${name}.ts`).sort()
const scripts = Object.values(JSON.parse(fs.readFileSync('package.json', 'utf8')).scripts as Record<string, string>)
const importers = fs.readdirSync('scripts').filter((file) => /^test-.*\.ts$/.test(file)
  && fs.readFileSync(path.join('scripts', file), 'utf8').includes("'./lib/require-isolated-test-db'"))
assert.deepEqual(importers.sort(), APPLIED)
for (const file of APPLIED) {
  assert.equal(fs.readFileSync(path.join('scripts', file), 'utf8').match(/^import\b.*$/m)?.[0], "import './lib/require-isolated-test-db'", `${file}: the guard must be the first import`)
  assert.ok(scripts.some((script) => script.includes(`run-isolated-runtime.ts test -- tsx scripts/${file}`)), `${file}: run it in the isolated test runtime`)
}

const name = 'test:isolated-test-guard'
const root = fs.realpathSync(process.env.STOCKBOARD_ISOLATION_ROOT!)
const cases = fs.mkdtempSync(path.join(root, 'tmp', 'guard-'))
const outside = path.join(path.dirname(root), `${path.basename(root)}-outside.db`) // its folder exists: nothing is made
const missing = path.join(path.dirname(root), `${path.basename(root)}-missing`) // a folder outside that no refusal may make
fs.writeFileSync(path.join(cases, 'plain.db'), '')
fs.symlinkSync(path.dirname(root), path.join(cases, 'out'))
fs.symlinkSync(missing, path.join(cases, 'to-missing'))
fs.symlinkSync(path.join(cases, 'plain.db'), path.join(cases, 'link.db'))
fs.symlinkSync(path.join(cases, 'plain.db'), path.join(cases, 'wal.db-wal'))
fs.writeFileSync(path.join(cases, 'named.db'), '')
fs.linkSync(path.join(cases, 'named.db'), path.join(cases, 'second-name.db'))
assert.equal(assertIsolatedTestDatabase(path.join(cases, 'plain.db'), name).db, path.join(cases, 'plain.db'))

const saved = { ...process.env }
// Not recursive: cases/out leads outside the root. The guard could only make the database's folder.
const listing = () => [cases, path.join(root, 'data')].map((folder) => fs.readdirSync(folder).sort())
function refuses(dbPath: string, refusal: RegExp, env: Record<string, string | undefined> = {}): void {
  const before = listing()
  Object.assign(process.env, env)
  try { assert.throws(() => assertIsolatedTestDatabase(dbPath, name), refusal) } finally { Object.assign(process.env, saved) }
  assert.deepEqual(listing(), before, `${dbPath}: nothing made or deleted`)
  for (const place of [outside, missing]) assert.equal(fs.existsSync(place), false, `${dbPath}: ${place} made`)
}
const notRuntime = /Run with npm run -s test:isolated-test-guard/
const other = createIsolatedRuntimeEnvironment('test', path.join(cases, 'other-root')) // pinned like the runtime, but not stockboard-test-
refuses(path.join(cases, 'plain.db'), notRuntime, { STOCKBOARD_RUNTIME_SCOPE: '' })
refuses(other.STOCKBOARD_DB_PATH!, notRuntime, other)
refuses(outside, /outside the isolated test root/)
refuses(path.join(cases, 'out', path.basename(outside)), /outside the isolated test root/)
refuses(path.join(missing, 'sub', 'x.db'), /outside the isolated test root/) // folders not there yet stay not there
refuses(path.join(cases, 'out', path.basename(missing), 'x.db'), /outside the isolated test root/)
refuses(path.join(cases, 'to-missing', 'x.db'), /a link to a missing place/)
// By text cases/out/.. is cases, but the OS goes through the link first, so out/.. is outside: a path with .. is refused.
const dotdotPlace = path.join(path.dirname(path.dirname(root)), `${path.basename(root)}-dotdot`)
refuses(`${cases}/out/../${path.basename(dotdotPlace)}/x.db`, /a path with \.\./)
assert.equal(fs.existsSync(dotdotPlace), false, `${dotdotPlace} made`)
for (const file of ['link.db', 'wal.db', 'second-name.db']) refuses(path.join(cases, file), /a link or a second name/)
// An applied test started by hand (no runtime scope; every path still inside this root, so a miss would write only here)
// stops at its first import, before anything makes its database.
const byHand = { ...other }
delete byHand.STOCKBOARD_RUNTIME_SCOPE
const run = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/test-trigger-discovery-outcomes.ts'], { encoding: 'utf8', env: byHand })
assert.notEqual(run.status, 0)
assert.match(run.stderr, /Run with npm run -s test:trigger-discovery-outcomes \(the isolated test runtime\)/)
assert.equal(fs.existsSync(path.dirname(other.STOCKBOARD_DB_PATH!)), false) // tsx's cache under its TMPDIR is all it made

async function main(): Promise<void> {
  // The guard is what refuses: a copy without its two root checks lets the same outside path through.
  const source = fs.readFileSync('scripts/lib/isolated-test-guard.ts', 'utf8')
  const rootChecks = [/^ *assertInsideRoot\(dbPath, realRoot, script\)\n/m, /^ *if \(!folder\.startsWith\(realRoot \+ path\.sep\)\).*\n/m]
  for (const check of rootChecks) assert.match(source, check)
  const copy = path.join(cases, 'guard-without-root-check.ts')
  fs.writeFileSync(copy, rootChecks.reduce((text, check) => text.replace(check, ''), source).replace("'@/lib/runtime/isolation'", JSON.stringify(path.resolve('lib/runtime/isolation.ts'))))
  const unguarded = (await import(copy)) as typeof import('./lib/isolated-test-guard')
  assert.equal(unguarded.assertIsolatedTestDatabase(outside, name).db, outside)
  assert.equal(fs.existsSync(outside), false)
  console.log(`isolated test guard: PASS (${APPLIED.length} tests import it first; 11 refusals and one by hand, nothing made or deleted)`)
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
