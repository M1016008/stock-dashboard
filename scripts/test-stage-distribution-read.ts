// 6 ステージの分布を読む部分（lib/server/stage-distribution.ts・/api/stage-distribution・ホームの区切り）を、
// 隔離した試験環境の DB（run-isolated-runtime.ts test が作る一時フォルダ）の合成データで確かめる。本番の DB は開かない。
// 行の形は PR-1 の表（lib/stage-distribution.ts の DDL）、batch_runs の job_type と status は batch-stage-distribution.ts と同じ。
import './lib/require-isolated-test-db'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { NextRequest } from 'next/server'
import { execAll, execRun } from '@/lib/db/client'
import { assertIsolatedRuntimeEnvironment } from '@/lib/runtime/isolation'
import { STAGE_DISTRIBUTION_AXES, STAGE_DISTRIBUTION_BASIS } from '@/lib/stage-distribution'
import {
  getStageDistributionSnapshot,
  isStageDistributionDate,
  stageDistributionWeekStart,
} from '@/lib/server/stage-distribution'
import { stageShares } from '@/components/dashboard/StageDistributionView'
import { GET } from '@/app/api/stage-distribution/route'
import { mergeSectionOrder } from '@/components/dashboard/DashboardWorkspace'

// 表を消す・batch_runs に書くので、隔離の試験環境（launcher が USE_LOCAL_DB=1・一時フォルダの DB・Turso なしを固定する）
// でだけ動かす。直に動かしたときは、DB に触る前にここで止まる。
if (assertIsolatedRuntimeEnvironment() !== 'test' || !process.env.STOCKBOARD_DB_PATH?.includes('stockboard-test-')) {
  throw new Error('run this test through `npm run test:stage-distribution-read` (isolated test runtime)')
}

function pureChecks(): void {
  for (const value of ['2026-12-24', '2024-02-29']) assert.equal(isStageDistributionDate(value), true, value)
  for (const value of ['2026-02-30', '2025-02-29', '2026-1-05', '20261224', '2026-12-24T00:00:00Z', '']) {
    assert.equal(isStageDistributionDate(value), false, value)
  }
  // 月曜はその日、日曜は前の月曜、年をまたぐ週も
  assert.equal(stageDistributionWeekStart('2026-12-21'), '2026-12-21')
  assert.equal(stageDistributionWeekStart('2026-12-24'), '2026-12-21')
  assert.equal(stageDistributionWeekStart('2026-12-27'), '2026-12-21')
  assert.equal(stageDistributionWeekStart('2027-01-01'), '2026-12-28')
  // 割合は決まる銘柄（total − unknown）が分母
  const shares = stageShares({ date: 'x', total: 10, stages: [4, 2, 0, 2, 0, 0], unknown: 2, excluded: 5 })!
  assert.deepEqual(shares.map((value) => Math.round(value * 10) / 10), [50, 25, 0, 25, 0, 0])
  assert.equal(stageShares({ date: 'x', total: 3, stages: [0, 0, 0, 0, 0, 0], unknown: 3, excluded: 0 }), null)
  // 保存した並びに無い新しいセクションは、既定で 1 つ前のセクションの後に入る（末尾ではない）
  const defaults = ['momentum', 'stage-distribution', 'signals', 'trade-overview', 'events']
  assert.deepEqual(mergeSectionOrder(['events', 'momentum', 'signals', 'trade-overview'], defaults),
    ['events', 'momentum', 'stage-distribution', 'signals', 'trade-overview'])
  assert.deepEqual(mergeSectionOrder(['signals', 'events', 'trade-overview'], defaults),
    ['momentum', 'stage-distribution', 'signals', 'events', 'trade-overview'])
  assert.deepEqual(mergeSectionOrder([], defaults), defaults)
  assert.deepEqual(mergeSectionOrder(['signals', 'signals', 'old-id', 'momentum'], ['momentum', 'stage-distribution', 'signals']),
    ['signals', 'momentum', 'stage-distribution'])
  // 過去日表示（3 つだけ）でも同じ
  assert.deepEqual(mergeSectionOrder(['signals', 'momentum'], ['momentum', 'stage-distribution', 'signals']), ['signals', 'momentum', 'stage-distribution'])
}

const DATES = ['2026-12-18', '2026-12-21', '2026-12-22', '2026-12-24'] // 金・月・火・木（12/23 は無い日）

async function insertRows(date: string, options: { basis?: string; skipAxis?: string } = {}): Promise<void> {
  const offset = DATES.indexOf(date) + 1
  for (const [axisIndex, { key }] of STAGE_DISTRIBUTION_AXES.entries()) {
    if (key === options.skipAxis) continue
    const stages = [10 * offset + axisIndex, 20, 30, 40, 50, 60]
    const unknown = 5
    const total = stages.reduce((sum, value) => sum + value, 0) + unknown
    for (const [taxonomy, groupKey] of [['all', 'all'], ['sector33', '3650']]) {
      await execRun(
        `INSERT OR REPLACE INTO stage_distribution_daily
           (market, date, axis, taxonomy, group_key, total, s1, s2, s3, s4, s5, s6, unknown, excluded, basis)
         VALUES ('JP', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [date, key, taxonomy, groupKey, taxonomy === 'all' ? total : 1, ...stages, unknown, 7, options.basis ?? STAGE_DISTRIBUTION_BASIS],
      )
    }
  }
}

async function backfillRun(status: string): Promise<number> {
  const rows = await execAll<{ id: number }>(
    `INSERT INTO batch_runs (job_type, started_at, status) VALUES ('stage_distribution_backfill', unixepoch(), ?) RETURNING id`, [status])
  return Number(rows[0].id)
}

async function api(query: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await GET(new NextRequest(`http://localhost/api/stage-distribution${query}`))
  assert.equal(response.headers.get('cache-control'), 'no-store')
  return { status: response.status, body: await response.json() as Record<string, unknown> }
}

async function dbChecks(): Promise<void> {
  // 過去分がまだ（batch_runs に行が無い）→ 表があっても出さない
  for (const date of DATES) await insertRows(date)
  assert.deepEqual(await getStageDistributionSnapshot({ market: 'JP', date: null }), { status: 'not_ready', market: 'JP', reason: 'backfill_pending' })
  // 最後の過去分が failed・running のときも出さない
  await backfillRun('success')
  const failed = await backfillRun('failed')
  assert.equal((await getStageDistributionSnapshot({ market: 'JP', date: null })).status, 'not_ready')
  await execRun(`DELETE FROM batch_runs WHERE id = ?`, [failed])
  const running = await backfillRun('running')
  assert.equal((await getStageDistributionSnapshot({ market: 'JP', date: null })).status, 'not_ready')
  await execRun(`DELETE FROM batch_runs WHERE id = ?`, [running])
  // 最後の過去分の行は 1 回探した後も、status を毎回読み直す（ほかの処理の行が後ろに増えても、running → failed に変わっても）
  const later = await backfillRun('running')
  await execRun(`INSERT INTO batch_runs (job_type, started_at, status) VALUES ('snapshot_compute', unixepoch(), 'success'), ('stage_distribution', unixepoch(), 'success')`)
  assert.equal((await getStageDistributionSnapshot({ market: 'JP', date: null })).status, 'not_ready')
  await execRun(`UPDATE batch_runs SET status = 'success' WHERE id = ?`, [later])
  assert.equal((await getStageDistributionSnapshot({ market: 'JP', date: null })).status, 'ok')
  await execRun(`UPDATE batch_runs SET status = 'failed' WHERE id = ?`, [later])
  assert.equal((await getStageDistributionSnapshot({ market: 'JP', date: null })).status, 'not_ready')
  await execRun(`DELETE FROM batch_runs WHERE id = ?`, [later]) // 消えたら探し直して、前の success に戻る

  // いちばん新しい日・前日・先週末（前の週の最後の営業日）
  const latest = await getStageDistributionSnapshot({ market: 'JP', date: null })
  assert.equal(latest.status, 'ok')
  if (latest.status !== 'ok') return
  assert.deepEqual([latest.date, latest.previousDayDate, latest.previousWeekDate], ['2026-12-24', '2026-12-22', '2026-12-18'])
  assert.deepEqual(latest.axes.map((item) => item.axis), ['DA', 'DB', 'WA', 'WB', 'MA', 'MB'])
  const wb = latest.axes.find((item) => item.axis === 'WB')!
  // 市場全体の行だけを読む（33 業種の行は total が 1）。s1 は日（4 番目 → 40）＋線の番号（WB → 3）
  assert.deepEqual(wb.current, { date: '2026-12-24', total: 43 + 200 + 5, stages: [43, 20, 30, 40, 50, 60], unknown: 5, excluded: 7 })
  assert.equal(wb.previousDay?.stages[0], 33)
  assert.equal(wb.previousWeek?.stages[0], 13)

  // 無い日（12/23）は前の営業日。月曜は前日も先週末も前の金曜
  const holiday = await getStageDistributionSnapshot({ market: 'JP', date: '2026-12-23' })
  assert.ok(holiday.status === 'ok' && holiday.date === '2026-12-22' && holiday.previousDayDate === '2026-12-21' && holiday.previousWeekDate === '2026-12-18')
  const monday = await getStageDistributionSnapshot({ market: 'JP', date: '2026-12-21' })
  assert.ok(monday.status === 'ok' && monday.previousDayDate === '2026-12-18' && monday.previousWeekDate === '2026-12-18')
  // いちばん古い日は前日・先週末が無い
  const first = await getStageDistributionSnapshot({ market: 'JP', date: '2026-12-18' })
  assert.ok(first.status === 'ok' && first.previousDayDate === null && first.axes[0].previousDay === null && first.axes[0].previousWeek === null)
  // その日までに行が無い
  assert.deepEqual(await getStageDistributionSnapshot({ market: 'JP', date: '2026-12-01' }), { status: 'no_data', market: 'JP', requestedDate: '2026-12-01' })

  // API: 問い合わせの検査
  for (const [query, error, param] of [
    ['?foo=1', 'unknown_param', 'foo'],
    ['?date=2026-12-24&date=2026-12-22', 'duplicate_param', 'date'],
    ['?market=US', 'invalid_market', 'market'],
    ['?market=jp', 'invalid_market', 'market'],
    ['?date=2026-02-30', 'invalid_date', 'date'],
    ['?date=', 'invalid_date', 'date'],
    ['?axis=XA', 'invalid_axis', 'axis'],
  ] as const) {
    assert.deepEqual(await api(query), { status: 400, body: { error, param } }, query)
  }
  const all = await api('?market=JP&date=2026-12-24')
  assert.equal(all.status, 200)
  assert.equal((all.body.axes as unknown[]).length, 6)
  const one = await api('?axis=MA')
  assert.equal(one.status, 200)
  assert.deepEqual((one.body.axes as { axis: string }[]).map((item) => item.axis), ['MA'])
  assert.equal(one.body.date, '2026-12-24')

  // 数え方の版が違う行が混ざる → 出さない
  await insertRows('2026-12-22', { basis: 'old_basis' })
  assert.deepEqual(await getStageDistributionSnapshot({ market: 'JP', date: null }), { status: 'not_ready', market: 'JP', reason: 'basis_mismatch' })
  await insertRows('2026-12-22')
  // その日の線が欠けている → 前の日に戻らずに出さない（日足 A が欠けても、ほかの線が欠けても）
  for (const axis of ['DA', 'MB']) {
    await insertRows('2026-12-24')
    await execRun(`DELETE FROM stage_distribution_daily WHERE date = '2026-12-24' AND axis = ?`, [axis])
    assert.deepEqual(await getStageDistributionSnapshot({ market: 'JP', date: null }), { status: 'not_ready', market: 'JP', reason: 'incomplete' }, axis)
  }

  // 表が無い（本番で過去分を流す前）→ not_ready。API も 200
  await execRun(`DROP TABLE stage_distribution_daily`)
  assert.deepEqual(await getStageDistributionSnapshot({ market: 'JP', date: null }), { status: 'not_ready', market: 'JP', reason: 'no_table' })
  assert.deepEqual(await api(''), { status: 200, body: { status: 'not_ready', market: 'JP', reason: 'no_table' } })
  // 表はあるが読めない（列が足りないなど）→ API は 500
  await execRun(`CREATE TABLE stage_distribution_daily (market TEXT, date TEXT, axis TEXT, taxonomy TEXT, group_key TEXT)`)
  await execRun(`INSERT INTO stage_distribution_daily VALUES ('JP', '2026-12-24', 'DA', 'all', 'all')`)
  const originalError = console.error
  console.error = () => {}
  try {
    assert.deepEqual(await api(''), { status: 500, body: { error: 'stage_distribution_unavailable' } })
  } finally {
    console.error = originalError
  }
}

function sourceChecks(): void {
  const page = readFileSync('app/page.tsx', 'utf8')
  // 最新・過去日の両方で、市場マップの次に置く
  assert.match(page, /sections=\{\[momentumSection, stageDistributionSection, indexBreakdownSection, signalsSection\]\}/)
  assert.match(page, /momentumSection,\n\s+stageDistributionSection,\n\s+indexBreakdownSection,\n\s+signalsSection,/)
  assert.match(page, /<StageDistributionSection\s+date=\{historicalDate\}\s+expectedDate=\{resolvedDate\}/)
  const pending = readFileSync('components/dashboard/DashboardHistoricalPending.tsx', 'utf8')
  assert.match(pending, /LATEST_SECTIONS[^\n]*'momentum', 'stage-distribution', 'index-breakdown', 'signals'/)
  assert.match(pending, /HISTORICAL_SECTIONS[^\n]*'momentum', 'stage-distribution', 'index-breakdown', 'signals'/)
  assert.match(readFileSync('components/dashboard/DashboardSectionFallback.tsx', 'utf8'), /case 'stage-distribution':/)
  // 過去日の帯の「この日付で表示する項目」にも入れる
  assert.match(readFileSync('components/dashboard/DashboardHistoricalBanner.tsx', 'utf8'), /const SHOWN = \[[^\]]*'6ステージの分布'/)
  // 過去分の job_type は 1 か所で決める（読む側と作る側で食い違わない）
  const batch = readFileSync('scripts/batch-stage-distribution.ts', 'utf8')
  assert.match(batch, /const BACKFILL_JOB_TYPE = STAGE_DISTRIBUTION_BACKFILL_JOB_TYPE/)
  assert.doesNotMatch(batch, /'stage_distribution_backfill'/)
  // 分布の行は索引の 5 つの列（市場・区分・グループ・線・日）をすべて決めて読む
  assert.match(readFileSync('lib/server/stage-distribution.ts', 'utf8'), /AND axis IN \(\$\{axisKeys\.map/)
  const route = readFileSync('app/api/stage-distribution/route.ts', 'utf8')
  for (const config of ["dynamic = 'force-dynamic'", 'revalidate = 0', "fetchCache = 'force-no-store'"]) assert.ok(route.includes(config), config)
}

async function main(): Promise<void> {
  pureChecks()
  await dbChecks()
  sourceChecks()
  console.log('stage distribution read: PASS')
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
