// ウォッチリストの画面（WL2）の試験：行の組み立て（lib/watchlist-view.ts）・表と詰めた行（components/watchlist/WatchlistRows.tsx）・
// 更新の帯の項目（lib/server/watchlist-status.ts）。DB は開かない（帯は lib/today-status.ts を通して lib/db/client を import するので、
// package.json では run-isolated-runtime.ts の包みで動かす）。値は架空。
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { WatchlistKindsBar, WatchlistTable, formatWatchlistPrice, watchlistNoteText, type WatchlistTableContext } from '@/components/watchlist/WatchlistRows'
import { watchlistStatusItems } from '@/lib/server/watchlist-status'
import type { WatchlistChangesResult, WatchlistSource } from '@/lib/watchlist-changes'
import {
  buildWatchlistView,
  comparableChangePercent,
  parseWatchlistKind,
  shortWatchlistDate,
  stageChangedIndexes,
  stageMoveText,
  summarizeWatchlistConditions,
  watchlistCheckLabel,
  type WatchlistKindFilter,
  type WatchlistQuote,
} from '@/lib/watchlist-view'

const TRADE = '2026-12-30'
const PREV = '2026-12-29'

// ---- 小さな関数 ----
assert.equal(parseWatchlistKind('stage'), 'stage')
assert.equal(parseWatchlistKind('earnings'), 'earnings')
assert.equal(parseWatchlistKind('ml'), 'all', '読めない値は「すべて」')
assert.equal(parseWatchlistKind(null), 'all')

const quote = (over: Partial<WatchlistQuote> = {}): WatchlistQuote => ({
  name: '架空', price: 1000, changePercent: 1.2, volume: 100, priceDate: TRADE, previousPriceDate: PREV, ...over,
})
assert.equal(comparableChangePercent(quote()), 1.2)
assert.equal(comparableChangePercent(quote({ previousPriceDate: undefined, changePercent: 0 })), null, '前の行が無い 0 は 0.00% と出さない')
assert.equal(comparableChangePercent(quote({ isPriceDiscontinuous: true })), null)
assert.equal(comparableChangePercent(null), null)

assert.equal(watchlistCheckLabel(null, 'JP', TRADE), '取得失敗')
assert.equal(watchlistCheckLabel(quote({ isPriceDiscontinuous: true }), 'US', TRADE), '出来高 0')
assert.equal(watchlistCheckLabel(quote({ isPriceDiscontinuous: true }), 'JP', TRADE), '価格不連続')
assert.equal(watchlistCheckLabel(quote({ priceQualityWarning: '架空の注意' }), 'JP', TRADE), '品質注意')
assert.equal(watchlistCheckLabel(quote({ priceDate: PREV }), 'JP', TRADE), '価格日が違う')
assert.equal(watchlistCheckLabel(quote(), 'JP', TRADE), null)

const stay = { kind: 'saved_screening' as const, id: 's1', name: '架空の条件 A', membership: 'stay' as const, asOf: TRADE }
const fresh = { kind: 'trigger' as const, id: 't1', name: '架空の条件 B', membership: 'new' as const, asOf: TRADE }
const oldNew = { ...fresh, id: 't2', name: '架空の条件 C', asOf: PREV }
assert.equal(summarizeWatchlistConditions([], TRADE), null)
assert.deepEqual(summarizeWatchlistConditions([stay, fresh], TRADE), { first: fresh, isNew: true, others: 1 }, '「新しく」を先に')
assert.deepEqual(summarizeWatchlistConditions([oldNew], TRADE), { first: oldNew, isNew: false, others: 0 }, '前の日の NEW は「新しく」にしない')

assert.equal(stageMoveText('333333', '133333'), '日A 3→1')
assert.equal(stageMoveText('333333', '333333'), '')
assert.deepEqual(stageChangedIndexes('333333', '133334'), [0, 5])
assert.deepEqual(stageChangedIndexes('333333', '333333'), [])
assert.deepEqual(stageChangedIndexes('3-3333', '133333'), [], '6 桁でない時は付けない')
assert.equal(shortWatchlistDate('2026-12-29'), '12/29')
assert.equal(shortWatchlistDate(null), '—')

assert.equal(formatWatchlistPrice(12.3, 'US'), '$12.30')
assert.equal(formatWatchlistPrice(0.5, 'US'), '$0.500', '$1 未満は小数 3 桁')
assert.equal(formatWatchlistPrice(1234.6, 'JP'), '¥1,235')
assert.equal(formatWatchlistPrice(undefined, 'US'), '—')

// ---- 行の組み立て ----
const ok = (valueDate: string | null = TRADE): WatchlistSource => ({ status: 'ok', valueDate, finishedAt: null, reason: null })
function jpResult(): WatchlistChangesResult {
  return {
    market: 'JP',
    tradeDate: TRADE,
    stageDate: TRADE,
    previousStageDate: PREV,
    sources: { price: ok(), stage: ok(), conditions: ok(), earnings: ok(PREV), ml: { status: 'unavailable', valueDate: null, finishedAt: null, reason: 'no_table' } },
    conditionDefinitions: [{ kind: 'trigger', id: 't1', name: '架空の条件 B', asOf: TRADE, status: 'ok', baseline: false, previousAsOf: null }],
    conditionsCurrent: true,
    tickers: [
      // 1001：ステージが良くなった＋急変（2 つ）
      { ticker: '1001', stage: { date: TRADE, currentCode: '133333', previousDate: PREV, previousCode: '333333' }, conditions: [], nextEarnings: null },
      // 1002：変わらない
      { ticker: '1002', stage: { date: TRADE, currentCode: '222222', previousDate: PREV, previousCode: '222222' }, conditions: [stay], nextEarnings: null },
      // 1003：条件に新しく＋決算 3 日後（2 つ）
      { ticker: '1003', stage: { date: TRADE, currentCode: '222222', previousDate: PREV, previousCode: '222222' }, conditions: [fresh], nextEarnings: { date: '2027-01-02', timeBucket: null } },
      // 1004：急変だけ（-7.5%）
      { ticker: '1004', stage: { date: TRADE, currentCode: '444444', previousDate: PREV, previousCode: '444444' }, conditions: [], nextEarnings: null },
    ],
  }
}
const tickers = ['1001', '1002', '1003', '1004', '1005']
const quotes: Record<string, WatchlistQuote | null> = {
  1001: quote({ changePercent: 6.1 }),
  1002: quote({ changePercent: 0.4 }),
  1003: quote({ changePercent: -1 }),
  1004: quote({ changePercent: -7.5 }),
  1005: null,
}
const view = buildWatchlistView({ market: 'JP', tickers, quotes, result: jpResult() })
assert.deepEqual(view.changed.map((row) => [row.ticker, row.kinds]), [
  ['1001', ['stage', 'surge']],
  ['1003', ['condition', 'earnings']],
  ['1004', ['surge']],
], '種類の多い順 → 前日比の絶対値の大きい順')
assert.deepEqual(view.unchanged.map((row) => row.ticker), ['1002'], '変わらない銘柄は登録した順')
assert.deepEqual(view.unknown.map((row) => row.ticker), ['1005'], 'WL1 の返事に無い銘柄は「変わらなかった」に混ぜない')
assert.deepEqual(view.counts, { stage: 1, condition: 1, surge: 2, earnings: 1 })
assert.equal(view.unknown[0].check, '取得失敗')
assert.equal(view.changed[0].decision?.stageChange?.direction, 'improved')

// 読み込み中（quote がまだ無い）は「更新中」で、変わったに数えない
const loading = buildWatchlistView({ market: 'JP', tickers, quotes: {}, result: jpResult() })
assert.equal(loading.changed.some((row) => row.kinds.includes('surge')), false)
assert.equal(loading.unknown.find((row) => row.ticker === '1005')?.check, null)

// 変わったかを読めない（API が失敗・読み込み中）時は、全部「読めていない」に入る（急変の印だけ出る）
const noResult = buildWatchlistView({ market: 'JP', tickers, quotes, result: null })
assert.equal(noResult.changed.length, 0)
assert.equal(noResult.unchanged.length, 0, '「変わらなかった」と言わない')
assert.equal(noResult.unknown.length, tickers.length)
assert.equal(noResult.unknown.find((row) => row.ticker === '1001')?.surge, true)

// 価格日が取引日と違う前日比には、急変の印を付けない（判定に合わせる）
const stale = buildWatchlistView({ market: 'JP', tickers: ['1001'], quotes: { 1001: quote({ changePercent: 6.1, priceDate: PREV }) }, result: jpResult() })
assert.equal(stale.changed[0].surge, false)
assert.deepEqual(stale.changed[0].kinds, ['stage'])

// 保存した形（.T 付き）でも、WL1 がそろえて返した形で引ける
const suffixed = buildWatchlistView({ market: 'JP', tickers: ['1001.T'], quotes: { '1001.T': quote({ changePercent: 6.1 }) }, result: jpResult() })
assert.deepEqual(suffixed.changed.map((row) => [row.ticker, row.kinds]), [['1001.T', ['stage', 'surge']]])

// 米国株には条件の種類が無いので、?kind=condition は「すべて」
assert.equal(parseWatchlistKind('condition', 'US'), 'all')
assert.equal(parseWatchlistKind('condition', 'JP'), 'condition')
assert.equal(parseWatchlistKind('stage', 'US'), 'stage')

// ---- 表と詰めた行 ----
const context = (over: Partial<WatchlistTableContext> = {}): WatchlistTableContext => ({
  market: 'JP', tradeDate: TRADE, previousDate: PREV, earningsUnavailable: null, kind: 'all',
  kindHref: (kind: WatchlistKindFilter) => (kind === 'all' ? '/watchlist' : `/watchlist?kind=${kind}`),
  preview: (ticker: string) => createElement('i', { 'data-preview': ticker }), ...over,
})
const table = (props: Parameters<typeof WatchlistTable>[0]) => renderToStaticMarkup(createElement(WatchlistTable, props))
const bar = (props: Parameters<typeof WatchlistKindsBar>[0]) => renderToStaticMarkup(createElement(WatchlistKindsBar, props))

const jpHtml = table({ view, total: tickers.length, context: context() })
assert.equal(jpHtml.match(/<th scope="col"/g)?.length, 10, '日本株は 10 列')
assert.match(jpHtml, /変わった <span class="font-mono">3<\/span> 銘柄/)
assert.match(jpHtml, /変わらなかった <span class="font-mono">1<\/span> 銘柄/)
assert.match(jpHtml, /変わったかを読めていない <span class="font-mono">1<\/span> 銘柄/)
assert.match(jpHtml, /良くなった/)
assert.match(jpHtml, /日A 3→1/)
assert.equal(jpHtml.match(/outline-2/g)?.length, 2, '変わった桁の黒い枠（表と詰めた行で 1 つずつ）')
assert.equal(jpHtml.match(/、変わった桁 日A"/g)?.length, 2, '変わった桁を読み上げにも出す（③ P4 の StageCode）')
assert.match(jpHtml, /新しく<\/span> 架空の条件 B/)
assert.match(jpHtml, /あと <b class="font-mono">3<\/b> 日/)
assert.match(jpHtml, /取得失敗/)
assert.match(jpHtml, /表がまだ無い/)
assert.match(jpHtml, /href="\/stock\/1001"/)
assert.equal(jpHtml.match(/data-preview=/g)?.length, 10, '早見は広い表と携帯の詰めた行の銘柄ごとに 1 つずつ（携帯にも前からあった、Codex WL2 2 周目）')

// 種類で絞る：急変だけを「変わった」の組に出し、「すべてに戻す」を出す
const surgeHtml = table({ view, total: tickers.length, context: context({ kind: 'surge' }) })
assert.match(surgeHtml, /急変 ±5% <span class="font-mono">2<\/span> 銘柄/)
assert.match(surgeHtml, /すべてに戻す/)
assert.doesNotMatch(surgeHtml.split('変わらなかった')[0], /href="\/stock\/1003"/, '絞った時、急変でない銘柄は「変わった」の組に出さない')

// 数の行：0 の種類は押せない。決算を確かめられない時は「—」で押せない
const barHtml = bar({ view, total: tickers.length, context: context() })
assert.match(barHtml, /href="\/watchlist\?kind=surge"/)
const usView = buildWatchlistView({
  market: 'US',
  tickers: ['AAPL', 'MSFT'],
  quotes: { AAPL: quote({ price: 0.5, changePercent: 5.2 }), MSFT: quote({ price: 412.1 }) },
  result: {
    ...jpResult(), market: 'US', conditionDefinitions: [], conditionsCurrent: false,
    sources: { ...jpResult().sources, conditions: { status: 'unavailable', valueDate: null, finishedAt: null, reason: 'us_conditions_not_evaluated_daily' }, earnings: { status: 'unavailable', valueDate: null, finishedAt: null, reason: 'stale' } },
    tickers: [
      { ticker: 'AAPL', stage: { date: TRADE, currentCode: '222222', previousDate: PREV, previousCode: '222222' }, conditions: [], nextEarnings: null },
      { ticker: 'MSFT', stage: { date: TRADE, currentCode: '222222', previousDate: PREV, previousCode: '222222' }, conditions: [], nextEarnings: null },
    ],
  },
})
const usContext = context({ market: 'US', earningsUnavailable: '予定が古い' })
const usBar = bar({ view: usView, total: 2, context: usContext })
assert.match(usBar, /aria-disabled="true"[^>]*>決算 7 日以内 <b class="font-mono">—<\/b>/)
assert.match(usBar, /aria-disabled="true"[^>]*>ステージ <b class="font-mono">0<\/b>/)
assert.doesNotMatch(usBar, /条件に新しく/, '米国株の数の行に条件は無い')

const usHtml = table({ view: usView, total: 2, context: usContext })
assert.equal(usHtml.match(/<th scope="col"/g)?.length, 8, '米国株は 8 列（条件・ML を出さない）')
assert.doesNotMatch(usHtml, />条件</)
assert.doesNotMatch(usHtml, /ML の確率/)
assert.match(usHtml, /\$0\.500/)
assert.match(usHtml, /\$412\.10/)
assert.match(usHtml, /— <span class="text-\[11px\]">予定が古い<\/span>/)
assert.match(usHtml, /href="\/us\/stock\/AAPL"/)
assert.match(usHtml, /ニューヨークの日付/)

// どれも変わらない時は「無し」と、何に当たらなかったかを書く
const quiet = buildWatchlistView({ market: 'JP', tickers: ['1002'], quotes: { 1002: quote({ changePercent: 0.4 }) }, result: jpResult() })
const quietHtml = table({ view: quiet, total: 1, context: context() })
assert.match(quietHtml, /変わった銘柄 <span class="text-\[var\(--color-text-secondary\)\]">無し<\/span>/)
assert.match(quietHtml, /前の営業日 12\/29 から、1 銘柄のどれも、ステージ・条件・急変 ±5%・決算 7 日以内に当たらない/)
assert.match(bar({ view: quiet, total: 1, context: context() }), /変わった銘柄 <span class="text-\[var\(--color-text-secondary\)\]">無し<\/span>/)

// ---- 更新の帯の項目 ----
const now = new Date('2026-12-30T13:00:00Z') // 22:00 JST
const jpItems = watchlistStatusItems(jpResult(), now)
assert.deepEqual(jpItems.map((item) => item.key), ['price', 'stage', 'conditions', 'earnings', 'ml'], '日本株は 5 つ（見本 04 の順）')
assert.equal(jpItems.find((item) => item.key === 'ml')?.text, '— 表がまだ無い')
assert.equal(jpItems.find((item) => item.key === 'earnings')?.kind, 'waiting', '22:00 に前の営業日の決算の予定は更新待ち（23:30 から遅れ）')
const usItems = watchlistStatusItems({
  market: 'US',
  sources: { ...jpResult().sources, earnings: { status: 'unavailable', valueDate: null, finishedAt: null, reason: 'stale' } },
}, now)
assert.deepEqual(usItems.map((item) => item.key), ['price', 'stage', 'earnings'], '米国株は 3 つ（条件・ML は理由の行に）')
assert.deepEqual([usItems[2].kind, usItems[2].text], ['none', '— 予定の取り込みが古い'])
const noDefinitions = watchlistStatusItems({
  market: 'JP',
  sources: { ...jpResult().sources, conditions: { status: 'unavailable', valueDate: null, finishedAt: null, reason: 'no_definitions' } },
}, now)
assert.equal(noDefinitions.find((item) => item.key === 'conditions')?.text, '— 毎日当てはめている条件が無い')

// 読めていない時の表：「変わらなかった」「予定無し」「当たらない」と言わない
const unknownHtml = table({ view: noResult, total: tickers.length, context: context() })
assert.match(unknownHtml, /変わったかを読めていない <span class="font-mono">5<\/span> 銘柄/)
assert.match(unknownHtml, /変わったかをまだ読めていない（下の一覧）/)
assert.match(unknownHtml, /変わらなかった <span class="font-mono">0<\/span> 銘柄/)
assert.doesNotMatch(unknownHtml, />予定無し</, "決算の欄に予定無しと出さない（下の注の説明の文は別)")
assert.doesNotMatch(unknownHtml, /に当たらない/)

// 出さない欄の注記：開発の番号を書かない（オーナー 1/1）
for (const text of [watchlistNoteText('JP', null), watchlistNoteText('US', '予定が古い')]) {
  assert.doesNotMatch(text, /#\d|T5|PR|承認/, '注記に開発の番号を書かない')
}
assert.equal(watchlistNoteText('JP', null), 'ML の確率は、毎日の記録がたまってから出ます')
assert.match(watchlistNoteText('US', '予定が古い'), /「条件」と「ML の確率」の欄がありません.*決算まで：—（予定が古い）/)

console.log('watchlist view tests passed')
