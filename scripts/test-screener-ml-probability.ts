// 表の確率 4 列（③ T5b）を、使い捨ての DB で確かめる（本番の DB は開かない）。
// 一覧と同じ日付・Classic の記録だけを付けること、partial・記録なしの日の印、結果が出た日の数 N、読めない時も一覧は出ること。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { NextRequest } from 'next/server'

const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stockboard-screener-ml-probability-'))
Object.assign(process.env, {
  NODE_ENV: 'test',
  EXTERNAL_STORAGE_REQUIRED: 'false',
  USE_LOCAL_DB: '1',
  STOCKBOARD_DB_PATH: path.join(runtimeDir, 'stockboard.db'),
  SERVING_CACHE_DB_PATH: path.join(runtimeDir, 'serving-cache.db'),
  STOCK_DATA_INCIDENT_DIR: path.join(runtimeDir, 'incidents'),
})

const root = process.cwd()
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8')

// 営業日 25 日（土日を除く）。21 番目に新しい日 = DATES[4]
const DATES: string[] = []
for (let day = new Date(Date.UTC(2027, 0, 4)); DATES.length < 25; day = new Date(day.getTime() + 86_400_000)) {
  if (day.getUTCDay() !== 0 && day.getUTCDay() !== 6) DATES.push(day.toISOString().slice(0, 10))
}
const LAST = DATES.at(-1)!
const PARTIAL_DAY = DATES[23]
const NONE_DAY = DATES[22]

type Row = { ticker: string; probUp10: number | null; probDown10: number | null; probUp20: number | null; probDown20: number | null }
type Body = { results: Row[]; mlProbability?: { date: string; status: string; models: Array<{ horizonDays: number; upModel: string | null; downModel: string | null; trainedAt: string | null }>; resolvedDays: number } }

async function main(): Promise<void> {
  const { execAll, execRun, execBatch } = await import('@/lib/db/client')
  const { GET } = await import('@/app/api/screener/route')
  const { loadScreenerProbabilities } = await import('@/lib/server/screener/ml-probability')
  const { ML_PROBABILITY_ACCURACY_SELECT, ML_PROBABILITY_LABELS } = await import('@/lib/ml/probability-record')

  for (const ticker of ['1111', '2222', '3333']) {
    await execRun(`INSERT INTO ticker_universe (ticker, name, active) VALUES (?, ?, 1)`, [ticker, `Synthetic ${ticker}`])
    for (const date of DATES) {
      await execRun(`INSERT INTO ohlcv_daily (ticker, date, open, high, low, close, volume) VALUES (?, ?, 1, 1, 1, 100, 1000)`, [ticker, date])
    }
    for (const date of [LAST, PARTIAL_DAY, NONE_DAY]) {
      await execRun(
        `INSERT INTO daily_snapshots (ticker, date, daily_a_stage, daily_b_stage, weekly_a_stage, weekly_b_stage, monthly_a_stage, monthly_b_stage)
         VALUES (?, ?, 1, 1, 1, 1, 1, 1)`,
        [ticker, date],
      )
    }
  }
  await execRun(
    `INSERT INTO ml_models (model_name, model_type, direction, horizon_days, feature_names_json, weights_json, metrics_json, trained_at)
     VALUES ('classic-up-20', 'logistic', 'up', 20, '[]', '[]', '{}', ?), ('classic-up-10', 'logistic', 'up', 10, '[]', '[]', '{}', ?)`,
    // 日本時間の 0:00・0:30（UTC では前の日の 15:00・15:30）。学習日は日本の日付で出す（UTC の日付だと 1 日前になる）
    [Date.UTC(2026, 11, 19, 15) / 1000, Date.UTC(2026, 11, 18, 15, 30) / 1000],
  )
  const run = (date: string, family: number, horizon: number, status: string, up: string | null = `classic-up-${horizon}`, written = 2) => ({
    sql: `INSERT INTO ml_probability_runs (as_of_date, model_family, horizon_days, status, up_model_name, down_model_name, written_rows, first_recorded_at, last_recorded_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, 1000, 1000)`,
    args: [date, family, horizon, status, up, up?.replace('-up-', '-down-') ?? null, written],
  })
  const daily = (date: string, family: number, horizon: number, ticker: string, up: number, down: number, late = 0) => ({
    sql: `INSERT INTO ml_probability_daily (as_of_date, model_family, horizon_days, ticker, up_prob_pm, down_prob_pm, recorded_at, late_record) VALUES (?, ?, ?, ?, ?, ?, 1000, ?)`,
    args: [date, family, horizon, ticker, up, down, late],
  })
  await execBatch([
    // 一覧の日（complete）。3333 は記録なし。Physics（2）の行は付けない
    run(LAST, 1, 10, 'complete'), run(LAST, 1, 20, 'complete'), run(LAST, 2, 20, 'complete', 'physics-up-20'),
    daily(LAST, 1, 10, '1111', 312, 128), daily(LAST, 1, 20, '1111', 455, 207),
    daily(LAST, 1, 10, '2222', 50, 441), daily(LAST, 1, 20, '2222', 0, 1000),
    daily(LAST, 2, 20, '3333', 900, 100),
    // partial の日（20 日だけ partial）。値は出す
    run(PARTIAL_DAY, 1, 10, 'complete'), run(PARTIAL_DAY, 1, 20, 'partial'),
    daily(PARTIAL_DAY, 1, 10, '1111', 700, 300), daily(PARTIAL_DAY, 1, 20, '1111', 600, 400),
    // 記録なしの日: モデルが無かった（no_model）だけ
    run(NONE_DAY, 1, 10, 'no_model', null, 0), run(NONE_DAY, 1, 20, 'no_model', null, 0),
    // N: 精度の確かめに使える行（complete の日の late_record = 0）が Classic・20 日で 1 行でもあり、
    // 21 番目に新しい日（DATES[4]）以前の日だけ = DATES[2]・DATES[4] の 2 日
    run(DATES[2], 1, 20, 'complete'), daily(DATES[2], 1, 20, '1111', 100, 100),
    run(DATES[4], 1, 20, 'complete'), daily(DATES[4], 1, 20, '1111', 100, 100, 1), daily(DATES[4], 1, 20, '2222', 100, 100),
    run(DATES[0], 1, 20, 'complete'), daily(DATES[0], 1, 20, '1111', 100, 100, 1), daily(DATES[0], 1, 20, '2222', 100, 100, 1), // late の行しか無い
    run(DATES[5], 1, 20, 'complete'), daily(DATES[5], 1, 20, '1111', 100, 100), // 20 営業日がまだ
    run(DATES[3], 1, 20, 'partial'), daily(DATES[3], 1, 20, '1111', 100, 100), // partial
    run(DATES[1], 1, 10, 'complete'), daily(DATES[1], 1, 10, '1111', 100, 100), // 10 日
    run(DATES[1], 2, 20, 'complete', 'physics-up-20'), daily(DATES[1], 2, 20, '1111', 100, 100), // Physics
  ])

  const screener = async (date: string) => {
    const response = await GET(new NextRequest(`http://local.test/api/screener?date=${date}`))
    assert.equal(response.status, 200)
    const body = await response.json() as Body
    return { body, byTicker: new Map(body.results.map((row) => [row.ticker, row])) }
  }

  // ─── 一覧の日 ───
  const latest = await screener(LAST)
  assert.deepEqual(pick(latest.byTicker.get('1111')), [31.2, 12.8, 45.5, 20.7], '千分率を % に')
  assert.deepEqual(pick(latest.byTicker.get('2222')), [5, 44.1, 0, 100])
  assert.deepEqual(pick(latest.byTicker.get('3333')), [null, null, null, null], '記録の無い銘柄は null（Physics の行は付けない）')
  assert.equal(latest.body.mlProbability?.status, 'complete')
  assert.equal(latest.body.mlProbability?.date, LAST)
  assert.deepEqual(latest.body.mlProbability?.models, [
    { horizonDays: 10, upModel: 'classic-up-10', downModel: 'classic-down-10', trainedAt: '2026-12-19' },
    { horizonDays: 20, upModel: 'classic-up-20', downModel: 'classic-down-20', trainedAt: '2026-12-20' },
  ])
  assert.equal(latest.body.mlProbability?.resolvedDays, 2, '使える行のある complete・20 日・20 営業日が過ぎた日だけ数える')
  // ML_PROBABILITY_ACCURACY_SELECT（精度の確かめの決まり）で数えた日と同じ
  const accuracyDays = await execAll<{ n: number }>(
    `SELECT COUNT(DISTINCT a.as_of_date) AS n FROM (${ML_PROBABILITY_ACCURACY_SELECT}) a WHERE a.model_family = 1 AND a.horizon_days = 20 AND a.as_of_date <= ?`,
    [DATES[4]],
  )
  assert.equal(Number(accuracyDays[0].n), latest.body.mlProbability?.resolvedDays)

  // ─── partial の日（一覧と同じ日付の記録を読む。後の日の値を混ぜない） ───
  const partial = await screener(PARTIAL_DAY)
  assert.equal(partial.body.mlProbability?.status, 'partial')
  assert.deepEqual(pick(partial.byTicker.get('1111')), [70, 30, 60, 40])
  assert.deepEqual(pick(partial.byTicker.get('2222')), [null, null, null, null])

  // ─── 記録なしの日 ───
  const none = await screener(NONE_DAY)
  assert.equal(none.body.mlProbability?.status, 'none')
  assert.deepEqual(none.body.mlProbability?.models, [])
  for (const ticker of ['1111', '2222', '3333']) assert.deepEqual(pick(none.byTicker.get(ticker)), [null, null, null, null])

  // ─── 4,000 銘柄 × 2 期間を読む時間 ───
  const BENCH = '2027-03-01'
  const benchRows = Array.from({ length: 4000 }, (_, index) => String(10000 + index))
  for (let start = 0; start < benchRows.length; start += 500) {
    await execBatch(benchRows.slice(start, start + 500).flatMap((ticker) => [daily(BENCH, 1, 10, ticker, 100, 200), daily(BENCH, 1, 20, ticker, 300, 400)]))
  }
  await execBatch([run(BENCH, 1, 10, 'complete', 'classic-up-10', 4000), run(BENCH, 1, 20, 'complete', 'classic-up-20', 4000)])
  const started = performance.now()
  const bench = await loadScreenerProbabilities(BENCH)
  const elapsed = performance.now() - started
  assert.equal(bench.byTicker.size, 4000)
  console.log(`  4,000 銘柄 × 2 期間を読む: ${elapsed.toFixed(1)} ms`)
  assert.ok(elapsed < 2000, `読むのが遅い ${elapsed} ms`)

  // ─── 画面と API の決まり ───
  const route = read('app/api/screener/route.ts')
  assert.equal(route.match(/loadScreenerProbabilitiesSafely\(/g)?.length, 1)
  assert.ok(route.indexOf("if (area === 'us') return") < route.indexOf('loadScreenerProbabilitiesSafely(date)'), '米国株には付けない')
  assert.ok(route.indexOf('const builtRows = await loadBuiltRows(') < route.indexOf('loadScreenerProbabilitiesSafely(date)'), '一覧の控えの外で付ける')
  const client = read('components/screener/JpScreenerClient.tsx')
  // 見せ方は 2 つの表（従来テクニカル・統合スクリーナー）で同じ部品（③ T3b で移した）
  const shared = read('components/screener/MlProbability.tsx')
  const integrated = read('components/screener/IntegratedScreener.tsx')
  for (const screen of [client, integrated]) {
    assert.match(screen, /import \{ MlProbabilityNote, probabilityColumn, type (?:MlProbabilityDay, type )?ProbKey \} from '@\/components\/screener\/MlProbability'/)
    assert.doesNotMatch(screen, /function ProbabilityCell|const ML_PROBABILITY_MEANING/, '同じものを 2 つ持たない')
  }
  assert.match(integrated, /prob\('probUp20', '上昇確率20日', 20, '#d9898a'\),\n\s+prob\('probDown20', '下落確率20日', 20, '#7fa7d6'\),\n\s+prob\('probUp10', '上昇確率10日', 10, '#d9898a', true\),\n\s+prob\('probDown10', '下落確率10日', 10, '#7fa7d6'\),/, '20 日を先（12/30 オーナー）')
  assert.match(integrated, /\{response && <MlProbabilityNote probability=\{response\.mlProbability \?\? null\} \/>\}/, '統合スクリーナーでも意味は表の上にいつも出す')
  const classic = ML_PROBABILITY_LABELS.classic
  assert.deepEqual(classic[10], classic[20], '10 日と 20 日の条件が同じ（見出しの文は 1 つ）')
  const meaning = `上昇＝+${classic[20].upPct}% に一度でも届く確率、下落＝−${Math.abs(classic[20].downPct)}% に一度でも届く確率。条件が違うので、2つの大きさは比べられない`
  assert.ok(shared.includes(`export const ML_PROBABILITY_MEANING = '${meaning}'`), '見出しの文がラベルの条件と同じ（12/28 オーナーの文）')
  assert.match(client, /'marketCap',\n\s+'probUp20', 'probDown20', 'probUp10', 'probDown10',/, '主要の列の右端（20 日を先、12/30 オーナー）')
  // 表に出る順は列の定義の並び（RESULT_VIEW_COLUMNS は選ぶだけ）。見本の案D の列の最後（時価総額の後）、その後ろに今の表の列
  assert.match(client, /key: 'marketCap',[^\n]*\n(?:[^\n]*\n){1,5}?\s+prob\('probUp20'[^\n]*\n\s+prob\('probDown20'[^\n]*\n\s+prob\('probUp10', '上昇確率10日', 10, '#d9898a', true\),\n\s+prob\('probDown10'[^\n]*\n\s+\{ key: 'shortTermCheck'/, '確率 4 列は時価総額のすぐ後、短期チェックの前')
  assert.match(client, /\{tableView !== 'compact' && <MlProbabilityNote probability=\{mlProbability\} \/>\}/, '意味は表の上にいつも出す')
  assert.match(shared, /一部の銘柄がそろう前に計算した値です（精度の確かめには使いません）/)
  // 棒は 0〜100% の目盛り（12/30 オーナー：50% で満ちると 51% と 57% が同じ長さ）。0 より大きい値は 2px 以上
  assert.match(shared, /if \(!\(value > 0\)\) return 0\n\s+return Math\.max\(2, Math\.round\(Math\.min\(100, value\) \/ 100 \* 52\)\)/, '100% で 52px')
  assert.match(shared, /style=\{\{ width: `\$\{probabilityBarWidth\(value\)\}px`/)
  // 「全列」の決算の 2 列は 1 行（縦に積まない）。時刻と前場・後場は title に出す
  assert.doesNotMatch(client, /flexDirection: 'column', gap: '2px', alignItems: 'flex-start', padding: '4px 0'/, '決算の欄を縦に積まない')
  assert.equal(client.match(/<span className="flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap">/g)?.length, 2, '決算の 2 列は 1 行')
  assert.match(client, /return `\$\{row\.earningsNextDate \?\? nextEarnings\.label\}\$\{earningsNextTimeText\(row\)\}・/, '次回決算の時刻は title')

  assert.match(shared, /確率を読めませんでした（一覧はそのまま出しています）/)
  assert.match(shared, /確率の記録はまだありません（記録の表が作られる前です）/)

  // ─── 読めなくても一覧は出す。読み込みの失敗・表が無い DB・記録の無い日を分ける ───
  // 読み込みの失敗: 表はあるが列が足りない
  await execRun(`DROP TABLE ml_probability_daily`)
  await execRun(`CREATE TABLE ml_probability_daily (as_of_date TEXT, model_family INTEGER, horizon_days INTEGER, ticker TEXT)`)
  const failed = await screener(LAST)
  assert.equal(failed.body.mlProbability?.status, 'error', '読めなかった時は「記録なし」でなく error')
  assert.equal(failed.body.results.length, 3)
  assert.deepEqual(pick(failed.byTicker.get('1111')), [null, null, null, null])
  // 表がまだ無い DB
  await execRun(`DROP TABLE ml_probability_daily`)
  const noTable = await screener(LAST)
  assert.equal(noTable.body.mlProbability?.status, 'no_table')
  assert.equal(noTable.body.results.length, 3)

  fs.rmSync(runtimeDir, { recursive: true, force: true })
  console.log('screener ML probability tests passed')
}

function pick(row: Row | undefined): Array<number | null> {
  assert.ok(row)
  return [row.probUp10, row.probDown10, row.probUp20, row.probDown20]
}

main().then(() => process.exit(0)).catch((error) => {
  console.error(error)
  fs.rmSync(runtimeDir, { recursive: true, force: true })
  process.exit(1)
})
