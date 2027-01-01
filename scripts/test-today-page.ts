// 「今日」の画面（/today）の試験。偽の値で箱を renderToStaticMarkup で描く（DB は開かない）。
// 偽物の出どころ: 6 桁の並びは見本 01-today.html の架空の候補（D.jp.up・D.jp.down）の写し。数・日付も架空。
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { TodayStatusBand } from '@/components/today/TodayStatusBand'
import { TodayNikkeiLine, TodayPendingBoxes } from '@/components/today/TodayPendingBoxes'
import { TodayStageBox, todayStageNotes } from '@/components/today/TodayStageBox'
import { TodayTiles } from '@/components/today/TodayTiles'
import { todayHref, TodayToolbar } from '@/components/today/TodayToolbar'
import { boxStatusText, changeRateClass, formatChangeRate, todayStatusItems, type TodayLoad } from '@/components/today/today-format'
import { summarizeTodayStageChanges, type TodayStageChangeInputRow, type TodayStageChanges } from '@/lib/today-stage-changes'
import type { TodayStatusMarket } from '@/lib/today-status'
import { parseTurnoverFloor } from '@/lib/turnover-floor'

const html = (element: ReactElement) => renderToStaticMarkup(element)
const now = new Date(Date.parse('2026-12-29T18:30:00+09:00'))
const row = (ticker: string, fromCode: string, toCode: string, extra: Partial<TodayStageChangeInputRow> = {}): TodayStageChangeInputRow =>
  ({ ticker, name: `銘柄${ticker}`, fromCode, toCode, close: 110, previousClose: 100, sharesOutstanding: 1e9, averageTurnover20: 5e8, ...extra })
const changesOf = (rows: TodayStageChangeInputRow[], extra: Partial<TodayStageChanges> = {}, min = 1e8): TodayStageChanges => ({
  status: 'ok', date: '2026-12-29', previousDate: '2026-12-26', priceDate: '2026-12-29', computedAt: Date.parse('2026-12-29T17:52:00+09:00') / 1000,
  universeCount: 3804, minTurnover: min, excludedByFilter: 0, summary: summarizeTodayStageChanges(rows, min),
  priceCount: 4120, previousPriceCount: 4118, previousUniverseCount: 3801, ...extra,
})
const ok = (changes: TodayStageChanges): TodayLoad => ({ changes, failed: false })
const failed: TodayLoad = { changes: null, failed: true }
const floors = { JP: parseTurnoverFloor('JP', undefined), US: parseTurnoverFloor('US', undefined) }
const box = (load: TodayLoad, market: TodayStatusMarket = 'JP') =>
  html(createElement(TodayStageBox, { market, floor: floors[market], load, item: todayStatusItems(market, load, now)[1] }))

// 書き方: 前日比の符号は `−`、0.00% と無いときは色なし
assert.deepEqual([0.0123, -0.0045, 0, 0.00004, -0.00004, null, Number.NaN].map(formatChangeRate), ['+1.23%', '−0.45%', '0.00%', '0.00%', '0.00%', '—', '—'])
assert.deepEqual([0.0123, -0.0045, 0, -0.00004, null].map(changeRateClass), ['price-up', 'price-down', '', '', ''])

// ① 平常: 1 に入った銘柄が先（時価総額の順、無いのは後ろ）、足りない分は細い見出しの下。混在・除いた・時価総額なしは注記の数だけ
const jpRows = [
  row('9101', '112111', '111111', { previousClose: null }),
  row('8031', '666666', '166666', { sharesOutstanding: 2e9 }),
  row('3305', '611111', '111111', { sharesOutstanding: null }),
  row('7741', '445444', '545444', { close: 100 }),
  row('7203', '444445', '444444', { close: 98.52 }),
  row('8053', '112222', '122222'),
  row('9999', '211111', '121111'), // 混在
  row('2593', '211112', '111112', { averageTurnover20: 6e7 }), // 下限より下
]
const normal = box(ok(changesOf(jpRows, { excludedByFilter: 2 })))
assert.match(normal, /^<section id="today-stage" aria-label="ステージが変わった銘柄"/)
assert.match(normal, /12\/29 の値・17:52 済み/)
assert.match(normal, /良くなった（改善）<span[^>]*>4<\/span><span[^>]*>銘柄・うち 1 に入った <span[^>]*>3<\/span>/)
assert.match(normal, /悪くなった（悪化）<span[^>]*>2<\/span><span[^>]*>銘柄・うち 4 に入った <span[^>]*>1<\/span>/)
const order = ['8031', '9101', '3305', 'ほかの改善（1 に入った銘柄が 5 件に足りない分）', '7741', '7203', 'ほかの悪化（4 に入った銘柄が 5 件に足りない分）', '8053'].map((text) => normal.indexOf(text))
assert.ok(order.every((index, i) => index > 0 && (i === 0 || index > order[i - 1])), JSON.stringify(order))
assert.match(normal, /<a href="\/stock\/8031">銘柄8031<\/a>/)
assert.match(normal, /class="text-right tabular-nums price-up"[^>]*>\+10\.00%</)
assert.match(normal, /class="text-right tabular-nums price-down"[^>]*>−1\.48%</)
assert.match(normal, /class="text-right tabular-nums"[^>]*>0\.00%</)
assert.match(normal, /title="前の営業日の終値が無い">—</)
assert.equal(normal.match(/outline-2/g)?.length, 6, 'one black frame per changed digit of the listed rows')
const allHref = '/hex-stage?view=scanner&amp;from=any&amp;to=any&amp;period=today&amp;minAvgTurnover=100000000'
assert.equal(normal.split(`href="${allHref}">すべて →</a>`).length - 1, 2, 'O3: no count in the link')
assert.doesNotMatch(normal, /すべて（/)
// 長い説明は見出しの「？」にたたむ（オーナー 12/30）。箱の中には出さず、「？」の名前は読み上げにも付ける
const jpCounts = changesOf(jpRows).summary.counts
assert.match(todayStageNotes(jpCounts, '売買代金 1億円以上', ''), /（売買代金 1億円以上）/)
assert.match(todayStageNotes(jpCounts, '売買代金 1億円以上', ''), /改善と悪化が混ざった 1 銘柄は「すべて」に出る。下限より少ない・売買代金が無い 1 銘柄は除いた。時価総額が無い 1 銘柄は後ろに並べた。$/)
assert.match(normal, /<button type="button" aria-label="ステージが変わった銘柄の見方" title="ステージが変わった銘柄の見方"/)
assert.doesNotMatch(normal, /6桁のどれかが変わった|遷移の画面は改善・悪化を分けずに出す|黒い枠＝/, 'the notes are folded')
assert.doesNotMatch(readFileSync('components/today/TodayStageBox.tsx', 'utf8'), /openOnHover/, '「？」は押すと出る（乗せて開くと、焦点が戻った時に開き直して抜けられない）')
assert.match(normal, /<div class="grid grid-cols-1 gap-x-4 gap-y-1\.5 md:grid-cols-2">/, 'the box is full width: improved | worsened side by side')
assert.doesNotMatch(box(ok(changesOf([]))), /の見方/, 'no help when nothing is listed')
assert.match(normal, /<p class="[^"]*md:col-span-2">改善と悪化が混ざった 1 銘柄は「すべて」に出る<\/p>/, 'the mixed count stays visible')
assert.match(box(ok(changesOf([jpRows[6]]))), /無し（0 件）[^]*無し（0 件）[^]*改善と悪化が混ざった 1 銘柄は「すべて」に出る/, 'a mixed-only day is not read as no change')
assert.doesNotMatch(box(ok(changesOf(jpRows.slice(0, 3)))), /混ざった/)
assert.doesNotMatch(normal, /株でない銘柄など/, 'the stock-only note is US only')
assert.doesNotMatch(box(ok(changesOf(jpRows.slice(0, 3)))), /ほかの改善|混ざった|除いた/, 'no fill heading or zero notes')
assert.doesNotMatch(todayStageNotes(changesOf(jpRows.slice(0, 3)).summary.counts, '売買代金 1億円以上', ''), /混ざった|除いた/, 'no zero notes')

// ① の状態: 0 件・下限で全部除いた・6 ステージが無い・前の日が無い・読めなかった
assert.match(box(ok(changesOf([]))), />変わった銘柄は無し（0 件）</)
assert.doesNotMatch(box(ok(changesOf([]))), /すべて →/)
assert.match(box(ok(changesOf([jpRows[7], { ...jpRows[7], ticker: '2594' }]))), />売買代金 1億円以上では 0 件（除いた 2）</)
assert.match(box(ok(changesOf([], { status: 'no_snapshots', date: null, universeCount: null }))), />— 6 ステージがまだ無い</)
assert.match(box(ok(changesOf([], { status: 'no_previous', previousDate: null }))), />— 比べる前の営業日が無い</)
assert.match(box(failed), /data-status-kind="none"[^>]*>— 読めなかった<[^]*>— 読めなかった</)

// 米国株: 銘柄のページ・遷移の画面・$ の下限・株でない銘柄の注記
const usBox = box(ok(changesOf([row('AAPL', '211111', '111111')], { excludedByFilter: 3 }, 1e6)), 'US')
assert.match(usBox, /<a href="\/us\/stock\/AAPL">/)
assert.match(usBox, /href="\/us\/analysis\/transitions\?view=scanner&amp;from=any&amp;to=any&amp;period=today&amp;minAvgTurnover=1000000">すべて →/)
assert.match(usBox, /aria-label="ステージが変わった銘柄の見方"/)
assert.match(todayStageNotes(changesOf([row('AAPL', '211111', '111111')], {}, 1e6).summary.counts, '売買代金 $1M以上', '株でない銘柄など 3 件を除いた。'), /（売買代金 \$1M以上）[^]*株でない銘柄など 3 件を除いた。$/)
assert.match(box(ok(changesOf([], { excludedByFilter: 2 }, 1e6)), 'US'), />変わった銘柄は無し（0 件）<span[^>]*>株でない銘柄など 2 件を除いた。</)

// 更新の帯の項目: 日本株は 5 つ（日経平均つき）、米国株は 4 つ。読めないときの字
const labels = (market: TodayStatusMarket, load: TodayLoad) => todayStatusItems(market, load, now).map((item) => `${item.label} ${item.text}`)
assert.deepEqual(labels('JP', ok(changesOf([]))), ['株価 12/29 の値・済み', '6ステージ 17:52 済み', '条件の当てはめ — 準備中', 'ML の確率 — 準備中', '日経平均の内訳 — 準備中'])
assert.deepEqual(labels('JP', failed).slice(0, 2), ['株価 — 読めなかった', '6ステージ — 読めなかった'])
assert.deepEqual(labels('US', failed), ['株価 — 分析用の DB が読めない', '6ステージ — 分析用の DB が読めない', '条件の当てはめ — 毎日の当てはめが無い', 'ML の確率 — 米国株は無し'])
assert.deepEqual(labels('JP', ok(changesOf([], { status: 'no_snapshots', date: null, priceDate: null }))).slice(0, 2), ['株価 — 株価がまだ無い', '6ステージ — 6 ステージがまだ無い'])
assert.match(html(createElement(TodayStatusBand, { items: todayStatusItems('JP', ok(changesOf([])), now) })), />すべて済み<\/span><\/div>$/)
assert.equal(boxStatusText(todayStatusItems('JP', ok(changesOf([])), now)[0]), '12/29 の値・済み', 'no doubled date')
// 書いている途中の日（行の数が前の日の 98% に届かない）は「済み」と言わない。日本株だけ数を渡す（Codex 12/30）
const halfWritten = ok(changesOf([], { priceCount: 1500, universeCount: 900 }))
assert.deepEqual(labels('JP', halfWritten).slice(0, 2), ['株価 12/29 分が途中・1,500/4,118 件', '6ステージ 12/29 分が途中・900/3,801 件'])
assert.match(html(createElement(TodayStatusBand, { items: todayStatusItems('JP', halfWritten, now) })), />2 件が平常と違う<\/span><\/div>$/)
assert.equal(todayStatusItems('US', halfWritten, new Date(Date.parse('2026-12-30T08:00:00+09:00')))[1].text.includes('途中'), false, '米国株には数を渡さない')

// ② ③ と日経平均: 「— 理由」だけ。米国株は米国株の字
const pending = (market: TodayStatusMarket) => {
  const items = todayStatusItems(market, ok(changesOf([])), now)
  return html(createElement(TodayPendingBoxes, { market, conditions: items[2], ml: items[3] }))
}
// 中身ができるまでは 1 行で「— 準備中」だけ（オーナー 12/30：大きな空白を作らない、開発の言葉は出さない）
assert.match(pending('JP'), /条件に当てはまった銘柄<\/h2><span data-status-kind="none"[^>]*>— 準備中<\/span><\/div><\/section>/)
assert.match(pending('JP'), /ML の確率<span[^>]*>参考・精度検証中<\/span><\/h2><span data-status-kind="none"[^>]*>— 準備中<\/span><\/div><\/section>$/)
assert.match(pending('US'), /title="米国株の条件トリガーは毎日の当てはめが無い。保存した条件は日本株だけ"[^]*title="米国株は、全銘柄の確率を保存する計画が無い"/)
assert.match(html(createElement(TodayNikkeiLine)), /前の日の日経平均の内訳<\/h2><span[^>]*>— 準備中<\/span><\/section>$/)
const jpBand = html(createElement(TodayStatusBand, { items: todayStatusItems('JP', ok(changesOf([])), now) }))
for (const rendered of [pending('JP'), html(createElement(TodayNikkeiLine)), jpBand]) {
  assert.doesNotMatch(rendered, /次の PR|読む口|表がまだ無い|上昇の確率が高い順|確率ではない/, 'no developer words, no empty lists')
}

// 上の帯: 下限の初めの段・市場の切り替えで両方の下限を残す・取引日・対象の数
assert.deepEqual([todayHref('JP', { JP: 1e8, US: 1e6 }), todayHref('US', { JP: 1e8, US: 1e6 })], ['/today', '/today?area=us'])
assert.equal(todayHref('US', { JP: 5e8, US: 5e7 }), '/today?area=us&jpMinTurnover=500000000&usMinTurnover=50000000')
const toolbar = (market: TodayStatusMarket, status: TodayStageChanges['status'] | null, count: number | null, jp = floors.JP, valueDate: string | null = market === 'US' ? '2026-12-28' : '2026-12-29') =>
  html(createElement(TodayToolbar, { market, floors: { ...floors, JP: jp }, valueDate, universeCount: count, status }))
const jpBar = toolbar('JP', 'ok', 3804, parseTurnoverFloor('JP', '500000000'))
assert.match(jpBar, /aria-current="page" class="view-tab" href="\/today\?jpMinTurnover=500000000">日本株<\/a><a class="view-tab" href="\/today\?area=us&amp;jpMinTurnover=500000000">米国株/)
assert.match(jpBar, /取引日 <b[^>]*>12\/29（火）<\/b> の値<\/span>/)
assert.match(jpBar, /対象 <span class="tabular-nums">3,804<\/span> 銘柄<\/span>/)
assert.match(jpBar, /href="\/today\?jpMinTurnover=1000000000"[^>]*>10億</)
assert.match(jpBar, /href="\/today"[^>]*>1億</, 'the first step drops the name')
assert.match(toolbar('JP', 'ok', 3804), /aria-current="true"[^>]*>1億<\/a>/, 'default floor is 1億円以上')
assert.match(toolbar('US', 'ok', 4912), /（米国の日付）[^]*aria-current="true"[^>]*>\$1M<\/a>/)
assert.match(toolbar('JP', 'no_snapshots', null), /対象 <span class="tabular-nums">—<\/span> 銘柄（6 ステージがまだ無い）/)
// 取引日は出している 6 ステージの日（期待する日でない。更新待ちの日は前の日、読めない・無いときは「—」。Codex 12/30）
assert.match(toolbar('JP', 'ok', 3804, floors.JP, '2026-12-28'), /取引日 <b[^>]*>12\/28（月）<\/b> の値<\/span>/)
assert.match(toolbar('JP', null, null, floors.JP, null), /取引日 <b[^>]*>—<\/b> の値<\/span>/)

// 携帯の 3 枚
assert.match(html(createElement(TodayTiles, { load: ok(changesOf(jpRows)) })), /^<div class="grid grid-cols-3 gap-1.5 md:hidden">[^]*>4<\/span><span[^>]*>対<\/span><span[^>]*>2</)
assert.equal(html(createElement(TodayTiles, { load: failed })).match(/>—</g)?.length, 3)

// 文で確かめる: 新しいファイルは LIGHT の形（route なし・書く形なし・書く形のあるファイルを直に読まない）
const files = ['app/today/page.tsx', 'app/today/loading.tsx', ...readdirSync('components/today').map((file) => `components/today/${file}`)]
assert.equal(existsSync('app/today/route.ts') || existsSync('app/api/today'), false)
for (const file of files) {
  const source = readFileSync(file, 'utf8')
  assert.doesNotMatch(source, /from '@\/lib\/db\/|saved-screening-evaluations|trigger-evaluations|stage-distribution|probability-record|scripts\//, file)
  assert.doesNotMatch(source, /\b(?:INSERT|DELETE|PRAGMA|VACUUM)\b|\bUPDATE\s+\w+\s+SET\b|\.run\(|\.batch\(|child_process|node:fs|writeFile|['"]use server['"]|^['"]use client['"]|method: 'POST'/m, file)
  assert.doesNotMatch(source, /StageCodeDigits|STAGE_BG_COLORS|STAGE_BORDER_COLORS|StockPreviewTrigger|\/api\/us\/hex|hasUsAnalyticsDb|的中率|基準率|Lift/, file)
}
for (const rendered of [normal, usBox, pending('JP'), pending('US')]) assert.doesNotMatch(rendered, /的中率|基準率|Lift/)
const page = readFileSync('app/today/page.tsx', 'utf8')
assert.match(page, /valueDate=\{load\.changes\?\.date \?\? null\}/, '画面は ① の読み出しの日を渡す')
assert.match(page, /export const dynamic = 'force-dynamic'/)
assert.match(page, /<div className="grid grid-cols-1 gap-3 lg:grid-cols-2">\n\s+<TodayPendingBoxes [^\n]*withConditions=\{false\} \/>/, '③ と日経は 1024px から 2 列（② は本物の箱、オーナー 1/1）')
assert.match(page, /title: '今日 — StockBoard'/)
assert.match(page, /searchParams: Promise<SearchParams>/)
assert.equal(page.match(/getTodayStageChanges\(/g)?.length, 2)
assert.match(page, /function loadUsStageChanges\(minTurnover: number, onlyTickers: NonNullable<[^)]*\) \{\n {2}return getTodayStageChanges\(\{ minTurnover, requireActiveTicker: true, usInvestableOnly: true, onlyTickers \}, usStageTransitionExecutor\)/)
for (const file of ['app/page.tsx', 'components/layout/navigation.ts', 'components/layout/market-switch.ts']) assert.doesNotMatch(readFileSync(file, 'utf8'), /\/today/, file)

console.log('today page tests passed')
