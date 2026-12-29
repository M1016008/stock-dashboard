// 週次を速くする直し 3-2 の試験: status-evaluate の「続きの探し方」と「最新のラベルの日」が、元（aad6b3a）と同じ結果になること。
// 小さな DB は scripts/lib/physics-walkforward-fixture.ts（表の形は lib/db/migrate.ts の写し、値は作ったもの）。
// 元の問い合わせは、この試験の中にだけ残す。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createClient, type Client } from '@libsql/client'
import { analyzePhysicsProfile, type PhysicsStatus } from '@/lib/ml/physics-analysis'
import { latestLabelDateQuery, missingStatusRowsQuery, type RowsQuery } from '@/lib/ml/physics-walkforward-rows'
import { assertIsolatedRuntimeEnvironment } from '@/lib/runtime/isolation'
import { buildPhysicsFixture, FIXTURE_FEATURE_SET as FEATURE_SET, weekdays } from './lib/physics-walkforward-fixture'

if (assertIsolatedRuntimeEnvironment() !== 'test' || !process.env.STOCKBOARD_DB_PATH?.includes('stockboard-test-')) {
  throw new Error('Run with npm run test:physics-status-seek (the isolated test runtime)')
}
const root = process.cwd()
const runtimeDatabase = process.env.STOCKBOARD_DB_PATH
const workDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'physics-status-seek-'))
const DAYS = weekdays('2024-01-02', '2024-03-08') // うるう日 2024-02-29 を含む
const buildFixture = (file: string) => buildPhysicsFixture(file, DAYS)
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

// The fixture deletes the file it is given, so it refuses a path that leaves the isolated root through a symbolic link.
// The probe name is new, so nothing outside the root could be deleted even if the refusal failed.
async function testFixtureRefusesOutside(): Promise<void> {
  const link = path.join(workDirectory, 'outside')
  fs.symlinkSync(path.dirname(fs.realpathSync(process.env.STOCKBOARD_ISOLATION_ROOT ?? '')), link)
  const probe = path.join(link, `physics-fixture-probe-${process.pid}-${Date.now()}.db`)
  await assert.rejects(buildFixture(probe), /physics fixture refuses/)
  assert.equal(fs.existsSync(probe), false)
}

async function main(): Promise<void> {
  await testFixtureRefusesOutside()
  const pagingCases = await testPaging()
  await testLatestAndPlans()
  await testWholeScript(0, null)
  await testWholeScript(15, null)
  await testWholeScript(15, '2024-02-29')
  console.log(`physics status seek test OK: fixture refuses a link outside, paging cases=${pagingCases}, latest+plans, whole script js / sql / sql with an end date`)
}

main()
  .finally(() => fs.rmSync(workDirectory, { recursive: true, force: true }))
  .catch((error) => {
    console.error(error)
    process.exit(1)
  })
