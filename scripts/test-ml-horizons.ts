import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { ML_PRIMARY_HORIZON_LIST, ML_PRIMARY_HORIZONS } from '@/lib/backtest/ml-horizons'
import { ML_PHYSICS_DEFAULT_HORIZONS } from '@/lib/backtest/ml-physics'

const expected = [5, 10, 20, 40, 60, 90, 200]
assert.deepEqual([...ML_PRIMARY_HORIZONS], expected)
assert.deepEqual([...ML_PHYSICS_DEFAULT_HORIZONS], expected)
const packageJson = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')) as {
  scripts: Record<string, string>
}
const criticalScripts = [
  'batch:forward-returns:ml',
  'batch:forward-extrema:ml',
  'batch:forward-extrema:ml-recent',
  'batch:ml-weekly-train',
  'batch:ml-weekly-efficient',
  'batch:ml-full',
  'batch:us-ml-daily-serving-chain-recent',
  'batch:us-ml-full-history-chain',
  'batch:ml-physics-early',
  'batch:ml-physics-v4-full',
]

// RL の採点と RL の状態の表は 2026-12 にやめた。どの npm script も呼ばないこと。
for (const [scriptName, command] of Object.entries(packageJson.scripts)) {
  assert.ok(!command.includes('batch:ml-rl-policy'), `${scriptName} still runs the retired RL policy`)
  assert.ok(!command.includes('ML_SHORT_WRITE_RL_STATES'), `${scriptName} still asks for retired RL states`)
}

// ラベルの段は RL をやめた後も残っていること（RL の段だけを外した chain）。
for (const scriptName of ['batch:ml-weekly-train', 'batch:ml-weekly-efficient', 'batch:ml-full', 'batch:us-ml-daily-serving-chain-recent', 'batch:us-ml-full-history-chain', 'batch:ml-daily-serving-recent']) {
  const command = packageJson.scripts[scriptName]
  assert.ok(command?.includes('npm run batch:ml-short-labels'), `${scriptName} lost its short-label step`)
  assert.ok(!/&&\s*&&|&&\s*$|^\s*&&/.test(command), `${scriptName} has a broken && chain`)
}
const shortLabelsSource = fs.readFileSync(path.join(process.cwd(), 'scripts/batch-ml-short-labels.ts'), 'utf8')
assert.ok(
  shortLabelsSource.includes("process.env.ML_SHORT_SKIP_LABEL_SYNC === '1'") && shortLabelsSource.includes('is retired'),
  'the retired RL-only skip option must fail loudly instead of silently skipping labels',
)

for (const scriptName of criticalScripts) {
  const command = packageJson.scripts[scriptName]
  assert.ok(command, `${scriptName} is missing`)
  assert.ok(command.includes(ML_PRIMARY_HORIZON_LIST), `${scriptName} does not include ${ML_PRIMARY_HORIZON_LIST}`)
}

const dailyServingCommand = packageJson.scripts['batch:ml-daily-serving-recent']
assert.ok(dailyServingCommand.includes('batch:ml-physics-status-evaluate'), 'daily serving must refresh physics status evaluations')
assert.ok(
  dailyServingCommand.indexOf('batch:forward-extrema:short-recent')
    < dailyServingCommand.indexOf('batch:ml-labels'),
  'daily serving must refresh forward extrema before syncing ML labels',
)
assert.ok(
  dailyServingCommand.includes(`ML_PHYSICS_STATUS_HORIZONS=${ML_PRIMARY_HORIZON_LIST}`),
  'daily serving physics status evaluation must include every primary horizon',
)
const fastServingSource = fs.readFileSync(path.join(process.cwd(), 'scripts/run-ml-serving-fast.ts'), 'utf8')
assert.ok(
  fastServingSource.includes("await runRequired('batch:ml-short-labels'")
    && fastServingSource.includes("await runRequired('batch:ml-physics-status-evaluate'")
    && !fastServingSource.includes('batch:ml-rl-policy'),
  'fast daily serving must refresh short labels and physics status, and must not run the retired RL policy',
)
const updateLatestSource = fs.readFileSync(path.join(process.cwd(), 'scripts/update-latest.ts'), 'utf8')
assert.ok(
  updateLatestSource.includes("'scripts/run-ml-serving-fast.ts'")
    && updateLatestSource.includes('needsFastMlServing(afterCritical)'),
  'JP update-latest must start fast ML serving whenever a newly published price date leaves serving ML stale',
)
assert.ok(
  packageJson.scripts['batch:ml-weekly-train'].includes(`ML_PHYSICS_STATUS_HORIZONS=${ML_PRIMARY_HORIZON_LIST}`),
  'weekly training must refresh physics status evaluations for every primary horizon',
)
assert.match(
  packageJson.scripts['verify:calendar-stages:jp'],
  /TICKERS=\$\{TICKERS:-[^}]+\}/,
  'JP calendar stage verification must have runnable default canaries',
)
assert.match(
  packageJson.scripts['verify:calendar-stages:us'],
  /TICKERS=\$\{TICKERS:-[^}]+\}/,
  'US calendar stage verification must have runnable default canaries',
)

const backfillSource = fs.readFileSync(path.join(process.cwd(), 'scripts/run-ml-horizon-backfill.ts'), 'utf8')
const shortLabelsStep = backfillSource.indexOf("await step('200-day short labels'")
const physicsModelStep = backfillSource.indexOf("await step('200-day physics model'")
const physicsCandidatesStep = backfillSource.indexOf("await step('200-day physics candidates'")
assert.ok(shortLabelsStep >= 0, '200-day backfill must generate short labels')
assert.ok(physicsModelStep > shortLabelsStep, '200-day physics model must run after short labels')
assert.ok(physicsCandidatesStep > physicsModelStep, '200-day physics candidates must run after the trained physics model')

const readinessSource = fs.readFileSync(path.join(process.cwd(), 'scripts/check-ml-accuracy-readiness.ts'), 'utf8')
assert.ok(
  readinessSource.includes("mode === 'yearly'"),
  'accuracy readiness must recognize the memory-bounded yearly full-history sampler',
)
assert.ok(
  readinessSource.includes('MIN_FEATURE_HISTORY_DAYS'),
  'accuracy readiness must compare feature coverage against the eligible history universe',
)
assert.ok(
  readinessSource.includes('ohlcv_daily current INDEXED BY ohlcv_date_ticker_idx')
    && readinessSource.includes('us_analytics_copy_state copy')
    && readinessSource.includes('LIMIT 1 OFFSET ?'),
  'accuracy readiness must use the indexed hybrid history eligibility check',
)

const statusEvaluationSource = fs.readFileSync(path.join(process.cwd(), 'scripts/batch-ml-physics-status-evaluate.ts'), 'utf8')
assert.ok(statusEvaluationSource.includes('cutoffDate(horizon: number)'), 'status evaluation must calculate a cutoff per horizon')
assert.ok(
  statusEvaluationSource.includes('await execBatch([deleteHorizonStatement, ...horizonStatements])'),
  'status evaluation must replace one completed horizon atomically',
)

const scenarioProjectionSource = fs.readFileSync(path.join(process.cwd(), 'lib/stock-scenarios/projections.ts'), 'utf8')
assert.ok(
  scenarioProjectionSource.includes('Math.min(200, Math.floor(params.horizonDays))'),
  'stock scenario projections must preserve the 200-day horizon',
)

const backtestCoverageSource = fs.readFileSync(path.join(process.cwd(), 'app/api/backtest/coverage/route.ts'), 'utf8')
const backtestQuerySource = fs.readFileSync(path.join(process.cwd(), 'app/api/backtest/query/route.ts'), 'utf8')
for (const [name, source] of [
  ['backtest coverage', backtestCoverageSource],
  ['backtest query', backtestQuerySource],
] as const) {
  assert.ok(source.includes('90, 180, 200'), `${name} must accept the 200-day horizon`)
}

const historicalPatternSource = fs.readFileSync(path.join(process.cwd(), 'components/ai/HistoricalPatternSearchPanel.tsx'), 'utf8')
assert.ok(
  historicalPatternSource.includes('90, 180, 200'),
  'historical pattern search must expose the 200-day horizon',
)


console.log(`ML horizon consistency tests passed: ${ML_PRIMARY_HORIZON_LIST}`)
