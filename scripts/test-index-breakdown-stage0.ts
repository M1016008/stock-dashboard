// 段 0（日経平均の内訳の確かめの CLI）の試験。J-Quants・日経のサイト・DB には触らない。
// J-Quants の代わりに偽の「日付 → 行」の関数を渡し、CSV は一時フォルダに作る（設計書 9-2）。偽物の出どころ:
// - 除数: 日経の FAQ（faq_nikkei_stock_average_jp.pdf、2022-04-04 版）2-6 の例。A 400 円・B 500 円・C 900 円、除数 3 で 600 円。
//   A を外して D 1,000 円を入れると、除数は 4、値は 600 円のまま（設計書 9-2 に写したもの）。
// - 分割: 同じ FAQ の 2-4 の例（1 株 → 10 株、係数 1 → 10）。AdjFactor 0.1 は「1:2 の分割で 0.5」の決まり（設計書 4-4、推測）から。
// - 終値の CSV: 見出しは設計書 2-3 の「データ日付, 終値, 始値, 高値, 安値」。Shift_JIS のバイトは iconv（UTF-8 → SHIFT_JIS）で
//   作って写した。日付の形「2023/01/04」も設計書 2-3。本物の CSV は残っていないので、最後の注意書きの行の文は作りもの（未確認）。
// - 係数の CSV: 列の名前は 12/30 の本物と同じ（対象日付・コード・株価換算係数）。銘柄コード・株価・公式の終値は作りもの。
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import ts from 'typescript'
import { computeBreakdown, factorPath, type ConstituentBar } from '@/lib/index-breakdown/compute'
import { FACTOR_CSV_COLUMNS, parseFactorsCsv } from '@/lib/index-breakdown/factors-csv'
import { decodeCsvBytes, parseOfficialCsv, OFFICIAL_CSV_HEADER } from '@/lib/index-breakdown/official-csv'
import { crossedReviewDate, main, parseCheckArgs, type FetchRows } from './check-index-breakdown'

const root = path.resolve(__dirname, '..')
const directory = mkdtempSync(path.join(os.tmpdir(), 'stockboard-index-breakdown-'))
const HEADER_SJIS = Buffer.from('8366815b835e93fa95742c8f49926c2c8e6e926c2c8d82926c2c88c0926c', 'hex') // 見出しの行（Shift_JIS）
const SENTINEL = 'SENTINEL-NOTICE-COPYRIGHT' // 出力に CSV の中身が入っていないかを見る印
const TODAY = '2026-12-30' // main の「今日」。本当の日付で試験の答えが変わらないように決めておく
const bar = (close: number | null, adjFactor = 1): ConstituentBar => ({ close, adjFactor })
const barsOf = (days: Record<string, Record<string, ConstituentBar>>) =>
  new Map(Object.entries(days).map(([date, rows]) => [date, new Map(Object.entries(rows))]))
const factorCsv = (count: number, notice = '', date = '2026/12/25') => [`${FACTOR_CSV_COLUMNS.date},${FACTOR_CSV_COLUMNS.code},${FACTOR_CSV_COLUMNS.factor}`,
  ...Array.from({ length: count }, (_, index) => `"${date}",${2000 + index}0,${(index % 7) + 0.5}`), notice].join('\n')

function csvChecks(): void {
  // 終値: Shift_JIS の見出し、"..." で囲んだ 3 けた区切り、最後の注意書きの行を飛ばす。
  assert.equal(decodeCsvBytes(HEADER_SJIS), OFFICIAL_CSV_HEADER.join(','))
  const body = '\r\n2026/12/25,"50,100.50",1,1,1\r\n2026/12/26,50200,1,1,1\r\n'
  const official = parseOfficialCsv(decodeCsvBytes(Buffer.concat([HEADER_SJIS, Buffer.from(`${body}${SENTINEL} Nikkei Inc.\r\n`)])))
  assert.deepEqual([...official.closes], [['2026-12-25', 50100.5], ['2026-12-26', 50200]])
  assert.equal(official.noticeSkipped, true)
  assert.equal(parseOfficialCsv(OFFICIAL_CSV_HEADER.join(',') + body).noticeSkipped, false)
  assert.throws(() => parseOfficialCsv(`データ日付,終値,始値,高値${body}`), /見出しが想定と違います/)
  assert.throws(() => parseOfficialCsv(`${OFFICIAL_CSV_HEADER.join(',')}\nnote\n${body}`), /日付で始まりません/)
  // データの形の最後の行（日付らしい・数の列がそろう）は注意書きとして飛ばさず、読めなければ止まる。
  for (const last of ['2026/13/45,50300,1,1,1', 'x,50300,1,1,1']) {
    assert.throws(() => parseOfficialCsv(`${OFFICIAL_CSV_HEADER.join(',')}${body}${last}`), /日付で始まりません/)
  }
  // 係数: 200〜240 銘柄だけ。5 けたのコードは 4 けたに。最後の注意書きの行を飛ばす。列が無ければ止まる。
  const factors = parseFactorsCsv(factorCsv(200, SENTINEL))
  assert.equal(factors.factors.size, 200)
  assert.equal(factors.factors.get('2000'), 0.5)
  assert.equal(factors.noticeSkipped, true)
  assert.equal(parseFactorsCsv(factorCsv(240)).factors.size, 240)
  assert.throws(() => parseFactorsCsv(factorCsv(199)), /銘柄の数が 199/)
  assert.throws(() => parseFactorsCsv(factorCsv(241)), /銘柄の数が 241/)
  assert.throws(() => parseFactorsCsv(factorCsv(200).replace(FACTOR_CSV_COLUMNS.factor, 'x')), /列.*日経が列を変えた/)
  assert.throws(() => parseFactorsCsv(`${factorCsv(200)}\n2026/12/25,20000,1\n`), /同じ銘柄/)
  assert.equal(parseFactorsCsv(factorCsv(200)).asOf, '2026-12-25')
  assert.throws(() => parseFactorsCsv(`${factorCsv(200)}\n2026/12/24,29990,1\n`), /対象日付が 1 つではありません: 2026-12-24, 2026-12-25/)
  assert.throws(() => parseFactorsCsv(factorCsv(200, '', '2026/13/01')), /対象日付が読めません/)
  assert.throws(() => parseFactorsCsv(factorCsv(200, '"2026/12/24"')), /銘柄コードが読めません/) // 日付だけ残った最後の行は飛ばさない
  for (const last of ['2026/12/25,ABCD0,1.5', 'x,1.5,2']) assert.throws(() => parseFactorsCsv(factorCsv(200, last)), /銘柄コードが読めません/)
}

function computeChecks(): void {
  // FAQ 2-6: A 400・B 500・C 900、除数 3 → 600。A を外して D 1,000 を入れると、つながりの式で除数 4、値 600 のまま。
  const before = computeBreakdown({ dates: ['d0', 'd1'], anchorIndex: 1, officialCloses: new Map([['d0', 600]]),
    factors: new Map([['A', 1], ['B', 1], ['C', 1]]),
    bars: barsOf({ d0: { A: bar(400), B: bar(500), C: bar(900) }, d1: { A: bar(400), B: bar(500), C: bar(900) } }) })[0]
  assert.deepEqual([before.divisor, before.computed, before.contributionSum], [3, 600, 0])
  const after = computeBreakdown({ dates: ['d0', 'd1'], anchorIndex: 1, officialCloses: new Map([['d0', 600]]),
    factors: new Map([['B', 1], ['C', 1], ['D', 1]]),
    bars: barsOf({ d0: { A: bar(400), B: bar(500), C: bar(900), D: bar(1000) }, d1: { B: bar(500), C: bar(900), D: bar(1000) } }) })[0]
  assert.deepEqual([after.status, after.divisor, after.computed, after.diff], ['computed', 4, 600, null])

  // FAQ 2-4: 1 株 → 10 株（AdjFactor 0.1）。仮の係数は 前の係数 ÷ AdjFactor = 10。権利落ちの日の寄与は値動きの分（10 × 5）だけ。
  assert.deepEqual(factorPath(1, [1, 0.1], 0), { factors: [1, 10], provisional: [false, true] })
  assert.deepEqual(factorPath(10, [1, 0.1], 1), { factors: [1, 10], provisional: [true, false] }) // CSV が分割の後の係数のとき
  for (const [anchorIndex, factor, provisional] of [[0, 1, ['X']], [1, 10, []]] as const) {
    const [day] = computeBreakdown({ dates: ['d0', 'd1'], anchorIndex, officialCloses: new Map([['d0', 1500]]),
      factors: new Map([['X', factor], ['Y', 1]]),
      bars: barsOf({ d0: { X: bar(1000), Y: bar(500) }, d1: { X: bar(105, 0.1), Y: bar(500) } }) })
    assert.deepEqual([day.divisor, day.computed, day.contributions.get('X'), day.provisionalFactor], [1, 1550, 50, provisional])
  }

  // 値が無い銘柄は寄与 0（次の日は埋めた値が基準）。一度も値が無い銘柄は外して数える。前の日の公式の終値が無い日は計算しない。
  const days = computeBreakdown({ dates: ['d0', 'd1', 'd2', 'd3'], anchorIndex: 3,
    officialCloses: new Map([['d0', 21000], ['d1', 21300], ['d3', 21500]]),
    factors: new Map([['P', 2.5], ['Q', 1], ['R', 0.3], ['N', 1]]),
    bars: barsOf({ d0: { P: bar(4000), Q: bar(9000), R: bar(30000) }, d1: { P: bar(4100), Q: bar(8900) },
      d2: { P: bar(4050), Q: bar(9100), R: bar(30500) }, d3: { P: bar(4200), Q: bar(9050), R: bar(29900) } }) })
  // N は一度も値が無い（要確認）ので、値は出すが computed_incomplete。値が無く基準価格で埋めただけの日（CLI の試験）は computed。
  assert.deepEqual(days.map((day) => day.status), ['computed_incomplete', 'computed_incomplete', 'no_previous_official'])
  assert.deepEqual([days[0].contributions.get('R'), days[0].missingPrice, days[0].noBase], [0, ['R'], ['N']])
  for (const day of days.slice(0, 2)) {
    assert.ok(Math.abs(day.contributionSum! - (day.computed! - day.previousOfficialClose!)) < 1e-9)
  }
  assert.equal(days[1].diff, null) // d2 の公式の終値はまだ
  assert.equal(days[2].computed, null)
}

async function cliChecks(): Promise<void> {
  assert.deepEqual(parseCheckArgs(['--factors', 'f', '--official', 'o', '--out', 'x'], '2026-12-30'),
    { factors: 'f', official: 'o', out: 'x', days: 20, to: '2026-12-30', today: '2026-12-30' })
  for (const argv of [['--factors', 'f', '--official', 'o'], ['--factors', 'f', '--official', 'o', '--out', 'x', '--days', '0'],
    ['--factors', 'f', '--official', 'o', '--out', 'x', '--days', '61'], ['--factors', 'f', '--official', 'o', '--out', 'x', '--url', 'y']]) {
    assert.throws(() => parseCheckArgs(argv, '2026-12-30'), /Usage/)
  }
  const factorsPath = path.join(directory, 'factors.csv')
  const officialPath = path.join(directory, 'official.csv')
  writeFileSync(factorsPath, factorCsv(200, SENTINEL))
  writeFileSync(officialPath, Buffer.concat([HEADER_SJIS, Buffer.from(['', '2026/12/18,49800,1,1,1', '2026/12/19,49900,1,1,1',
    '2026/12/21,49950,1,1,1', '2026/12/22,50000,1,1,1', '2026/12/23,50100,1,1,1', '2026/12/24,50050,1,1,1',
    '2026/12/25,50300,1,1,1', `${SENTINEL},2026`].join('\r\n'))]))
  const fakeKey = 'stage0-fake-jquants-key-for-redaction'
  process.env.JQUANTS_API_KEY = fakeKey // 隔離の中では空。偽の値で「キーを出さない」を確かめる
  const asked: string[] = []
  // 12/28 は新しい側の端で行が無い（まだ）。12/23 は間で行が無い（データの抜け）ので、12/24 は 12/22 と比べない。
  // 12/19（土）は終値の CSV にだけある日で、これも抜けとして 12/21 を計算しない。12/22 は 150 銘柄だけ（止まらない）。
  const fetchRows: FetchRows = async (date) => {
    asked.push(date)
    if (date === '2026-12-28' || date === '2026-12-23') return []
    const count = date === '2026-12-22' ? 150 : 200
    return Array.from({ length: count }, (_, index) => ({ Code: `${2000 + index}0`, C: 1000 + index + Number(date.slice(8)), AdjFactor: 1 }))
  }
  const out = path.join(directory, 'out.json')
  const logs: string[] = []
  assert.equal(await main(['--factors', factorsPath, '--official', officialPath, '--out', out, '--days', '4', '--to', '2026-12-28'],
    fetchRows, (line) => logs.push(line), (line) => logs.push(line), TODAY), 0)
  assert.deepEqual(asked, ['2026-12-28', '2026-12-25', '2026-12-24', '2026-12-23', '2026-12-22', '2026-12-21', '2026-12-18'])
  const text = readFileSync(out, 'utf8')
  const report = JSON.parse(text)
  assert.deepEqual(report.tradingDates, ['2026-12-18', '2026-12-21', '2026-12-22', '2026-12-24', '2026-12-25'])
  assert.deepEqual([report.notYetDates, report.jquantsMissingDates], [['2026-12-28'], ['2026-12-19', '2026-12-23']])
  assert.deepEqual(report.days.map((day: { status: string }) => day.status),
    ['previous_day_missing', 'computed', 'previous_day_missing', 'computed'])
  assert.deepEqual([report.days[0].computed, report.days[1].missingPriceCount], [null, 50]) // 埋めただけの日は computed
  for (const day of report.days.filter((item: { computed: number | null }) => item.computed !== null)) {
    assert.ok(Math.abs(day.contributionSum - (day.computed - day.previousOfficialClose)) <= 0.011)
  }
  assert.equal(report.inputs.factors.columnsConfirmed, true)
  assert.deepEqual([report.constituentsAssumedConstant, report.factorsAsOf], [true, '2026-12-25'])
  assert.equal(report.inputs.official.noticeSkipped, true)
  for (const output of [text, logs.join('\n')]) {
    assert.ok(!output.includes(SENTINEL) && !output.includes(fakeKey) && !output.includes('20010,1.5'), 'CSV の中身やキーが出力にある')
  }

  // --out がすでにあれば、J-Quants を呼ぶ前に止まり、ファイルはそのまま。エラーの文のキーは消す。
  asked.length = 0
  assert.equal(await main(['--factors', factorsPath, '--official', officialPath, '--out', out], fetchRows, () => {}, (line) => logs.push(line), TODAY), 1)
  assert.deepEqual([asked, readFileSync(out, 'utf8'), logs.at(-1)?.includes('上書きしません')], [[], text, true])
  const failing: FetchRows = async () => { throw new Error(`J-Quants 失敗 key=${fakeKey}`) }
  assert.equal(await main(['--factors', factorsPath, '--official', officialPath, '--out', path.join(directory, 'b.json')],
    failing, () => {}, (line) => logs.push(line), TODAY), 1)
  assert.deepEqual([logs.at(-1), existsSync(path.join(directory, 'b.json'))], ['J-Quants 失敗 key=[redacted]', false])
  // 係数の CSV の対象日付が、窓の最後の取引日（12/28 は行が無いので 12/25）と違えば、計算せず書かない（D1、12/30）。
  const staleFactors = path.join(directory, 'factors-1224.csv')
  writeFileSync(staleFactors, factorCsv(200, '', '2026/12/24'))
  assert.equal(await main(['--factors', staleFactors, '--official', officialPath, '--out', path.join(directory, 'e.json'), '--days', '4',
    '--to', '2026-12-28'], fetchRows, () => {}, (line) => logs.push(line), TODAY), 1)
  assert.deepEqual([/対象日付 2026-12-24 が、窓の最後の取引日 2026-12-25 と違います/.test(logs.at(-1) ?? ''), existsSync(path.join(directory, 'e.json'))], [true, false])
  // 窓が定期見直しの日（10 月の最初の取引日 2026-10-01）をまたぐなら、J-Quants を呼ぶ前に断る。見直しの日から始まる窓は使える。
  asked.length = 0
  assert.equal(await main(['--factors', factorsPath, '--official', officialPath, '--out', path.join(directory, 'c.json'),
    '--days', '4', '--to', '2026-10-05'], fetchRows, () => {}, (line) => logs.push(line), TODAY), 1)
  assert.deepEqual([asked, /定期見直し.*2026-10-01/.test(logs.at(-1) ?? '')], [[], true])
  // 窓に見直しの日が無くても、窓の後から今日までにあれば、今の係数の CSV は窓の日の物ではないので断る（Codex 2 周目）。
  asked.length = 0
  assert.equal(await main(['--factors', factorsPath, '--official', officialPath, '--out', path.join(directory, 'd.json'),
    '--days', '4', '--to', '2026-09-29'], fetchRows, () => {}, (line) => logs.push(line), TODAY), 1)
  assert.deepEqual([asked, /今日（2026-12-30）.*定期見直しの日 2026-10-01/.test(logs.at(-1) ?? '')], [[], true])
  assert.deepEqual([crossedReviewDate('2026-09-30', '2026-10-05'), crossedReviewDate('2026-10-01', '2026-10-05'),
    crossedReviewDate('2027-03-30', '2027-04-02')], ['2026-10-01', null, '2027-04-01'])
  delete process.env.JQUANTS_API_KEY
}

// CLI からたどれる import に lib/db/ が無い。外の道具は node の 3 つだけ。fetch するのは lib/jquants.ts だけ（日経には行かない）。
function importGraphChecks(): void {
  const seen = new Set<string>()
  const external = new Set<string>()
  const visit = (file: string): void => {
    if (seen.has(file)) return
    seen.add(file)
    for (const { fileName: spec } of ts.preProcessFile(readFileSync(file, 'utf8'), true, true).importedFiles) {
      if (!spec.startsWith('.') && !spec.startsWith('@/')) { external.add(spec); continue }
      const base = spec.startsWith('@/') ? path.join(root, spec.slice(2)) : path.resolve(path.dirname(file), spec)
      const resolved = [`${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')].find(existsSync)
      assert.ok(resolved, `import を解決できない: ${spec}（${file}）`)
      visit(resolved)
    }
  }
  visit(path.join(root, 'scripts/check-index-breakdown.ts'))
  const files = [...seen].map((file) => path.relative(root, file))
  assert.ok(files.includes('lib/jquants.ts') && files.includes('lib/index-breakdown/compute.ts'), files.join(','))
  assert.deepEqual(files.filter((file) => file.includes('lib/db/')), [])
  assert.deepEqual([...external].sort(), ['node:crypto', 'node:fs', 'node:path'])
  // import では見えないファイルの読み書き・ネットワークを、文の上で確かめる。ネットワークに出るのは lib/jquants.ts だけ。
  const source = (file: string) => readFileSync(path.join(root, file), 'utf8')
  const own = files.filter((file) => file === 'scripts/check-index-breakdown.ts' || file.startsWith('lib/index-breakdown/'))
  assert.equal(own.length, 4, own.join(','))
  for (const file of own) assert.doesNotMatch(source(file), /libsql|sqlite|createClient|\.db'|fetch\(|http/i, file)
  assert.deepEqual(files.filter((file) => /\bfetch\(|https?:\/\/|nikkei\.co\.jp/.test(source(file))), ['lib/jquants.ts'])
  assert.doesNotMatch(source('lib/jquants.ts'), /nikkei\.co\.jp/)
  const scripts = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).scripts
  assert.equal(scripts['check:index-breakdown'], 'tsx --env-file=.env.local scripts/check-index-breakdown.ts') // USE_LOCAL_DB なし
}

async function run(): Promise<void> {
  csvChecks()
  computeChecks()
  await cliChecks()
  importGraphChecks()
  console.log('index breakdown stage 0: PASS')
}

run().finally(() => rmSync(directory, { recursive: true, force: true })).catch((error) => {
  console.error(error)
  process.exitCode = 1
})
