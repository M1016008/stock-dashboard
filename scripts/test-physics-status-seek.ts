// 週次を速くする直し 3-2 の試験: status-evaluate の「続きの探し方」と「最新のラベルの日」が、元（aad6b3a）と同じ結果になること。
// 表の形は lib/db/migrate.ts（ticker_universe :125、ml_feature_vectors_v2 :2427、ml_short_labels :2457）と
// scripts/batch-ml-physics-status-evaluate.ts の ensureTables の写し。値は作ったもの: 問い合わせは feature_json の中身を読まないので、
// 状態が散らばるように速度・距離を変えただけ。元の問い合わせは、この試験の中にだけ残す。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createClient, type Client, type InValue } from '@libsql/client'
import { analyzePhysicsProfile, type PhysicsStatus } from '@/lib/ml/physics-analysis'
import { latestLabelDateQuery, missingStatusRowsQuery, type RowsQuery } from '@/lib/ml/physics-walkforward-rows'

if (process.env.STOCKBOARD_RUNTIME_SCOPE !== 'test' || !process.env.STOCKBOARD_DB_PATH) {
  throw new Error('Run with npm run test:physics-status-seek (the isolated test runtime)')
}
const root = process.cwd()
const runtimeDatabase = process.env.STOCKBOARD_DB_PATH
const workDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'physics-status-seek-'))
const FEATURE_SET = 'ma_physics_v4'
const OTHER_SET = 'ma_physics_v3'
const TICKERS = ['1301', '130A', '7203', '7203.T', '72030', 'AAPL', 'BRK-B', 'BRK.B', 'aapl']
const ACTIVE: Record<string, number> = { '1301': 1, '130A': 1, '7203': 1, '7203.T': 1, '72030': 0, AAPL: 1, 'BRK.B': 1, aapl: 1 } // BRK-B は一覧に無い
// scripts/batch-ml-physics-status-evaluate.ts の STATUS_TARGET の写し（元のやり方で下ごしらえを埋めるため）
const STATUS_TARGET: Record<PhysicsStatus, string> = {
  上昇加速: 'up', 上昇継続: 'up', 押し目形成: 'up', 反発準備: 'up', 過熱注意: 'down', 失速警戒: 'down', 下落加速: 'down', 見送り: 'wait', 算出待ち: 'wait',
}

// aad6b3a の batch-ml-physics-status-evaluate.ts:353-390（続き）と :443-449（最新のラベルの日）
function oldMissingStatusRowsQuery(o: { featureSet: string; startDate: string | null; endDate: string | null; cursor: { ticker: string; date: string } | null; limit: number }): RowsQuery {
  const where = ['f.feature_set = ?']
  const args: Array<string | number> = [o.featureSet]
  if (o.startDate) { where.push('f.date >= ?'); args.push(o.startDate) }
  if (o.endDate) { where.push('f.date <= ?'); args.push(o.endDate) }
  if (o.cursor) { where.push('(f.ticker > ? OR (f.ticker = ? AND f.date > ?))'); args.push(o.cursor.ticker, o.cursor.ticker, o.cursor.date) }
  where.push(`NOT EXISTS (SELECT 1 FROM ml_physics_feature_statuses s WHERE s.feature_set = f.feature_set AND s.ticker = f.ticker AND s.date = f.date)`)
  return {
    sql: `SELECT f.ticker, f.date, f.feature_json FROM ml_feature_vectors_v2 f INDEXED BY ml_feature_vectors_v2_feature_ticker_date_idx
      WHERE ${where.join(' AND ')} ORDER BY f.ticker ASC, f.date ASC LIMIT ?`,
    args: [...args, o.limit],
  }
}
function oldLatestLabelDateQuery(horizon: number): RowsQuery {
  return { sql: `SELECT MAX(l.date) AS date FROM ml_short_labels l INNER JOIN ticker_universe u ON u.ticker = l.ticker AND u.active = 1 WHERE l.horizon_days = ?`, args: [horizon] }
}
// 変えていない :451-465 の写し（期待する start を元のやり方で出すため）
async function oldCutoff(client: Client, horizon: number, recentDays: number, endDate: string | null): Promise<string | null> {
  const latest = endDate ?? (await client.execute(oldLatestLabelDateQuery(horizon))).rows[0]?.date as string | null
  if (!latest) return null
  const rows = await client.execute({
    sql: `SELECT MIN(date) AS date FROM (SELECT DISTINCT l.date FROM ml_short_labels l INNER JOIN ticker_universe u ON u.ticker = l.ticker AND u.active = 1
      WHERE l.horizon_days = ? AND l.date <= ? ORDER BY l.date DESC LIMIT ?)`,
    args: [horizon, latest, recentDays],
  })
  return (rows.rows[0]?.date as string | null) ?? null
}

function weekdays(): string[] {
  const days: string[] = []
  for (let t = Date.UTC(2024, 0, 2); t <= Date.UTC(2024, 2, 8); t += 86_400_000) {
    const day = new Date(t)
    if (day.getUTCDay() !== 0 && day.getUTCDay() !== 6) days.push(day.toISOString().slice(0, 10))
  }
  return days
}
const DAYS = weekdays()

function profileJson(seed: number): string {
  if (seed === 17) return '{broken'
  if (seed === 23) return '{}'
  const r = (k: number) => ((seed * 9301 + k * 49297) % 233280) / 233280
  const s = (k: number, span: number) => Number(((r(k) - 0.5) * span).toFixed(3))
  return JSON.stringify({
    maOrder: r(1) > 0.5 ? '5日>25日>75日>200日' : '200日>75日>25日>5日',
    velocities: { sma5: { d5: s(2, 5) }, sma25: { d5: s(3, 2) }, sma75: { d10: s(4, 2) }, sma200: { d10: s(5, 1) } },
    accelerations: { sma5: { d5: s(6, 1) }, sma25: { d5: s(7, 0.5) } },
    gaps: { sma5To25Pct: s(8, 30), sma25To75Pct: s(9, 20), sma75To200Pct: s(10, 20) },
    gapVelocity: { sma5To25D5: s(11, 2), sma25To75D5: s(12, 2) },
    pricePosition: { sma5: s(13, 8), sma25: s(14, 16) },
    distanceToRecentHighPct: s(15, 20),
    ...(seed === 31 ? { note: 'x'.repeat(200_000) } : {}),
  })
}

async function buildFixture(file: string): Promise<void> {
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(file + suffix, { force: true })
  const client = createClient({ url: `file:${file}` })
  const statements: Array<string | { sql: string; args: InValue[] }> = [
    `CREATE TABLE ticker_universe (ticker TEXT PRIMARY KEY, name TEXT, active INTEGER NOT NULL DEFAULT 1, added_at INTEGER NOT NULL DEFAULT (unixepoch()))`,
    `CREATE TABLE ml_feature_vectors_v2 (ticker TEXT NOT NULL, date TEXT NOT NULL, feature_set TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, stage_code TEXT,
      feature_json TEXT NOT NULL, vector_json TEXT NOT NULL, computed_at INTEGER NOT NULL DEFAULT (unixepoch()), PRIMARY KEY (ticker, date, feature_set))`,
    `CREATE INDEX ml_feature_vectors_v2_date_idx ON ml_feature_vectors_v2(feature_set, date)`,
    `CREATE INDEX ml_feature_vectors_v2_date_only_idx ON ml_feature_vectors_v2(date)`,
    `CREATE INDEX ml_feature_vectors_v2_ticker_date_idx ON ml_feature_vectors_v2(ticker, date)`,
    `CREATE INDEX ml_feature_vectors_v2_feature_ticker_date_idx ON ml_feature_vectors_v2(feature_set, ticker, date)`,
    `CREATE TABLE ml_short_labels (ticker TEXT NOT NULL, date TEXT NOT NULL, horizon_days INTEGER NOT NULL, return_pct REAL, max_return_pct REAL, min_return_pct REAL,
      up_label INTEGER NOT NULL DEFAULT 0, down_label INTEGER NOT NULL DEFAULT 0, wait_label INTEGER NOT NULL DEFAULT 0, reward_long REAL, reward_short REAL, reward_wait REAL,
      label_json TEXT NOT NULL, computed_at INTEGER NOT NULL DEFAULT (unixepoch()), PRIMARY KEY (ticker, date, horizon_days))`,
    `CREATE INDEX ml_short_labels_date_idx ON ml_short_labels(date, horizon_days)`,
    `CREATE INDEX ml_short_labels_horizon_idx ON ml_short_labels(horizon_days, date)`,
    `CREATE INDEX ml_short_labels_horizon_date_ticker_idx ON ml_short_labels(horizon_days, date, ticker)`,
    `CREATE TABLE ml_physics_feature_statuses (feature_set TEXT NOT NULL, ticker TEXT NOT NULL, date TEXT NOT NULL, status_label TEXT NOT NULL,
      target_direction TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT (unixepoch()), PRIMARY KEY (feature_set, ticker, date))`,
  ]
  for (const [ticker, active] of Object.entries(ACTIVE)) statements.push({ sql: `INSERT INTO ticker_universe (ticker, active) VALUES (?, ?)`, args: [ticker, active] })
  let seed = 0
  TICKERS.forEach((ticker, ti) => {
    DAYS.forEach((date, di) => {
      if ((ti * 7 + di) % 11 === 0) return // 銘柄ごとに穴
      seed += 1
      const json = profileJson(seed)
      statements.push({ sql: `INSERT INTO ml_feature_vectors_v2 (ticker, date, feature_set, feature_json, vector_json) VALUES (?, ?, ?, ?, '[]')`, args: [ticker, date, FEATURE_SET, json] })
      if (di % 3 === 0) {
        statements.push({ sql: `INSERT INTO ml_feature_vectors_v2 (ticker, date, feature_set, feature_json, vector_json) VALUES (?, ?, ?, ?, '[]')`, args: [ticker, date, OTHER_SET, json] })
        statements.push({ sql: `INSERT INTO ml_physics_feature_statuses VALUES (?, ?, ?, '見送り', 'wait', 0)`, args: [OTHER_SET, ticker, date] })
      }
      // 先に入っている状態: 1301 は全部、AAPL は最後の日だけ欠け、ほかは 2 つに 1 つ
      const cached = ticker === '1301' || (ticker === 'AAPL' ? di !== DAYS.length - 1 : (ti + di) % 2 !== 0)
      if (cached) statements.push({ sql: `INSERT INTO ml_physics_feature_statuses VALUES (?, ?, ?, '見送り', 'wait', 0)`, args: [FEATURE_SET, ticker, date] })
      for (const horizon of [5, 10]) {
        if (di >= DAYS.length - horizon && !(horizon === 5 && di === DAYS.length - 1 && (ticker === '72030' || ticker === 'BRK-B'))) continue
        const r = ((seed * 7919 + horizon * 104729) % 1000) / 100 - 5
        statements.push({
          sql: `INSERT INTO ml_short_labels (ticker, date, horizon_days, return_pct, max_return_pct, min_return_pct, up_label, down_label, wait_label, reward_long, reward_short, reward_wait, label_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}')`,
          args: [ticker, date, horizon, r, Math.abs(r) + 1, -Math.abs(r) - 1, r > 1 ? 1 : 0, r < -1 ? 1 : 0, Math.abs(r) <= 1 ? 1 : 0, r, -r, 0],
        })
      }
    })
  })
  await client.batch(statements, 'write')
  client.close()
}

type Page = Array<[string, string, string]>
async function cachePages(file: string, queryFor: (cursor: { ticker: string; date: string } | null) => RowsQuery, limit: number, insert: boolean): Promise<{ pages: Page[]; statuses: unknown[] }> {
  const client = createClient({ url: `file:${file}` })
  const pages: Page[] = []
  let cursor: { ticker: string; date: string } | null = null
  for (;;) { // scripts/batch-ml-physics-status-evaluate.ts の populateStatusCache と同じ回し方
    const rows: Page = (await client.execute(queryFor(cursor))).rows.map((row) => [String(row.ticker), String(row.date), String(row.feature_json)] as [string, string, string])
    if (rows.length === 0) break
    pages.push(rows)
    if (insert) {
      await client.batch(rows.map(([ticker, date, json]) => {
        let profile = null
        try { profile = JSON.parse(json) } catch { profile = null }
        const status = analyzePhysicsProfile(profile).physicsStatus
        return { sql: `INSERT OR IGNORE INTO ml_physics_feature_statuses (feature_set, ticker, date, status_label, target_direction, created_at) VALUES (?, ?, ?, ?, ?, unixepoch())`, args: [FEATURE_SET, ticker, date, status, STATUS_TARGET[status]] }
      }), 'write')
    }
    const last: [string, string, string] = rows[rows.length - 1]
    cursor = { ticker: last[0], date: last[1] }
    if (rows.length < limit) break
  }
  const statuses = (await client.execute(`SELECT feature_set, ticker, date, status_label, target_direction FROM ml_physics_feature_statuses ORDER BY 1, 2, 3`)).rows.map((row) => ({ ...row }))
  client.close()
  return { pages, statuses }
}

async function testPaging(): Promise<number> {
  const oldFile = path.join(workDirectory, 'old.db')
  const newFile = path.join(workDirectory, 'new.db')
  let cases = 0
  for (const limit of [11, 37, 100]) {
    for (const [startDate, endDate] of [[null, null], ['2024-01-10', null], [null, '2024-02-29'], ['2024-02-29', '2024-02-29']] as const) {
      for (const insert of [true, false]) {
        await buildFixture(oldFile)
        await buildFixture(newFile)
        const options = { featureSet: FEATURE_SET, startDate, endDate, limit }
        const before = await cachePages(oldFile, (cursor) => oldMissingStatusRowsQuery({ ...options, cursor }), limit, insert)
        const after = await cachePages(newFile, (cursor) => missingStatusRowsQuery({ ...options, cursor }), limit, insert)
        assert.deepStrictEqual(after.pages, before.pages, `pages limit=${limit} start=${startDate} end=${endDate} insert=${insert}`)
        assert.deepStrictEqual(after.statuses, before.statuses)
        assert.ok(before.pages.length >= 1)
        if (limit === 11 && !startDate && !endDate) assert.ok(before.pages.length > 10, 'many pages, so the cursor crosses tickers')
        cases += 1
      }
    }
  }
  return cases
}

async function testLatestAndPlans(): Promise<void> {
  const file = path.join(workDirectory, 'latest.db')
  await buildFixture(file)
  const client = createClient({ url: `file:${file}` })
  const latest = async (query: RowsQuery) => ((await client.execute(query)).rows[0]?.date as string | null | undefined) ?? null
  for (const horizon of [5, 10, 20]) assert.equal(await latest(latestLabelDateQuery(horizon)), await latest(oldLatestLabelDateQuery(horizon)), `horizon ${horizon}`)
  assert.equal(await latest(latestLabelDateQuery(5)), DAYS.at(-6), 'active tickers stop 5 days early; the last day has labels only for 72030 (inactive) and BRK-B (not listed)')
  assert.equal(await latest(latestLabelDateQuery(20)), null)
  await client.execute(`UPDATE ticker_universe SET active = 0`)
  assert.equal(await latest(latestLabelDateQuery(5)), null)
  assert.equal(await latest(oldLatestLabelDateQuery(5)), null)

  const plan = async (query: RowsQuery) => (await client.execute({ sql: `EXPLAIN QUERY PLAN ${query.sql}`, args: query.args })).rows.map((row) => String(row.detail)).join(' | ')
  const cursor = { ticker: '7203', date: '2024-02-01' }
  const seek = await plan(missingStatusRowsQuery({ featureSet: FEATURE_SET, startDate: '2024-01-10', endDate: null, cursor, limit: 100 }))
  assert.match(seek, /SEARCH f USING INDEX ml_feature_vectors_v2_feature_ticker_date_idx \(feature_set=\? AND \(ticker,date\)>\(\?,\?\)\)/, seek)
  assert.doesNotMatch(seek, /TEMP B-TREE/, seek)
  const before = await plan(oldMissingStatusRowsQuery({ featureSet: FEATURE_SET, startDate: '2024-01-10', endDate: null, cursor, limit: 100 }))
  assert.doesNotMatch(before, /\(ticker,date\)/, 'the old form enters the index by ticker only')
  const latestPlan = await plan(latestLabelDateQuery(5))
  assert.match(latestPlan, /SEARCH l USING COVERING INDEX ml_short_labels_horizon_date_ticker_idx \(horizon_days=\?\)/, latestPlan)
  assert.doesNotMatch(latestPlan, /TEMP B-TREE/, latestPlan)
  client.close()
}

function runEvaluate(extra: Record<string, string>): string {
  const result = spawnSync(path.join(root, 'node_modules', '.bin', 'tsx'), ['scripts/batch-ml-physics-status-evaluate.ts'], {
    cwd: root,
    env: { ...process.env, SKIP_SCHEMA_ENSURE: '1', ML_PHYSICS_FEATURE_SET: FEATURE_SET, ML_PHYSICS_STATUS_HORIZONS: '5,10', ML_PHYSICS_STATUS_CACHE_PAGE_ROWS: '100', ...extra },
    encoding: 'utf8',
    timeout: 120_000,
    maxBuffer: 10 * 1024 * 1024,
  })
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  return result.stdout
}

async function tables(): Promise<{ statuses: unknown[]; evaluations: Array<Record<string, unknown>> }> {
  const client = createClient({ url: `file:${runtimeDatabase}` })
  const statuses = (await client.execute(`SELECT feature_set, ticker, date, status_label, target_direction FROM ml_physics_feature_statuses ORDER BY 1, 2, 3`)).rows.map((row) => ({ ...row }))
  const evaluations = (await client.execute(`SELECT * FROM ml_physics_status_evaluations ORDER BY evaluation_id`)).rows.map((row) => {
    const { created_at: _createdAt, ...rest } = { ...row } as Record<string, unknown>
    return rest
  })
  client.close()
  return { statuses, evaluations }
}

async function testWholeScript(recentDays: number, endDate: string | null): Promise<void> {
  // 新: スクリプトが下ごしらえから全部。元: 下ごしらえを元の問い合わせで埋めてから、下ごしらえを飛ばして評価だけ。
  await buildFixture(runtimeDatabase)
  const missing = (await cachePages(runtimeDatabase, (cursor) => oldMissingStatusRowsQuery({ featureSet: FEATURE_SET, startDate: null, endDate: null, cursor, limit: 100_000 }), 100_000, false)).pages.flat().length
  assert.ok(missing > 101, `more than one page of 100 is missing (${missing})`)
  await buildFixture(runtimeDatabase)
  const fixture = createClient({ url: `file:${runtimeDatabase}` })
  const expectedStarts = recentDays > 0 ? [await oldCutoff(fixture, 5, recentDays, endDate), await oldCutoff(fixture, 10, recentDays, endDate)] : [null, null]
  const env = { ML_PHYSICS_STATUS_RECENT_DAYS: String(recentDays), ...(endDate ? { ML_PHYSICS_STATUS_END_DATE: endDate } : {}) }
  fixture.close()
  const log = runEvaluate(env)
  assert.match(log, /physics status cache ready: .*batches=\d+, elapsed=\d+s/)
  const starts = [5, 10].map((horizon) => log.match(new RegExp(`physics status eval horizon=${horizon}: rows=[^,]+, start=([^,]+),`))?.[1])
  assert.deepStrictEqual(starts, expectedStarts.map((value) => value ?? '-'), log)
  const after = await tables()

  await buildFixture(runtimeDatabase)
  const startDate = expectedStarts.filter((value): value is string => value != null).sort()[0] ?? null
  await cachePages(runtimeDatabase, (cursor) => oldMissingStatusRowsQuery({ featureSet: FEATURE_SET, startDate, endDate, cursor, limit: 100 }), 100, true)
  runEvaluate({ ...env, ML_PHYSICS_STATUS_SKIP_CACHE: '1' })
  const before = await tables()
  assert.deepStrictEqual(after.statuses, before.statuses, `statuses recent=${recentDays} end=${endDate}`)
  assert.equal(new Set(after.evaluations.map((row) => row.evaluation_date)).size, 1, 'both runs on one UTC day (run again if this fails near midnight UTC)')
  assert.deepStrictEqual(after.evaluations, before.evaluations, `evaluations recent=${recentDays} end=${endDate}`)
  if (endDate) assert.ok(after.statuses.some((row) => (row as { date: string }).date > endDate), 'rows after the end date stay as they were')
  assert.ok(new Set(after.evaluations.map((row) => row.status_label)).size >= 3, 'several statuses are evaluated')
}

async function main(): Promise<void> {
  const pagingCases = await testPaging()
  await testLatestAndPlans()
  await testWholeScript(0, null)
  await testWholeScript(15, null)
  await testWholeScript(15, '2024-02-29')
  console.log(`physics status seek test OK: paging cases=${pagingCases}, latest+plans, whole script js / sql / sql with an end date`)
}

main()
  .finally(() => fs.rmSync(workDirectory, { recursive: true, force: true }))
  .catch((error) => {
    console.error(error)
    process.exit(1)
  })
