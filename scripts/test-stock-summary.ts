// lib/stock-summary.ts（③ S1 の銘柄の概要のカード）の試験。開く DB は :memory: の libsql だけ。
import assert from 'node:assert/strict'
import { createClient } from '@libsql/client'
import {
  formatLargeJp, formatPrice, formatSignedPercent, formatSignedPrice, businessKindOf, parseConsolidatedBusiness, sessionReturn, signedTextTone, toneClass,
  type BusinessSegment, type ConsolidatedBusiness, type SessionReturn, type SummaryOhlcvRow,
} from '@/lib/stock-summary'

// ---- 1. sessionReturn ----
// 2026-09-01 からの平日 70 日（祝日 6 日を除く）を市場の営業日 S にする。
const HOLIDAYS = ['2026-09-21', '2026-09-22', '2026-09-23', '2026-10-12', '2026-11-03', '2026-11-23']
const S: string[] = []
for (let t = Date.UTC(2026, 8, 1); S.length < 70; t += 864e5) {
  const iso = new Date(t).toISOString().slice(0, 10)
  if (new Date(t).getUTCDay() % 6 !== 0 && !HOLIDAYS.includes(iso)) S.push(iso)
}
const WEEKEND = '2026-12-05' // 土曜（営業日ではない）
assert.ok(!S.includes(WEEKEND) && S[0] < WEEKEND && WEEKEND < S[69])
const A = S[69]
// 基準日 S[69] = 150。5/20/60 日前（S[64]/S[49]/S[9]）= 120/100/75。1 日ずれると別の値になるよう両隣も変える。
const CLOSES: Record<number, number> = { 69: 150, 64: 120, 63: 999, 65: 998, 49: 100, 48: 997, 50: 996, 9: 75, 8: 995, 10: 994 }
const row = (date: string, close: number): SummaryOhlcvRow => ({ date, open: close, high: close, low: close, close, volume: 1000 })
const full = S.map((date, i) => row(date, CLOSES[i] ?? 1000 + i))
const without = (...gone: number[]) => full.filter((_, i) => !gone.includes(i))
const withClose = (at: number, close: number) => full.map((r, i) => (i === at ? row(r.date, close) : r))
const ok = (value: number): SessionReturn => ({ value, reason: null })
const ng = (reason: string): SessionReturn => ({ value: null, reason })
const base20Missing = ng(`${S[49].slice(5).replace('-', '/')} の終値なし`)

const returnCases: [string, SummaryOhlcvRow[], string[], string | null, number, SessionReturn][] = [
  ['5日', full, S, A, 5, ok(25)],
  ['20日', full, S, A, 20, ok(50)],
  ['60日', full, S, A, 60, ok(100)],
  ['営業日が逆順・重複', full, [...S].reverse().concat(S.slice(30, 50), S), A, 20, ok(50)],
  ['基準日より後の営業日は数えない', full, S, S[60], 5, ok((100 * (1060 - 1055)) / 1055)],
  // 銘柄の行で数えると S[43] になる。市場の営業日で数えるので S[49] のまま
  ['途中の売買停止は飛ばさない', without(52, 53, 54, 55, 56, 57), S, A, 20, ok(50)],
  ['n 日前に行が無い（前の日で埋めない）', without(49), S, A, 20, base20Missing],
  ['n 日前に行が無くても 5 日は出る', without(49), S, A, 5, ok(25)],
  ['基準日に行が無い（売買停止）', without(69), S, A, 5, ng(`${A.slice(5).replace('-', '/')} の終値なし`)],
  ['営業日が 20 本だけ', full, S.slice(50), A, 20, ng('20営業日前の値なし')],
  ['営業日がちょうど 21 本', full, S.slice(49), A, 20, ok(50)],
  ['基準日が営業日に無い（週末）', full, S, WEEKEND, 5, ng(`${WEEKEND.slice(5).replace('-', '/')} の終値なし`)],
  ['n 日前の終値 0', withClose(49, 0), S, A, 20, base20Missing],
  ['n 日前の終値が負', withClose(49, -5), S, A, 20, base20Missing],
  ['基準日の終値 0 は値なし（表の SQL と同じ、#204 の c59954c）', withClose(69, 0), S, A, 20, ng(`${A.slice(5).replace('-', '/')} の終値なし`)],
  ['基準日の終値 NaN', withClose(69, Number.NaN), S, A, 20, ng(`${A.slice(5).replace('-', '/')} の終値なし`)],
  ['基準日が分からない', full, S, null, 20, ng('基準の日が不明')],
  // 営業日と基準日を 2 回に分けて読み、間に日が足された形。表の SQL は行のある日を数えるので、基準日を入れる
  ['営業日に基準日が無いが行はある', full, S.slice(0, 69), A, 5, ok(25)],
]
for (const [label, rows, sessions, anchor, n, expected] of returnCases) {
  assert.deepEqual(sessionReturn(rows, sessions, anchor, n), expected, label)
  // 理由は値の下に 1 行で出す（幅 11 字。長い文は 3 行に折れていた、オーナー 12/30）
  if (expected.reason) assert.ok([...expected.reason].length <= 11, `${label}: ${expected.reason}`)
}

// 表の 20日騰落と同じ数え方かを :memory: の SQLite で確かめる。出どころは T4（#204、c59954c）の app/api/screener/route.ts:
//   :319-324 の pd.d20_full（DISTINCT date を新しい順に 21 本取り、21 本あるときだけ一番古い日。足りなければ NULL）、
//   :358「CASE WHEN d20c.close > 0 AND cur.close > 0 THEN 100.0 * (cur.close - d20c.close) / d20c.close END」、
//   :485 などの = の結び（cur.date = s.date、d20c.date = pd.d20_full）。この worktree には #204 が無いので写して使う。
// 表は daily_snapshots の行だけを並べるが、ここは基準日に行の無い銘柄も見るため ohlcv_daily の銘柄を全部並べる。
// 5・60 日は LIMIT を n+1 に替えた同じ形。
const tableSql = (n: number) => `
  WITH pd AS (SELECT (SELECT CASE WHEN COUNT(*) = ${n + 1} THEN MIN(date) END FROM (SELECT DISTINCT date FROM ohlcv_daily WHERE date <= ? ORDER BY date DESC LIMIT ${n + 1})) AS d20)
  SELECT t.ticker, CASE WHEN d20c.close > 0 AND cur.close > 0 THEN 100.0 * (cur.close - d20c.close) / d20c.close END AS ret
  FROM (SELECT DISTINCT ticker FROM ohlcv_daily) t CROSS JOIN pd
  LEFT JOIN ohlcv_daily cur ON cur.ticker = t.ticker AND cur.date = ?
  LEFT JOIN ohlcv_daily d20c ON d20c.ticker = t.ticker AND d20c.date = pd.d20
  ORDER BY t.ticker`
const tickers: Record<string, SummaryOhlcvRow[]> = {
  A: full,
  B: without(30, 31, 32, 33, 34, 35, 49), // 売買停止が 2 回
  C: without(69), // 基準日に停止
  D: withClose(49, 0),
  E: full.slice(55), // 上場が遅い
  F: full.filter((_, i) => i % 4 !== 0), // 4 日に 1 日抜け
}

async function parity(): Promise<number> {
  const client = createClient({ url: ':memory:' })
  await client.execute('CREATE TABLE ohlcv_daily (ticker TEXT NOT NULL, date TEXT NOT NULL, open REAL, high REAL, low REAL, close REAL, volume REAL, PRIMARY KEY (ticker, date))')
  await client.batch(Object.entries(tickers).flatMap(([ticker, rows]) => rows.map((r) => ({
    sql: 'INSERT INTO ohlcv_daily VALUES (?, ?, ?, ?, ?, ?, ?)', args: [ticker, r.date, r.open, r.high, r.low, r.close, r.volume],
  }))), 'write')
  // カードに渡す営業日は重複・並びの乱れたまま（全銘柄の行の日付）
  const sessions = (await client.execute('SELECT date FROM ohlcv_daily')).rows.map((r) => String(r.date))
  let compared = 0
  for (const n of [5, 20, 60]) {
    for (const anchor of [A, S[60], WEEKEND, S[49], S[20]]) {
      if (S.filter((d) => d <= anchor).length < n + 1) continue
      const rows = (await client.execute({ sql: tableSql(n), args: [anchor, anchor] })).rows
      assert.deepEqual(rows.map((r) => r.ticker), Object.keys(tickers))
      for (const r of rows) {
        const actual = sessionReturn(tickers[String(r.ticker)], sessions, anchor, n).value
        assert.equal(actual, r.ret == null ? null : Number(r.ret), `${r.ticker} n=${n} ${anchor}`)
        compared += 1
      }
    }
  }
  // 比べが空（全部 null）にならないよう、最新日の 20 日を値で書く: A・F は 50、B〜E は値なし
  const latest = (await client.execute({ sql: tableSql(20), args: [A, A] })).rows.map((r) => r.ret)
  assert.deepEqual(latest, [50, null, null, null, null, 50])
  // 営業日が 21 本に満たない日は、表もここも値なし（#204 の d5f31ae の前は、表だけ一番古い日で数えていた）
  const short = (await client.execute({ sql: tableSql(20), args: [S[10], S[10]] })).rows[0]
  assert.equal(short.ret, null)
  assert.deepEqual(sessionReturn(full, sessions, S[10], 20), ng('20営業日前の値なし'))
  // 基準日の終値が 0 円の日も、表もここも値なし（−100% にしない。#204 の c59954c）
  const zero = (await client.execute({ sql: tableSql(20), args: [S[49], S[49]] })).rows.find((r) => r.ticker === 'D')
  assert.equal(zero?.ret, null)
  assert.equal(sessionReturn(tickers.D, sessions, S[49], 20).value, null)
  client.close()
  return compared
}

// ---- 2. parseConsolidatedBusiness ----
const seg = (name: string, share: number, margin: number | null = null): BusinessSegment => ({ name, share, margin })
const NIDEC = [seg('精密主軸', 48, 12), seg('減速機', 31, 9), seg('FA装置', 15, 5), seg('他', 6, 2)]
const only = (...segments: BusinessSegment[]): ConsolidatedBusiness => ({ kind: '連結', segments, overseas: null, overseasLabel: null })
const abroad = (segments: BusinessSegment[], overseas: number, overseasLabel: '海外' | '輸出' = '海外'): ConsolidatedBusiness => ({ kind: '連結', segments, overseas, overseasLabel })
const businessCases: [string | null | undefined, ConsolidatedBusiness | null][] = [
  ['精密主軸48(12)，減速機31(9)，FA装置15(5)，他6(2)【海外】52', abroad(NIDEC, 52)],
  ['【連結事業】精密主軸４８（１２），減速機３１（９），ＦＡ装置１５（５），他６（２）【海外】５２', abroad(NIDEC, 52)],
  ['精密主軸48(12)，減速機31(9)，FA装置15(5)，他6(2)【海外】52〈26・3〉', abroad(NIDEC, 52)],
  ['精密主軸48(12)，減速機31(9)，FA装置15(5)，他6(2)【海外】52〈25.12〉', abroad(NIDEC, 52)],
  ['A100【海外】52〈北米30〉', null], // 決算期でない〈〉は消さずに文のまま（Codex 12/30 2 周目）
  // 数の後ろに読めない字が続くときは、切り捨てずに文のまま（Codex 12/30）
  ['精密主軸48(12)，減速機31(9)，FA装置15(5)，他6(2)【海外】52，北米30', null],
  ['精密主軸48(12)，減速機31(9)，FA装置15(5)，他6(2)【海外】', null],
  ['【連結事業】〈26・3〉精密主軸48(12)，他52(2)', only(seg('精密主軸', 48, 12), seg('他', 52, 2))],
  ['〈26・3〉半導体70(▲3)，素材30(-3)', only(seg('半導体', 70, -3), seg('素材', 30, -3))],
  ['半導体70(△1.5)，素材30(－3)', only(seg('半導体', 70, -1.5), seg('素材', 30, -3))],
  ['機械60、サービス40', only(seg('機械', 60), seg('サービス', 40))],
  ['事業100', only(seg('事業', 100))],
  ['5G関連30，通信機器70', only(seg('5G関連', 30), seg('通信機器', 70))],
  // 輸出は海外売上と同じ意味とは限らないので、どちらかを残す（Codex 12/30）
  ['ソフト60(10)，他40【輸出】35', abroad([seg('ソフト', 60, 10), seg('他', 40)], 35, '輸出')],
  ['A 60 ( 12 )，B　40', only(seg('A', 60, 12), seg('B', 40))],
  ['A60.5(1.5)，B39.5', only(seg('A', 60.5, 1.5), seg('B', 39.5))],
  ['A50，B40', only(seg('A', 50), seg('B', 40))], // 合計 90（下の端）
  ['A100，B20', only(seg('A', 100), seg('B', 20))], // 合計 120（上の端）
  ['A50，B39', null], ['A100，B21', null],
  ['精密主軸，減速機', null], ['A60，その他', null], ['その他', null], ['【海外】52', null],
  ['', null], ['   ', null], [null, null], [undefined, null],
  ['【連結事業】 〈26・3〉A60，B40', only(seg('A', 60), seg('B', 40))], ['〈26・3〉【連結事業】A60，B40', only(seg('A', 60), seg('B', 40))],
  ['A60，調整▲5，B45', null], // 負の構成は帯にしない（文のまま）
  ['【単独事業】ソフト100(15)', { ...only(seg('ソフト', 100, 15)), kind: '単独' }], ['単独事業:〈26・3〉A60，B40', { ...only(seg('A', 60), seg('B', 40)), kind: '単独' }], ['連結事業：A60，B40', only(seg('A', 60), seg('B', 40))],
]
for (const [input, expected] of businessCases) assert.deepEqual(parseConsolidatedBusiness(input), expected, String(input))
// 読めずに文のまま出すときも、見出しは文の先頭で連結・単独を決める（Codex 前の見直し 12/30）
for (const [input, kind] of [['【単独事業】ソフト100【海外】52，北米30', '単独'], ['〈26・3〉 単独事業:読めない文', '単独'], ['【連結事業】読めない文', '連結'], ['読めない文', '連結'], [null, '連結']] as const) {
  assert.equal(businessKindOf(input), kind, String(input))
}
assert.equal(parseConsolidatedBusiness('【単独事業】ソフト100【海外】52，北米30'), null, '上の 1 つ目は文のまま出る形')

// ---- 3. 表示の形 ----
// 決まり 2.4 と #200 の lib/table-format.ts と同じ形（マイナスは「−」、0 は符号なし、有効数字 3〜4 桁。⑤の読み 12/30）
const yenCases: [number | null | undefined, string][] = [
  [0, '0'], [9999, '9,999'], [1e4, '1.00万'], [15_000, '1.50万'], [1_862_000, '186.2万'], [99_949_999, '9,995万'],
  [1e8, '1.00億'], [1.25e8, '1.25億'], [5.29e9, '52.9億'], [9.94e9, '99.4億'], [1e10, '100.0億'], [1.234e10, '123.4億'], [1.82e11, '1,820億'],
  [1e12, '1.00兆'], [1.15e12, '1.15兆'], [1.234e13, '12.3兆'],
  [-9999, '−9,999'], [-1e4, '−1.00万'], [-1.5e8, '−1.50億'], [-1e12, '−1.00兆'],
  [null, '—'], [undefined, '—'], [Number.NaN, '—'], [Infinity, '—'], [-Infinity, '—'],
  // 丸めて上の単位に届いたら上の単位。負の数も同じ丸め、−0 は出さない
  [99_999_999, '1.00億'], [999_999_999_999, '1.00兆'], [9999.5, '1.00万'], [-15_000, '−1.50万'], [-0.4, '0'],
  // 丸めて桁が増えたら丸め直す（5 桁にしない。Codex 前の見直し 12/30）
  [9_999_500, '1,000万'], [99_995, '10.0万'], [999_950, '100.0万'], [99_995_000_000, '1,000億'], [-9_999_500, '−1,000万'], [9_994_999, '999.5万'],
  // ちょうど半分の値を小さく丸めない（10,050 は 1.005万 → 1.01万。Codex 12/30）
  [10_050, '1.01万'], [-10_050, '−1.01万'], [100_500_000, '1.01億'], [1_005_000_000_000, '1.01兆'], [10_250, '1.03万'],
]
for (const [value, expected] of yenCases) assert.equal(formatLargeJp(value), expected, `large ${value}`)
// 色は出した字の符号で決める（値幅が 0.0 に丸まる、率だけ 0.00% に丸まる日も、字と色が合う。Codex 12/30）
assert.equal(signedTextTone(formatSignedPrice(1)), 'up')
assert.equal(signedTextTone(formatSignedPercent(0.002)), 'neutral')
assert.equal(signedTextTone(formatSignedPrice(-0.5)), 'down')
assert.equal(signedTextTone(formatSignedPrice(0.04)), 'neutral')
assert.equal(signedTextTone(formatSignedPercent(-0.004)), 'neutral')
assert.equal(signedTextTone('—'), 'neutral')

const pctCases: [number | null | undefined, string, string][] = [
  [12.5, '+12.50%', 'up'], [-3.456, '−3.46%', 'down'], [0.01, '+0.01%', 'up'], [-0.01, '−0.01%', 'down'],
  [0, '0.00%', 'neutral'], [-0, '0.00%', 'neutral'], [0.004, '0.00%', 'neutral'], [-0.004, '0.00%', 'neutral'], [100, '+100.00%', 'up'],
  [null, '—', 'neutral'], [undefined, '—', 'neutral'], [Number.NaN, '—', 'neutral'], [Infinity, '—', 'neutral'], [-Infinity, '—', 'neutral'],
]
for (const [value, text, tone] of pctCases) {
  assert.equal(formatSignedPercent(value), text, `percent ${value}`)
  assert.equal(toneClass(value), tone, `tone ${value}`)
}

const priceCases: [number | null | undefined, string][] = [
  [1234.56, '1,234.6'], [1234, '1,234'], [645.5, '645.5'], [-5.25, '−5.3'], [0.05, '0.1'], [1e6, '1,000,000'], [0, '0'],
  [null, '—'], [undefined, '—'], [Number.NaN, '—'], [Infinity, '—'], [-0, '0'], [-0.04, '0.0'],
]
for (const [value, expected] of priceCases) assert.equal(formatPrice(value), expected, `price ${value}`)
const signedPriceCases: [number | null | undefined, string][] = [
  [12, '+12'], [12.34, '+12.3'], [-5.25, '−5.3'], [0, '0'], [-0, '0'], [0.04, '0.0'], [-0.04, '0.0'], [null, '—'],
]
for (const [value, expected] of signedPriceCases) assert.equal(formatSignedPrice(value), expected, `signed price ${value}`)
// マイナスの字は「−」（U+2212）だけ。ASCII の「-」を数の前に出さない
for (const text of [...yenCases.map(([v]) => formatLargeJp(v)), ...pctCases.map(([v]) => formatSignedPercent(v)), ...priceCases.map(([v]) => formatPrice(v))]) {
  assert.doesNotMatch(text, /^-/, text)
}

parity().then((compared) => {
  console.log(`stock-summary tests passed: sessionReturn ${returnCases.length} cases + ${compared} SQL parity checks, `
    + `business ${businessCases.length}, yen ${yenCases.length}, percent/tone ${pctCases.length}, price ${priceCases.length}`)
}).catch((error) => {
  console.error(error)
  process.exit(1)
})
