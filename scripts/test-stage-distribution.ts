// その日の 6 ステージの分布（lib/stage-distribution.ts・scripts/batch-stage-distribution.ts）を、一時フォルダの合成データで
// 確かめる（本番の DB は開かない）。業種のコード（3650 電気機器・7050 銀行業・5150 空運業・9999 その他・コード無し）と
// 除く銘柄 1663 は、12/14 の SSD の写しの読み取り（報告フォルダ backup-20261213/ssd-read-20261220-m0/a4-universe.csv）と
// lib/research/discovery-period.ts の一覧に合わせた。daily_snapshots は銘柄ごとにまとめて入れる（写しの並び（計画書 4 章）と同じ）。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createClient, type Client } from '@libsql/client'
import { ensureSchema } from '@/lib/db/migrate'
import {
  STAGE_DISTRIBUTION_AXES,
  StageDistributionAccumulator,
  parseStageDistributionTaxonomies,
  type StageDistributionRow,
  type TickerClassification,
} from '@/lib/stage-distribution'

const directory = mkdtempSync(path.join(os.tmpdir(), 'stockboard-stage-distribution-'))
const dbPath = path.join(directory, 'stockboard.db')

// ─── 1. 数え方（DB を読まない部分） ───
function pureChecks(): void {
  assert.deepEqual(parseStageDistributionTaxonomies(undefined), ['sector33'])
  assert.deepEqual(parseStageDistributionTaxonomies(' class60 , sector33 ,class60'), ['sector33', 'class60'])
  assert.throws(() => parseStageDistributionTaxonomies('sector17'), /unknown stage distribution taxonomy/)

  const classifications = new Map<string, TickerClassification>([
    ['A001', { sector33: '3650', class60: 'SI・ソフトウエア開発' }],
    ['A002', { sector33: '3650', class60: null }],
    ['B001', { sector33: '7050', class60: '銀行' }],
    ['1663', { sector33: '1050', class60: null }], // 分割の補正漏れの 19 銘柄の 1 つ
    ['E001', { sector33: '9999', class60: 'ETF' }], // その他（ETF・REIT など）
    ['N001', { sector33: null, class60: null }],
  ])
  const accumulator = new StageDistributionAccumulator(['sector33', 'class60'], classifications)
  const date = '2026-01-05'
  accumulator.add(date, 'A001', [1, 2, 3, 4, 5, 6])
  accumulator.add(date, 'A002', [null, 7, 0, 4, 4, 4]) // 1〜6 以外は決まらない
  accumulator.add(date, 'B001', [1, 1, 1, 1, 1, 1])
  accumulator.add(date, '1663', [1, 1, 1, 1, 1, 1])
  accumulator.add(date, 'E001', [1, 1, 1, 1, 1, 1])
  accumulator.add(date, 'N001', [1, 1, 1, 1, 1, 1])
  accumulator.add(date, 'Z999', [1, 1, 1, 1, 1, 1]) // 分類の表に無い銘柄
  const rows = accumulator.rowsForDate('JP', date)
  const row = (taxonomy: string, groupKey: string, axis: string) => rows.find((item) => item.taxonomy === taxonomy && item.groupKey === groupKey && item.axis === axis)
  const all = row('all', 'all', 'DA')!
  assert.deepEqual([all.total, all.excluded, all.s1, all.unknown], [3, 4, 2, 1])
  assert.deepEqual([row('all', 'all', 'DB')!.s1, row('all', 'all', 'DB')!.s2, row('all', 'all', 'DB')!.unknown], [1, 1, 1])
  assert.deepEqual([row('all', 'all', 'WA')!.s3, row('all', 'all', 'WA')!.unknown], [1, 1])
  assert.deepEqual([row('all', 'all', 'MB')!.s4, row('all', 'all', 'MB')!.s6, row('all', 'all', 'MB')!.s1], [1, 1, 1])
  const electrical = row('sector33', '3650', 'DA')!
  assert.deepEqual([electrical.total, electrical.excluded, electrical.s1, electrical.unknown], [2, 0, 1, 1])
  // 除いた銘柄も、正しい業種があればその業種の excluded に入る。「その他」・コード無しの業種の行は作らない。
  assert.deepEqual([row('sector33', '1050', 'DA')!.total, row('sector33', '1050', 'DA')!.excluded], [0, 1])
  assert.equal(rows.some((item) => item.groupKey === '9999'), false)
  assert.deepEqual([row('class60', 'SI・ソフトウエア開発', 'DA')!.total, row('class60', 'ETF', 'DA')!.excluded], [1, 1])
  for (const item of rows) {
    assert.equal(item.s1 + item.s2 + item.s3 + item.s4 + item.s5 + item.s6 + item.unknown, item.total)
  }
  const sectorOnly = new StageDistributionAccumulator(['sector33'], classifications)
  sectorOnly.add(date, 'A001', [1, 2, 3, 4, 5, 6])
  assert.equal(sectorOnly.rowsForDate('JP', date).some((item) => item.taxonomy === 'class60'), false)
  assert.equal(sectorOnly.rowsForDate('JP', date).length, 2 * STAGE_DISTRIBUTION_AXES.length)

  // 試験の処理から DB の client を読み込まないように、ロックの一覧は文で確かめる（日本株の 2 つの一覧と、書き手の処理の形）。
  const updateLock = readFileSync('lib/server/update-lock.ts', 'utf8')
  for (const list of ['EXCLUSIVE_UPDATE_JOB_TYPES', 'JP_STOCKBOARD_UPDATE_JOB_TYPES']) {
    const body = updateLock.slice(updateLock.indexOf(`export const ${list} = [`), updateLock.indexOf('] as const', updateLock.indexOf(`export const ${list} = [`)))
    assert.match(body, /'stage_distribution',/, list)
  }
  assert.ok(updateLock.includes(String.raw`/scripts\/batch-stage-distribution\.(?:ts|js)\b/`))
  const refresh = readFileSync('scripts/refresh-after-ohlcv.ts', 'utf8')
  // 毎日の分は業種の集計の後に、止めない形（runRequired ではない）で、日次のロックの中から呼ぶ。
  assert.ok(refresh.indexOf("runScript('scripts/batch-stage-distribution.ts', { STAGE_DISTRIBUTION_SKIP_LOCK: '1' })")
    > refresh.indexOf("runRequired('scripts/batch-sector-structure.ts'"))
  assert.equal(refresh.includes("runRequired('scripts/batch-stage-distribution.ts'"), false)
  // 起動できない（spawn の error）時も、後の処理を止めない（Codex #181）。
  assert.match(refresh, /runScript\('scripts\/batch-stage-distribution\.ts', \{ STAGE_DISTRIBUTION_SKIP_LOCK: '1' \}\)\s*\.catch\(/)
}

// ─── 2. 一時フォルダの DB で、毎日の分と過去分 ───
function weekdays(start: string, count: number): string[] {
  const dates: string[] = []
  const day = new Date(`${start}T00:00:00Z`)
  while (dates.length < count) {
    if (day.getUTCDay() !== 0 && day.getUTCDay() !== 6) dates.push(day.toISOString().slice(0, 10))
    day.setUTCDate(day.getUTCDate() + 1)
  }
  return dates
}

const DATES = [...weekdays('2025-12-22', 4), ...weekdays('2026-01-05', 12)] // 年をまたぐ（年ごとに書く）
const TICKERS: Array<{ ticker: string; sector33: string | null; class60: string | null; universe: 'tu' | 'hu' | 'none' }> = [
  { ticker: 'A001', sector33: '3650', class60: 'SI・ソフトウエア開発', universe: 'tu' },
  { ticker: 'A002', sector33: '3650', class60: 'SI・ソフトウエア開発', universe: 'tu' },
  { ticker: 'B001', sector33: '7050', class60: '銀行', universe: 'tu' },
  { ticker: 'C001', sector33: '5150', class60: null, universe: 'tu' }, // 後で業種を替えて、区分の行が消えることを見る
  { ticker: 'H001', sector33: '7050', class60: null, universe: 'hu' }, // 上場廃止（historical_universe にだけある）
  { ticker: '1663', sector33: '1050', class60: null, universe: 'tu' },
  { ticker: 'E001', sector33: '9999', class60: null, universe: 'tu' },
  { ticker: 'N001', sector33: null, class60: null, universe: 'tu' },
]
const stageFor = (tickerIndex: number, dateIndex: number, axisIndex: number): number | null => {
  const value = (tickerIndex * 7 + dateIndex * 3 + axisIndex * 5) % 8 // 0 と 7 は決まらない（0 は NULL として入れる）
  return value === 0 ? null : value
}

function run(args: string[], extraEnv: Record<string, string> = {}, expectedStatus = 0): string {
  const result = spawnSync('./node_modules/.bin/tsx', ['scripts/batch-stage-distribution.ts', ...args], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      TURSO_DATABASE_URL: '', TURSO_AUTH_TOKEN: '',
      USE_LOCAL_DB: '1', EXTERNAL_STORAGE_REQUIRED: 'false', STOCKBOARD_DB_PATH: dbPath,
      STAGE_DISTRIBUTION_MAX_MBPS: '0', STAGE_DISTRIBUTION_CHUNK_ROWS: '7',
      ...extraEnv,
    },
    encoding: 'utf8', timeout: 180_000, maxBuffer: 16 * 1024 * 1024,
  })
  assert.equal(result.status, expectedStatus, `${args.join(' ')}\n${result.stdout}\n${result.stderr}`)
  return result.stdout + result.stderr
}

type Stored = StageDistributionRow & { group_key: string; basis: string }
async function stored(client: Client): Promise<string[]> {
  const rows = (await client.execute(`SELECT * FROM stage_distribution_daily`)).rows as unknown as Stored[]
  return rows.map((row) => [row.market, row.date, row.axis, row.taxonomy, row.group_key, row.total, row.s1, row.s2, row.s3, row.s4, row.s5, row.s6, row.unknown, row.excluded, row.basis].join('|')).sort()
}

// 答え: 作る処理とは別に、SQL で直接数える（12/20 の手順 0 の a3 と同じ形。業種は ticker_universe を先に、除く銘柄も同じ決まり）。
async function expected(client: Client, taxonomies: string[]): Promise<string[]> {
  const axes = STAGE_DISTRIBUTION_AXES
  const groupings = [
    { taxonomy: 'all', key: `'all'` },
    ...(taxonomies.includes('sector33') ? [{ taxonomy: 'sector33', key: `CASE WHEN sector33 IS NULL OR sector33 = '' OR sector33 = '9999' THEN NULL ELSE sector33 END` }] : []),
    ...(taxonomies.includes('class60') ? [{ taxonomy: 'class60', key: `NULLIF(class60, '')` }] : []),
  ]
  const lines: string[] = []
  for (const grouping of groupings) {
    for (const [axisIndex, axis] of axes.entries()) {
      const stage = `stage${axisIndex}`
      const result = await client.execute(`
        WITH s AS (
          SELECT d.date, d.ticker, ${axes.map((item, index) => `d.${item.column} AS stage${index}`).join(', ')},
                 COALESCE(tu.sector33_code, hu.sector33_code) AS sector33, sc.major_category AS class60
          FROM daily_snapshots AS d
          LEFT JOIN ticker_universe AS tu ON tu.ticker = d.ticker
          LEFT JOIN historical_universe AS hu ON hu.ticker = d.ticker
          LEFT JOIN stock_classification AS sc ON sc.ticker = d.ticker
        ), g AS (
          SELECT *, ${grouping.key} AS group_key,
                 (ticker = '1663' OR sector33 IS NULL OR sector33 = '' OR sector33 = '9999') AS excluded
          FROM s
        )
        SELECT date, group_key,
               SUM(NOT excluded) AS total,
               ${[1, 2, 3, 4, 5, 6].map((value) => `SUM(NOT excluded AND ${stage} IS ${value}) AS s${value}`).join(', ')},
               SUM(NOT excluded AND (${stage} IS NULL OR ${stage} NOT BETWEEN 1 AND 6) IS 1) AS unknown,
               SUM(excluded) AS excluded
        FROM g WHERE group_key IS NOT NULL
        GROUP BY date, group_key`)
      for (const row of result.rows as unknown as Array<Record<string, number | string>>) {
        lines.push(['JP', row.date, axis.key, grouping.taxonomy, row.group_key, row.total, row.s1, row.s2, row.s3, row.s4, row.s5, row.s6, row.unknown, row.excluded, 'current_classification_v1'].join('|'))
      }
    }
  }
  return lines.sort()
}

async function dbChecks(): Promise<void> {
  const client = createClient({ url: `file:${dbPath}` })
  await ensureSchema(client)
  for (const item of TICKERS) {
    if (item.universe === 'tu') {
      await client.execute({ sql: `INSERT INTO ticker_universe (ticker, name, active, sector33_code) VALUES (?, ?, 1, ?)`, args: [item.ticker, item.ticker, item.sector33] })
    } else if (item.universe === 'hu') {
      await client.execute({
        sql: `INSERT INTO historical_universe (ticker, name, first_trade_date, last_trade_date, latest_ohlcv_date, status, sector33_code) VALUES (?, ?, ?, ?, ?, 'delisted', ?)`,
        args: [item.ticker, item.ticker, DATES[0], DATES[5], DATES[5], item.sector33],
      })
    }
    if (item.class60) await client.execute({ sql: `INSERT INTO stock_classification (ticker, major_category, sub_industry) VALUES (?, ?, '-')`, args: [item.ticker, item.class60] })
  }
  // 銘柄ごとにまとめて入れる（行の番号の順は日付の順と違う）。上場廃止の H001 は 6 日目まで。
  for (const [tickerIndex, item] of TICKERS.entries()) {
    const dates = item.universe === 'hu' ? DATES.slice(0, 6) : DATES
    for (const [dateIndex, date] of dates.entries()) {
      const stages = STAGE_DISTRIBUTION_AXES.map((_, axisIndex) => stageFor(tickerIndex, dateIndex, axisIndex))
      await client.execute({
        sql: `INSERT INTO daily_snapshots (ticker, date, ${STAGE_DISTRIBUTION_AXES.map((axis) => axis.column).join(', ')}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [item.ticker, date, ...stages],
      })
    }
  }

  // 過去分の前は、毎日の分は表に触れない。本番の最初の配置（表も過去分の記録も無い）でも、表を作らずに終わる（Codex #181）。
  await client.execute(`DROP TABLE stage_distribution_daily`)
  assert.match(run([], { SKIP_SCHEMA_ENSURE: '1' }), /backfill has not finished yet \(latest: none\)/) // 本番は migrate が動かない
  assert.equal((await client.execute(`SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'stage_distribution_daily'`)).rows[0].n, 0)

  // 過去分: 7 行ずつ読んでも（年をまたいでも）、SQL で直接数えた答えと同じ。
  const backfillOut = run(['--backfill'], { SKIP_SCHEMA_ENSURE: '1' }) // 表は過去分が作る（本番と同じく migrate なし）
  assert.match(backfillOut, /wrote 2025 \(4 dates\)/)
  assert.match(backfillOut, /wrote 2026 \(12 dates\)/)
  const first = await stored(client)
  assert.deepEqual(first, await expected(client, ['sector33']))
  assert.ok(first.length > 0)
  // JSON から入れても、業種のコードは文字、数は整数で入る（画面は group_key = '1050' で読む）。
  const types = (await client.execute(`SELECT DISTINCT typeof(group_key) AS g, typeof(total) AS t, typeof(s6) AS s, typeof(excluded) AS e FROM stage_distribution_daily`)).rows
  assert.deepEqual(types.map((row) => [row.g, row.t, row.s, row.e]), [['text', 'integer', 'integer', 'integer']])
  // 銘柄の無い区分の行は作らない（H001 の消えた後も 7050 は B001 で残る）。「その他」の行は無い。
  assert.equal(first.some((line) => line.split('|')[4] === '9999'), false)

  // もう一度流しても同じ。毎日の分は、変わった日が無ければ書かない。
  run(['--backfill'])
  assert.deepEqual(await stored(client), first)
  assert.match(run([], { STAGE_DISTRIBUTION_SKIP_LOCK: '1' }), /rewrote 0 of 10 dates/)

  // 窓の中の過去の 1 日だけ取り直しで変わると、その日だけ書き直す。
  const changedDate = DATES[DATES.length - 4]
  await client.execute({ sql: `UPDATE daily_snapshots SET daily_a_stage = 3 WHERE ticker = 'A001' AND date = ?`, args: [changedDate] })
  assert.match(run([]), new RegExp(`rewrote 1 of 10 dates \\(\\d+ rows\\): ${changedDate}`))
  assert.deepEqual(await stored(client), await expected(client, ['sector33']))

  // 業種が替わると、窓の 10 日を書き直し、無くなった区分（5150）の行は窓の中から消える（窓より前は今の分類で作った時のまま）。
  await client.execute(`UPDATE ticker_universe SET sector33_code = '3650' WHERE ticker = 'C001'`)
  assert.match(run([]), /rewrote 10 of 10 dates/)
  const afterMove = await stored(client)
  const window = new Set(DATES.slice(-10))
  assert.equal(afterMove.some((line) => line.split('|')[4] === '5150' && window.has(line.split('|')[1])), false)
  assert.equal(afterMove.some((line) => line.split('|')[4] === '5150' && !window.has(line.split('|')[1])), true)
  // 過去分を流し直すと、全部の日が今の分類になる。daily_snapshots から消えた日の行も消える。
  await client.execute({ sql: `DELETE FROM daily_snapshots WHERE date = ?`, args: [DATES[1]] })
  run(['--backfill'])
  const rebuilt = await stored(client)
  assert.deepEqual(rebuilt, await expected(client, ['sector33']))
  assert.equal(rebuilt.some((line) => line.split('|')[1] === DATES[1]), false)

  // 60 分類は、足したときだけ作る。
  run(['--backfill'], { STAGE_DISTRIBUTION_TAXONOMIES: 'sector33,class60' })
  assert.deepEqual(await stored(client), await expected(client, ['sector33', 'class60']))

  // daily_snapshots から日ごと・年ごと消えた日の行も消える。今の設定に無い分類（ここでは 60 分類）の行も消える（Codex #181）。
  const both = { STAGE_DISTRIBUTION_TAXONOMIES: 'sector33,class60' }
  await client.execute({ sql: `DELETE FROM daily_snapshots WHERE date = ?`, args: [DATES.at(-1)!] })
  assert.match(run([], { STAGE_DISTRIBUTION_SKIP_LOCK: '1' }), new RegExp(`removed 1 dates no longer in daily_snapshots: ${DATES.at(-1)}`))
  assert.deepEqual(await stored(client), await expected(client, ['sector33', 'class60']))
  assert.equal((await stored(client)).some((line) => line.split('|')[1] === DATES.at(-1)), false)
  await client.execute({ sql: `DELETE FROM daily_snapshots WHERE date = ?`, args: [DATES[6]] }) // 残る年（2026）の中の 1 日
  await client.execute(`DELETE FROM daily_snapshots WHERE date < '2026-01-01'`) // 年ごと
  run(['--backfill'])
  assert.deepEqual(await stored(client), await expected(client, ['sector33', 'class60']))
  assert.equal((await stored(client)).some((line) => line.split('|')[1] < '2026-01-01' || line.split('|')[1] === DATES[6]), false)

  // 元が空なら、過去分は前の行を残したまま失敗にする。最後の過去分が失敗の間、毎日の分は表に触れない（Codex #181）。
  const beforeEmpty = await stored(client)
  await client.execute(`DELETE FROM daily_snapshots`)
  assert.match(run(['--backfill'], both, 1), /daily_snapshots has no rows/)
  assert.deepEqual(await stored(client), beforeEmpty)
  await client.execute(`INSERT INTO daily_snapshots (ticker, date, daily_a_stage) VALUES ('A001', '2026-02-02', 1)`)
  assert.match(run([], both), /backfill has not finished yet \(latest: failed\)/)
  assert.deepEqual(await stored(client), beforeEmpty) // 新しい日（2026-02-02）も書かない
  // 最後の過去分が流れている途中（running のまま）でも、毎日の分は表に触れない。
  const fake = await client.execute(`INSERT INTO batch_runs (job_type, started_at, status) VALUES ('stage_distribution_backfill', unixepoch(), 'running') RETURNING id`)
  assert.match(run([], both), /backfill has not finished yet \(latest: running\)/)
  assert.deepEqual(await stored(client), beforeEmpty)
  await client.execute({ sql: `DELETE FROM batch_runs WHERE id = ?`, args: [Number(fake.rows[0].id)] })

  // 記録: 過去分と毎日の分が batch_runs に残る。失敗は、空の元で流した最後の過去分だけ。
  const runs = (await client.execute(`SELECT job_type, status FROM batch_runs ORDER BY id`)).rows.map((row) => `${row.job_type}:${row.status}`)
  assert.ok(runs.includes('stage_distribution_backfill:success'))
  assert.ok(runs.includes('stage_distribution:success'))
  assert.equal(runs.some((item) => item.endsWith(':running')), false)
  assert.deepEqual(runs.filter((item) => item.endsWith(':failed')), ['stage_distribution_backfill:failed'])
  assert.equal(runs.findLast((item) => item.startsWith('stage_distribution_backfill:')), 'stage_distribution_backfill:failed')
  client.close()
}

async function main(): Promise<void> {
  pureChecks()
  await dbChecks()
  console.log('stage distribution: PASS')
}

main().finally(() => rmSync(directory, { recursive: true, force: true })).catch((error) => {
  console.error(error)
  process.exitCode = 1
})
