// scripts/install-local-us-auto-update.ts
//
// ローカルMacのlaunchdに、米国株Tiingo差分更新とUS日次ML更新を登録する。

import path from 'node:path'
import {
  calendarXml, cwd, ensureLaunchAgentDirs, home, installLaunchAgent, launchAgentPlist, logPath, pathEnv, xmlEscape,
} from './lib/launchagent-install'
import { launchAgentStorageEnvironmentXml } from './lib/launchagent-storage-environment'
import { US_UPDATE_LAUNCHD_WEEKDAYS, US_UPDATE_SCHEDULE_TEXT, usUpdateScheduleTimes } from '@/lib/server/us-update-schedule'

const label = 'com.stockboard.us-update-latest'
const configDir = path.join(home, 'Library', 'Application Support', 'StockBoard', 'config')
const runtimeEnvPath = path.join(configDir, 'runtime.env')
const productionEnvPath = path.join(configDir, 'production.env')

function marketCloseRetrySchedule(): string {
  // launchd Weekday: 1=Monday ... 6=Saturday, 0/7=Sunday. JST の火〜土が米国の月〜金の取引の分。
  // 06:30 の回はやめた（Tiingo の値はいつも 07:20 より後に届き、新しい日を取れた日は 0 日だった。2026-12-30 オーナー決定）。
  // 07:30〜10:15 は 15 分おきの軽い確かめ、10:30 は全銘柄を取りに行く最後の回（lib/server/us-update-schedule.ts）。
  // どれも日本株の午後の更新より前に終わるので、2 つの大きな DB の処理はぶつからない。
  return US_UPDATE_LAUNCHD_WEEKDAYS
    .flatMap((weekday) => usUpdateScheduleTimes().map(([hour, minute]) => calendarXml(hour, minute, weekday)))
    .join('\n')
}

ensureLaunchAgentDirs()

const command = [
  `cd ${JSON.stringify(cwd)}`,
  `export PATH=${JSON.stringify(pathEnv)}`,
  'export USE_LOCAL_DB=1',
  'export STOCKBOARD_MEMORY_MIN_FREE_PERCENT=${STOCKBOARD_MEMORY_MIN_FREE_PERCENT:-20}',
  'export STOCKBOARD_MEMORY_MIN_AVAILABLE_MB=${STOCKBOARD_MEMORY_MIN_AVAILABLE_MB:-0}',
  'export STOCKBOARD_MEMORY_MAX_COMPRESSOR_MB=${STOCKBOARD_MEMORY_MAX_COMPRESSOR_MB:-8192}',
  'export STOCKBOARD_MEMORY_WAIT_SECONDS=${STOCKBOARD_MEMORY_WAIT_SECONDS:-1800}',
  'export STOCKBOARD_NODE_MAX_OLD_SPACE_MB=${STOCKBOARD_NODE_MAX_OLD_SPACE_MB:-3072}',
  'export US_PMS_DAILY_RECENT_DAYS=${US_PMS_DAILY_RECENT_DAYS:-30}',
  'export US_PMS_DAILY_TICKER_CHUNK=${US_PMS_DAILY_TICKER_CHUNK:-250}',
  'export US_PMS_DAILY_DATE_CHUNK=${US_PMS_DAILY_DATE_CHUNK:-50}',
  'export US_PMS_CHECKPOINT_ENABLED=${US_PMS_CHECKPOINT_ENABLED:-1}',
  'export SQLITE_BUSY_TIMEOUT_MS=${SQLITE_BUSY_TIMEOUT_MS:-15000}',
  'export SQLITE_BUSY_RETRIES=${SQLITE_BUSY_RETRIES:-12}',
  'export UPDATE_CHILD_TIMEOUT_MINUTES=${UPDATE_CHILD_TIMEOUT_MINUTES:-360}',
  `export US_ANALYTICS_DB_PATH=${JSON.stringify(process.env.US_ANALYTICS_DB_PATH?.trim() || '/Volumes/OWC Express 1M2 80G/stockboard-data/us/stockboard-us.db')}`,
  'export US_DAILY_OHLCV_CONCURRENCY=${US_DAILY_OHLCV_CONCURRENCY:-2}',
  'export US_DAILY_OHLCV_RATE_LIMIT_MS=${US_DAILY_OHLCV_RATE_LIMIT_MS:-350}',
  'export US_DAILY_SNAPSHOT_CONCURRENCY=${US_DAILY_SNAPSHOT_CONCURRENCY:-2}',
  'export US_UPDATE_STEP_MAX_ATTEMPTS=${US_UPDATE_STEP_MAX_ATTEMPTS:-2}',
  'export US_UPDATE_STEP_RETRY_DELAY_SECONDS=${US_UPDATE_STEP_RETRY_DELAY_SECONDS:-300}',
  'export US_DAILY_MIN_PRICE_COVERAGE_PCT=${US_DAILY_MIN_PRICE_COVERAGE_PCT:-95}',
  'export US_DAILY_RETRY_PRICE_COVERAGE_PCT=${US_DAILY_RETRY_PRICE_COVERAGE_PCT:-95}',
  'export US_ML_STEP_MAX_ATTEMPTS=${US_ML_STEP_MAX_ATTEMPTS:-3}',
  'export US_ML_STEP_RETRY_DELAY_SECONDS=${US_ML_STEP_RETRY_DELAY_SECONDS:-300}',
  'export US_ML_DAILY_RECENT_DAYS=${US_ML_DAILY_RECENT_DAYS:-2}',
  'export US_ML_DAILY_MIN_HISTORY_DAYS=${US_ML_DAILY_MIN_HISTORY_DAYS:-220}',
  'export US_ML_DAILY_LABEL_RECENT_DAYS=${US_ML_DAILY_LABEL_RECENT_DAYS:-10}',
  'export US_ML_CONTEXT_DAILY_RECENT_DAYS=${US_ML_CONTEXT_DAILY_RECENT_DAYS:-2}',
  'export US_ML_PHYSICS_DAILY_RECENT_DAYS=${US_ML_PHYSICS_DAILY_RECENT_DAYS:-2}',
  'export US_ML_PHYSICS_DAILY_MIN_HISTORY_DAYS=${US_ML_PHYSICS_DAILY_MIN_HISTORY_DAYS:-220}',
  'export US_ML_DAILY_RL_RECENT_DAYS=${US_ML_DAILY_RL_RECENT_DAYS:-60}',
  'export US_ML_DAILY_STATUS_RECENT_DAYS=${US_ML_DAILY_STATUS_RECENT_DAYS:-60}',
  'export US_ML_DAILY_REFRESH_LABELS=${US_ML_DAILY_REFRESH_LABELS:-0}',
  'export US_ML_DAILY_REFRESH_RL=${US_ML_DAILY_REFRESH_RL:-0}',
  'export US_ML_DAILY_REFRESH_STATUS=${US_ML_DAILY_REFRESH_STATUS:-0}',
  'export US_ML_DAILY_ACCURACY_HEALTH=${US_ML_DAILY_ACCURACY_HEALTH:-0}',
  [
    JSON.stringify(process.execPath),
    `--env-file=${JSON.stringify(runtimeEnvPath)}`,
    `--env-file=${JSON.stringify(productionEnvPath)}`,
    '--import tsx scripts/update-us-latest.ts',
  ].join(' '),
].join(' && ')

const plist = launchAgentPlist(label, command, `  <key>StartCalendarInterval</key>
  <array>
${marketCloseRetrySchedule()}
  </array>
  <key>StandardOutPath</key>
  <string>${xmlEscape(logPath('us-update-latest.log'))}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(logPath('us-update-latest.err'))}</string>
  <key>RunAtLoad</key>
  <false/>`, launchAgentStorageEnvironmentXml('  '))

const plistPath = installLaunchAgent(label, plist)

console.log(`launchd registered: ${plistPath}`)
console.log(`schedule: ${US_UPDATE_SCHEDULE_TEXT}`)
console.log(`logs: ${logPath('us-update-latest.log')}`)
