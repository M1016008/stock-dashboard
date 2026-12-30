// pattern_stats は、結果の期間の終わりが 2022-12-30 までの行だけで作り、19 銘柄を除く（12/20 オーナー指示）。
// 使い捨ての DB に合成の行を入れて batch-pattern-stats.ts を流し、数えた行を確かめる。
import { createClient } from '@libsql/client'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ensureSchema } from '@/lib/db/migrate'
import { DISCOVERY_END, JP_SPLIT_EXCLUDED_TICKERS } from '@/lib/research/discovery-period'
import { DISCOVERY_END as REFETCH_DISCOVERY_END } from '@/lib/research/jp-research-refetch'

// 期間の終わりと 19 銘柄は、研究の側の決まりと同じ値であること
assert.equal(DISCOVERY_END, REFETCH_DISCOVERY_END)
const prereg = fs.readFileSync(path.join(process.cwd(), 'scripts/analyze-six-stage-transitions-prereg.ts'), 'utf8')
const preregList = /SPLIT_EXCLUDED = new Set\(\('([0-9 ]+)'\)\.split/.exec(prereg)?.[1].split(' ')
assert.deepEqual([...JP_SPLIT_EXCLUDED_TICKERS].sort(), preregList?.sort(), 'the 19 tickers match the pre-registered study')
assert.equal(JP_SPLIT_EXCLUDED_TICKERS.length, 19)

// 過去の値動きを出す 3 つの画面には、AGENTS.md の注意書き 2 つを出す（12/20 オーナー指示）
const note = fs.readFileSync(path.join(process.cwd(), 'components/ui/HistoricalPriceNote.tsx'), 'utf8')
assert.match(note, /配当を含まない株価の値動き/)
assert.match(note, /過去の参考値であり予測ではない/)
for (const page of ['app/ai/transitions/page.tsx', 'app/ai/ma-lens/page.tsx', 'app/trade/workbench/page.tsx']) {
  const source = fs.readFileSync(path.join(process.cwd(), page), 'utf8')
  assert.match(source, /<\/PageTitle>\s*<HistoricalPriceNote \/>|\n {6}\/>\s*<HistoricalPriceNote \/>/, `${page} shows the note right under the title`)
}
// ほかに過去の値動きを出す 5 か所と、個別銘柄の ML の過去ケース・過去の予測の実績、過去の近い局面の期間比較、ほかに気づいた所（ML客観検証・条件トリガー・US過去検証・US AI Lens）にも、同じ部品で出す（12/20 オーナー指示）
// 米国株は Tiingo の調整済みの値（分割と配当の両方で調整）なので、米国株の文に分ける（12/21 オーナー指示）。
// 日本株だけの画面と、研究 Store（分割だけの調整）の 6 ステージの画面は、既定の文のまま。
assert.match(note, /分割と配当で調整した株価の値動き/)
assert.match(note, /market === 'US' \? US_HISTORICAL_PRICE_NOTE : HISTORICAL_PRICE_NOTE/)
const noteUse = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8')
for (const file of [
  'app/backtest/page.tsx',
  'components/research/SixStageRealEventPathLab.tsx',
  'components/sectors/MlObjectiveValidationBoard.tsx',
  'components/explore/trigger/TriggerDiscoveryClient.tsx',
  // 「その後を見る」は全画面で開き、ページの上の注意書きを覆うので、中にも出す（Codex #179）
  'components/trigger-discovery/TriggerFollowUpDrawer.tsx',
]) {
  assert.match(noteUse(file), /<HistoricalPriceNote \/>/, `${file} shows the default (JP / research store) note`)
}
for (const file of ['app/us/analysis/backtest/page.tsx', 'app/us/analysis/ml-lens/page.tsx']) {
  assert.match(noteUse(file), /<HistoricalPriceNote market="US" \/>/, `${file} shows the US note`)
}
for (const file of [
  'app/explore/ranking/PeriodExplorerClient.tsx',
  'components/stock/StockMovePeriods.tsx',
  'components/stock/HistoricalAnalysisModeBar.tsx',
  'components/stock/StockMlInsights.tsx',
  'components/stock/HistoricalAnalogExplorer.tsx',
]) {
  assert.match(noteUse(file), /<HistoricalPriceNote market=\{market\} \/>/, `${file} picks the note by market`)
}
assert.match(
  noteUse('components/stock/StockMlInsights.tsx'),
  /\{\(caseStudies\.length > 0 \|\| predictions\.length > 0\) && <HistoricalPriceNote market=\{market\} \/>\}/,
  'the ML card shows the note whenever past cases or past prediction results are shown',
)

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stockboard-pattern-stats-'))
const dbPath = path.join(directory, 'test.db')
const testEnv = { NODE_ENV: 'test', EXTERNAL_STORAGE_REQUIRED: 'false', USE_LOCAL_DB: '1', STOCKBOARD_DB_PATH: dbPath }

type Row = { ticker: string; date: string; end: string; code: string; ret: number }
const ROWS: Row[] = [
  { ticker: '7203', date: '2022-12-01', end: '2022-12-15', code: '111111', ret: 3 },     // 数える
  { ticker: '7203', date: '2022-12-16', end: DISCOVERY_END, code: '111111', ret: -1 },  // 数える（終わりがちょうど 2022-12-30）
  { ticker: '7203', date: '2022-12-19', end: '2023-01-05', code: '111111', ret: 50 },   // 除く（終わりが 2023 年）
  { ticker: '7203', date: '2023-06-01', end: '2023-06-15', code: '111111', ret: 60 },   // 除く（封印中の期間）
  { ticker: '6758', date: '2020-01-06', end: '2020-01-20', code: '444444', ret: -4 },   // 数える
  { ticker: '1663', date: '2020-01-06', end: '2020-01-20', code: '222222', ret: 5 },    // 除く（19 銘柄）
  { ticker: '1773', date: '2020-01-06', end: '2020-01-20', code: '222222', ret: 5 },    // 除く（19 銘柄）
]

// 過去パターン遷移の画面のサンプル（30・60・90・180 日の結果がそろう日）。180 日の結果が 2022-12-30 までに
// 終わる日だけを出し、19 銘柄は出さない。
type SampleRow = { ticker: string; date: string; end180: string }
const SAMPLE_ROWS: SampleRow[] = [
  { ticker: '7203', date: '2022-03-01', end180: '2022-11-25' },  // 出す
  { ticker: '7203', date: '2022-08-01', end180: '2023-04-20' },  // 出さない（180 日の結果が 2023 年に終わる）
  { ticker: '1663', date: '2021-01-04', end180: '2021-09-30' },  // 出さない（19 銘柄）
]

async function main(): Promise<void> {
  const client = createClient({ url: `file:${dbPath}` })
  try {
    await ensureSchema(client)
    for (const row of ROWS) {
      const s = row.code.split('').map(Number)
      await client.execute({
        sql: `INSERT INTO daily_snapshots (ticker, date, daily_a_stage, daily_b_stage, weekly_a_stage, weekly_b_stage, monthly_a_stage, monthly_b_stage)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [row.ticker, row.date, ...s],
      })
      await client.execute({
        sql: `INSERT INTO forward_returns (ticker, date, horizon_days, return_pct, return_category, end_date) VALUES (?, ?, 10, ?, ?, ?)`,
        args: [row.ticker, row.date, row.ret, row.ret >= 0 ? 'up' : 'down', row.end],
      })
    }
    for (const row of SAMPLE_ROWS) {
      await client.execute({
        sql: `INSERT INTO daily_snapshots (ticker, date, daily_a_stage, daily_b_stage, weekly_a_stage, weekly_b_stage, monthly_a_stage, monthly_b_stage)
              VALUES (?, ?, 1, 1, 1, 1, 1, 1)`,
        args: [row.ticker, row.date],
      })
      for (const horizon of [30, 60, 90, 180]) {
        await client.execute({
          sql: `INSERT INTO forward_returns (ticker, date, horizon_days, return_pct, return_category, end_date) VALUES (?, ?, ?, 1, 'up', ?)`,
          args: [row.ticker, row.date, horizon, horizon === 180 ? row.end180 : row.date.slice(0, 4) + '-12-01'],
        })
      }
    }
  } finally {
    client.close()
  }

  const result = spawnSync(path.join(process.cwd(), 'node_modules/.bin/tsx'), ['scripts/batch-pattern-stats.ts'], {
    cwd: process.cwd(),
    encoding: 'utf8',
    // 使い捨ての DB だけに届く最小の環境（.env も Turso も本番の場所も読まない）
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...testEnv, PATTERN_STAT_HORIZONS: '10' } as NodeJS.ProcessEnv,
  })
  assert.equal(result.status, 0, `batch-pattern-stats failed:\n${result.stdout}\n${result.stderr}`)

  const check = createClient({ url: `file:${dbPath}` })
  try {
    const rows = (await check.execute(`SELECT pattern_code, count, p50, up_count, down_count FROM pattern_stats WHERE horizon_days = 10 ORDER BY pattern_code`)).rows
      .map((r) => ({ code: String(r.pattern_code), count: Number(r.count), p50: Number(r.p50), up: Number(r.up_count), down: Number(r.down_count) }))
    assert.deepEqual(rows, [
      { code: '111111', count: 2, p50: 3, up: 1, down: 1 },
      { code: '444444', count: 1, p50: -4, up: 0, down: 1 },
    ], 'only rows whose outcome ends by 2022-12-30, without the 19 tickers')
  } finally {
    check.close()
  }

  // 同じ画面で forward_returns を直接読む 2 つ（リターン分布・サンプル）も、同じ期間と 19 銘柄で絞る
  Object.assign(process.env, testEnv)
  try {
    const { getReturnDistribution, getSampleCases } = await import('@/lib/queries/transitions')
    const distribution = await getReturnDistribution('111111', 10)
    assert.equal(distribution.total, 2, 'distribution counts only outcomes ending by 2022-12-30')
    assert.equal(distribution.p50, 3)
    assert.equal((await getReturnDistribution('222222', 10)).total, 0, 'distribution drops the 19 tickers')
    const samples = await getSampleCases('111111', 10)
    assert.deepEqual(samples.map((row) => `${row.ticker}:${row.date}`), ['7203:2022-03-01'],
      'samples need the 180-day outcome to end by 2022-12-30 and skip the 19 tickers')
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
  console.log('pattern_stats discovery cutoff: PASS (outcome ends by 2022-12-30, 19 tickers excluded; transitions distribution and samples too)')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
