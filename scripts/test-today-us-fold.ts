// 「今日」の米国株（U-T1、案 B）のたたむ 1 行と「変わった桁」の文の試験（DB を読まない）。
// 文は見本 design-20261230/us-01-today.html の foldedLine（:456-463）と moveText（:285）から写した。
// 6 桁の向きの決まりは lib/hex-stage.ts（ここでは向きを使わず、桁と数字だけを文にする）。
// 全幅の ① の偽物は scripts/test-today-page.ts の書き方の写し（6 桁は見本 us-01-today.html の架空の候補の形、銘柄と数は架空）。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { todayStatusItems, type TodayLoad } from '@/components/today/today-format'
import { TodayUsFoldedLine, TodayUsLayout } from '@/components/today/TodayUsFoldedLine'
import { todayStageNotes } from '@/components/today/TodayStageBox'
import { summarizeTodayStageChanges, type TodayStageChangeInputRow, type TodayStageChanges } from '@/lib/today-stage-changes'
import { stageMoveText, usTodayBandItems, usTodayFoldedItems } from '@/lib/today-us-fold'
import { parseTurnoverFloor } from '@/lib/turnover-floor'

// 変わった桁の文
assert.equal(stageMoveText('322222', '122222'), '日A 3→1', '飛び越し（3→1）も前後の数字のまま')
assert.equal(stageMoveText('222232', '122212'), '日A 2→1・月A 3→1')
assert.equal(stageMoveText('123456', '654321'), '日A 1→6・日B 2→5・週A 3→4・週B 4→3・月A 5→2・月B 6→1')
assert.equal(stageMoveText('222222', '222222'), '', '変わっていなければ空')
assert.equal(stageMoveText('22222', '122222'), '', '6 桁でなければ空')
assert.equal(stageMoveText('2222x2', '122222'), '')

// たたむ 1 行の 3 つ
const items = usTodayFoldedItems(3)
assert.deepEqual(items.map((item) => item.label), ['② 条件に当てはまった銘柄', '③ ML の確率', '指数の内訳'])
assert.equal(items[0].value, '— 毎日当てはめている条件が無い（保存した条件トリガー 3 個は、押した時だけ当てはめる）')
assert.equal(items[1].value, '— 米国株には無い')
for (const item of items) assert.doesNotMatch(`${item.value} ${item.why}`, /\d+\/\d+ 決定|Classic|Physics|Lift|統合スクリーナー|口がまだ無い|次の PR/, `開発の言葉を出さない: ${item.label}`)
assert.equal(items[2].value, '— 日本株（日経平均）だけ')
assert.match(usTodayFoldedItems(0)[0].value, /保存した条件トリガー 0 個は/)
for (const unknown of [null, -1, 1.5, Number.NaN]) {
  assert.equal(
    usTodayFoldedItems(unknown)[0].value,
    '— 毎日当てはめている条件が無い（条件トリガーは、押した時だけ当てはめる）',
    `読めない数（${unknown}）は数を書かない`,
  )
}

// 描いた形
const html = renderToStaticMarkup(createElement(TodayUsFoldedLine, { savedTriggerCount: 2, jpHref: '/today?area=jp' }))
assert.match(html, /role="note"/)
assert.match(html, /aria-label="米国株に無いもの"/)
assert.match(html, />米国株に無いもの</)
assert.match(html, /保存した条件トリガー 2 個は/)
assert.match(html, /href="\/today\?area=jp"/)
assert.match(html, />日本株で見る →</)
assert.equal((html.match(/aria-hidden="true"/g) ?? []).length, 2, '区切りは 3 つの間の 2 つだけで、読み上げない')
assert.match(html, /title="S&amp;P 500 などの内訳は持っていない"/)
assert.doesNotMatch(html, /\d+(\.\d+)?\s*%/, '的中率・基準率などの数字（%）を出さない')

// 更新の帯：米国株は「条件の当てはめ」「ML の確率」を外す（並びは変えない）
const now = new Date(Date.parse('2026-12-30T08:00:00+09:00'))
const okLoad = (rows: TodayStageChangeInputRow[], extra: Partial<TodayStageChanges> = {}): TodayLoad => ({
  failed: false,
  changes: {
    status: 'ok', date: '2026-12-29', previousDate: '2026-12-26', priceDate: '2026-12-29', priceCount: 5480, previousPriceCount: 5476, computedAt: Date.parse('2026-12-30T07:10:00+09:00') / 1000,
    universeCount: 5210, previousUniverseCount: 5207, minTurnover: 1e6, excludedByFilter: 0, summary: summarizeTodayStageChanges(rows, 1e6), ...extra,
  },
})
const usRow = (ticker: string, fromCode: string, toCode: string): TodayStageChangeInputRow =>
  ({ ticker, name: `Stock ${ticker}`, fromCode, toCode, close: 110, previousClose: 100, sharesOutstanding: 1e9, averageTurnover20: 5e7 })
const rows = [usRow('AAA', '333333', '133333'), usRow('BBB', '222232', '122212'), usRow('CCC', '111111', '411111'), usRow('DDD', '211111', '121111')]
const load = okLoad(rows, { excludedByFilter: 7 })
const bandItems = todayStatusItems('US', load, now)
assert.deepEqual(bandItems.map((item) => item.key), ['price', 'stage', 'conditions', 'ml'], 'P4 の帯の並び（前提）')
assert.deepEqual(usTodayBandItems(bandItems).map((item) => item.key), ['price', 'stage'])

// 米国株の本体（案 B）：たたむ 1 行と全幅の ①。② ③ の箱・携帯の 3 枚・日経平均の行は無い
const floor = parseTurnoverFloor('US', undefined)
const layout = renderToStaticMarkup(createElement(TodayUsLayout, { floor, load, item: bandItems[1], savedTriggerCount: 4, jpHref: '/today' }))
assert.ok(layout.indexOf('米国株に無いもの') < layout.indexOf('id="today-stage"'), 'たたむ 1 行が ① より上')
assert.match(layout, /保存した条件トリガー 4 個は/)
for (const absent of ['id="today-conditions"', 'id="today-ml"', 'href="#today-', '前の日の日経平均の内訳']) assert.ok(!layout.includes(absent), absent)
assert.match(layout, /<div class="grid grid-cols-1 gap-x-4 gap-y-1\.5 md:grid-cols-2">/, '改善｜悪化を左右（768px 未満は 1 列、P4 の日本株と同じ）')
assert.match(layout, /md:grid-cols-\[minmax\(0,1fr\)_auto_104px_62px\]/)
assert.match(layout, />日A 3→1</, '飛び越し（3→1）の文')
assert.match(layout, />日A 2→1・月A 3→1</)
assert.match(layout, /hidden min-w-0 truncate[^"]*md:block">日A 1→4</, '文は 768px 未満では出さない')
assert.match(layout, />改善と悪化が混ざった 1 銘柄は「すべて」に出る</, '混在の数（DDD）は箱の中')
assert.match(layout, /<p class="[^"]*md:col-span-2">株でない銘柄など 7 件を除いた。<\/p>/, '除いた数は「？」にたたまず箱の中に小さく（オーナー 14:1x）')
assert.match(layout, /aria-label="ステージが変わった銘柄の見方"/, '長い説明は見出しの「？」（P4 と同じ）')
assert.ok(!layout.includes('前の営業日から 6桁のどれかが変わった銘柄'), '長い説明は箱に出さない')
assert.match(todayStageNotes(load.changes!.summary.counts, '売買代金 $5M 以上', '株でない銘柄など 7 件を除いた。'), /株でない銘柄など 7 件を除いた。$/, '「？」の中にも除いた数')
assert.match(layout, /href="\/us\/stock\/AAA"/)
assert.doesNotMatch(layout.replace(/<[^>]*>/g, ''), /的中率|基準率|Lift/, '見える字に的中率・基準率・Lift を出さない（理由は title だけ）')
const failedLayout = renderToStaticMarkup(createElement(TodayUsLayout, { floor, load: { changes: null, failed: true }, item: todayStatusItems('US', { changes: null, failed: true }, now)[1], savedTriggerCount: null, jpHref: '/today' }))
assert.match(failedLayout, /— 読めなかった/, '株の一覧が読めない時も ① は「読めなかった」')
assert.match(failedLayout, /条件トリガーは、押した時だけ当てはめる/)
// 株の一覧（本体の DB）が読めない時、帯は分析用の DB のせいにしない
const listFailed = usTodayBandItems(todayStatusItems('US', { changes: null, failed: true, failedReason: '株の一覧（本体の DB）が読めない' }, now))
assert.ok(listFailed.every((item) => item.text.includes('株の一覧（本体の DB）が読めない')), listFailed.map((item) => item.text).join(' / '))
assert.ok(listFailed.every((item) => !item.text.includes('分析用')))
assert.ok(todayStatusItems('US', { changes: null, failed: true }, now).slice(0, 2).every((item) => item.text.includes('分析用の DB が読めない')), '理由が無い時は今の言葉')

// 画面のつなぎ（page.tsx）：米国株は株だけの絞りを必ず渡し、日本株は案 A のまま
const page = readFileSync('app/today/page.tsx', 'utf8')
assert.match(page, /onlyTickers = await loadUsTodayStockFilter\(\)\n {4}\} catch \(error\) \{\n[^\n]*\n {6}return \{ changes: null, failed: true, failedReason: '株の一覧（本体の DB）が読めない' \}/, '株の一覧が読めない時は ① を読まずに返す')
assert.match(page, /onlyTickers \? await loadUsStageChanges\(minTurnover, onlyTickers\) : await getTodayStageChanges\(\{ minTurnover \}\)/)
assert.match(page, /onlyTickers: NonNullable</, '米国株は絞り無しでは読めない形')
const [usBranch, jpBranch] = page.split(/market === 'US' \? \(/)[1].split(/\) : \(/)
assert.match(usBranch, /<TodayUsLayout /)
assert.doesNotMatch(usBranch, /TodayPendingBoxes|TodayMlBox|TodayTiles|TodayNikkeiLine/)
for (const part of ['<TodayTiles ', '<TodayStageBox market={market}', '<TodayMlBox ', '<TodayNikkeiLine />']) assert.ok(jpBranch.includes(part), `日本株は案 A のまま: ${part}`)
assert.match(page, /items=\{market === 'US' \? usTodayBandItems\(items\) : items\}/)

console.log('today US folded line tests passed')
