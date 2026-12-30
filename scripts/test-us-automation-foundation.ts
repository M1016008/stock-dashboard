import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {
  US_ADJUSTED_PRICE_BASIS,
  toAdjustedUsOhlcv,
} from '@/lib/us-adjusted-ohlcv'
import { isTiingoRateLimitError, TiingoHttpError } from '@/lib/tiingo'
import { getUsSecondaryName } from '@/lib/us-symbol-aliases'
import {
  isUsInvestableSymbol,
  isUsTestSymbol,
  usInvestableSymbolSql,
  usTestSymbolExclusionSql,
} from '@/lib/us-symbol-quality'
import {
  isUsUniverseActive,
  shouldReconcileUsUniverse,
  usUniverseActivityCutoff,
} from '@/lib/us-universe-activity'

const adjusted = toAdjustedUsOhlcv({
  date: '2026-01-02',
  open: 100,
  high: 120,
  low: 90,
  close: 110,
  volume: 1_000,
  adjustedClose: 55,
})
assert.equal(adjusted.open, 50)
assert.equal(adjusted.high, 60)
assert.equal(adjusted.low, 45)
assert.equal(adjusted.close, 55)

const direct = toAdjustedUsOhlcv({
  date: '2026-01-03',
  open: 100,
  high: 120,
  low: 90,
  close: 110,
  volume: 1_000,
  adjustedOpen: 49,
  adjustedHigh: 61,
  adjustedLow: 44,
  adjustedClose: 55,
  adjustedVolume: 2_000,
})
assert.deepEqual(
  { open: direct.open, high: direct.high, low: direct.low, close: direct.close, volume: direct.volume },
  { open: 49, high: 61, low: 44, close: 55, volume: 2_000 },
)
assert.equal(isTiingoRateLimitError(new TiingoHttpError('rate limited', 429, 60)), true)
assert.equal(isTiingoRateLimitError(new Error('provider failed: HTTP 429 allocation exhausted')), true)
assert.equal(isTiingoRateLimitError(new Error('provider failed: HTTP 500')), false)
assert.equal(isUsTestSymbol('ATEST-C'), true)
assert.equal(isUsTestSymbol('NTEST-P'), true)
assert.equal(isUsTestSymbol('ZVZZT'), true)
assert.equal(isUsTestSymbol('AAPL'), false)
assert.equal(isUsInvestableSymbol('AAPL'), true)
assert.equal(isUsInvestableSymbol('BRK-B'), true)
assert.equal(isUsInvestableSymbol('ZVZZT'), false)
assert.equal(isUsInvestableSymbol('-P-H'), false)
assert.equal(isUsInvestableSymbol('0001753539'), false)
assert.equal(getUsSecondaryName('AAPL', 'AAPL'), 'Apple Inc.')
assert.equal(getUsSecondaryName('DBGI', 'DBGI'), null)
assert.match(usTestSymbolExclusionSql('s.ticker'), /ATEST/)
assert.match(usInvestableSymbolSql('s.ticker'), /A-Z0-9/)
assert.equal(usUniverseActivityCutoff(new Date('2026-10-14T00:00:00Z')), '2026-09-30')
assert.equal(usUniverseActivityCutoff(new Date('2026-10-14T12:00:00Z')), '2026-10-01')
assert.equal(isUsUniverseActive('2026-10-01', '2026-10-01'), true)
assert.equal(isUsUniverseActive('2026-09-30', '2026-10-01'), false)
assert.equal(shouldReconcileUsUniverse({ targeted: false, limit: 0, failed: 0 }), true)

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8')
const ingestion = read('scripts/batch-us-ohlcv.ts')
assert.match(ingestion, /US_TARGET_END_DATE/)
assert.match(ingestion, /CASE WHEN lastDate IS NULL THEN 0 ELSE 1 END,\s*lastDate,\s*ticker/, 'never-ingested tickers first, then oldest last date')
assert.match(ingestion, /adjOpen: row\.adjustedOpen/)
assert.match(ingestion, /usInvestableSymbolSql\('u\.ticker'\)/)
assert.match(ingestion, /US_OHLCV_FAILED_RETRY_ROUNDS/)
assert.match(ingestion, /US OHLCV failed retry round/)
assert.match(ingestion, /errorsByTicker\.delete\(target\.ticker\)/)
assert.match(ingestion, /US OHLCV incomplete after targeted retries/)
assert.match(ingestion, /if \(blockingFailed > 0 \|\| deferred > 0\) \{/, 'transient failures and deferred work still exit non-zero')
assert.match(ingestion, /const blockingFailed = failed - endedFailures\.length/, 'only ended-ticker failures are excused')
assert.match(ingestion, /SELECT MAX\(end_date\) AS endDate FROM market_universe WHERE market = \?/, 'ended is judged against the whole universe, not only this run\'s targets')
assert.match(ingestion, /isProviderTickerNotFoundError\(error\)/)
assert.match(ingestion, /usOhlcvRunStatus\(\{/, 'empty/pending/guarded runs cannot report success')
assert.doesNotMatch(ingestion, /status: failed === 0 && deferred === 0 \? 'success'/)

const tiingoClient = read('lib/tiingo.ts')
assert.match(tiingoClient, /TIINGO_REQUEST_RETRIES/)
assert.match(tiingoClient, /AbortSignal\.timeout\(TIINGO_REQUEST_TIMEOUT_MS\)/)
assert.match(tiingoClient, /408, 425, 500, 502, 503, 504/)

const universeIngestion = read('scripts/batch-us-universe.ts')
assert.match(universeIngestion, /isUsInvestableSymbol\(row\.ticker\) && isUsUniverseActive\(row\.endDate, activityCutoff\)/)
assert.match(universeIngestion, /shouldReconcileUsUniverse/)
assert.match(universeIngestion, /usInvestableSymbolSql\('ticker'\)/)

const updater = read('scripts/update-us-latest.ts')
assert.match(updater, /US_DAILY_MIN_PRICE_COVERAGE_PCT/)
assert.match(updater, /US_DAILY_RETRY_PRICE_COVERAGE_PCT/)
assert.match(updater, /US_DAILY_RETRY_PRICE_COVERAGE_PCT', minimumCoveragePct/)
assert.match(updater, /US_DAILY_REQUIRE_DATE_RANGE/)
assert.match(updater, /source price refresh will continue/)
assert.match(updater, /US_ADJUSTED_PRICE_BASIS/)
assert.match(updater, /coverageNeedsRetry/)
assert.match(updater, /coveragePct: sla\.effectivePercent \?\? 0/)
assert.match(updater, /formatUsDailyCoverageSla\(coverage\)/)
assert.match(updater, /US_DAILY_MIN_SNAPSHOT_COVERAGE_PCT/)
assert.match(updater, /snapshotCoverageNeedsRepair/)
assert.match(updater, /row\.status === 'partial'/)
assert.match(updater, /US_ANALYTICS_SOURCE_WRITER_JOB_TO_IGNORE: 'us_update_latest'/)
assert.match(updater, /\['analog_index_price_date', afterOhlcv\]/)
assert.equal(US_ADJUSTED_PRICE_BASIS, 'tiingo_adj_ohlc_ratio_v1')

const usAutoUpdateInstaller = read('scripts/install-local-us-auto-update.ts')
assert.match(usAutoUpdateInstaller, /US_PMS_DAILY_RECENT_DAYS=.*:-30/)
assert.match(usAutoUpdateInstaller, /US_DAILY_RETRY_PRICE_COVERAGE_PCT=.*:-95/)
assert.match(usAutoUpdateInstaller, /Application Support', 'StockBoard', 'config'/)
assert.match(usAutoUpdateInstaller, /--env-file=.*runtimeEnvPath/)
assert.match(usAutoUpdateInstaller, /--env-file=.*productionEnvPath/)
assert.match(usAutoUpdateInstaller, /--import tsx scripts\/update-us-latest\.ts/)
assert.doesNotMatch(usAutoUpdateInstaller, /npm run batch:us-update-latest/)
assert.doesNotMatch(usAutoUpdateInstaller, /US_PMS_DAILY_RECENT_DAYS=.*:-420/)
// 定期の時刻は lib/server/us-update-schedule.ts の枠だけ（06:30 の回はやめた。2026-12-30 オーナー決定 ②-6）。
assert.match(usAutoUpdateInstaller, /US_UPDATE_LAUNCHD_WEEKDAYS[\s\S]*usUpdateScheduleTimes\(\)\.map\(\(\[hour, minute\]\) => calendarXml\(hour, minute, weekday\)\)/)
assert.doesNotMatch(usAutoUpdateInstaller, /\[6,\s*30\]/)
assert.match(usAutoUpdateInstaller, /schedule: \$\{US_UPDATE_SCHEDULE_TEXT\}/)
const dailyRefreshInstaller = read('scripts/install-local-daily-refresh.ts')
assert.match(dailyRefreshInstaller, /US prices\/analytics\/ML: \$\{US_UPDATE_SCHEDULE_TEXT\}/)
assert.doesNotMatch(dailyRefreshInstaller, /Tue-Sat 06:30/)
// 期待する日付の切り替え（06:30）は変えない。
assert.match(read('lib/server/us-data-freshness.ts'), /^const US_EOD_READY_MINUTES_JST = 6 \* 60 \+ 30$/m)

// 始めるかどうかは lock を取った後に決める（重なった枠は lock で飛ばす）。「started」の行は本当に動く回だけ。
const usUpdateOrder = (needle: string) => {
  const index = updater.indexOf(needle)
  assert.ok(index >= 0, `update-us-latest.ts must contain ${needle}`)
  return index
}
const lockIndex = usUpdateOrder("acquireUsStockboardUpdateLock('us_update_latest', lockLeaseSeconds)")
const lockSkipIndex = usUpdateOrder("console.log('US latest update skipped: us_update_latest lock is already active')")
const decisionIndex = usUpdateOrder('await decideUsUpdateStart(')
const decisionExitIndex = usUpdateOrder("if (decision.action === 'skip') return")
const startedIndex = usUpdateOrder('US latest update started: expected=')
const universeIndex = usUpdateOrder("await runNpm('batch:us-universe'")
assert.ok(lockIndex < lockSkipIndex && lockSkipIndex < decisionIndex && decisionIndex < decisionExitIndex
  && decisionExitIndex < startedIndex && startedIndex < universeIndex, 'lock -> light check -> started -> universe')
assert.match(updater, /\.\.\.usUpdateRunOptions\(new Date\(\), process\.env\)/)
assert.match(updater, /console\.log\(formatUsUpdateStartLine\(decision\)\)/)
// 終わりの印は、見送り・止まりのどの return よりも後、ホームのまとめ（ML の後）の後にだけ書く。
const markerIndex = usUpdateOrder('const markerPlan = usDailyUpdateMarkerPlan(')
for (const earlyExit of [
  'Tiingo EOD is not available yet',
  'US latest update deferred: effective price coverage is below the publication threshold',
  'US latest update deferred: snapshot coverage is below the publication threshold',
  'analytics/ML publication deferred until the active heavy ML process exits',
  'US analytics publication deferred: priceBasis=',
  "await runNpm('batch:us-ml-daily'",
  "await runNpm('batch:dashboard-cache'",
]) {
  assert.ok(usUpdateOrder(earlyExit) < markerIndex, `completion marker must be written after: ${earlyExit}`)
}
assert.ok(markerIndex < usUpdateOrder('US latest update complete: ohlcv='), 'marker before the complete line')
assert.match(updater, /if \(markerPlan\) await writeUsAnalyticsMetadata\(usAnalyticsDbPath, markerPlan\.write, markerPlan\.remove\)/)
assert.match(updater, /mlSkipped: process\.env\.US_SKIP_DAILY_ML === '1'/)
// 価格の取得が partial なら done にしない（直し 1）。失敗しても先へ進んだ段があれば印を書かない（直し 2）。
assert.match(updater, /const ohlcvComplete = \(await latestUsOhlcvRunStatus\(\)\) === 'success'/)
assert.match(updater, /usDailyUpdateMarkerPlan\(\{[\s\S]*?ohlcvComplete,\s*failedStages,[\s\S]*?\}\)/)
assert.match(updater, /if \(!beforeOhlcv\) throw error\s*failedStages\.push\('batch:us-universe'\)/)
for (const stage of ['batch:us-earnings', 'batch:two-year-line-serving', 'current-serving-projection']) {
  assert.match(updater, new RegExp(`catch \\(error\\) \\{\\s*failedStages\\.push\\('${stage}'\\)`), stage)
}
assert.equal(updater.match(/catch \(error\) \{/g)?.length, 5, 'every caught-and-continued stage is listed in failedStages (+ the fatal handler)')
// 止まった回・週次まで続く価格の基準の見送り・段の失敗の後の早い return も、失敗の印を書き complete・done を消す
// （削除と書き込みは 1 つの batch）。書くのは lock を放す直前の 1 か所だけ。
assert.match(updater, /\} catch \(error\) \{\s*\/\/[^\n]*\n\s*failedStages\.push\(`fatal:\$\{lastStartedStage \?\? 'start'\}`\)\s*throw error\s*\} finally \{/)
assert.match(updater, /\} finally \{\s*\/\/[^\n]*\n\s*const exitPlan = failureContext\s*\? usDailyUpdateExitPlan\(\{ expected: failureContext\.expected, failedStages, markersWritten, now: new Date\(\) \}\)[\s\S]*?\.catch\(\(markerError\) => console\.error[^\n]*\n\s*\}\s*await lock\.release\(\)/)
assert.match(updater, /if \(markerPlan\) await writeUsAnalyticsMetadata\([^\n]*\n\s*markersWritten = true/)
assert.ok(updater.indexOf('const failedStages: string[] = []') < updater.indexOf('  try {\n    const expected'), 'failedStages is visible in finally')
assert.equal(updater.match(/writeUsAnalyticsMetadata\([^\n]*Plan\.write/g)?.length, 2, 'markers are written only at the end of the run and at the exit')
assert.match(updater, /failedStages\.push\('us-analytics-price-basis'\)/)
assert.match(updater, /\.\.\.removeKeys\.map\(\(key\) => \(\{ sql: 'DELETE FROM us_analytics_metadata WHERE key = \?'/)
assert.ok(usUpdateOrder("failureContext = { expected, dbPath: usAnalyticsDbPath }") > decisionExitIndex, 'a skipped slot never writes the failed marker')
assert.match(updater, /US latest update not marked complete: failed stages=\$\{failedStages\.join\(','\)\}/)
// 段の行に時刻と経過時間を付ける。
assert.match(updater, /▶ npm run \$\{script\}.*\[start \$\{jstClock\(\)\} JST\]/)
assert.match(updater, /✓ npm run \$\{script\} done: elapsed=\$\{elapsed\}/)
assert.match(updater, /npm run \$\{script\} failed: code=\$\{result\.code\}, signal=\$\{result\.signal \?\? 'none'\}, elapsed=\$\{elapsed\}/)
// 軽い確かめは、期待する日の行がまだ無い銘柄だけを、前の取引日の売買代金の順に聞く。
assert.match(updater, /NOT EXISTS \([\s\S]*?cur\.date = \? AND cur\.ticker = prev\.ticker/)
assert.match(updater, /ORDER BY COALESCE\(prev\.close, 0\) \* COALESCE\(prev\.volume, 0\) DESC/)
assert.match(updater, /fetchTiingoDailyPrices\(ticker, date, date\)/)
// 見張りの米国株の動かし方は変えない（30 分の間あけ）。
assert.match(read('scripts/guard-data-freshness.ts'), /label: 'com\.stockboard\.us-update-latest',[\s\S]*?cooldownSeconds: 30 \* 60,/)

const analytics = read('scripts/build-us-analytics-db.ts')
assert.match(analytics, /US_ANALYTICS_REBUILD_PRICE_BASIS/)
assert.match(analytics, /us_analytics_metadata/)
assert.match(analytics, /COALESCE\(m\.adj_close, m\.close\)/)
assert.match(analytics, /isUsInvestableSymbol\(row\.ticker\) \? row\.active : 0/)

const mlJob = read('scripts/run-us-ml-job.ts')
// A failed read-only sqlite3 call logs the DB/-wal/-shm state and open handles, then rethrows unchanged.
const sqliteReadonlyHelper = mlJob.match(/function sqliteReadonly\([\s\S]*?\n\}\n/)?.[0] ?? ''
assert.ok(sqliteReadonlyHelper, 'run-us-ml-job.ts must keep one read-only sqlite3 helper')
assert.match(sqliteReadonlyHelper, /US ML sqlite read failed: \$\{dbPath\}/)
assert.match(sqliteReadonlyHelper, /\[dbPath, `\$\{dbPath\}-wal`, `\$\{dbPath\}-shm`\]/)
assert.match(sqliteReadonlyHelper, /stat failed:/, 'a stat error must be logged, not thrown')
assert.match(sqliteReadonlyHelper, /\} catch \(statError\) \{/, 'stat must be wrapped in its own try/catch')
assert.match(sqliteReadonlyHelper, /lsof\.status === 1 && !lsof\.stdout\?\.trim\(\)/, 'lsof status 1 with no output means no open handles')
assert.match(sqliteReadonlyHelper, /spawnSync\('\/usr\/sbin\/lsof', \['-n', '--', \.\.\.present\], \{ encoding: 'utf8', timeout: 10_000 \}\)/)
assert.match(sqliteReadonlyHelper, /throw error\n  \}\n\}\n$/, 'the original sqlite3 error must be rethrown last')
assert.match(mlJob, /acquireUsMlProcessLock/)
assert.match(mlJob, /us-ml-job\.lock/)
assert.match(mlJob, /another US ML job is active/)
assert.match(mlJob, /exactForwardExtremaRecomputeBars/)
assert.match(mlJob, /US_ML_WEEKLY_EXTREMA_RECALC_DAYS/)
assert.match(mlJob, /baseline && !requestedExtremaRecalcDays/)
assert.match(mlJob, /batch:forward-extrema:ml-recent/)
assert.match(mlJob, /FORWARD_EXTREMA_ACTIVE_ONLY: baseline && !requestedExtremaRecalcDays \? '0' : '1'/)
assert.match(mlJob, /ML_FEATURE_ACTIVE_ONLY: baseline && featureRecentDays === '0' \? '0' : '1'/)
assert.match(mlJob, /ML_PHYSICS_ACTIVE_ONLY: baseline && physicsFeatureRecentDays === '0' \? '0' : '1'/)
assert.match(mlJob, /env\.US_PMS_RECENT_DAYS \?\? \(baseline \? '0'/)
assert.match(mlJob, /FORWARD_EXTREMA_RESUME/)
assert.match(mlJob, /ML_ACCURACY_STRICT/)
assert.match(mlJob, /US_ML_SKIP_ANALYSIS_FOUNDATION/)
assert.match(mlJob, /batch:weekly-ohlcv/)
assert.match(mlJob, /batch:pattern-stats/)
assert.match(mlJob, /batch:stage-transitions/)
assert.match(mlJob, /runNpm\('batch:serving-backtest', env, \{\n\s+SERVING_DATE_LIMIT: env\.US_SERVING_DATE_LIMIT \?\? '201',/)
assert.doesNotMatch(mlJob, /batch:serving-backtest:full/)
assert.match(mlJob, /US_PMS_DAILY_RECENT_DAYS \?\? '30'/)
assert.match(mlJob, /US_PMS_DAILY_TICKER_CHUNK \?\? '250'/)
assert.match(mlJob, /US_PMS_DAILY_DATE_CHUNK \?\? '50'/)
assert.match(mlJob, /runFeatureJobInTickerChunks/)
assert.match(mlJob, /US_ML_FEATURE_TICKER_CHUNK_SIZE/)
assert.match(mlJob, /chunkCheckpointSignature/)
assert.match(mlJob, /checkpoint complete, skipped/)
assert.match(mlJob, /defaultChunkSize: 200/)
assert.match(mlJob, /US_ML_PHYSICS_TICKER_CHUNK_SIZE/)
assert.match(mlJob, /earliestPhysicsTrainingDate/)
assert.match(mlJob, /baseline \? earliestPhysicsTrainingDate\(env\) : physicsEvalWindow\.trainStartDate/)
assert.match(mlJob, /type Mode = 'daily' \| 'weekly' \| 'full' \| 'after-pms'/)
assert.match(mlJob, /includeInactive: baseline/)
assert.match(mlJob, /baseline \? 'all_paged' : 'yearly'/)
assert.match(mlJob, /US_ML_PHYSICS_TRAIN_SAMPLE_MODE \?\? 'yearly'/)
assert.match(mlJob, /US_ML_PHYSICS_TRAIN_EPOCHS \?\? \(baseline \? '8' : '6'\)/)
assert.match(mlJob, /US_ML_PHYSICS_TRAIN_FAST_YEARLY_MODULO \?\? \(baseline \? '2' : '10'\)/)
assert.match(mlJob, /ML_PIPELINE_ACTION: 'verify-or-adopt'/)
assert.match(mlJob, /ML_PIPELINE_ACTION: mode === 'full' \|\| mode === 'after-pms' \? 'mark-baseline' : 'mark-delta'/)
assert.match(read('scripts/manage-ml-pipeline-generation.ts'), /includeCounts: process\.env\.ML_PIPELINE_INCLUDE_COUNTS === '1'/)
assert.ok(
  mlJob.indexOf("await runNpm('batch:ml-short-labels'") >= 0
    && mlJob.indexOf("await runNpm('batch:ml-short-labels'") < mlJob.indexOf("await runNpm('batch:ml-physics-train'"),
  'physics labels must be generated before physics model training',
)
{
  // US 日次: 状態の評価を更新するときは、その直前にラベルを更新する（前は RL の段が更新していた）。
  const dailyStatusBlock = mlJob.slice(mlJob.indexOf("if (env.US_ML_DAILY_REFRESH_STATUS === '1') {"))
  assert.ok(dailyStatusBlock.length > 0)
  const labelsAt = dailyStatusBlock.indexOf("await runNpm('batch:ml-short-labels'")
  const statusAt = dailyStatusBlock.indexOf("await runNpm('batch:ml-physics-status-evaluate'")
  assert.ok(labelsAt >= 0 && statusAt > labelsAt, 'US daily must refresh short labels right before physics status evaluation')
}
{
  // ML の鮮度の見張り: ラベルが forward_extrema に遅れていたら、ラベル → 状態の評価 の順で直す。
  const mlGuard = read('scripts/guard-ml-freshness.ts')
  assert.match(mlGuard, /async function shortLabelFreshness\(\)/)
  assert.match(mlGuard, /FROM forward_extrema WHERE horizon_days = \?/)
  assert.doesNotMatch(mlGuard, /ml_rl_policy_evaluations|batch:ml-rl-policy/)
  const labelsRepair = mlGuard.indexOf("actions.push('batch:ml-short-labels')")
  const statusRepair = mlGuard.indexOf("actions.push('batch:ml-physics-status-evaluate')")
  assert.ok(labelsRepair >= 0 && statusRepair > labelsRepair)
  const conditions = mlGuard.match(/if \(hasBad\(checks, \[[^\]]*'ml_short_labels'[^\]]*\]\)\)/g) ?? []
  assert.equal(conditions.length, 2, 'both the label and the status repair must trigger on stale labels')
}
// RL の採点と RL の状態の表は 2026-12 にやめた。
assert.doesNotMatch(mlJob, /batch:ml-rl-policy|ML_SHORT_WRITE_RL_STATES|ML_SHORT_SKIP_LABEL_SYNC/)

const usPmsRunner = read('scripts/run-us-physical-momentum-full.ts')
assert.match(usPmsRunner, /US_PMS_CHECKPOINT_ENABLED/)
assert.match(usPmsRunner, /checkpointInputKey/)
assert.match(usPmsRunner, /writeCheckpoint/)
assert.match(usPmsRunner, /waitForMemoryHeadroom/)
assert.match(usPmsRunner, /US_PMS_TICKER_CHUNK \?\? 250/)
assert.match(usPmsRunner, /US_PMS_DATE_CHUNK \?\? 250/)
assert.match(usPmsRunner, /PMS_START_DATE: dateChunk\[0\]/)
assert.match(usPmsRunner, /PMS_END_DATE: dateChunk\[dateChunk\.length - 1\]/)

const patternStats = read('scripts/batch-pattern-stats.ts')
assert.match(patternStats, /DELETE FROM pattern_stats WHERE horizon_days = \?/)
assert.doesNotMatch(patternStats, /DELETE FROM pattern_stats WHERE horizon_days IN/)

const stageTransitions = read('scripts/batch-stage-transitions.ts')
assert.match(stageTransitions, /全6軸の集計完了。既存値を原子的に置換/)
assert.match(stageTransitions, /client\.batch\(\[/)

const forwardExtremaBatch = read('scripts/batch-forward-extrema.ts')
const forwardReturnsBatch = read('scripts/batch-forward-returns.ts')
const forwardReturnsEngine = read('lib/backtest/forward-returns.ts')
const shortLabels = read('scripts/batch-ml-short-labels.ts')
const similarityEvaluation = read('scripts/batch-ml-similarity-evaluate.ts')
const continuityRepair = read('scripts/repair-us-ml-continuity.ts')
assert.match(forwardExtremaBatch, /waitForMemoryHeadroom/)
assert.match(forwardExtremaBatch, /forward_extrema \$\{completed\}\/\$\{codes\.length\}/)
assert.match(forwardExtremaBatch, /RECENT_DAYS === 0/)
assert.match(forwardReturnsBatch, /forwardReturnsProjectionSql/)
assert.match(forwardReturnsBatch, /const filterArgs: string\[\] = \[\.\.\.\(tickers \?\? \[\]\), \.\.\.\(fromDate \? \[fromDate\] : \[\]\)\]/)
assert.match(forwardReturnsBatch, /\[\.\.\.filterArgs, horizon, horizon, horizon\]/)
assert.match(forwardReturnsBatch, /DELETE FROM forward_returns WHERE horizon_days = \?/)
assert.match(forwardReturnsBatch, /forward returns failed for/)
assert.match(forwardReturnsEngine, /MAX_CONTIGUOUS_BAR_GAP_DAYS/)
assert.match(shortLabels, /NOT EXISTS \([\s\S]*FROM forward_extrema fe/)
assert.match(shortLabels, /addTickerFilter/)
assert.match(shortLabels, /tickers=\$\{TICKERS\.length \|\| 'all'\}/)
assert.match(mlJob, /ML_SIMILARITY_EVAL_HORIZONS: horizons/)
assert.match(similarityEvaluation, /ML_SIMILARITY_EVAL_STRICT/)
assert.match(similarityEvaluation, /similarity labels stale/)
assert.match(continuityRepair, /US_ML_CONTINUITY_APPLY/)
assert.match(continuityRepair, /STOCKBOARD_DB_ROLE !== 'us-analytics'/)
assert.match(continuityRepair, /continuity_invalid_extrema/)
assert.match(forwardExtremaBatch, /FORWARD_EXTREMA_INCREMENTAL_UPSERT/)
assert.match(forwardExtremaBatch, /ON CONFLICT\(ticker, date, horizon_days\) DO UPDATE SET/)
assert.match(forwardExtremaBatch, /WHERE ticker = \?\s+ORDER BY date DESC\s+LIMIT \?/)
assert.match(forwardExtremaBatch, /incrementalCoverageDates\.add/)
assert.match(forwardExtremaBatch, /ON CONFLICT\(horizon_days, date\) DO UPDATE SET updated_at/)
assert.match(read('scripts/ensure-us-adjusted-foundation.ts'), /FORWARD_EXTREMA_INCREMENTAL_UPSERT: extremaBaselineExists \? '1' : '0'/)

const mlFeaturesBatch = read('scripts/batch-ml-features.ts')
assert.match(mlFeaturesBatch, /ML_FEATURE_INCREMENTAL_UPSERT/)
assert.match(mlFeaturesBatch, /AND date >= \?/)
assert.match(mlFeaturesBatch, /ON CONFLICT\(ticker, date\) DO UPDATE SET/)
assert.match(mlFeaturesBatch, /ML_FEATURE_WRITE_LABELS/)
assert.match(read('scripts/ensure-us-adjusted-foundation.ts'), /ML_FEATURE_INCREMENTAL_UPSERT: derivedBaselineExists \? '1' : '0'/)
assert.match(read('scripts/ensure-us-adjusted-foundation.ts'), /ML_FEATURE_WRITE_LABELS: derivedBaselineExists \? '0' : '1'/)

const mlLabelsBatch = read('scripts/batch-ml-labels.ts')
assert.match(mlLabelsBatch, /ML_LABEL_INCREMENTAL_UPSERT/)
assert.match(mlLabelsBatch, /ON CONFLICT\(ticker, date, horizon_days\) DO UPDATE SET/)
assert.match(mlLabelsBatch, /ML_LABEL_CHANGED_ONLY/)
assert.match(mlLabelsBatch, /SELECT MIN\(started_at\)/)
assert.match(read('scripts/ensure-us-adjusted-foundation.ts'), /ML_LABEL_INCREMENTAL_UPSERT: derivedBaselineExists \? '1' : '0'/)
assert.match(read('scripts/ensure-us-adjusted-foundation.ts'), /ML_LABEL_CHANGED_ONLY: derivedBaselineExists \? '1' : '0'/)

const mlPhysicsFeaturesBatch = read('scripts/batch-ml-physics-features.ts')
assert.match(mlPhysicsFeaturesBatch, /ML_PHYSICS_INCREMENTAL_UPSERT/)
assert.match(mlPhysicsFeaturesBatch, /ON CONFLICT\(ticker, date, feature_set\) DO UPDATE SET/)
assert.match(read('scripts/ensure-us-adjusted-foundation.ts'), /ML_PHYSICS_INCREMENTAL_UPSERT: derivedBaselineExists \? '1' : '0'/)

const mlPhysicsTrain = read('scripts/batch-ml-physics-train.ts')
assert.match(mlPhysicsTrain, /ML_PHYSICS_TRAIN_FAST_YEARLY_MODULO \?\? 50/)
assert.match(mlPhysicsTrain, /ml_feature_vectors_v2_date_idx/)

const mlShortLabels = read('scripts/batch-ml-short-labels.ts')
assert.match(mlShortLabels, /ON CONFLICT\(ticker, date, horizon_days\) DO UPDATE SET/)
assert.doesNotMatch(mlShortLabels, /INSERT OR REPLACE INTO ml_short_labels/)

// RL の採点と RL の状態の表は 2026-12 にやめた。表の名前は、作る・書く・掃除する・同期するどの所にも残さない
// (表そのものは DB に残る。消すのは Production の操作なので承認の後)。
assert.ok(!fs.existsSync(path.join(process.cwd(), 'scripts/batch-ml-rl-policy.ts')))
for (const file of [
  'lib/db/migrate.ts',
  'lib/db/schema.ts',
  'scripts/batch-ml-features.ts',
  'scripts/batch-ml-short-labels.ts',
  'scripts/apply-us-market-data-quality-policy.ts',
  'scripts/repair-us-ml-continuity.ts',
  'scripts/sync-optimized-to-turso.ts',
  'scripts/ensure-us-adjusted-foundation.ts',
  'scripts/run-jp-ml-calendar-stage-refresh.ts',
]) {
  assert.doesNotMatch(
    read(file),
    /rl_training_states|ml_physics_feature_policy_cache|ml_rl_policy_evaluations|ML_FEATURE_WRITE_RL_STATES/,
    `${file} still names a retired RL table`,
  )
}

const mlPhysicsStatus = read('scripts/batch-ml-physics-status-evaluate.ts')
assert.match(mlPhysicsStatus, /ML_PHYSICS_STATUS_CACHE_PAGE_ROWS \?\? 1000/)
assert.match(mlPhysicsStatus, /\.\.\.args, STATUS_CACHE_PAGE_ROWS/)

for (const legacyInstaller of ['install-local-us-ml-weekly.ts', 'install-local-ml-weekly-governance.ts']) {
  assert.equal(fs.existsSync(path.join(process.cwd(), 'scripts', legacyInstaller)), false)
}
const foundationExtrema = read('scripts/ensure-us-adjusted-foundation.ts')
assert.match(foundationExtrema, /US_FOUNDATION_EXTREMA_RECALC_DAYS \?\? '201'/)
assert.match(foundationExtrema, /US_ML_WEEKLY_EXTREMA_RECALC_DAYS: extremaRecalcDays/)
assert.match(foundationExtrema, /FORWARD_EXTREMA_RESUME: '1'/)
assert.doesNotMatch(foundationExtrema, /US_ML_WEEKLY_EXTREMA_RECENT_DAYS/)

const usWeeklyRunner = read('scripts/run-us-ml-weekly-efficient.ts')
assert.match(usWeeklyRunner, /foundationWasCurrent/)
assert.match(usWeeklyRunner, /auditedFullHistoryBaselineExists/)
assert.match(usWeeklyRunner, /batch:us-ml-weekly-replay/)
assert.match(usWeeklyRunner, /runNpm\('batch:us-ml-full-history'\)/)
assert.match(usWeeklyRunner, /audited full-history baseline proof is missing/)
assert.match(usWeeklyRunner, /full-history ML already completed inside the newly promoted adjusted generation/)
assert.match(usWeeklyRunner, /pruneValidatedPromotedBackups/)
assert.match(usWeeklyRunner, /US_PROMOTED_BACKUP_RETENTION/)
assert.match(usWeeklyRunner, /DB_MAINT_TARGETS: 'us'/)
const packageJson = read('package.json')
assert.match(packageJson, /run-us-ml-weekly-efficient\.ts/)
const packageData = JSON.parse(packageJson) as { scripts?: Record<string, string> }
// run-us-ml-job passes its date limit through the environment; a limit written into this script's own command line
// would override it (the :full variant pins 0, which rebuilds every US date).
assert.doesNotMatch(packageData.scripts?.['batch:serving-backtest'] ?? '', /SERVING_DATE_LIMIT=/)
assert.equal(
  packageData.scripts?.['batch:us-ml-weekly-replay'],
  'tsx --env-file=.env.local scripts/run-us-ml-job.ts weekly',
)
assert.equal(
  packageData.scripts?.['auto-us-ml-weekly:install'],
  'npm run auto-weekly-optimization:install',
)
assert.equal(
  packageData.scripts?.['auto-ml-weekly:install'],
  'npm run auto-weekly-optimization:install',
)

const analyticsValidation = read('scripts/validate-us-analytics-db.ts')
assert.match(analyticsValidation, /US_ANALYTICS_MIN_LATEST_COVERAGE_PCT/)
assert.match(analyticsValidation, /expectedLatestUsTradingDate/)
assert.match(analyticsValidation, /latestSnapshotCoveragePct/)
assert.match(analyticsValidation, /snapshotEligibleUniverse/)
assert.match(analyticsValidation, /latestSnapshotEligibleTickers/)
assert.match(analyticsValidation, /LIMIT 1 OFFSET 4/)
assert.match(
  analyticsValidation,
  /100 \* latestSnapshotEligibleTickers \/ snapshotEligibleUniverse/,
)
assert.match(analyticsValidation, /US_ADJUSTED_PRICE_BASIS/)
assert.match(analyticsValidation, /US_ANALYTICS_REQUIRE_DERIVED_BASIS/)
assert.match(analyticsValidation, /US_ANALYTICS_DEEP_COUNTS/)
assert.match(analyticsValidation, /FROM us_analytics_copy_state/)
assert.match(analyticsValidation, /countMode=/)
assert.match(analyticsValidation, /ohlcv_daily INDEXED BY ohlcv_date_idx ORDER BY date DESC LIMIT 1/)
assert.match(analyticsValidation, /derivedPriceDate/)
assert.match(analyticsValidation, /backtestFeatureDate/)
assert.match(analyticsValidation, /patternStatsRows/)
assert.match(analyticsValidation, /transitionAxes/)
assert.match(analyticsValidation, /servingBacktestDate/)
assert.match(analyticsValidation, /latestModelEvaluationDate/)
assert.match(analyticsValidation, /latestPhysicsEvaluationDate/)
assert.doesNotMatch(analyticsValidation, /ml_rl_policy_evaluations/)
assert.match(analyticsValidation, /latestModelTrainDate/)
assert.match(analyticsValidation, /latestPhysicsDataDate/)
assert.match(analyticsValidation, /evaluation_date <= \(SELECT MAX\(date\) FROM ohlcv_daily\)/)

const adjustedFoundation = read('scripts/ensure-us-adjusted-foundation.ts')
assert.match(adjustedFoundation, /resumableAdjustedShadowExists/)
assert.match(adjustedFoundation, /resuming validated shadow generation/)
assert.match(adjustedFoundation, /seedAdjustedAnalyticsShadow/)
assert.match(adjustedFoundation, /seeded shadow from current adjusted analytics baseline/)
assert.match(adjustedFoundation, /adjustedForwardExtremaBaselineExists/)
assert.match(adjustedFoundation, /US_FOUNDATION_EXTREMA_RECALC_DAYS/)
assert.match(adjustedFoundation, /US_FOUNDATION_EXTREMA_WRITE_BATCH_TICKERS \?\? '100'/)
assert.match(adjustedFoundation, /US_FOUNDATION_SKIP_FORWARD_EXTREMA \?\? '0'/)
assert.match(adjustedFoundation, /reusableAdjustedDerivedBaselineExists/)
assert.match(adjustedFoundation, /US_FOUNDATION_DERIVED_RECENT_DAYS/)
assert.match(adjustedFoundation, /US_FOUNDATION_PMS_NORMALIZE_RECENT_DAYS/)
assert.match(adjustedFoundation, /US_PMS_RECENT_DAYS: derivedRecentDays/)
assert.match(adjustedFoundation, /US_ML_SKIP_FORWARD_RETURNS: '0'/)
assert.match(adjustedFoundation, /US_ML_FORWARD_RETURNS_RECENT_DAYS: derivedRecentDays/)

const usPmsFull = read('scripts/run-us-physical-momentum-full.ts')
assert.match(usPmsFull, /US_PMS_NORMALIZE_RECENT_DAYS/)
assert.match(usPmsFull, /profile\.dateValues\.slice\(-NORMALIZE_RECENT_DAYS\)/)
assert.match(usPmsFull, /rawComplete: saved\.rawComplete/)
assert.match(adjustedFoundation, /currentFamilyPids/)
assert.match(adjustedFoundation, /!currentFamilyPids\.has\(row\.pid\)/)

const weeklyMl = read('scripts/run-us-ml-weekly-efficient.ts')
assert.match(weeklyMl, /databaseRole: 'source' \| 'us-analytics'/)
assert.match(weeklyMl, /STOCKBOARD_DB_PATH: databaseRole === 'source' \? sourceDbPath : usAnalyticsDbPath/)
assert.match(weeklyMl, /STOCKBOARD_SOURCE_DB_PATH\?\.trim\(\)/)
assert.match(weeklyMl, /runNpm\('batch:us-adjusted-foundation', \{\}, 'source'\)/)
const weeklyMlInstaller = read('scripts/install-local-weekly-optimization.ts')
assert.match(weeklyMlInstaller, /launchAgentStorageEnvironmentXml\('  '\)/)
assert.match(weeklyMlInstaller, /'com\.stockboard\.us-ml-weekly'/)
assert.match(weeklyMl, /derivedDate === priceDate/)
assert.match(weeklyMl, /analogDate === priceDate/)
assert.match(weeklyMl, /analogGenerationIsCurrent\(priceDate\)/)
const weeklyOptimizationPipeline = read('scripts/run-weekly-optimization.ts')
assert.match(weeklyOptimizationPipeline, /STOCKBOARD_SOURCE_DB_PATH: jpDbPath/)
assert.doesNotMatch(weeklyOptimizationPipeline, /jp-ma-trajectory-shadow/)
assert.doesNotMatch(weeklyOptimizationPipeline, /run-ma-trajectory-shadow/)
assert.match(adjustedFoundation, /adjustedShadowDbPath/)
assert.match(adjustedFoundation, /derived_price_basis/)
assert.match(adjustedFoundation, /derivedDate === priceDate/)
assert.match(adjustedFoundation, /analog_index_price_basis/)
assert.match(adjustedFoundation, /analogDate === priceDate/)
assert.match(adjustedFoundation, /promoteAdjustedShadow/)
assert.match(adjustedFoundation, /adjustedAnalogShadowDbPath/)
assert.match(adjustedFoundation, /analogGenerationIsCurrent/)
assert.match(adjustedFoundation, /promoteAdjustedAnalogShadow/)
assert.match(adjustedFoundation, /ANALOG_US_DB_PATH: adjustedAnalogShadowDbPath/)
assert.match(adjustedFoundation, /previous generation retained/)
assert.match(adjustedFoundation, /COPYFILE_FICLONE_FORCE/)
assert.match(adjustedFoundation, /execFileSync\('\/bin\/cp', \['-c'/)
assert.match(adjustedFoundation, /foundationProcessLockPath/)
assert.match(adjustedFoundation, /72 \* 60 \* 60/)
assert.match(adjustedFoundation, /enqueueStatusWrite/)
assert.match(adjustedFoundation, /Superseded after the previous foundation owner exited/)
assert.match(adjustedFoundation, /SOURCE_SNAPSHOT_LOCK_JOB/)
assert.match(adjustedFoundation, /SOURCE_SNAPSHOT_CONFLICTS/)
assert.match(adjustedFoundation, /sourceSnapshotLock\?\.release/)
assert.doesNotMatch(adjustedFoundation, /Promise\.all\(\[\s*lock\.heartbeat\(\)/)
assert.doesNotMatch(adjustedFoundation, /stopServingServices/)
assert.doesNotMatch(adjustedFoundation, /bootout/)

const analogIndexBuilder = read('scripts/build-analog-sequence-index.ts')
assert.match(analogIndexBuilder, /reuseIdenticalFullHistory/)
assert.match(analogIndexBuilder, /sameIndexValue/)
assert.match(analogIndexBuilder, /changedOnly: mode === 'full'/)
assert.match(analogIndexBuilder, /fullTickers: mode === 'full'/)
assert.match(analogIndexBuilder, /FROM us_analytics_copy_state/)
assert.match(analogIndexBuilder, /ANALOG_HIGH_PRIORITY/)

const maSequence = read('lib/ml/ma-sequence.ts')
assert.match(maSequence, /MA_SEQUENCE_SIGNATURE_SIGNS/)
assert.doesNotMatch(
  maSequence.match(/function signatureBands[\s\S]*?\n}/)?.[0] ?? '',
  /projectionHash\(/,
)

const servingBacktest = read('scripts/build-serving-backtest.ts')
assert.match(servingBacktest, /SERVING_ONLY_SIMILAR/)
assert.match(servingBacktest, /FROM serving_backtest_results result/)
assert.match(servingBacktest, /INNER JOIN ticker_universe u ON u\.ticker = mf\.ticker AND u\.active = 1/)
assert.doesNotMatch(servingBacktest, /FROM model_features mf[\s\S]*?LIMIT 8/)

const usMlHealthSource = read('scripts/check-us-ml-health.ts')
assert.match(usMlHealthSource, /us_ticker_universe_symbol_quality/)
assert.match(usMlHealthSource, /us_source_universe_activity/)
assert.match(usMlHealthSource, /usUniverseActivityCutoff/)
assert.match(usMlHealthSource, /STOCKBOARD_SOURCE_DB_PATH/)
assert.match(usMlHealthSource, /maxActiveTickerDate\(\s*'ml_short_labels'/)
assert.match(usMlHealthSource, /qualityOk: violatingActiveCount === 0/)

const usMlJob = read('scripts/run-us-ml-job.ts')
assert.match(usMlJob, /FORWARD_RETURNS_RECENT_DAYS: env\.US_ML_FORWARD_RETURNS_RECENT_DAYS \?\? \(baseline \? '0' : weeklyRecentDays\)/)
assert.match(usMlJob, /STOCKBOARD_SOURCE_DB_PATH:/)
assert.match(usMlJob, /process\.env\.STOCKBOARD_DB_PATH\?\.trim\(\)/)

const usLatestSourcePathUpdate = read('scripts/update-us-latest.ts')
assert.match(usLatestSourcePathUpdate, /STOCKBOARD_SOURCE_DB_PATH:/)
assert.match(usLatestSourcePathUpdate, /process\.env\.STOCKBOARD_SOURCE_DB_PATH\?\.trim\(\)/)

for (const evaluatorPath of [
  'scripts/batch-ml-evaluate.ts',
  'scripts/batch-ml-physics-evaluate.ts',
  'scripts/batch-ml-physics-status-evaluate.ts',
  'scripts/batch-ml-similarity-evaluate.ts',
]) {
  const evaluator = read(evaluatorPath)
  assert.match(evaluator, /ticker_universe/)
  assert.match(evaluator, /active = 1/)
  assert.match(evaluator, /universeScope: 'current_active'/)
}

const freshnessGuard = read('scripts/guard-data-freshness.ts')
assert.match(freshnessGuard, /cliArgs\.has\(['"]--dry-run['"]\)/)
assert.match(freshnessGuard, /cliArgs\.has\(['"]--force['"]\)/)
assert.match(freshnessGuard, /heavyMlProcessReservations/)
assert.match(freshnessGuard, /derivedPriceBasis/)
assert.match(freshnessGuard, /analogPriceBasis/)
assert.match(freshnessGuard, /priceBasisCurrent:[\s\S]*US_ADJUSTED_PRICE_BASIS/)
assert.match(freshnessGuard, /enforceWeeklySchedulePolicy/)
assert.match(freshnessGuard, /disabled schedule was re-enabled/)
assert.match(freshnessGuard, /setLaunchdEnabled\(label, false\)/)
assert.match(freshnessGuard, /ml_pipeline_generations/)
assert.match(freshnessGuard, /last_delta_completed_at AS lastDeltaCompletedAt/)
assert.match(freshnessGuard, /superseded_by_pipeline_delta/)
assert.match(freshnessGuard, /optional source disabled/)
assert.doesNotMatch(freshnessGuard, /kickstart\(['"]com\.stockboard\.us-ml-weekly/)

const weeklyOptimization = read('scripts/run-weekly-optimization.ts')
// Safe stop: SIGTERM reaches every step descendant (never ancestors or other processes), the runner
// waits for all of them to exit, and only then rolls back and releases its lock.
assert.match(weeklyOptimization, /function stepProcesses\(\): number\[\]/)
assert.match(weeklyOptimization, /const launchdOwnsGroup = ancestors\.has\(group\) && parentOf\.get\(group\) === 1/, 'group members count only when launchd owns the group')
assert.match(weeklyOptimization, /descendants\.has\(row\.pid\) \|\| \(launchdOwnsGroup && row\.pgid === group && !ancestors\.has\(row\.pid\)\)/, 'ancestors are never selected')
assert.match(weeklyOptimization, /\.\.\.\[\.\.\.signalledPids\]\.filter\(pidAlive\)/)
assert.match(weeklyOptimization, /if \(current && remaining\.length === 0\) \{/, 'a failed ps must not end the wait')
assert.match(weeklyOptimization, /if \(shutdownSignal && !rollbackPublication\) return/, 'no regular step starts after the signal')
assert.match(weeklyOptimization, /const roots = new Set\(\[process\.pid, \.\.\.\[\.\.\.signalledPids\]/, 'subtrees of signalled processes stay in scope')
assert.match(weeklyOptimization, /resignalTimer = setInterval\(signalStepProcesses, 5_000\)\.unref\(\)/, 're-signalling starts in the handler')
assert.match(weeklyOptimization, /if \(rollbackInProgress\) \{/, 'a signal never interrupts a rollback')
assert.match(weeklyOptimization, /if \(failed\.length > 0 \|\| shutdownSignal\) process\.exitCode = 1/)
assert.match(weeklyOptimization, /if \(resignalTimer\) clearInterval\(resignalTimer\)\n      resignalTimer = null\n      return/, 're-signalling stops before rollback publication')
assert.match(weeklyOptimization, /failed\.length === 0 && !shutdownSignal \? 'completed' : 'failed'/, 'an interrupted run is never recorded as completed')
assert.match(weeklyOptimization, /process\.on\('SIGTERM', handler\)/)
assert.match(weeklyOptimization, /await waitForStepProcessesExit\(\)\n      result\.status = 'failed'\n      result\.error = `interrupted by \$\{shutdownSignal\}`/)
assert.doesNotMatch(weeklyOptimization, /SIGKILL/, 'the safe stop must never escalate to SIGKILL')
const foundationSignal = read('scripts/ensure-us-adjusted-foundation.ts')
assert.match(foundationSignal, /process\.on\('SIGTERM', releaseOnSignal\)/)
assert.match(foundationSignal, /Promise\.resolve\(updateLockForSignal\?\.release\(\)\)/)
assert.match(weeklyOptimization, /buildRunKey/)
assert.match(weeklyOptimization, /implementationFingerprint/)
assert.match(weeklyOptimization, /same week, data dates, and implementation/)
assert.match(weeklyOptimization, /downstream publication was not started/)
assert.match(weeklyOptimization, /ML_FEATURE_HEALTH_STRICT/)
assert.match(weeklyOptimization, /ML_ACCURACY_STRICT/)
assert.match(weeklyOptimization, /heartbeatAt/)
assert.match(weeklyOptimization, /ML_MODEL_DETERIORATION_STRICT/)
assert.match(weeklyOptimization, /restoreValidatedModels/)
assert.match(weeklyOptimization, /rollback publication/)

const analogRoute = read('app/api/ml/historical-analogs/route.ts')
assert.match(analogRoute, /response\.arrayBuffer\(\)/)
assert.doesNotMatch(analogRoute, /new NextResponse\(response\.body/)

const usMlStatusRoute = read('app/api/us/ml-status/[ticker]/route.ts')
assert.match(usMlStatusRoute, /derived_price_basis/)
assert.match(usMlStatusRoute, /analog_index_price_basis/)
assert.match(usMlStatusRoute, /FROM ohlcv_daily INDEXED BY ohlcv_date_idx/)
assert.doesNotMatch(usMlStatusRoute, /market_ohlcv_daily/)
assert.match(
  usMlStatusRoute,
  /adjustedFoundationReady = adjustedOhlcvReady && adjustedDerivedReady && adjustedAnalogReady/,
)
const statusOverviewRoute = read('app/api/status/overview/route.ts')
assert.match(statusOverviewRoute, /fs\.realpathSync\(configuredPath\)/)
assert.match(statusOverviewRoute, /us_adjusted_foundation:shadow/)
assert.match(statusOverviewRoute, /progressBaseline/)
assert.match(statusOverviewRoute, /rateStartedAt/)
assert.match(statusOverviewRoute, /execFileAsync\('sqlite3'/)
assert.doesNotMatch(statusOverviewRoute, /createClient/)
assert.match(statusOverviewRoute, /latestUsSourceJobs/)

const usAnalyticsBuilder = read('scripts/build-us-analytics-db.ts')
assert.match(usAnalyticsBuilder, /US_ANALYTICS_NATIVE_BUSY_RETRIES/)
assert.match(usAnalyticsBuilder, /US analytics copy lock retry/)
assert.match(usAnalyticsBuilder, /waitForSharedSourceWriter/)
assert.match(usAnalyticsBuilder, /US analytics copy yielding to shared source writer/)
assert.match(
  usAnalyticsBuilder,
  /job_type <> 'trigger_historical_worker'/,
  'US analytics copy must not treat the long-lived historical worker ownership lock as a source writer',
)
assert.match(usAnalyticsBuilder, /job_type <> 'us_adjusted_foundation'/)
assert.match(usAnalyticsBuilder, /US_ANALYTICS_SOURCE_WRITER_JOB_TO_IGNORE/)
assert.match(usAnalyticsBuilder, /\.timeout 5000/)
assert.doesNotMatch(usAnalyticsBuilder, /PRAGMA busy_timeout = 5000;\s*SELECT job_type/)
assert.match(usAnalyticsBuilder, /PRAGMA temp_store = FILE/)
assert.doesNotMatch(
  usAnalyticsBuilder,
  /BEGIN IMMEDIATE;/,
  'US analytics copy must not reserve a write lock on the attached source DB',
)
assert.match(usAnalyticsBuilder, /if \(nativeCopyAvailable\) target\.close\(\)\s+const synced = nativeSyncLatest/)
assert.match(usAnalyticsBuilder, /if \(nativeCopyAvailable\) target\.close\(\)\s+if \(nativeCopyPending/)

const updateLock = read('lib/server/update-lock.ts')
assert.match(updateLock, /localOwnerPid/)
assert.match(updateLock, /hasActiveSqliteWriterProcess/)
assert.match(updateLock, /currentProcessFamilyPids/)
assert.match(updateLock, /!currentFamily\.has\(row\.pid\)/)
assert.doesNotMatch(
  updateLock,
  /refresh-earnings/,
  'ロック待機中のrefresh-earnings自体をSQLite writerと誤認しないこと',
)
assert.match(updateLock, /batch-earnings/)
assert.match(updateLock, /await cleanupOrphanedUpdateLocks\(blockers\)[\s\S]*active = await execGet/)
assert.match(updateLock, /export async function cleanupOrphanedUpdateLocks/)
assert.match(updateLock, /hasActiveUsAdjustedFoundationProcess/)
assert.match(updateLock, /foundationJobTypes/)
assert.match(updateLock, /const reclaimable = orphaned\.filter/)
assert.match(updateLock, /us_adjusted_source_snapshots/)
assert.match(updateLock, /UPDATE_LOCK_BUSY_RETRIES/)
assert.match(updateLock, /waiting for SQLite writer slot/)
assert.match(updateLock, /export const JP_STOCKBOARD_UPDATE_JOB_TYPES/)
assert.match(updateLock, /export const US_ISOLATED_UPDATE_JOB_TYPES/)
assert.match(updateLock, /export async function acquireJpStockboardUpdateLock/)
assert.match(updateLock, /export async function acquireUsStockboardUpdateLock/)

assert.match(adjustedFoundation, /acquireUsStockboardUpdateLock/)
assert.match(adjustedFoundation, /scripts\\\/run-ml-learning/)

const usLatestUpdate = read('scripts/update-us-latest.ts')
assert.match(usLatestUpdate, /acquireUsStockboardUpdateLock/)
assert.doesNotMatch(usLatestUpdate, /acquireExclusiveUpdateLock/)

const jpLatestUpdate = read('scripts/update-latest.ts')
assert.match(jpLatestUpdate, /JP_DAILY_UPDATE_CONFLICTS/)
assert.match(jpLatestUpdate, /jobType !== 'us_adjusted_foundation'/)
assert.match(jpLatestUpdate, /acquireDailyUpdateLock/)
assert.match(jpLatestUpdate, /UPDATE_LOCK_WAIT_SECONDS/)
assert.match(jpLatestUpdate, /process\.exitCode = 75/)
assert.match(jpLatestUpdate, /UPDATE_LATEST_OPTIONAL_WINDOW_END_HOUR \?\? '6'/)
assert.match(
  jpLatestUpdate,
  /runStartedJstHour < optionalAfterHour[\s\S]*?&& !inOvernightOptionalWindow/,
  'JP optional refresh must treat the post-close window as spanning midnight',
)

const jpMlLearning = read('scripts/run-ml-learning.ts')
assert.match(jpMlLearning, /acquireJpStockboardUpdateLock/)
assert.doesNotMatch(jpMlLearning, /acquireExclusiveUpdateLock/)

const jpMlFreshnessGuard = read('scripts/guard-ml-freshness.ts')
assert.match(jpMlFreshnessGuard, /acquireJpStockboardUpdateLock/)
assert.doesNotMatch(jpMlFreshnessGuard, /acquireExclusiveUpdateLock/)
assert.match(jpMlFreshnessGuard, /const DEFERRED_EXIT_CODE = 75/)
assert.match(jpMlFreshnessGuard, /await recordRun\('partial'/)

const dataFreshnessGuard = read('scripts/guard-data-freshness.ts')
assert.match(dataFreshnessGuard, /ignoredWriterJobTypes: \['us_adjusted_foundation'\]/)
assert.match(dataFreshnessGuard, /cooldownSeconds: 15 \* 60/)
assert.match(
  dataFreshnessGuard,
  /label: 'com\.stockboard\.us-update-latest',[\s\S]*?cooldownSeconds: 30 \* 60/,
)
assert.match(dataFreshnessGuard, /const blockingLocks = activeLocks\.filter/)
assert.match(dataFreshnessGuard, /nonWriterOwnershipJobTypes = \[[\s\S]*?'trigger_historical_worker'/)
assert.match(
  dataFreshnessGuard,
  /!nonWriterOwnershipJobTypes\.includes\([\s\S]*?&& !ignoredWriterJobTypes\.includes/,
)
assert.match(dataFreshnessGuard, /cleanupOrphanedUpdateLocks\(EXCLUSIVE_UPDATE_JOB_TYPES\)/)
assert.match(dataFreshnessGuard, /jpSupplementalIgnoredWriters/)
assert.match(dataFreshnessGuard, /heavy_us_ml_process/)
const jpDailyMlStaleBlock = dataFreshnessGuard.match(
  /const jpMlStale = staleDateEntries\([\s\S]*?\n  \)/,
)?.[0] ?? ''
const usDailyStaleBlock = dataFreshnessGuard.match(
  /const usStale = staleDateEntries\([\s\S]*?\n  \)/,
)?.[0] ?? ''
assert.ok(jpDailyMlStaleBlock)
assert.ok(usDailyStaleBlock)
assert.doesNotMatch(jpDailyMlStaleBlock, /mlRlPolicy/)
assert.doesNotMatch(usDailyStaleBlock, /mlRlPolicy/)
assert.doesNotMatch(dataFreshnessGuard, /ml_rl_policy_evaluations/)

const kabutanMaterialNews = read('scripts/batch-kabutan-material-news.ts')
assert.match(kabutanMaterialNews, /acquireJpStockboardUpdateLock/)
assert.match(kabutanMaterialNews, /KABUTAN_MATERIAL_NEWS_WAIT_FOR_LOCK_SECONDS/)
assert.match(kabutanMaterialNews, /const CATEGORY_IDS = \[2, 9\]/)
assert.match(kabutanMaterialNews, /KABUTAN_MATERIAL_NEWS_LOOKBACK_DAYS/)
assert.match(kabutanMaterialNews, /const healthyListScan = successfulListFetches > 0 && discoveredArticleLinks > 0/)
assert.match(kabutanMaterialNews, /if \(status !== 'success'\) process\.exitCode = 1/)
assert.match(kabutanMaterialNews, /process\.exitCode = 75/)

const kabutanThemes = read('scripts/batch-kabutan-themes.ts')
assert.match(kabutanThemes, /acquireJpStockboardUpdateLock/)
assert.match(kabutanThemes, /if \(windowStartMs > nowMs\)/)

const kabutanThemeQueries = read('lib/queries/kabutan-themes.ts')
assert.match(kabutanThemeQueries, /WITH latest_success AS/)
assert.match(
  kabutanThemeQueries,
  /fetched_at BETWEEN latest_success\.started_at AND latest_success\.finished_at/,
)

const earningsRefresh = read('scripts/refresh-earnings.ts')
assert.match(earningsRefresh, /acquireJpStockboardUpdateLock/)
assert.match(earningsRefresh, /EARNINGS_REFRESH_WAIT_FOR_LOCK_SECONDS/)
assert.match(earningsRefresh, /markDeferred\(\)/)
assert.match(earningsRefresh, /clearDeferred\(\)/)
assert.match(earningsRefresh, /process\.exitCode = 75/)
assert.match(earningsRefresh, /completedWhileWaiting/)
assert.match(earningsRefresh, /another refresh completed while this job waited/)
assert.match(earningsRefresh, /process\.once\('SIGTERM'/)
assert.match(earningsRefresh, /activeChild\?\.kill\(signal\)/)
assert.match(earningsRefresh, /if \(shutdownSignal\) throw error/)

const earningsRefreshInstaller = read('scripts/install-local-earnings-refresh.ts')
assert.match(earningsRefreshInstaller, /earnings-refresh-deferred/)
assert.match(earningsRefreshInstaller, /<key>PathState<\/key>/)

const dataFreshnessInstaller = read('scripts/install-local-data-freshness-guard.ts')
assert.match(dataFreshnessInstaller, /DATA_FRESHNESS_GUARD_INTERVAL_SECONDS \?\? '900'/)

const jpAutoUpdateInstaller = read('scripts/install-local-auto-update.ts')
assert.match(jpAutoUpdateInstaller, /UPDATE_LOCK_BUSY_RETRIES/)
assert.match(jpAutoUpdateInstaller, /UPDATE_LOCK_WAIT_SECONDS/)
assert.match(jpAutoUpdateInstaller, /UPDATE_LOCK_POLL_SECONDS/)
assert.match(jpAutoUpdateInstaller, /runtimeEnvPath/)
assert.match(jpAutoUpdateInstaller, /productionEnvPath/)
assert.match(jpAutoUpdateInstaller, /--env-file=.*runtimeEnvPath/)
assert.match(jpAutoUpdateInstaller, /Canonical runtime env is missing JQUANTS_API_KEY/)

const jpMlInstaller = read('scripts/install-local-ml-learning.ts')
assert.match(jpMlInstaller, /ML_LEARNING_HOUR \?\? '22'/)
assert.match(jpMlInstaller, /ML_LEARNING_MINUTE \?\? '30'/)
assert.match(jpMlInstaller, /ML_LEARNING_RETRY_HOUR \?\? '3'/)
assert.match(jpMlInstaller, /ML_LEARNING_RETRY_MINUTE \?\? '0'/)
assert.match(jpMlInstaller, /flatMap/)

const jpMlFreshnessInstaller = read('scripts/install-local-ml-freshness-guard.ts')
assert.match(jpMlFreshnessInstaller, /\{ hour: 0, minute: 15 \}/)
assert.match(jpMlFreshnessInstaller, /\{ hour: 5, minute: 15 \}/)
assert.match(jpMlFreshnessInstaller, /\[1, 2, 3, 4, 5, 6\]/)

const usAnalyticsClient = read('lib/db/us-analytics.ts')
assert.match(usAnalyticsClient, /stat\.dev.*stat\.ino/)
assert.match(usAnalyticsClient, /retireClient/)

const usScreener = read('components/us/UsScreenerClient.tsx')
assert.doesNotMatch(usScreener, /Tiingo由来の調整後株価/)
assert.match(usScreener, /価格基準の移行状況はデータ鮮度で確認できます/)

const usHexRoute = read('app/api/us/hex/route.ts')
const usHexServing = read('lib/server/us-hex-serving.ts')
assert.match(usHexServing, /FROM market_universe u INDEXED BY market_universe_market_active_idx/)
assert.doesNotMatch(usHexServing, /asset_type, 'Stock'\) IN \('Stock', 'ETF'\)/)
assert.doesNotMatch(usHexServing, /COALESCE\(cur\.adj_close, cur\.close\) >= 0\.1/)
assert.match(usHexServing, /INDEXED BY market_ohlcv_market_date_ticker_idx/)
assert.doesNotMatch(usHexServing, /LEFT JOIN market_ohlcv_daily/)
assert.match(usHexRoute, /hitResponse: SerializedJson/)
assert.match(usHexRoute, /const CACHE_MAX_ENTRIES = 4/)
assert.match(usHexRoute, /const CACHE_MAX_BYTES = 64 \* 1024 \* 1024/)
assert.match(usHexRoute, /setBoundedCache\(cacheKey,/)
assert.match(usHexRoute, /serializedJsonResponse\(request, cached\.hitResponse\)/)
const marketDatesLib = read('lib/server/market-dates.ts')
assert.match(marketDatesLib, /getUsSnapshotDates\(request\.limit\)/)
const usSnapshotDates = marketDatesLib.slice(
  marketDatesLib.indexOf('export async function getUsSnapshotDates'),
  marketDatesLib.indexOf('type JpBacktestDate'),
)
assert.match(usSnapshotDates, /WITH RECURSIVE recent_dates\(date, position\)/)
assert.match(usSnapshotDates, /snapshot\.date < recent_dates\.date/)
assert.match(usSnapshotDates, /const countWindow = Math\.min\(limit, 500\)/)
assert.match(marketDatesLib, /usHexDateCache/)
assert.match(usSnapshotDates, /cache: 'hit'/)
assert.doesNotMatch(usSnapshotDates, /GROUP BY date/)
const usSnapshotBuilder = read('scripts/build-us-snapshots.ts')
assert.match(usSnapshotBuilder, /usInvestableSymbolSql\('u\.ticker'\)/)
assert.match(usSnapshotBuilder, /US snapshots progress/)
assert.match(usSnapshotBuilder, /priceBasis: US_ADJUSTED_PRICE_BASIS/)
assert.match(usSnapshotBuilder, /US_SNAPSHOT_TICKER_START/)
assert.match(usSnapshotBuilder, /lastCompletedTicker/)

assert.match(
  adjustedFoundation,
  /US_ANALYTICS_DB_PATH: usAnalyticsDbPath,\s*\.\.\.env,\s*USE_LOCAL_DB: '1'/,
)
assert.match(adjustedFoundation, /completedSnapshotRebuildCanRecoverBasis/)
assert.match(adjustedFoundation, /resumableSnapshotTicker/)
assert.match(adjustedFoundation, /jobType: 'us_adjusted_foundation'/)

const headerNavigation = read('components/layout/navigation.ts')
assert.match(headerNavigation, /\/us\/analysis\/ml-lens/)
assert.match(headerNavigation, /\/us\/analysis\/transitions/)
assert.match(headerNavigation, /\/us\/analysis\/backtest/)
const usAnalysisData = read('lib/server/us-analysis-dashboard.ts')
assert.match(usAnalysisData, /execUsAnalyticsAll/)
assert.doesNotMatch(usAnalysisData, /execAll.*@\/lib\/db\/client/)
assert.match(usAnalysisData, /evaluation_date <= \(SELECT MAX\(date\) FROM ohlcv_daily\)/)
assert.match(usAnalysisData, /usInvestableSymbolSql/)
assert.match(usAnalysisData, /INDEXED BY serving_current_similars_score_idx/)
assert.match(usAnalysisData, /NOT EXISTS \(/)
assert.doesNotMatch(usAnalysisData, /ROW_NUMBER\(\) OVER/)
const usMlLensPage = read('app/us/analysis/ml-lens/page.tsx')
assert.match(usMlLensPage, /検証区間終端/)
assert.match(usMlLensPage, /年次ウォークフォワード検証/)
assert.match(usMlLensPage, /PhysicsMlCandidatesPanel/)
assert.doesNotMatch(usMlLensPage, /20・40・60営業日/)
const jpMlLensPage = read('app/ai/ma-lens/page.tsx')
assert.match(jpMlLensPage, /PhysicsMlCandidatesPanel market="JP"/)
const sharedPhysicsPanel = read('components/ml/PhysicsMlCandidatesPanel.tsx')
assert.match(sharedPhysicsPanel, /ML_PHYSICS_DEFAULT_HORIZONS/)
for (const horizon of [5, 10, 20, 40, 60, 90, 200]) {
  assert.match(sharedPhysicsPanel, new RegExp(`horizonDays: ${horizon}`))
}
assert.match(sharedPhysicsPanel, /上昇候補/)
assert.match(sharedPhysicsPanel, /下落候補/)
assert.match(sharedPhysicsPanel, /見送り候補/)
const usStockDetail = read('app/us/stock/[ticker]/UsStockDetailClient.tsx')
assert.match(usStockDetail, /StockMlInsights ticker=\{quote\.ticker\} market="US"/)
assert.doesNotMatch(usStockDetail, /UsPhysicalMlRanking/)
const stockMlInsights = read('components/stock/StockMlInsights.tsx')
assert.match(stockMlInsights, /market === 'US' \? '\/api\/us\/ml-current-similars'/)
assert.match(stockMlInsights, /market === 'US' \? `\/us\/stock\//)
const usCurrentSimilarsApi = read('app/api/us/ml-current-similars/route.ts')
assert.match(usCurrentSimilarsApi, /serving_current_similars/)
assert.match(usCurrentSimilarsApi, /MIN_DISPLAY_SIMILARITY_SCORE/)
assert.match(usCurrentSimilarsApi, /analyzePhysicsProfile/)
assert.match(usAnalysisData, /c\.horizon_days IN \(5, 10, 20, 40, 60, 90, 200\)/)
assert.match(usAnalysisData, /c\.direction IN \('up', 'down', 'wait'\)/)

const webInstaller = read('scripts/install-local-web-server.ts')
assert.match(webInstaller, /<key>Nice<\/key>\n  <integer>0<\/integer>/)
assert.match(webInstaller, /<key>US_ANALYTICS_DB_PATH<\/key>/)
assert.match(webInstaller, /stockboard-data\/us\/stockboard-us\.db/)

const usAnalyticsDb = read('lib/db/us-analytics.ts')
assert.doesNotMatch(usAnalyticsDb, /EXTERNAL_US_ANALYTICS_PATH/)
assert.doesNotMatch(usAnalyticsDb, /CURRENT_STORAGE_ROOT/)
assert.match(usAnalyticsDb, /External production storage is explicit-only/)
assert.match(usAnalyticsDb, /process\.env\.US_ANALYTICS_DB_PATH/)

const usMlHealth = read('scripts/check-us-ml-health.ts')
assert.match(usMlHealth, /US_ML_HEALTH_ALLOW_NON_OK/)
assert.match(usMlHealth, /US ML health gate failed/)
assert.match(usMlHealth, /strictCoverage/)
assert.match(usMlHealth, /latest_price_with_hybrid_minimum_history_check/)
assert.match(
  usMlHealth,
  /const pmsDate = await maxDate\(\s*'physical_momentum_metrics',\s*'date',\s*'WHERE market = \?'/,
)
assert.match(usMlHealth, /ohlcv_daily current INDEXED BY ohlcv_date_ticker_idx/)
assert.match(usMlHealth, /INNER JOIN ticker_universe universe[\s\S]*universe\.active = 1/)
assert.match(usMlHealth, /LIMIT 1 OFFSET \?/)
assert.match(usMlHealth, /MAX\(end_date\) OVER \(PARTITION BY horizon_days\)/)
const usMlRunner = read('scripts/run-us-ml-job.ts')
assert.match(usMlRunner, /US_ML_HEALTH_WRITE: '1'/)
assert.match(usMlRunner, /runNpm\('batch:dashboard-cache'/)

const usLatestUpdater = read('scripts/update-us-latest.ts')
assert.match(
  usLatestUpdater,
  /numberEnv\('US_DAILY_MIN_SNAPSHOT_COVERAGE_PCT', 100\)/,
  'US daily publication must not accept snapshot gaps that fail the strict ML health gate',
)

const featureHealth = read('scripts/batch-ml-feature-health.ts')
assert.match(featureHealth, /ML_FEATURE_HEALTH_STRICT/)
assert.match(featureHealth, /ML_FEATURE_HEALTH_STRICT_SCOPE/)
assert.match(featureHealth, /SERVING_CHECK_KEYS/)

const jpFastMlServing = read('scripts/run-ml-serving-fast.ts')
assert.match(jpFastMlServing, /ML_FEATURE_HEALTH_STRICT_SCOPE: 'serving'/)
assert.match(featureHealth, /ML feature health gate failed/)

const memoryGuard = read('lib/system/memory-guard.ts')
assert.match(memoryGuard, /headroom\.freePercent === null[\s\S]*headroom\.compressorMb <= maxCompressorMb/)
assert.match(memoryGuard, /STOCKBOARD_MEMORY_MIN_FREE_PERCENT', 20/)
assert.match(memoryGuard, /memory_pressure is the authoritative current-pressure signal/)

const servingCache = read('lib/api/serving-cache.ts')
assert.match(servingCache, /serializeWrite/)
assert.match(servingCache, /warnBusyOnce\('read'\)/)
assert.match(servingCache, /warnBusyOnce\('cleanup'\)/)

console.log('US automation foundation tests passed')
