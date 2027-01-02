// 次の 6 ステージの見込みを読む部分（lib/server/stage-outlook.ts・/api/stage-outlook）と画面の形（lib/stage-outlook-view.ts）を、
// 隔離した試験環境の DB（run-isolated-runtime.ts test が作る一時フォルダ）の合成データで確かめる。本番の DB は開かない。
// 行の形は lib/stage-outlook.ts の DDL（scripts/build-stage-outlook.ts が作る表）と同じ。
import './lib/require-isolated-test-db'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { NextRequest } from 'next/server'
import { execRun } from '@/lib/db/client'
import { assertIsolatedRuntimeEnvironment } from '@/lib/runtime/isolation'
import { STAGE_OUTLOOK_DDL, STAGE_OUTLOOK_DEFINITION, STAGE_OUTLOOK_V2_DEFINITION, type StageOutlookNextRow, type StageOutlookSummaryRow } from '@/lib/stage-outlook'
import { buildStageOutlookBaseline, buildStageOutlookHistogram, buildStageOutlookHorizon, formatStageOutlookReturn, stageOutlookDistributionShortage, stageOutlookShortage } from '@/lib/stage-outlook-view'
import { getStageOutlook, isStageOutlookCode } from '@/lib/server/stage-outlook'
import { GET } from '@/app/api/stage-outlook/route'

if (assertIsolatedRuntimeEnvironment() !== 'test' || !process.env.STOCKBOARD_DB_PATH?.includes('stockboard-test-')) {
  throw new Error('run this test through `npm run test:stage-outlook-read` (isolated test runtime)')
}

const summary = (horizonDays: number, nUp: number, nDown: number, nFlat: number, nTickersUp: number, nTickersDown: number): StageOutlookSummaryRow =>
  ({ code: '211111', horizonDays, nUp, nDown, nFlat, nTickersUp, nTickersDown, nDates: 900, nExcluded: 7 })
const next = (horizonDays: number, direction: 'up' | 'down', nextCode: string, n: number, nTickers = 30): StageOutlookNextRow =>
  ({ code: '211111', horizonDays, direction, nextCode, n, nTickers })

function viewChecks(): void {
  // 上がった・下がったの割合は変わらずを入れずに、場面の数は変わらずを入れて
  const rows = [
    ...['111111', '211111', '611111', '111121', '112111', '221111', '111211', '121111', '122111', '111112'].map((code, i) => next(20, 'up', code, 100 - i * 5)),
    next(20, 'down', '321111', 30, 12), next(20, 'down', '331111', 10, 5),
    next(10, 'up', '111111', 5, 3),
  ]
  const view = buildStageOutlookHorizon([summary(20, 865, 40, 15, 120, 17), summary(10, 5, 0, 0, 3, 0)], rows, 20)!
  assert.equal(view.nScenes, 865 + 40 + 15)
  assert.equal(Math.round(view.up.share! * 1000), Math.round((865 / 905) * 1000))
  assert.equal(view.up.rows.length, 8)
  assert.deepEqual(view.up.rows.map((row) => row.nextCode).slice(0, 2), ['111111', '211111'])
  assert.deepEqual(view.up.other, { n: (100 - 8 * 5) + (100 - 9 * 5), share: ((100 - 8 * 5) + (100 - 9 * 5)) / 865 })
  assert.equal(view.up.rows[0].share, 100 / 865)
  // 足りる側は null、足りない側（40 件・17 銘柄）は 2 つの理由
  assert.equal(view.up.shortage, null)
  assert.equal(view.down.shortage, '40 件（50 件未満）・17 銘柄（20 銘柄未満）')
  assert.equal(view.down.other, null)
  assert.equal(stageOutlookShortage(50, 20), null)
  assert.equal(stageOutlookShortage(60, 19), '19 銘柄（20 銘柄未満）')
  // その期間の行が無ければ null、片側が 0 件なら割合 0 と「この側の場面なし」
  assert.equal(buildStageOutlookHorizon([summary(20, 1, 1, 0, 1, 1)], [], 10), null)
  const oneSide = buildStageOutlookHorizon([summary(10, 5, 0, 0, 3, 0)], rows, 10)!
  assert.equal(oneSide.down.share, 0)
  assert.equal(oneSide.down.rows.length, 0)
  // 場面がすべて変わらずなら割合は出さない
  assert.equal(buildStageOutlookHorizon([summary(10, 0, 0, 4, 0, 0)], [], 10)!.up.share, null)
  // 比べる基準：全部のコードを足した割合。差は画面に出す丸めた % どうしの差
  const base = [{ horizonDays: 20, nUp: 510, nDown: 490 }, { horizonDays: 10, nUp: 0, nDown: 0 }]
  const ok = buildStageOutlookHorizon([summary(20, 540, 460, 9, 120, 110)], [], 20)!
  assert.deepEqual(buildStageOutlookBaseline(base, ok, 20), { upShare: 0.51, downShare: 0.49, diffPt: 3 })
  // 丸めた値どうし：53.6% と 51.4% は 54−51 で +3（生の差 2.2 を丸めた 2 ではない）
  const near = buildStageOutlookHorizon([summary(20, 536, 464, 0, 120, 110)], [], 20)!
  assert.equal(buildStageOutlookBaseline([{ horizonDays: 20, nUp: 514, nDown: 486 }], near, 20)!.diffPt, 3)
  const below = buildStageOutlookHorizon([summary(20, 480, 520, 0, 120, 110)], [], 20)!
  assert.equal(buildStageOutlookBaseline(base, below, 20)!.diffPt, -3)
  // データ不足の側がある帯は平均だけ（差は出さない）
  assert.deepEqual(buildStageOutlookBaseline(base, view, 20), { upShare: 0.51, downShare: 0.49, diffPt: null })
  // 見通しが無い・割合が無い帯も平均だけ、全部のコードの件数が無ければ行を出さない
  assert.equal(buildStageOutlookBaseline(base, null, 20)!.diffPt, null)
  assert.equal(buildStageOutlookBaseline(base, buildStageOutlookHorizon([summary(20, 0, 0, 4, 0, 0)], [], 20), 20)!.diffPt, null)
  assert.equal(buildStageOutlookBaseline(base, ok, 10), null)
  assert.equal(buildStageOutlookBaseline([], ok, 20), null)
  // コードの形
  for (const code of ['111111', '654321', '1-1111']) assert.equal(isStageOutlookCode(code), true, code)
  for (const code of ['', '11111', '1111111', '711111', '011111', 'abcdef', '11111 ']) assert.equal(isStageOutlookCode(code), false, code)
}

function histogramChecks(): void {
  // 62 本（−30% 未満・1% きざみ 60 本・+30% 以上）。割合はその側の件数で割る
  const codeBins = [{ bin: -31, n: 1 }, { bin: -1, n: 2 }, { bin: 0, n: 5 }, { bin: 1, n: 1 }, { bin: 30, n: 1 }]
  const allBins = [{ bin: 0, n: 90 }, { bin: 29, n: 10 }]
  const wide = buildStageOutlookHistogram(codeBins, allBins, 1)
  assert.equal(wide.length, 62)
  assert.deepEqual([wide[0].lo, wide[0].hi, wide[61].lo, wide[61].hi], [null, -30, 30, null])
  assert.deepEqual([wide[30].lo, wide[30].codeShare, wide[31].lo, wide[31].codeShare, wide[31].allShare], [-1, 0.2, 0, 0.5, 0.9])
  assert.equal(wide[0].codeShare + wide[61].codeShare, 0.2)
  // 狭い幅は 2% ずつ 32 本（2 つの区間を足す）。0% と +1% は同じ棒
  const narrow = buildStageOutlookHistogram(codeBins, allBins, 2)
  assert.equal(narrow.length, 32)
  assert.deepEqual([narrow[16].lo, narrow[16].hi, narrow[16].codeShare], [0, 2, 0.6])
  assert.deepEqual([narrow[15].lo, narrow[15].codeShare, narrow[30].lo, narrow[30].allShare], [-2, 0.2, 28, 0.1])
  // 件数 0 の側は割合 0
  assert.ok(buildStageOutlookHistogram([], allBins, 1).every((bar) => bar.codeShare === 0))
  assert.deepEqual([1.66, -4.04, 0, -0.04, null].map(formatStageOutlookReturn), ['+1.7%', '−4.0%', '±0.0%', '±0.0%', '—'])
  // 山のデータ不足は上下を分けない全体の件数と銘柄数
  assert.equal(stageOutlookDistributionShortage({ n: 50, nTickers: 20 }), null)
  assert.equal(stageOutlookDistributionShortage({ n: 38, nTickers: 14 }), '38 件（50 件未満）・14 銘柄（20 銘柄未満）')
}

async function readChecks(): Promise<void> {
  // 表が無い間は not_ready（作らない）
  assert.deepEqual(await getStageOutlook('211111'), { status: 'not_ready', code: '211111' })
  // 決まらない桁は表を読まずに undetermined
  assert.deepEqual(await getStageOutlook('2-1111'), { status: 'undetermined', code: '2-1111' })
  for (const ddl of STAGE_OUTLOOK_DDL) await execRun(ddl)
  // 表はあっても空（作る道具がまだ）なら not_ready
  assert.deepEqual(await getStageOutlook('211111'), { status: 'not_ready', code: '211111' })
  await execRun(
    `INSERT INTO stage_code_outlook_summary (definition, code, horizon_days, n_up, n_down, n_flat, n_tickers_up, n_tickers_down, n_dates, n_excluded)
     VALUES (?, '211111', 10, 60, 40, 3, 25, 18, 70, 2), (?, '211111', 20, 55, 45, 1, 24, 21, 68, 4), (?, '111111', 10, 300, 200, 5, 90, 80, 400, 0), ('old-definition', '211111', 10, 1, 1, 1, 1, 1, 1, 1)`,
    [STAGE_OUTLOOK_DEFINITION, STAGE_OUTLOOK_DEFINITION, STAGE_OUTLOOK_DEFINITION],
  )
  await execRun(
    `INSERT INTO stage_code_outlook_next (definition, code, horizon_days, direction, next_code, n, n_tickers)
     VALUES (?, '211111', 10, 'up', '111111', 40, 20), (?, '211111', 10, 'down', '321111', 40, 18), (?, '111111', 10, 'up', '111111', 9, 9)`,
    [STAGE_OUTLOOK_DEFINITION, STAGE_OUTLOOK_DEFINITION, STAGE_OUTLOOK_DEFINITION],
  )
  const ready = await getStageOutlook('211111')
  assert.equal(ready.status, 'ready')
  if (ready.status !== 'ready') return
  // 同じ版・同じコードの行だけ（古い版・ほかのコードは入らない）
  assert.deepEqual(ready.summary.map((row) => [row.horizonDays, row.nUp, row.nTickersDown, row.nExcluded]), [[10, 60, 18, 2], [20, 55, 21, 4]])
  assert.deepEqual(ready.next.map((row) => [row.direction, row.nextCode, row.n]).sort(), [['down', '321111', 40], ['up', '111111', 40]])
  // 比べる基準は同じ版の全部のコードの合計（ほかのコードも足す、古い版は入らない）
  assert.deepEqual(ready.baseline, [{ horizonDays: 10, nUp: 360, nDown: 240 }, { horizonDays: 20, nUp: 55, nDown: 45 }])
  // 場面の無いコードは ready で空（画面は「場面はありません」）
  const none = await getStageOutlook('444444')
  assert.deepEqual(none.status === 'ready' ? [none.summary.length, none.next.length] : none, [0, 0])
  assert.deepEqual([ready.definition, ready.distribution], [STAGE_OUTLOOK_DEFINITION, null], 'v1 だけのときは山なし')

  // v2 の上下の表だけがあり分布の表が空なら、まだ v1（途中の版を混ぜない）
  const V2 = STAGE_OUTLOOK_V2_DEFINITION
  await execRun(
    `INSERT INTO stage_code_outlook_summary (definition, code, horizon_days, n_up, n_down, n_flat, n_tickers_up, n_tickers_down, n_dates, n_excluded)
     VALUES (?, '211111', 10, 30, 20, 2, 21, 20, 40, 1), (?, '111111', 10, 100, 100, 0, 50, 50, 90, 0)`, [V2, V2])
  const partial = await getStageOutlook('211111')
  assert.equal(partial.status === 'ready' && partial.definition, STAGE_OUTLOOK_DEFINITION)
  await execRun(
    `INSERT INTO stage_code_outlook_return_summary (definition, code, horizon_days, n, n_tickers, p10, p25, p50, p75, p90)
     VALUES (?, '211111', 10, 52, 21, -5, -2, 0.5, 3, 6), (?, 'ALL', 10, 252, 60, -6, -3, 0, 2, 5), ('old-definition', 'ALL', 10, 1, 1, 0, 0, 0, 0, 0)`, [V2, V2])
  // 分位の表はあっても区間の表が空なら、まだ v1
  const noBins = await getStageOutlook('211111')
  assert.equal(noBins.status === 'ready' && noBins.definition, STAGE_OUTLOOK_DEFINITION)
  await execRun(
    `INSERT INTO stage_code_outlook_return_bins (definition, code, horizon_days, bin, n)
     VALUES (?, '211111', 10, 0, 30), (?, '211111', 10, -1, 22), (?, 'ALL', 10, 0, 252), (?, '111111', 10, 0, 200)`, [V2, V2, V2, V2])
  const v2 = await getStageOutlook('211111')
  assert.equal(v2.status, 'ready')
  if (v2.status !== 'ready') return
  // 帯・次の 6 桁・山のすべてが v2（帯の件数と基準も v2 の行）
  assert.equal(v2.definition, V2)
  assert.deepEqual(v2.summary.map((row) => [row.horizonDays, row.nUp, row.nDown]), [[10, 30, 20]])
  assert.deepEqual(v2.baseline, [{ horizonDays: 10, nUp: 130, nDown: 120 }])
  assert.deepEqual(v2.next, [], 'v2 の次の 6 桁はまだ無い（v1 の行は入れない）')
  assert.equal(v2.distribution?.length, 1)
  const d = v2.distribution![0]
  assert.deepEqual([d.horizonDays, d.code.n, d.code.nTickers, d.code.p50, d.all.n, d.all.p50], [10, 52, 21, 0.5, 252, 0])
  assert.deepEqual(d.codeBins, [{ bin: -1, n: 22 }, { bin: 0, n: 30 }])
  assert.deepEqual(d.allBins, [{ bin: 0, n: 252 }], 'ほかのコードの区間は入らない')
  // このコードの分布が無い（場面なし）なら件数 0・分位 null
  const empty = await getStageOutlook('444444')
  assert.deepEqual(empty.status === 'ready' && [empty.distribution![0].code.n, empty.distribution![0].code.p50], [0, null])

  // API：コードは 6 桁 1 つだけ、ほかの引数は 400
  const call = async (query: string) => {
    const response = await GET(new NextRequest(`http://localhost/api/stage-outlook${query}`))
    return { status: response.status, body: await response.json(), cache: response.headers.get('cache-control') }
  }
  assert.equal((await call('?code=211111')).body.status, 'ready')
  assert.equal((await call('?code=211111')).cache, 'no-store')
  for (const query of ['', '?code=21111', '?code=211111&code=211111', '?code=211111&ticker=1003', '?code=21111x']) {
    assert.equal((await call(query)).status, 400, query)
  }
}

function sourceChecks(): void {
  // 読むだけ（書く・作る文が無い）。ML予測のタブの一番上に置き、帯は 10・20 日後の 2 つ、下の表は最初 20 日後
  const server = readFileSync(new URL('../lib/server/stage-outlook.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(server, /\b(INSERT|UPDATE|DELETE|CREATE|DROP|ALTER)\b/)
  const tab = readFileSync(new URL('../components/stock/tabs/MlTab.tsx', import.meta.url), 'utf8')
  const section = readFileSync(new URL('../components/stock/tabs/ml/StageOutlookSection.tsx', import.meta.url), 'utf8')
  assert.match(section, /useState<Horizon>\(20\)/)
  assert.match(section, /const HORIZONS = \[10, 20\] as const/)
  assert.match(section, /opacity: view\[side\]\.shortage \? 0\.35 : 1/)
  assert.match(section, /参考・精度検証中/)
  assert.match(section, /data-stage-outlook-baseline/)
  assert.doesNotMatch(section, /買い|売り|サイン/, '差は観測として書く')
  assert.match(section, /max-sm:hidden">銘柄<\/th>/, 'スマホでは銘柄の列を外す')
  assert.match(section, /analysisDate <= STAGE_OUTLOOK_END/)
  assert.match(section, /場面はすべて変わらずなので/)
  assert.match(tab, /analysisDate=\{analysisDate\}/)
  assert.ok(tab.indexOf('<StageOutlookSection') < tab.indexOf('<KeyPoints'), 'outlook sits above the key points')
  // 山（1/2 ④の変更）：切り替えは山の見出しの右に 1 つ、売買代金の文は v2 のときだけ、帯の印は「下の図と表」
  const dist = readFileSync(new URL('../components/stock/tabs/ml/StageOutlookDistribution.tsx', import.meta.url), 'utf8')
  assert.equal((section.match(/role="group"/g) ?? []).length, 1, '切り替えは 1 つ')
  assert.ok(section.indexOf('<StageOutlookDistribution') < section.indexOf('<NextCodeTables'), '山は表の上')
  assert.match(section, /toggle=\{<HorizonToggle/)
  assert.match(section, /turnoverFiltered = ready\?\.definition === STAGE_OUTLOOK_V2_DEFINITION/)
  assert.match(section, /\{turnoverFiltered && '・売買代金 1 億円以上'\}/)
  assert.match(section, /\{turnoverFiltered && 'その日の売買代金/)
  assert.doesNotMatch(section.replace(/\{turnoverFiltered && '[^']*'\}/g, ''), /1 億円/, '1 億円の文は v2 のときだけ')
  assert.match(section, /下の図と表<\/span>/)
  assert.match(section, /pending=\{!ready\?\.distribution\}/)
  // データ不足：このコードの真ん中の線・ばらつきの帯・凡例の「真ん中の値（このコード）」は出さず、表は「データ不足」
  assert.match(dist, /\{!shortage && <span><Line color=\{CODE_LINE\} \/>真ん中の値（このコード）<\/span>\}/)
  assert.match(dist, /\{!shortage && <Spread /)
  assert.match(dist, /\{!shortage && row\.code\.p50 != null && <line/)
  assert.match(dist, /colSpan=\{3\}[^>]*>データ不足</)
  assert.match(dist, /変わらず <Nowrap>\{count\(nFlat\)\} 件<\/Nowrap>を含む/)
  // 件数・銘柄は途中で折れない。表は入る幅のときだけ図の横（入らなければ下）
  assert.match(dist, /<Nowrap>\{count\(row\.all\.nTickers\)\} 銘柄<\/Nowrap>/)
  assert.match(dist, /const sideBySide = outer >= SIDE_BY_SIDE_MIN/)
  assert.match(dist, /<text x=\{zeroX - 3\}[^>]*textAnchor="end"[^>]*>0%<\/text>/, '「0%」は 0 の線の左')
  assert.doesNotMatch(dist + section, /買い|売り|サイン|作り物/)
  // 山とばらつきの帯は同じ横の目盛り（狭い幅の 2% きざみでもずれない）
  assert.equal((dist.match(/returnAxis\(width, narrow\)/g) ?? []).length, 2)
}

async function main(): Promise<void> {
  viewChecks()
  histogramChecks()
  await readChecks()
  sourceChecks()
  console.log('stage outlook read tests passed')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
