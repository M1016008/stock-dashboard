// 日経平均の内訳 PR A の試験（設計書 9-2）。隔離した試験環境の DB（run-isolated-runtime.ts test の一時フォルダ）で動かす。
// 日経のサイトにも J-Quants にも行かない: 日経は偽の fetch、J-Quants は偽の「日付 → 行」を渡す。本番の DB は開かない。
// 偽物の出どころ:
// - 終値の CSV の見出し「データ日付,終値,始値,高値,安値」と最後の注意書きの行の形は、設計書 2-3・3-6（本物の文は未確認、作りもの）。
// - 係数の CSV の列（対象日付,コード,銘柄名,株価換算係数,業種,セクター）は 12/30 の本物（d1-findings-20261230.md）。銘柄は
//   固定の一覧（NIKKEI225_TICKERS）の先頭 220 銘柄、係数・株価・公式の終値は作りもの。
// - 分割: 日経の FAQ 2-4 の考え（1 株 → 2 株で係数 2 倍）。AdjFactor 0.5 は設計書 4-4 の読み（推測）。
import './lib/require-isolated-test-db'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { execAll, execBatch, execGet, execRun } from '@/lib/db/client'
import { assertIsolatedRuntimeEnvironment } from '@/lib/runtime/isolation'
import { NIKKEI225_TICKERS } from '@/lib/market-universe'
import { NIKKEI_HOST, NIKKEI_SOURCES, SOURCE_FETCH_USER_AGENT, fetchSourceFile, type FetchLike } from '@/lib/index-breakdown/fetch-source'
import { compareFactorTables, fixedListDifferenceLine, isPeriodicReviewDate, listDifference } from '@/lib/index-breakdown/membership'
import { INDEX_BREAKDOWN_NOTICE } from '@/lib/index-breakdown/notice'
import { ensureIndexBreakdownTables, pendingRecentDates, rebuildFrom, startFetchRecord, switchPeriodStatements } from '@/lib/index-breakdown/store'
import { getIndexBreakdownSummary } from '@/lib/server/index-breakdown'
import { IndexBreakdownSection } from '@/components/dashboard/IndexBreakdownSection'
import { memoRows, runDaily, runManual, type RunContext } from './batch-index-breakdown'

if (assertIsolatedRuntimeEnvironment() !== 'test' || !process.env.STOCKBOARD_DB_PATH?.includes('stockboard-test-')) {
  throw new Error('run this test through `npm run test:index-breakdown` (isolated test runtime)')
}
const root = path.resolve(__dirname, '..')

// ─── 日経への取りに行き方（3-5） ───
type Call = { url: string; init: RequestInit }
function fakeNikkei(responses: Record<string, () => Response>): { fetchImpl: FetchLike; calls: Call[] } {
  const calls: Call[] = []
  return {
    calls,
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      const make = responses[url]
      if (!make) throw new Error(`想定していない URL: ${url}`)
      return make()
    },
  }
}
const csvResponse = (body: string, headers: Record<string, string> = {}) =>
  new Response(body, { status: 200, headers: { 'content-type': 'text/csv', 'last-modified': 'Fri, 25 Dec 2026 05:39:00 GMT', ...headers } })

async function fetchRuleChecks(): Promise<void> {
  const url = NIKKEI_SOURCES.daily_close_csv
  const one = (make: () => Response) => fakeNikkei({ [url]: make })
  // ホスト名が違えば取りに行かない（http も、ポート付きも）
  for (const other of ['https://example.com/a.csv', `http://${NIKKEI_HOST}/a.csv`, `https://${NIKKEI_HOST}:8443/a.csv`, `https://${NIKKEI_HOST}.example.com/a.csv`]) {
    const fake = fakeNikkei({})
    assert.equal((await fetchSourceFile(other, null, fake.fetchImpl)).status, 'failed', other)
    assert.equal(fake.calls.length, 0, other)
  }
  // 転送を追わない・If-Modified-Since・一般的な User-Agent だけ・クッキーなし
  let fake = one(() => new Response(null, { status: 302, headers: { location: 'https://example.com/' } }))
  const redirected = await fetchSourceFile(url, 'Thu, 24 Dec 2026 05:39:00 GMT', fake.fetchImpl)
  assert.equal(redirected.status, 'failed')
  assert.equal(fake.calls.length, 1)
  assert.equal(fake.calls[0].init.redirect, 'manual')
  assert.equal(fake.calls[0].init.credentials, 'omit')
  const headers = fake.calls[0].init.headers as Record<string, string>
  assert.equal(headers['If-Modified-Since'], 'Thu, 24 Dec 2026 05:39:00 GMT')
  assert.equal(headers['User-Agent'], SOURCE_FETCH_USER_AGENT)
  assert.doesNotMatch(headers['User-Agent'], /stock|board|yoshio|@/i)
  assert.equal(Object.keys(headers).some((name) => /cookie/i.test(name)), false)
  // 304 は unchanged、403・challenge・HTML は blocked、ほかの失敗は failed
  assert.equal((await fetchSourceFile(url, 'x', one(() => new Response(null, { status: 304 })).fetchImpl)).status, 'unchanged')
  assert.equal((await fetchSourceFile(url, null, one(() => new Response('no', { status: 403 })).fetchImpl)).status, 'blocked')
  assert.equal((await fetchSourceFile(url, null, one(() => new Response('x', { status: 503, headers: { 'cf-mitigated': 'challenge' } })).fetchImpl)).status, 'blocked')
  assert.equal((await fetchSourceFile(url, null, one(() => csvResponse('<html></html>', { 'content-type': 'text/html; charset=utf-8' })).fetchImpl)).status, 'blocked')
  assert.equal((await fetchSourceFile(url, null, one(() => csvResponse('<!DOCTYPE html><p>check</p>', { 'content-type': 'application/octet-stream' })).fetchImpl)).status, 'blocked')
  assert.equal((await fetchSourceFile(url, null, one(() => new Response('x', { status: 500 })).fetchImpl)).status, 'failed')
  assert.equal((await fetchSourceFile(url, null, one(() => { throw new Error('offline') }).fetchImpl)).status, 'failed')
  // 大きさの上限（宣言でも、宣言なしで読んでいる途中でも）
  assert.equal((await fetchSourceFile(url, null, one(() => csvResponse('a', { 'content-length': '2000000' })).fetchImpl)).status, 'failed')
  assert.equal((await fetchSourceFile(url, null, one(() => csvResponse('a,b\n'.repeat(40))).fetchImpl, 100)).status, 'failed')
  const ok = await fetchSourceFile(url, null, one(() => csvResponse('a,b\n')).fetchImpl)
  assert.equal(ok.status, 'success')
}

// ─── 固定の一覧との違い（6-7）と、見直しの日 ───
function membershipChecks(): void {
  assert.equal(NIKKEI225_TICKERS.length, 225)
  assert.equal(new Set(NIKKEI225_TICKERS).size, 225)
  const same = listDifference(NIKKEI225_TICKERS)
  assert.deepEqual(same, { remove: [], add: [] })
  assert.equal(fixedListDifferenceLine(same), null)
  const official = [...NIKKEI225_TICKERS.filter((ticker) => ticker !== '7203'), '9999']
  assert.deepEqual(listDifference(official), { remove: ['7203'], add: ['9999'] })
  assert.equal(fixedListDifferenceLine(listDifference(official)), '固定の一覧と公式の違い：外す（7203）・足す（9999）')
  assert.equal(fixedListDifferenceLine({ remove: [], add: ['9999'] }), '固定の一覧と公式の違い：外す（なし）・足す（9999）')
  assert.equal(isPeriodicReviewDate('2026-10-01'), true)
  assert.equal(isPeriodicReviewDate('2027-04-01'), true)
  assert.equal(isPeriodicReviewDate('2026-10-02'), false)
  const big = compareFactorTables(new Map([['a', 1], ['b', 1], ['c', 1], ['d', 1]]), new Map([['a', 1], ['b', 1], ['e', 1], ['f', 1]]))
  assert.equal(big.bigChange, true)
  assert.equal(compareFactorTables(new Map([['a', 1], ['b', 1], ['c', 1]]), new Map([['a', 1], ['b', 2], ['c', 1]])).bigChange, false)
}

// ─── 偽の日経と J-Quants ───
const MEMBERS = NIKKEI225_TICKERS.slice(0, 220)
const factorOf = (index: number) => 0.1 + (index % 9) * 0.1
const factorCsv = (asOf: string, members: readonly string[], factor: (ticker: string, index: number) => number) => [
  '"対象日付","コード","銘柄名","株価換算係数","業種","セクター"',
  ...members.map((ticker, index) => `"${asOf.replace(/-/g, '/')}","${ticker}","銘柄${ticker}","${factor(ticker, index)}","業種","セクター"`),
  '"(C) Nikkei Inc. 作りものの注意書き"',
].join('\r\n')
const officialCsv = (closes: Record<string, number>) => ['データ日付,終値,始値,高値,安値',
  ...Object.entries(closes).map(([date, close]) => `${date.replace(/-/g, '/')},"${close}",${close},${close},${close}`), '作りものの注意書き'].join('\r\n')
const priceOf = (ticker: string, date: string) => 1000 + (parseInt(ticker, 36) % 500) + Number(date.slice(8, 10)) * ((parseInt(ticker, 36) % 3) - 1)

type Rows = Awaited<ReturnType<RunContext['fetchRows']>>
function fakeJQuants(days: Record<string, Rows | 'default'>): { fetchRows: RunContext['fetchRows']; calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    fetchRows: async (date) => {
      calls.push(date)
      const rows = days[date]
      if (rows === undefined) return []
      return rows === 'default' ? [...MEMBERS, '9999', '8888'].map((ticker) => ({ Code: `${ticker}0`, C: priceOf(ticker, date), AdjFactor: 1 })) : rows
    },
  }
}

function context(today: string, nikkei: FetchLike, rows: RunContext['fetchRows'], manualDir: string, log: string[]): RunContext {
  let clock = Math.floor(Date.parse(`${today}T21:10:00+09:00`) / 1000)
  return { today, now: () => (clock += 1), fetchImpl: nikkei, fetchRows: memoRows(rows), log: (line) => log.push(line), manualDir }
}

async function fetchCount(kind: string): Promise<number> {
  return Number((await execGet<{ n: number }>('SELECT COUNT(*) AS n FROM index_source_fetches WHERE source_kind = ?', [kind]))?.n ?? 0)
}

async function dbChecks(): Promise<void> {
  const manualDir = mkdtempSync(path.join(os.tmpdir(), 'stockboard-test-index-manual-'))
  // 表が無いとき: not_ready、区切りは短い文だけ
  await execRun('DROP TABLE IF EXISTS index_constituent_daily')
  assert.equal((await getIndexBreakdownSummary(null)).status, 'not_ready')
  assert.match(renderToStaticMarkup(await IndexBreakdownSection({ date: null })), /まだ集計がありません/)
  await ensureIndexBreakdownTables()
  assert.equal((await getIndexBreakdownSummary(null)).status, 'no_data')

  // 業種（60 分類）と 6 ステージの材料
  for (const [index, ticker] of MEMBERS.entries()) {
    await execRun('INSERT OR REPLACE INTO ticker_universe (ticker, name, sector33_code) VALUES (?, ?, ?)', [ticker, `名前${ticker}`, '3050'])
    await execRun('INSERT OR REPLACE INTO stock_classification (ticker, major_category, sub_industry) VALUES (?, ?, ?)', [ticker, `分類${index % 5}`, 'x'])
    for (const date of ['2026-12-24', '2026-12-25']) {
      await execRun('INSERT OR REPLACE INTO daily_snapshots (ticker, date, daily_a_stage) VALUES (?, ?, ?)', [ticker, date, (index % 6) + 1])
    }
  }

  // 1 日目（12/25 金）: 終値と係数を 1 回ずつ取る → 初めての期間 → 12/25 を計算
  const closes = { '2026-12-23': 50000, '2026-12-24': 50100, '2026-12-25': 50150 }
  const day1 = fakeNikkei({
    [NIKKEI_SOURCES.daily_close_csv]: () => csvResponse(officialCsv(closes)),
    [NIKKEI_SOURCES.factor_csv]: () => csvResponse(factorCsv('2026-12-25', MEMBERS, (_ticker, index) => factorOf(index))),
  })
  const jq = fakeJQuants({ '2026-12-24': 'default', '2026-12-25': 'default' })
  const log1: string[] = []
  await runDaily(context('2026-12-25', day1.fetchImpl, jq.fetchRows, manualDir, log1))
  assert.equal(day1.calls.length, 2)
  assert.equal(await fetchCount('daily_close_csv'), 1)
  assert.equal(await fetchCount('factor_csv'), 1)
  const rows = await execAll<{ n: number; sum: number; divisor: number }>(`SELECT COUNT(*) AS n, SUM(contribution_points) AS sum, MAX(divisor) AS divisor
    FROM index_constituent_daily WHERE date = '2026-12-25'`)
  assert.equal(Number(rows[0].n), 220)
  // 寄与の合計 = 計算値 − 前の日の公式の終値、前の日の基準価格での値 = 前の日の公式の終値（つながりの式）
  const used = await execAll<{ price: number; base_price: number; factor: number }>(`SELECT price, base_price, factor FROM index_constituent_daily WHERE date = '2026-12-25'`)
  const divisor = Number(rows[0].divisor)
  const computed = used.reduce((sum, row) => sum + row.factor * row.price, 0) / divisor
  assert.ok(Math.abs(used.reduce((sum, row) => sum + row.factor * row.base_price, 0) / divisor - 50100) < 1e-9)
  assert.ok(Math.abs(computed - 50100 - Number(rows[0].sum)) < 1e-9)
  // 固定の一覧との違い: 先頭 220 銘柄だけなので、外す 5 銘柄
  const diffLine = log1.find((line) => line.startsWith('INDEX_BREAKDOWN_FIXED_LIST_DIFF'))
  assert.ok(diffLine?.includes(`外す（${NIKKEI225_TICKERS.slice(220).slice().sort().join('・')}）`), diffLine)

  // 要点: 公式との差、係数・除数を出さない、権利の文、固定の一覧との違い
  const summary = await getIndexBreakdownSummary(null)
  assert.equal(summary.status, 'ok')
  if (summary.status !== 'ok') return
  assert.equal(summary.date, '2026-12-25')
  assert.equal(summary.official?.close, 50150)
  assert.ok(Math.abs(summary.official!.change - 50) < 1e-9)
  assert.ok(Math.abs(summary.calc.diffFromOfficial! - (computed - 50150)) < 1e-6)
  assert.equal(summary.breadth.up + summary.breadth.down + summary.breadth.flat, 220)
  assert.ok(summary.topContributors.length <= 3 && summary.sectors.top.length === 3)
  assert.equal(summary.stage.counts.s.reduce((a, b) => a + b, 0) + summary.stage.counts.unknown + summary.stage.counts.excluded, 220)
  assert.equal(summary.quality.fixedListDifference.remove.length, 5)
  assert.equal(summary.stageChanges, null)
  assert.deepEqual(summary.notice, INDEX_BREAKDOWN_NOTICE)
  assert.doesNotMatch(JSON.stringify(summary), /divisor|effective_factor|price_factor|"factor"/)
  const html = renderToStaticMarkup(await IndexBreakdownSection({ date: null }))
  assert.ok(html.includes(INDEX_BREAKDOWN_NOTICE.rights) && html.includes(INDEX_BREAKDOWN_NOTICE.disclaimer))
  assert.match(html, /固定の一覧と公式の違い：外す/)
  assert.match(html, /公式との差/)

  // 同じ日にもう一度: 日経にも行かない（1 日 1 回、失敗の記録でも同じ）
  const again = fakeNikkei({})
  await runDaily(context('2026-12-25', again.fetchImpl, jq.fetchRows, manualDir, []))
  assert.equal(again.calls.length, 0)
  // 休みの日（カレンダーの目安）は取りに行かない
  const holiday = fakeNikkei({})
  await runDaily(context('2026-12-26', holiday.fetchImpl, jq.fetchRows, manualDir, []))
  assert.equal(holiday.calls.length, 0)

  // 2 日目（12/28 月）: 終値は 304、係数は定期見直しでもないのに入れ替え → pending_review、期間は変えない、CSV を手のフォルダに残す
  const swapped = [...MEMBERS.slice(1), '9999']
  const swappedCsv = factorCsv('2026-12-28', swapped, (_ticker, index) => factorOf(index + 1))
  const day2 = fakeNikkei({
    [NIKKEI_SOURCES.daily_close_csv]: () => new Response(null, { status: 304 }),
    [NIKKEI_SOURCES.factor_csv]: () => csvResponse(swappedCsv),
  })
  // 要確認の CSV の置き場所に先に symlink があっても、その先を書かない（Codex NKA-r1 の 8）
  const victim = path.join(manualDir, 'victim.txt')
  writeFileSync(victim, 'ORIGINAL')
  const pendingName = `pending-factor-2026-12-28-${createHash('sha256').update(swappedCsv).digest('hex').slice(0, 8)}.csv`
  symlinkSync(victim, path.join(manualDir, pendingName))
  const jq2 = fakeJQuants({ '2026-12-25': 'default', '2026-12-28': 'default' })
  const log2: string[] = []
  await runDaily(context('2026-12-28', day2.fetchImpl, jq2.fetchRows, manualDir, log2))
  assert.equal((day2.calls[0].init.headers as Record<string, string>)['If-Modified-Since'], 'Fri, 25 Dec 2026 05:39:00 GMT')
  assert.equal((await execGet<{ status: string }>(`SELECT status FROM index_source_fetches WHERE source_kind = 'daily_close_csv' ORDER BY id DESC LIMIT 1`))?.status, 'unchanged')
  assert.equal((await execGet<{ status: string }>(`SELECT status FROM index_source_fetches WHERE source_kind = 'factor_csv' ORDER BY id DESC LIMIT 1`))?.status, 'pending_review')
  assert.equal(Number((await execGet<{ n: number }>(`SELECT COUNT(*) AS n FROM index_constituent_periods WHERE ticker = '9999'`))?.n), 0)
  assert.equal(readFileSync(victim, 'utf8'), 'ORIGINAL')
  assert.ok(log2.some((line) => line.includes('置けませんでした') && line.includes('EEXIST')))
  const pendingFile = 'pending-copy.csv'
  writeFileSync(path.join(manualDir, pendingFile), swappedCsv)
  void readdirSync
  assert.ok(log2.some((line) => line.includes('INDEX_BREAKDOWN_WARN') && line.includes('pending_review')))
  assert.ok(log2.some((line) => line.startsWith('INDEX_BREAKDOWN_FIXED_LIST_DIFF') && line.includes('足す（9999）')))
  // 前の日（12/25）の公式があるので 12/28 は古い期間で計算する。12/28 の公式はまだ → 差は null
  assert.equal(Number((await execGet<{ n: number }>(`SELECT COUNT(*) AS n FROM index_constituent_daily WHERE date = '2026-12-28'`))?.n), 220)
  const pendingSummary = await getIndexBreakdownSummary(null)
  assert.ok(pendingSummary.status === 'ok' && pendingSummary.official === null && pendingSummary.calc.diffFromOfficial === null && pendingSummary.quality.pendingReview?.includes('足す 9999'))
  const pendingHtml = renderToStaticMarkup(await IndexBreakdownSection({ date: null }))
  assert.match(pendingHtml, /公式の終値はまだ/)
  assert.match(pendingHtml, /要確認、まだ反映していません）。足す 9999、外す /)
  // 過去の日の表示は、その日の値
  const past = await getIndexBreakdownSummary('2026-12-25')
  assert.ok(past.status === 'ok' && past.date === '2026-12-25')

  // 人が発表の有効日を CLI で入れる → 12/28 から期間を替え、作り直す
  await runManual(context('2026-12-28', fakeNikkei({}).fetchImpl, jq2.fetchRows, manualDir, []),
    ['--factors-file', path.join(manualDir, pendingFile!), '--effective-date', '2026-12-28'])
  const period9999 = await execGet<{ valid_from: string; date_basis: string }>(`SELECT valid_from, date_basis FROM index_constituent_periods WHERE ticker = '9999'`)
  assert.deepEqual({ ...period9999 }, { valid_from: '2026-12-28', date_basis: 'announcement_cli' })
  const removed = await execGet<{ valid_to: string | null }>(`SELECT valid_to FROM index_constituent_periods WHERE ticker = ?`, [MEMBERS[0]])
  assert.equal(removed?.valid_to, '2026-12-28')
  const tickers28 = (await execAll<{ ticker: string }>(`SELECT ticker FROM index_constituent_daily WHERE date = '2026-12-28'`)).map((row) => row.ticker)
  assert.ok(tickers28.includes('9999') && !tickers28.includes(MEMBERS[0]))
  assert.equal(await fetchCount('manual_effective_date'), 1)
  assert.equal(await fetchCount('factor_csv'), 2) // 手の CLI は毎日の 1 回に数えない

  // 3 日目（12/29）: 分割（AdjFactor 0.5）→ 仮の係数（前の係数 ÷ 0.5）、寄与は値動きの分だけ
  const split = swapped[0]
  const before = Number((await execGet<{ f: number }>(`SELECT effective_factor AS f FROM index_constituent_periods WHERE ticker = ? AND valid_to IS NULL`, [split]))?.f)
  const prevPrice = Number((await execGet<{ p: number }>(`SELECT price AS p FROM index_constituent_daily WHERE date = '2026-12-28' AND ticker = ?`, [split]))?.p)
  const rows29: Rows = [...swapped].map((ticker) => ({ Code: `${ticker}0`, C: ticker === split ? prevPrice / 2 : priceOf(ticker, '2026-12-29'), AdjFactor: ticker === split ? 0.5 : 1 }))
  await execRun(`INSERT INTO index_official_daily (index_id, date, close) VALUES ('nk225', '2026-12-28', 50200)`)
  const day3 = fakeNikkei({
    [NIKKEI_SOURCES.daily_close_csv]: () => new Response(null, { status: 304 }),
    [NIKKEI_SOURCES.factor_csv]: () => new Response(null, { status: 304 }),
  })
  await runDaily(context('2026-12-29', day3.fetchImpl, fakeJQuants({ '2026-12-29': rows29 }).fetchRows, manualDir, []))
  const provisional = await execGet<{ f: number; basis: string }>(`SELECT effective_factor AS f, factor_basis AS basis FROM index_constituent_periods WHERE ticker = ? AND valid_from = '2026-12-29'`, [split])
  assert.equal(provisional?.basis, 'split_provisional')
  assert.ok(Math.abs(Number(provisional?.f) - before * 2) < 1e-12)
  const splitRow = await execGet<{ c: number }>(`SELECT contribution_points AS c FROM index_constituent_daily WHERE date = '2026-12-29' AND ticker = ?`, [split])
  assert.ok(Math.abs(Number(splitRow?.c)) < 1e-9, 'no move on the ex-date = no contribution')

  // 分割より前の日付の CSV は、仮の係数の確かめに使わない（Codex NKA-r1 の 5）
  const olderFile = path.join(manualDir, 'older.csv')
  writeFileSync(olderFile, factorCsv('2026-12-28', swapped, (ticker, index) => (ticker === split ? before : factorOf(index + 1))))
  await runManual(context('2026-12-29', fakeNikkei({}).fetchImpl, fakeJQuants({ '2026-12-28': 'default' }).fetchRows, manualDir, []), ['--factors-file', olderFile])
  assert.equal((await execGet<{ basis: string }>(`SELECT factor_basis AS basis FROM index_constituent_periods WHERE ticker = ? AND valid_from = '2026-12-29'`, [split]))?.basis, 'split_provisional')

  // 昔の日の分割の期間は、後で確定した期間を消さない（Codex NKA-r1 の 3）
  const later = swapped[5]
  await execRun(`UPDATE index_constituent_periods SET valid_to = '2026-12-30' WHERE ticker = ? AND valid_to IS NULL`, [later])
  await execRun(`INSERT INTO index_constituent_periods (index_id, ticker, valid_from, price_factor, effective_factor, factor_basis, date_basis)
    VALUES ('nk225', ?, '2026-12-30', 9, 9, 'csv', 'periodic_rule')`, [later])
  const laterRows29 = rows29.map((row) => (row.Code === `${later}0` ? { ...row, AdjFactor: 0.5 } : row))
  await rebuildFrom('2026-12-29', '2026-12-29', fakeJQuants({ '2026-12-29': laterRows29 }).fetchRows, 1)
  assert.deepEqual((await execAll<{ valid_from: string; valid_to: string | null; factor_basis: string }>(`SELECT valid_from, valid_to, factor_basis
    FROM index_constituent_periods WHERE ticker = ? ORDER BY valid_from`, [later])).map((row) => `${row.valid_from}..${row.valid_to} ${row.factor_basis}`),
  ['2026-12-25..2026-12-29 csv', '2026-12-29..2026-12-30 split_provisional', '2026-12-30..null csv'])

  // 作り直しが失敗しても前の行は消さず、頼みは残る（Codex NKA-r1 の 2・6）
  const kept = await execAll(`SELECT * FROM index_constituent_daily WHERE date = '2026-12-29' ORDER BY ticker`)
  await execRun(`INSERT INTO index_source_fetches (index_id, source_kind, requested_at, status, data_as_of) VALUES ('nk225', 'rebuild_request', 1, 'pending_review', '2026-12-29')`)
  const failed = await rebuildFrom('2026-12-29', '2026-12-29', fakeJQuants({}).fetchRows, 2)
  assert.equal(failed.statuses.get('2026-12-29'), 'not_yet')
  assert.deepEqual(await execAll(`SELECT * FROM index_constituent_daily WHERE date = '2026-12-29' ORDER BY ticker`), kept)
  await execRun(`INSERT INTO index_source_fetches (index_id, source_kind, requested_at, status, data_as_of) VALUES ('nk225', 'rebuild_request', 1, 'pending_review', '2026-10-01')`)
  const old = await getIndexBreakdownSummary(null)
  assert.ok(old.status === 'ok' && old.quality.rebuildPendingFrom === '2026-10-01')
  assert.match(renderToStaticMarkup(await IndexBreakdownSection({ date: null })), /2026-10-01 からの作り直しが残っています/)
  const logOld: string[] = []
  await runDaily(context('2026-12-29', fakeNikkei({}).fetchImpl, fakeJQuants({ '2026-12-29': rows29 }).fetchRows, manualDir, logOld))
  assert.ok(logOld.some((line) => line.includes('2026-10-01 から') && line.includes('作り直しが残っています')))
  assert.equal(Number((await execGet<{ n: number }>(`SELECT COUNT(*) AS n FROM index_source_fetches WHERE source_kind = 'rebuild_request' AND status = 'pending_review'`))?.n), 2)
  await execRun(`UPDATE index_source_fetches SET status = 'success' WHERE source_kind = 'rebuild_request'`)

  // 基準価格の無い銘柄を外した日は、済みに数えない（Codex NKA-r1 の 7）
  assert.equal((await pendingRecentDates('2026-12-29')).includes('2026-12-28'), false)
  await execRun(`UPDATE index_constituent_daily SET price_status = 'no_base' WHERE date = '2026-12-28' AND ticker = ?`, [swapped[3]])
  assert.equal((await pendingRecentDates('2026-12-29')).includes('2026-12-28'), true)
  assert.match(renderToStaticMarkup(await IndexBreakdownSection({ date: '2026-12-28' })), /前の日の株価が無い 1 銘柄を外して計算しています（直近 5 営業日のうちは/)
  await execRun(`UPDATE index_constituent_daily SET price_status = 'trade' WHERE date = '2026-12-28' AND ticker = ?`, [swapped[3]])

  // 2 周目（Codex NKA-r2）
  // P1-1: 途中で切った期間は元の終わりを保つ（外れていた間に銘柄が戻らない）。後の日が計算済みなら作り直しを頼む（P2-1）
  const gap = swapped[7]
  await execRun(`UPDATE index_constituent_periods SET valid_to = '2026-12-29' WHERE ticker = ? AND valid_to IS NULL`, [gap])
  await execRun(`INSERT INTO index_constituent_periods (index_id, ticker, valid_from, price_factor, effective_factor, factor_basis, date_basis)
    VALUES ('nk225', ?, '2027-01-05', 7, 7, 'csv', 'announcement_cli')`, [gap])
  const gapRows28 = (await fakeJQuants({ d: 'default' }).fetchRows('d')).map((row) => (row.Code === `${gap}0` ? { ...row, AdjFactor: 0.5 } : row))
  let beats = 0
  await rebuildFrom('2026-12-28', '2026-12-28', fakeJQuants({ '2026-12-28': gapRows28 }).fetchRows, 3, async () => { beats += 1 })
  assert.equal(beats, 1) // P1-4: 1 日ごとにロックを延ばす
  assert.deepEqual((await execAll<{ valid_from: string; valid_to: string | null }>(`SELECT valid_from, valid_to FROM index_constituent_periods
    WHERE ticker = ? ORDER BY valid_from`, [gap])).map((row) => `${row.valid_from}..${row.valid_to}`),
  ['2026-12-25..2026-12-28', '2026-12-28..2026-12-29', '2027-01-05..null'])
  assert.equal((await execGet<{ d: string }>(`SELECT data_as_of AS d FROM index_source_fetches WHERE source_kind = 'rebuild_request' AND status = 'pending_review'`))?.d, '2026-12-28')
  await execRun(`UPDATE index_source_fetches SET status = 'success' WHERE source_kind = 'rebuild_request'`)
  // 確かめの Codex P1: 同じ日から始まる期間を上書きしても、その元の終わり（12/29）を保つ
  await execBatch(switchPeriodStatements(gap, '2026-12-28', 3, 'manual', 'announcement_cli', null, null, null))
  assert.deepEqual((await execAll<{ valid_from: string; valid_to: string | null; f: number }>(`SELECT valid_from, valid_to, effective_factor AS f
    FROM index_constituent_periods WHERE ticker = ? ORDER BY valid_from`, [gap])).map((row) => `${row.valid_from}..${row.valid_to} ${row.f}`),
  [`2026-12-25..2026-12-28 ${(await execGet<{ f: number }>(`SELECT effective_factor AS f FROM index_constituent_periods WHERE ticker = ? AND valid_from = '2026-12-25'`, [gap]))!.f}`,
    '2026-12-28..2026-12-29 3', '2027-01-05..null 7'])
  // 確かめの Codex P1: 手の取り込みの後の作り直しでロックを失っても、取り込みの記録は書きかえない
  await execRun(`INSERT INTO index_source_fetches (index_id, source_kind, requested_at, status, data_as_of) VALUES ('nk225', 'rebuild_request', 1, 'pending_review', '2026-12-28')`)
  const lost = { ...context('2026-12-29', fakeNikkei({}).fetchImpl, fakeJQuants({}).fetchRows, manualDir, []), heartbeat: async () => { throw new Error('update_lock_lost') } }
  await assert.rejects(runManual(lost, ['--factors-file', olderFile]), /update_lock_lost/)
  assert.equal((await execGet<{ s: string }>(`SELECT status AS s FROM index_source_fetches WHERE source_kind = 'manual_factor_csv' ORDER BY id DESC LIMIT 1`))?.s, 'unchanged')
  await execRun(`UPDATE index_source_fetches SET status = 'success' WHERE source_kind = 'rebuild_request'`)
  // P1-4: ロックを失えば（heartbeat が投げれば）、その日は書かない
  const before28 = await execAll(`SELECT * FROM index_constituent_daily WHERE date = '2026-12-28' ORDER BY ticker`)
  await assert.rejects(rebuildFrom('2026-12-28', '2026-12-28', fakeJQuants({ '2026-12-28': 'default' }).fetchRows, 4, async () => { throw new Error('update_lock_lost') }), /update_lock_lost/)
  assert.deepEqual(await execAll(`SELECT * FROM index_constituent_daily WHERE date = '2026-12-28' ORDER BY ticker`), before28)
  // P1-3: 1 日も計算できない作り直しは、済みにしない
  await execRun(`INSERT INTO index_source_fetches (index_id, source_kind, requested_at, status, data_as_of) VALUES ('nk225', 'rebuild_request', 1, 'pending_review', '2027-01-04')`)
  assert.equal((await rebuildFrom('2027-01-04', '2027-01-05', fakeJQuants({}).fetchRows, 5)).complete, false)
  assert.equal((await execGet<{ s: string }>(`SELECT status AS s FROM index_source_fetches WHERE data_as_of = '2027-01-04'`))?.s, 'pending_review')
  await execRun(`UPDATE index_source_fetches SET status = 'success' WHERE source_kind = 'rebuild_request'`)
  // P1-2: 後で外した銘柄（閉じた期間）を、古い CSV の「足す」で戻さない
  const olderMembersFile = path.join(manualDir, 'older-members.csv')
  writeFileSync(olderMembersFile, factorCsv('2026-12-25', MEMBERS, (_ticker, index) => factorOf(index)))
  await runManual(context('2026-12-29', fakeNikkei({}).fetchImpl, fakeJQuants({}).fetchRows, manualDir, []), ['--factors-file', olderMembersFile, '--effective-date', '2026-12-25'])
  assert.equal(Number((await execGet<{ n: number }>(`SELECT COUNT(*) AS n FROM index_constituent_periods WHERE ticker = ? AND (valid_to IS NULL OR valid_to > '2026-12-28')`, [MEMBERS[0]]))?.n), 0)
  // P2-3: 作り直しの警告は、取り込みの記録の件数に関係なく出る
  for (let index = 0; index < 205; index += 1) await execRun(`INSERT INTO index_source_fetches (index_id, source_kind, requested_at, status) VALUES ('nk225', 'manual_official_csv', 9, 'success')`)
  await execRun(`INSERT INTO index_source_fetches (index_id, source_kind, requested_at, status, data_as_of) VALUES ('nk225', 'rebuild_request', 1, 'pending_review', '2026-11-02')`)
  for (let index = 0; index < 205; index += 1) await execRun(`INSERT INTO index_source_fetches (index_id, source_kind, requested_at, status) VALUES ('nk225', 'manual_official_csv', 9, 'success')`)
  const many = await getIndexBreakdownSummary(null)
  assert.ok(many.status === 'ok' && many.quality.rebuildPendingFrom === '2026-11-02')
  await execRun(`UPDATE index_source_fetches SET status = 'success' WHERE source_kind = 'rebuild_request'`)
  await execRun(`DELETE FROM index_source_fetches WHERE source_kind = 'manual_official_csv' AND requested_at = 9`)

  // 1 日 1 回の記録は 1 つの文で作る。同じ日の 2 回目は作らない、番号は作った行のもの（Codex NKA-r1 の 1）
  const first = await startFetchRecord('daily_close_csv', null, Math.floor(Date.parse('2027-01-04T21:10:00+09:00') / 1000), '2027-01-04')
  const second = await startFetchRecord('daily_close_csv', null, Math.floor(Date.parse('2027-01-04T22:10:00+09:00') / 1000), '2027-01-04')
  assert.ok(first !== null && second === null)
  assert.equal((await execGet<{ id: number }>(`SELECT MAX(id) AS id FROM index_source_fetches`))?.id, first)
  await execRun(`DELETE FROM index_source_fetches WHERE id = ?`, [first])

  // 4 日目（12/30）: CSV に分割後の係数 → split_confirmed。前の一覧と半分以上違う CSV は rejected で書かない
  await execRun(`INSERT INTO index_official_daily (index_id, date, close) VALUES ('nk225', '2026-12-29', 50210)`)
  const confirmed = new Map(swapped.map((ticker, index) => [ticker, ticker === split ? before * 2 : factorOf(index + 1)]))
  const confirmedFile = path.join(manualDir, 'confirmed.csv')
  writeFileSync(confirmedFile, factorCsv('2026-12-29', swapped, (ticker) => confirmed.get(ticker)!))
  await runManual(context('2026-12-30', fakeNikkei({}).fetchImpl, fakeJQuants({ '2026-12-29': rows29 }).fetchRows, manualDir, []), ['--factors-file', confirmedFile])
  assert.equal((await execGet<{ basis: string }>(`SELECT factor_basis AS basis FROM index_constituent_periods WHERE ticker = ? AND valid_from = '2026-12-29'`, [split]))?.basis, 'split_confirmed')
  const halfFile = path.join(manualDir, 'half.csv')
  const half = [...swapped.slice(0, 100), ...Array.from({ length: 120 }, (_, index) => String(7000 + index))]
  writeFileSync(halfFile, factorCsv('2026-12-29', half, () => 1))
  const periodsBefore = await execAll('SELECT * FROM index_constituent_periods ORDER BY ticker, valid_from')
  await runManual(context('2026-12-30', fakeNikkei({}).fetchImpl, fakeJQuants({ '2026-12-29': rows29 }).fetchRows, manualDir, []), ['--factors-file', halfFile])
  assert.deepEqual(await execAll('SELECT * FROM index_constituent_periods ORDER BY ticker, valid_from'), periodsBefore)
  assert.equal((await execGet<{ status: string }>(`SELECT status FROM index_source_fetches ORDER BY id DESC LIMIT 1`))?.status, 'rejected')
  // 列の違う CSV は何も書かない（期間も公式の値も）
  const badFile = path.join(manualDir, 'bad.csv')
  writeFileSync(badFile, 'データ日付,終値,始値\n2026/12/30,1,1\n')
  const officialBefore = await execAll('SELECT * FROM index_official_daily ORDER BY date')
  await assert.rejects(runManual(context('2026-12-30', fakeNikkei({}).fetchImpl, fakeJQuants({}).fetchRows, manualDir, []), ['--official-file', badFile]), /見出しが想定と違います/)
  assert.deepEqual(await execAll('SELECT * FROM index_official_daily ORDER BY date'), officialBefore)

  // blocked: その日は止め、前の値は消さない
  const daily = await execAll('SELECT * FROM index_constituent_daily ORDER BY date, ticker')
  const blocked = fakeNikkei({
    [NIKKEI_SOURCES.daily_close_csv]: () => new Response('<html>check</html>', { status: 403, headers: { 'content-type': 'text/html' } }),
    [NIKKEI_SOURCES.factor_csv]: () => new Response('x', { status: 503, headers: { 'cf-mitigated': 'challenge' } }),
  })
  const logBlocked: string[] = []
  await runDaily(context('2026-12-30', blocked.fetchImpl, fakeJQuants({}).fetchRows, manualDir, logBlocked))
  assert.equal(blocked.calls.length, 2)
  assert.equal((await execAll(`SELECT status FROM index_source_fetches WHERE source_kind IN ('daily_close_csv', 'factor_csv') AND requested_at >= ?`,
    [Math.floor(Date.parse('2026-12-30T00:00:00+09:00') / 1000)])).every((row) => row.status === 'blocked'), true)
  assert.deepEqual(await execAll('SELECT * FROM index_constituent_daily ORDER BY date, ticker'), daily)
  assert.ok(logBlocked.filter((line) => line.startsWith('INDEX_BREAKDOWN_WARN')).length >= 2)
  // 引数の誤り
  await assert.rejects(runManual(context('2026-12-30', fakeNikkei({}).fetchImpl, fakeJQuants({}).fetchRows, manualDir, []), ['--effective-date', '2026-12-30']), /Usage/)
  assert.equal(existsSync(path.join(root, 'data', 'index-sources')), false) // 試験は手のフォルダを一時フォルダにする（作業フォルダに書かない）
}

function wiringChecks(): void {
  // 定期処理: INDEX_BREAKDOWN_ENABLED=1 のときだけ、indices の直後に、親のロックで（本番に入れるのは別の承認）
  const update = readFileSync(path.join(root, 'scripts/update-latest.ts'), 'utf8')
  assert.match(update, /\['indices', 'scripts\/batch-indices\.ts', \{\}\],\n\s+\/\/[^\n]*\n\s+\.\.\.\(process\.env\.INDEX_BREAKDOWN_ENABLED === '1'\n\s+\? \[\['index-breakdown', 'scripts\/batch-index-breakdown\.ts', \{ INDEX_BREAKDOWN_SKIP_LOCK: '1' \}\]/)
  const batch = readFileSync(path.join(root, 'scripts/batch-index-breakdown.ts'), 'utf8')
  assert.match(batch, /INDEX_BREAKDOWN_SKIP_LOCK === '1'/)
  assert.match(batch, /acquireExclusiveUpdateLock\('index_breakdown'\)/)
  assert.match(batch, /process\.env\.USE_LOCAL_DB !== '1'\) throw/) // 手で流しても Turso に書かない（Codex NKA-r1 の 4）
  const lock = readFileSync(path.join(root, 'lib/server/update-lock.ts'), 'utf8')
  for (const list of ['EXCLUSIVE_UPDATE_JOB_TYPES', 'JP_STOCKBOARD_UPDATE_JOB_TYPES']) { // 手の CLI と夜の回が互いに待つ（Codex NKA-r1 の 1）
    const start = lock.indexOf(`export const ${list} = [`)
    assert.match(lock.slice(start, lock.indexOf('] as const', start)), /'index_breakdown',/, list)
  }
  assert.match(readFileSync(path.join(root, 'package.json'), 'utf8'), /"batch:index-breakdown": "USE_LOCAL_DB=1 tsx/)
  // 日経の URL はコードに固定、相手は 1 つ
  for (const url of Object.values(NIKKEI_SOURCES)) assert.equal(new URL(url).hostname, NIKKEI_HOST)
  const migrate = readFileSync(path.join(root, 'lib/db/migrate.ts'), 'utf8')
  assert.match(migrate, /\.\.\.INDEX_BREAKDOWN_DDL,/)
  const page = readFileSync(path.join(root, 'app/page.tsx'), 'utf8')
  assert.match(page, /<IndexBreakdownSection date=\{historicalDate\} \/>/)
  assert.match(readFileSync(path.join(root, 'AGENTS.md'), 'utf8'), /indexes\.nikkei\.co\.jp/)
}

async function main(): Promise<void> {
  await fetchRuleChecks()
  membershipChecks()
  wiringChecks()
  await dbChecks()
  console.log('index breakdown PR A tests passed')
}

main().catch((error) => { console.error(error); process.exit(1) })
