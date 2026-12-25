// 分割で価格を取る側が全期間を取り直したとき、スナップショットと US の分析 DB も全期間を作り直す・写し直すことを、
// 一時フォルダの合成データで確かめる（本番の DB は開かない）。
// 合成データの形は、batch-us-ohlcv.ts の取り直し（分割の行があると HISTORY_FROM から調整済みの値で取り直し、
// 前の日の adj_* が分割の比で変わる）と、Tiingo の splitFactor（分割の日に比、ほかの日は 1）に合わせた。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createClient, type Client } from '@libsql/client'
import { ensureSchema } from '@/lib/db/migrate'

const directory = mkdtempSync(path.join(os.tmpdir(), 'stockboard-us-split-recopy-'))
const sourcePath = path.join(directory, 'source.db')
const targetPath = path.join(directory, 'analytics.db')

function weekdays(start: string, count: number): string[] {
  const dates: string[] = []
  const day = new Date(`${start}T00:00:00Z`)
  while (dates.length < count) {
    const weekday = day.getUTCDay()
    if (weekday !== 0 && weekday !== 6) dates.push(day.toISOString().slice(0, 10))
    day.setUTCDate(day.getUTCDate() + 1)
  }
  return dates
}

const DATES = weekdays('2026-01-05', 42)
const SPLIT_INDEX = 40
const RATIO = 10
const base = (ticker: string, index: number) => (ticker === 'SPLT' ? 100 : ticker === 'OLDB' ? 200 : 50) + index

function run(script: string, extraEnv: Record<string, string>): string {
  const result = spawnSync('./node_modules/.bin/tsx', [script], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      TURSO_DATABASE_URL: '',
      TURSO_AUTH_TOKEN: '',
      USE_LOCAL_DB: '1',
      EXTERNAL_STORAGE_REQUIRED: 'false',
      STOCKBOARD_DB_PATH: sourcePath,
      ...extraEnv,
    },
    encoding: 'utf8',
    timeout: 180_000,
    maxBuffer: 16 * 1024 * 1024,
  })
  assert.equal(result.status, 0, `${script}\n${result.stdout}\n${result.stderr}`)
  return result.stdout
}

const snapshotEnv = { TICKERS: 'SPLT,KEEP,OLDB' }
const analyticsEnv = {
  US_ANALYTICS_DB_PATH: targetPath,
  US_ANALYTICS_NATIVE_COPY: '1',
  US_ANALYTICS_ALLOW_LOCAL: '1',
  US_ANALYTICS_SYNC_RECENT_DAYS: '5',
}

async function value(client: Client, sql: string, args: Array<string | number> = []): Promise<number> {
  const result = await client.execute({ sql, args })
  return Number(Object.values(result.rows[0] ?? {})[0])
}

async function insertPrices(client: Client, ticker: string, indexes: number[], split: boolean) {
  await client.batch(indexes.map((index) => {
    const preSplitScale = base(ticker, index)
    const raw = split && index >= SPLIT_INDEX ? preSplitScale / RATIO : preSplitScale
    const adjusted = split ? preSplitScale / RATIO : preSplitScale
    return {
      sql: `INSERT INTO market_ohlcv_daily
              (market, ticker, date, open, high, low, close, adj_open, adj_high, adj_low, adj_close,
               volume, adj_volume, split_factor, source)
            VALUES ('US', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1000, 1000, ?, 'tiingo')
            ON CONFLICT(market, ticker, date) DO UPDATE SET
              open = excluded.open, high = excluded.high, low = excluded.low, close = excluded.close,
              adj_open = excluded.adj_open, adj_high = excluded.adj_high, adj_low = excluded.adj_low,
              adj_close = excluded.adj_close, split_factor = excluded.split_factor,
              imported_at = unixepoch()`,
      args: [ticker, DATES[index], raw, raw, raw, raw, adjusted, adjusted, adjusted, adjusted,
        split && index === SPLIT_INDEX ? RATIO : 1],
    }
  }), 'write')
}

async function main() {
  const source = createClient({ url: `file:${sourcePath}` })
  await ensureSchema(source)
  await source.batch(['SPLT', 'KEEP', 'OLDB'].map((ticker) => ({
    sql: `INSERT INTO market_universe (market, ticker, name, active, source) VALUES ('US', ?, ?, 1, 'test')`,
    args: [ticker, ticker],
  })), 'write')
  const before = Array.from({ length: SPLIT_INDEX }, (_, index) => index)
  await insertPrices(source, 'SPLT', before, false)
  await insertPrices(source, 'KEEP', before, false)
  // OLDB は、はじめは 20 日目からしか無い（後で、写した最初の日より前の行を取り足す）。
  await insertPrices(source, 'OLDB', before.slice(20), false)
  source.close()

  // 1 回目: ふつうに作る・写す。
  run('scripts/build-us-snapshots.ts', snapshotEnv)
  run('scripts/build-us-analytics-db.ts', analyticsEnv)
  // 変わっていない KEEP を作り直さない・写し直さないことを、値で見る目印（最初の日・窓の前の最後の日ではない日）。
  const marker = createClient({ url: `file:${sourcePath}` })
  await marker.execute({ sql: `UPDATE market_daily_snapshots SET ma_5 = 999 WHERE market = 'US' AND ticker = 'KEEP' AND date = ?`, args: [DATES[12]] })
  marker.close()
  const markerTarget = createClient({ url: `file:${targetPath}` })
  await markerTarget.execute({ sql: `UPDATE ohlcv_daily SET close = 999 WHERE ticker = 'KEEP' AND date = ?`, args: [DATES[12]] })
  markerTarget.close()

  // 分割の日: SPLT は全期間を調整済みの値で取り直す（前の日の adj_* が 1/10 になる）。KEEP は 2 日足すだけ。
  const split = createClient({ url: `file:${sourcePath}` })
  await insertPrices(split, 'SPLT', DATES.map((_, index) => index), true)
  await insertPrices(split, 'KEEP', [SPLIT_INDEX, SPLIT_INDEX + 1], false)
  await insertPrices(split, 'OLDB', [...before.slice(0, 20), SPLIT_INDEX, SPLIT_INDEX + 1], false)
  split.close()

  // 2 回目のスナップショット: SPLT だけ全期間を作り直す。
  const snapshotOutput = run('scripts/build-us-snapshots.ts', snapshotEnv)
  assert.match(snapshotOutput, /SPLT: price history changed since the last snapshot run; recomputing all snapshots/)
  assert.doesNotMatch(snapshotOutput, /KEEP: price history changed/)
  const afterSnapshots = createClient({ url: `file:${sourcePath}` })
  const expectedOldMa5 = (106 + 107 + 108 + 109 + 110) / 5 / RATIO
  const sourceOldMa5 = await value(
    afterSnapshots,
    `SELECT ma_5 FROM market_daily_snapshots WHERE market = 'US' AND ticker = 'SPLT' AND date = ?`,
    [DATES[10]],
  )
  assert.ok(Math.abs(sourceOldMa5 - expectedOldMa5) < 1e-9, `old SPLT snapshot is rebuilt on the new scale: ${sourceOldMa5}`)
  const keepOldMa5 = await value(
    afterSnapshots,
    `SELECT ma_5 FROM market_daily_snapshots WHERE market = 'US' AND ticker = 'KEEP' AND date = ?`,
    [DATES[10]],
  )
  assert.equal(keepOldMa5, (56 + 57 + 58 + 59 + 60) / 5)
  assert.equal(await value(afterSnapshots, `SELECT ma_5 FROM market_daily_snapshots WHERE market = 'US' AND ticker = 'KEEP' AND date = ?`, [DATES[12]]), 999)
  afterSnapshots.close()

  // 2 回目の写し: SPLT だけ全期間を写し直す。直近 5 日より前の行も新しい水準になる。
  const analyticsOutput = run('scripts/build-us-analytics-db.ts', analyticsEnv)
  assert.match(analyticsOutput, /source history changed for 2 copied tickers; copying their full history again \(OLDB, SPLT\)/)
  const target = createClient({ url: `file:${targetPath}` })
  assert.equal(await value(target, `SELECT close FROM ohlcv_daily WHERE ticker = 'SPLT' AND date = ?`, [DATES[0]]), 100 / RATIO)
  assert.equal(await value(target, `SELECT close FROM ohlcv_daily WHERE ticker = 'SPLT' AND date = ?`, [DATES[30]]), 130 / RATIO)
  assert.equal(await value(target, `SELECT close FROM ohlcv_daily WHERE ticker = 'KEEP' AND date = ?`, [DATES[0]]), 50)
  assert.equal(await value(target, `SELECT close FROM ohlcv_daily WHERE ticker = 'KEEP' AND date = ?`, [DATES[12]]), 999) // 写し直していない
  // 後から取り足した OLDB の早い日も写る（Codex #180）。
  assert.equal(await value(target, `SELECT close FROM ohlcv_daily WHERE ticker = 'OLDB' AND date = ?`, [DATES[0]]), 200)
  assert.equal(await value(target, `SELECT COUNT(*) FROM ohlcv_daily WHERE ticker = 'OLDB'`), 42)
  const targetOldMa5 = await value(target, `SELECT ma_5 FROM daily_snapshots WHERE ticker = 'SPLT' AND date = ?`, [DATES[10]])
  assert.ok(Math.abs(targetOldMa5 - expectedOldMa5) < 1e-9, `old SPLT analytics snapshot follows the source: ${targetOldMa5}`)
  // 前後の日のつながり: 分割の前の日と分割の日の終値の比は、段差（10 倍）でなく 1 日分の値動き。
  const jump = await value(
    target,
    `SELECT b.close / a.close FROM ohlcv_daily a JOIN ohlcv_daily b ON b.ticker = a.ticker
     WHERE a.ticker = 'SPLT' AND a.date = ? AND b.date = ?`,
    [DATES[SPLIT_INDEX - 1], DATES[SPLIT_INDEX]],
  )
  assert.ok(jump > 0.9 && jump < 1.1, `no split step in the copied series: ${jump}`)
  assert.equal(
    await value(target, `SELECT COUNT(*) FROM us_analytics_copy_state WHERE status = 'done'`),
    3,
  )
  target.close()

  // 3 回目: 何も変わっていなければ、写し直さない。
  const quietOutput = run('scripts/build-us-analytics-db.ts', analyticsEnv)
  assert.doesNotMatch(quietOutput, /source history changed/)
  const quietSnapshots = run('scripts/build-us-snapshots.ts', snapshotEnv)
  assert.doesNotMatch(quietSnapshots, /price history changed/)

  console.log('US split history recopy: PASS (snapshots and the analytics copy follow a full-history refetch; unchanged tickers are left alone)')
}

main()
  .finally(() => rmSync(directory, { recursive: true, force: true }))
  .catch((error) => {
    console.error(error)
    process.exit(1)
  })
