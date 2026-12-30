import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { columnGroups, DataTable, type DataColumn } from '@/components/ui/DataTable'
import { StageCode } from '@/components/ui/StageCode'
import { parsePendingTableScroll, tableScrollAfterResponse, tableSearchKey } from '@/components/screener/table-scroll'

type Row = { rank: number; code: string; value: number }
const rows: Row[] = [{ rank: 1, code: 'A', value: 12.5 }, { rank: 2, code: 'B', value: -3 }]
const columns: Array<DataColumn<Row>> = [
  { key: 'code', label: '銘柄', width: 'w-[100px]', cell: (row) => row.code },
  { key: 'value', label: '値', align: 'right', sortKey: 'value', className: (row) => (row.value < 0 ? 'text-blue' : 'text-red'), title: (row) => `値 ${row.value}`, cell: (row) => row.value },
  { key: 'wide', label: '広い画面だけ', wideOnly: true, cell: () => 'x' },
]
const render = (extra: Partial<Parameters<typeof DataTable<Row>>[0]> = {}) => renderToStaticMarkup(createElement(DataTable<Row>, {
  caption: '見本の表', rows, rowKey: (row) => row.code, rank: (row) => row.rank, columns, minWidth: 'min-w-[600px]', ...extra,
}))

// 期間ランキングの形（順位つき・ふつうの行）: 順位の列が先頭に付き、列ごとの幅が <col> に入る
const html = render({ onSort: () => {} })
assert.match(html, /<caption class="sr-only">見本の表<\/caption>/)
assert.match(html, /<col class="w-\[44px\]"\/><col class="w-\[100px\]"\/>/)
assert.match(html, /<th scope="col" class="[^"]*text-right">順位<\/th>/)
assert.match(html, /<table class="w-full table-fixed border-collapse text-\[11px\] min-w-\[600px\]">/)
assert.match(html, /<thead class="sticky top-0 z-10 text-\[11px\] font-bold">/)
assert.equal(html.match(/<tr /g)?.length, 3) // 見出し 1 行と本文 2 行
assert.doesNotMatch(html, /aria-sort|scope="colgroup"|style=/, 'the default look has no sort mark, group row or inline style')

// 並べ替えのキーが有る列だけボタン。onSort が無ければボタンにしない
assert.equal(html.match(/<button/g)?.length, 1)
assert.match(html, /<button type="button" class="[^"]*text-right">値<\/button>/)
assert.equal(render().match(/<button/g), null)

// 行ごとの class と title、広い画面だけの列
assert.match(html, /title="値 -3" class="[^"]*text-blue"/)
assert.equal(html.match(/hidden min-\[1360px\]:table-cell/g)?.length, 3) // 見出し 1 と本文 2
assert.match(html, /hidden min-\[1360px\]:table-column/)

// card が有ると、スマホでは表を隠してカードを並べる
const withCard = render({ card: (row) => `カード ${row.code}` })
assert.match(withCard, /class="overflow-x-auto hidden sm:block"/)
assert.equal(withCard.match(/<article class="px-3 py-3">カード [AB]<\/article>/g)?.length, 2)
assert.doesNotMatch(html, /<article/)

// 今の並べ替えの列に ▼（多い順）▲（少ない順）と aria-sort。ほかの列には付けない
const desc = render({ onSort: () => {}, sort: { key: 'value', dir: 'desc' } })
assert.match(desc, /<th scope="col" aria-sort="descending" class="[^"]*text-right">/)
assert.match(desc, />値<span aria-hidden="true"> ▼<\/span><\/button>/)
assert.equal(desc.match(/aria-sort/g)?.length, 1)
assert.match(render({ onSort: () => {}, sort: { key: 'value', dir: 'asc' } }), /aria-sort="ascending"[\s\S]*>値<span aria-hidden="true"> ▲<\/span>/)
assert.doesNotMatch(render({ onSort: () => {}, sort: { key: 'other', dir: 'desc' } }), /aria-sort|▼|▲/)

// まとまりの行: 隣り合う同じ名前の列を 1 つに。名前の無い列は空のまとまり
type Wide = { code: string }
const wideColumns: Array<DataColumn<Wide>> = [
  { key: 'stock', label: 'コード・銘柄名', group: '銘柄', width: 'w-[240px]', cell: (row) => row.code },
  { key: 'market', label: '市場', group: '市場・業種', width: 'w-[100px]', cell: () => 'プライム' },
  { key: 'sector', label: '17業種', group: '市場・業種', width: 'w-[128px]', className: 'truncate', cell: () => '情報通信・サービスその他' },
  { key: 'price', label: '終値', group: '値動き', sortKey: 'price', align: 'right', width: 'w-[84px]', cell: () => '2,845' },
  { key: 'free', label: '自由', width: 'w-[60px]', cell: () => '-' },
]
assert.deepEqual(columnGroups(wideColumns), [
  { key: 'stock', label: '銘柄', span: 1 },
  { key: 'market', label: '市場・業種', span: 2 },
  { key: 'price', label: '値動き', span: 1 },
  { key: 'free', label: '', span: 1 },
])
assert.equal(columnGroups(columns), null)

// 案D の形（詰めた行・見出しと銘柄の列を止める）
const compact = renderToStaticMarkup(createElement(DataTable<Wide>, {
  caption: '結果', rows: [{ code: '1001' }, { code: '1002' }], rowKey: (row) => row.code, columns: wideColumns,
  onSort: () => {}, sort: { key: 'price', dir: 'desc' }, maxHeight: 'max-h-[72vh]', stickyFirst: true, density: 'compact',
  rowClassName: (row) => (row.code === '1002' ? 'self-row' : ''),
}))
assert.match(compact, /^<div class="overflow-auto max-h-\[72vh\]">/, 'the box scrolls both ways so the header stays')
// globals.css の main table が Tailwind より強いので、罫線の形と字の大きさは style で付ける
assert.match(compact, /<table class="w-full table-fixed" style="border-collapse:separate;border-spacing:0;font-size:12.5px">/)
assert.equal(compact.match(/<th scope="colgroup"/g)?.length, 4)
assert.match(compact, /<th scope="colgroup" colSpan="2" class="[^"]*sticky top-0 z-20"[^>]*>市場・業種<\/th>/)
// 銘柄の列: まとまりの行・見出し・本文のどれも左に止める。見出しは本文より上に重ねる
assert.match(compact, /<th scope="colgroup" colSpan="1" class="[^"]*border-r-\[var\(--color-border-default\)\] sticky top-0 left-0 z-30"[^>]*>銘柄<\/th>/)
assert.match(compact, /<th scope="col" class="[^"]*sticky top-\[22px\] left-0 z-30" style="background:var\(--color-surface-muted\)">コード・銘柄名<\/th>/)
assert.match(compact, /<th scope="col" aria-sort="descending" class="[^"]*sticky top-\[22px\] z-20"/)
assert.equal(compact.match(/sticky left-0 z-10 bg-inherit/g)?.length, 2)
// 行 30px・1 行おきの色・行ごとの class、数の列は桁の幅をそろえる
assert.equal(compact.match(/<tr class="h-\[30px\] bg-\[var\(--color-surface-base\)\] even:bg-\[var\(--color-surface-subtle\)\] hover:bg-\[var\(--color-surface-muted\)\]/g)?.length, 2)
assert.match(compact, /hover:bg-\[var\(--color-surface-muted\)\] self-row">/)
assert.match(compact, /text-right tabular-nums/)
assert.match(compact, /class="[^"]*truncate">情報通信・サービスその他<\/td>/)

// 期間ランキングは銘柄と業種の両方の表をこの部品で出し、自前の <table> を持たない
const period = readFileSync('app/explore/ranking/PeriodExplorerClient.tsx', 'utf8')
assert.equal(period.match(/<DataTable /g)?.length, 2)
assert.doesNotMatch(period, /<table|function SortButton/)
assert.match(period, /<RankingStockCell /)
// 業種の表: 幅の決まった列は順位を含めて 732px。業種の列に 150px 以上を残す（760px だと 28px で読めなかった。Codex R3）
assert.match(period, /caption="期間ランキング（業種）"[^\n]*minWidth="min-w-\[900px\]"/)
assert.match(period, /key: 'sector', label: taxonomies[^\n]*title: \(row\) => row\.sector/, 'a cut-off industry name can be read on hover')

// 日本株 従来テクニカルの結果も、この部品で出す（自前の <table>・見出しの部品・列を隠す CSS は消した）
const jp = readFileSync('components/screener/JpScreenerClient.tsx', 'utf8')
assert.equal(jp.match(/<DataTable\b/g)?.length, 1)
assert.doesNotMatch(jp, /<table|<thead|<tbody|SortableTh|jp-screener-table|function fmtPct|function pctColor/)
assert.match(jp, /maxHeight="max-h-\[72vh\]"\s+stickyFirst\s+density="compact"/)
assert.match(jp, /sortRowsNullsLast\(filteredResults, \(row\) => sortValue\(row, sort\.key, referenceDate, tradingDates\), sort\.dir\)/)
assert.match(jp, /売買代金は終値×出来高で代用/, 'the substitute is written under the table')
assert.doesNotMatch(readFileSync('app/globals.css', 'utf8'), /jp-screener-table/)
// 見せ方（判断・主要・全列）の列は、どれも列の定義に有る。主要は見本の案D の列（今の API で出せる 11 列）を含む
const views = jp.match(/const RESULT_VIEW_COLUMNS[^=]*= \{([\s\S]*?)\n}\n/)?.[1] ?? ''
const viewKeys = [...views.matchAll(/'([A-Za-z0-9]+)'/g)].map((match) => match[1])
assert.ok(viewKeys.length > 20)
const columnList = jp.slice(jp.indexOf('  const columns: Array<DataColumn<StockRow>> = ['), jp.indexOf("  if (view === 'all') return columns"))
const defined = new Set([...columnList.matchAll(/(?:\bkey: |^\s{4}(?:pct|text|large|score|angle|prob)\()'([A-Za-z0-9]+)'/gm)].map((match) => match[1]))
assert.ok(defined.size >= 33)
for (const key of viewKeys) assert.ok(defined.has(key), `view column ${key} is defined`)
const core = views.match(/core: new Set\(\[([\s\S]*?)\]\)/)?.[1] ?? ''
// T4 で 20日の値動き・20日騰落を見本の案D の位置に足した
assert.match(core.replace(/\s+/g, ' '), /'stock', 'marketSegment', 'sectorLarge', 'sector33', 'majorCategory', 'stage', 'sparkline20d', 'price', 'changePercent', 'return20d', 'volume', 'turnover', 'marketCap'/)
// 銘柄の欄: 広い画面（1600 以上）では幅を広げ、切れた名前は欄の title（コードと全部の名前）で読める
assert.match(jp, /key: 'stock',[^\n]*width: 'w-\[248px\] min-\[1600px\]:w-\[360px\]',\n\s+title: \(row\) => `\$\{row\.ticker\} \$\{row\.name\}`/)

// 1 つの見出しで 2 つの並べ替え（コード・銘柄名。前の表は見出しが 2 つで、どちらでも並べ替えられた。Codex #200 R1）
const twoKeys: Array<DataColumn<Row>> = [{ key: 'stock', label: 'コード・銘柄名', sortKeys: [{ key: 'ticker', label: 'コード' }, { key: 'name', label: '銘柄名' }], cell: (row) => row.code }]
const pair = render({ columns: twoKeys, onSort: () => {}, sort: { key: 'name', dir: 'asc' } })
assert.equal(pair.match(/<button/g)?.length, 2)
assert.match(pair, /<th scope="col" aria-sort="ascending"/)
assert.match(pair, />コード<\/button><span aria-hidden="true">・<\/span><button type="button" class="[^"]*text-\[var\(--color-brand-800\)\]">銘柄名<span aria-hidden="true"> ▲<\/span><\/button>/)
assert.doesNotMatch(render({ columns: twoKeys, onSort: () => {}, sort: { key: 'value', dir: 'desc' } }), /aria-sort|▼|▲/)
assert.doesNotMatch(render({ columns: twoKeys }), /<button/, 'onSort が無ければボタンにしない')
assert.match(jp, /key: 'stock', label: 'コード・銘柄名', group: '銘柄', sortKeys: \[\{ key: 'ticker', label: 'コード' \}, \{ key: 'name', label: '銘柄名' \}\]/)
// 見出しで選べる売買代金は、並べ替えの選ぶ欄にも有る（選ぶ欄と見出しの今の並べ替えがそろう）
assert.match(jp, /\{ key: 'turnover', label: '売買代金（終値×出来高）', descLabel: '多い順', ascLabel: '少ない順' \},/)

// 行の下に 1 行を開く（統合スクリーナーの「理由」。T3a）。開いた行は brand-50、1 行おきの色は開いた行を数えない
const three: Row[] = [...rows, { rank: 3, code: 'C', value: 1 }]
const opened = renderToStaticMarkup(createElement(DataTable<Row>, {
  caption: '開く表', rows: three, rowKey: (row) => row.code, columns: columns.slice(0, 2), density: 'compact',
  expandedRow: (row) => (row.code === 'A' ? createElement('div', null, '理由 A') : null), expandedRowClassName: 'max-[640px]:hidden',
}))
assert.equal(opened.match(/<tr /g)?.length, 5, '見出し 1・本文 3・開いた 1')
assert.match(opened, /<tr class="h-\[30px\] bg-\[var\(--color-brand-50\)\] hover:[^"]*"><td[^>]*>A<\/td>[\s\S]*?<\/tr><tr class="max-\[640px\]:hidden"><td colSpan="2" class="border-b border-\[var\(--color-brand-200\)\] p-0"><div class="sticky left-0 w-\[100cqw\]"><div>理由 A<\/div><\/div><\/td><\/tr><tr class="h-\[30px\] bg-\[var\(--color-surface-subtle\)\] hover:/, '開いた行のすぐ下に、全部の列をまたぐ 1 行')
assert.match(opened, /<tr class="h-\[30px\] bg-\[var\(--color-surface-base\)\] hover:[^"]*"><td[^>]*>C<\/td>/, '3 行目は開いた行を数えずに base')
assert.doesNotMatch(opened, /even:bg-/, '開く表では :even を使わない（間の行で色がずれる）')
// 開いた行の中身は、表の幅ではなく箱の見えている幅で折り返し、横に動かしても左に止める（1280 で「注意すべき事実」が右で切れた。12/30）。
// 箱を @container にして、中身の幅を 100cqw（箱の見えている幅）にする。開く行の無い表の箱には付けない（上の compact の箱の class）
assert.match(opened, /^<div class="overflow-x-auto @container">/)
const openedRank = renderToStaticMarkup(createElement(DataTable<Row>, {
  caption: '順位つき', rows, rowKey: (row) => row.code, rank: (row) => row.rank, columns: columns.slice(0, 2), expandedRow: () => 'x',
}))
assert.equal(openedRank.match(/colSpan="3"/g)?.length, 2, '順位の列も数えてまたぐ')
assert.equal(renderToStaticMarkup(createElement(DataTable<Row>, { caption: '閉じた', rows, rowKey: (row) => row.code, columns, expandedRow: () => null })).match(/<tr[\s>]/g)?.length, 3, 'null の行は開かない（class の無い <tr> も数える）')

// false（`open && <X />` の形）を返した行も開かない（Codex の前の見直し）
assert.equal(renderToStaticMarkup(createElement(DataTable<Row>, { caption: 'false', rows, rowKey: (row) => row.code, columns, expandedRow: () => false })).match(/<tr[\s>]/g)?.length, 3, 'false の行は開かない')
// 銘柄の列を止めた表で開いた行: 止めた欄は bg-inherit で、行の brand-50 を受け継ぐ
const openedSticky = renderToStaticMarkup(createElement(DataTable<Wide>, {
  caption: '止めて開く', rows: [{ code: '1001' }, { code: '1002' }], rowKey: (row) => row.code, columns: wideColumns,
  maxHeight: 'max-h-[72vh]', stickyFirst: true, density: 'compact', expandedRow: (row) => (row.code === '1001' ? '理由' : null),
}))
assert.match(openedSticky, /<tr class="h-\[30px\] bg-\[var\(--color-brand-50\)\] hover:[^"]*"><td class="[^"]*sticky left-0 z-10 bg-inherit[^"]*"/)
assert.match(openedSticky, /<tr class="h-\[30px\] bg-\[var\(--color-surface-subtle\)\] hover:[^"]*"><td class="[^"]*sticky left-0 z-10 bg-inherit/)
assert.match(openedSticky, /^<div class="overflow-auto max-h-\[72vh\] @container">/, '見出しを止める箱でも、開いた行の幅は箱の見えている幅')
assert.match(openedSticky, /<td colSpan="5" class="border-b border-\[var\(--color-brand-200\)\] p-0"><div class="sticky left-0 w-\[100cqw\]">理由<\/div><\/td>/)

// 統合スクリーナーの結果も、この部品で出す（自前の <table> は消した。T3a）
const integrated = readFileSync('components/screener/IntegratedScreener.tsx', 'utf8')
assert.equal(integrated.match(/<DataTable\b/g)?.length, 1)
// 数の書き方は表の部品（lib/table-format.ts）と同じ。株価は 2,845・645.5、大きな数は 1,820億・1.15兆、マイナスは「−」（決まり 2.4、⑤の読み 12/30）
assert.match(integrated, /import \{[^}]*\bformatLargeJp, formatPrice\b[^}]*\} from '@\/lib\/table-format'/)
assert.match(integrated, /cell: \(row\) => formatPrice\(row\.price\) \}/)
assert.doesNotMatch(integrated, /`¥\$\{fmtNumber/, '株価に円の印を付けない')
assert.doesNotMatch(integrated.replace(/function fmtConditionCurrency[\s\S]*?\n\}\n/, ''), /億円|兆円|万円/, '条件の要約のほか（表の欄）には「円」を付けない')
assert.match(integrated, /const fmtCurrency = \(value: number \| null\): string => formatLargeJp\(value\)/)
// 条件の要約は前の書き方（検索に使う値を丸めすぎない。Codex 12/30）。表の欄だけ表の部品の書き方
assert.match(integrated, /if \(metric\.valueType === 'currency'\) return fmtConditionCurrency\(Number\(value\)\)/)
assert.match(integrated, /if \(definition\.valueType === 'currency'\) return fmtCurrency\(Number\(value\)\)/)
assert.match(integrated, /if \(abs >= 1e8\) return `\$\{sign\}\$\{\(abs \/ 1e8\)\.toFixed\(1\)\}億円`/)
assert.match(integrated, /return value < 0 && text !== '0' \? `−\$\{text\}` : text/)
// ステージは 6 つを別々に渡す（1 つ無くても、分かっている桁は出す。日本株の表と同じ）
assert.match(integrated, /<StageCode stages=\{\[row\.dailyAStage, row\.dailyBStage, row\.weeklyAStage, row\.weeklyBStage, row\.monthlyAStage, row\.monthlyBStage\]\}/)
assert.doesNotMatch(integrated, /<table|<thead|<tbody/)
assert.match(integrated, /maxHeight="max-h-\[72vh\]"\s+stickyFirst\s+density="compact"/, '見出しと銘柄の列を止める（12/28 オーナー Q2: 止めるのは銘柄の列だけ）')
assert.match(integrated, /sort=\{\{ key: state\.sort, dir: state\.direction \}\}/, '並べ替えはサーバー（今の state のまま）')
assert.match(integrated, /expandedRow=\{\(row\) => \{\n\s+const reasonKey = reasonKeyFor\(row\.ticker\)\n\s+return openReasonKey === reasonKey\n\s+\? <ReasonPanel /, '理由は行の下に開く（前と同じ）')
assert.match(integrated, /expandedRowClassName="max-\[640px\]:hidden"/, 'スマホでは下からの面で出す（前と同じ）')
// 列の順は見本の案D（先に今の API で出せる列、その後ろに選んだ指標）
const resultList = integrated.slice(integrated.indexOf('const resultColumns'), integrated.indexOf('...visibleColumns.map('))
const order = [...resultList.matchAll(/(?:\bkey: |\b(?:text|pct|prob)\()'([A-Za-z0-9]+)'/g)].map((match) => match[1])
// T3b で見本の案D の残りの列（20日の値動き・前日比・20日騰落・出来高・売買代金・確率 4 列）を足した
assert.deepEqual(order, [
  'stock', 'marketSegment', 'sector17', 'sector33', 'majorCategory', 'stage', 'sparkline20d', 'price', 'change1d', 'return20d',
  'volume', 'turnover', 'marketCap', 'probUp20', 'probDown20', 'probUp10', 'probDown10',
])
// 銘柄の列: スマホ（640 未満）は 160px（248px だと箱の 7 割を覆った。オーナー 12/30）。640 以上は前のまま
assert.match(integrated, /key: 'stock', label: 'コード・銘柄名', group: '銘柄', width: 'w-\[248px\] max-\[640px\]:w-\[160px\] min-\[1600px\]:w-\[360px\]'/)
// ステージの列の幅（150px では 6 桁目が次の列の「20日の値動き」の線に重なった。オーナー 12/30）。size="sm" の並びの幅を部品の class から足し、
// 欄の左右の余白（px-2 = 8px×2）と右の罫線（1px）を足した幅より広いこと
const stageSm = renderToStaticMarkup(createElement(StageCode, { stages: '123456', size: 'sm' }))
const chipWidths = [...stageSm.matchAll(/min-w-\[(\d+)px\]/g)].map((match) => Number(match[1]))
assert.deepEqual(chipWidths, [22, 22, 22, 22, 22, 22], '四角は 22px×6')
assert.match(stageSm, /<span class="gap-1 inline-flex whitespace-nowrap items-center">/, '組・区切り・組・区切り・組の間は gap-1（4px）×4')
assert.equal(stageSm.match(/<span aria-hidden="true" data-stage-separator="true" class="w-px /g)?.length, 2, '区切りは 1px×2')
assert.equal(stageSm.match(/<span class="inline-flex items-center gap-0\.5">/g)?.length, 3, '組の中の 2 つの間は gap-0.5（2px）×3')
const stageNeeded = chipWidths.reduce((sum, width) => sum + width, 0) + 2 * 3 + 1 * 2 + 4 * 4
assert.equal(stageNeeded, 156)
assert.match(compact, /<td class="whitespace-nowrap px-2 py-0 text-left border-b border-r /, '欄の左右は 8px、右に 1px の罫線')
const stageWidth = Number(integrated.match(/key: 'stage', [^\n]*width: 'w-\[(\d+)px\]'/)?.[1])
assert.ok(stageWidth >= stageNeeded + 8 * 2 + 1, `ステージの列 ${stageWidth}px に 6 桁 ${stageNeeded}px と左右の余白・罫線が収まる`)
// 先に出す列は、選んだ指標の列と列の選び方に重ねない（保存した列の値は state にそのまま残す）
assert.match(integrated, /const FIXED_COLUMN_METRICS: ReadonlySet<ScreeningMetricKey> = new Set\(\['marketSegment', 'sector17', 'sector33', 'majorCategory', 'stageCode', 'price', 'marketCap'\]\)/)
assert.match(integrated, /const visibleColumns = state\.columns\.filter\(\(column\) => SCREENING_METRIC_MAP\.has\(column\) && !FIXED_COLUMN_METRICS\.has\(column\)\)/)
assert.match(integrated, /\.includes\(metric\.category\) && !FIXED_COLUMN_METRICS\.has\(metric\.key\)\)\.map\(/)
// 先に出す列の並べ替えのキーは、どれもサーバーが並べ替えられる指標
const serving = readFileSync('lib/server/integrated-screener-serving.ts', 'utf8')
for (const key of ['marketSegment', 'sector17', 'sector33', 'majorCategory', 'stageCode', 'price', 'marketCap']) {
  assert.match(integrated, new RegExp(`sortKey: '${key}'|text\\('${key}'`), `${key} の列は並べ替えられる`)
  assert.match(serving, new RegExp(`\\b${key}: '[a-z0-9_]+'`), `${key} はサーバーの COLUMN_BY_METRIC に有る`)
}
// 前の表にあった働きは残す（詳細へのリンクと戻ったときの位置・のぞき見・理由のボタン・33業種のリンク・スマホの理由の面）
assert.match(integrated, /<Link href=\{`\/stock\/\$\{row\.ticker\}#overview`\} onClick=\{\(event\) => \{\n[^\n]*\n\s+if \(event\.metaKey \|\| event\.ctrlKey \|\| event\.shiftKey \|\| event\.altKey \|\| event\.button !== 0\) return\n\s+window\.sessionStorage\.setItem\(SCROLL_KEY, String\(window\.scrollY\)\)\n\s+const box = tableRef\.current\?\.firstElementChild\n\s+if \(box instanceof HTMLElement && shownKey\.current\) window\.sessionStorage\.setItem\(TABLE_SCROLL_KEY, JSON\.stringify\(\{ key: shownKey\.current, top: box\.scrollTop \}\)\)/, '別のタブで開く時は位置を残さない。位置は描いた結果の検索と一緒に残す')
// 携帯の幅（640 未満）では、のぞき見の目とチャートを隠す（名前が 1 字しか見えなかった。オーナー 12/30）。640 以上は前のまま
assert.match(integrated, /<StockPreviewTrigger ticker=\{row\.ticker\} analysisDate=\{response\?\.asOf\} context="screener" className="max-\[640px\]:hidden" \/>/)
assert.match(readFileSync('components/stock-preview/StockPreviewTrigger.tsx', 'utf8'), /className=\{`inline-flex shrink-0 items-center gap-0\.5 align-middle \$\{className\}`\}/, '隠す class は部品の外側の箱に付く')
// 理由のボタンはアイコンだけ（1280 で銘柄名が切れた。オーナー 12/30）。乗せると title、読み上げは銘柄つきの名前、開閉は aria-expanded。四角は 24px
assert.match(integrated, /onClick=\{\(\) => void toggleReason\(row\)\} title="理由を見る" aria-label=\{`\$\{row\.ticker\} \$\{row\.name\} の理由を見る`\} className=\{`ml-auto inline-flex h-6 w-6 shrink-0 items-center justify-center border [^\n]*aria-expanded=\{reasonOpen\}><CircleHelp size=\{13\} \/><\/button>/)
assert.match(integrated, /href=\{`\/sectors\?view=structure&structureTaxonomy=33&structureGroup=\$\{encodeURIComponent\(row\.sector33\)\}`\}/)
assert.match(integrated, /\{openReasonKey && <div className="fixed inset-x-0 bottom-0 z-\[70\] hidden [^"]*max-\[640px\]:block" data-screener-reason-sheet>/)
// 見出しが止まる箱の中の位置: 新しい結果では上位の行から見せ、詳細から戻った最初の 1 回だけ前の位置に戻す（Codex の前の見直し）
assert.match(integrated, /\{response && <div ref=\{tableRef\} data-integrated-screener-table>/)
assert.match(integrated, /useEffect\(\(\) => \{\n\s+const box = tableRef\.current\?\.firstElementChild\n\s+if \(!response \|\| !\(box instanceof HTMLElement\) \|\| responseKey\.current == null\) return\n\s+const top = tableScrollAfterResponse\(pendingTableScroll\.current, responseKey\.current, shownKey\.current\)\n\s+if \(top != null\) box\.scrollTop = top\n\s+pendingTableScroll\.current = null\n\s+shownKey\.current = responseKey\.current\n\s+\}, \[response\]\)/)
assert.match(integrated, /pendingTableScroll\.current = parsePendingTableScroll\(window\.sessionStorage\.getItem\(TABLE_SCROLL_KEY\)\)\n\s+window\.sessionStorage\.removeItem\(TABLE_SCROLL_KEY\)/)
// 届いた結果の検索は、送った時の state から決める。失敗したら戻す位置を捨てる（Codex 12/30）
assert.match(integrated, /const key = tableSearchKey\(state\)\n\s+const timer = window\.setTimeout/)
assert.match(integrated, /responseKey\.current = key\n\s+setResponse\(payload\)/)
assert.match(integrated, /setError\(cause instanceof Error \? cause\.message : String\(cause\)\)\n[^\n]*\n\s+pendingTableScroll\.current = null/)
// 20日の値動きの読み込みが通信で切れたときも「—」にする（中断のときだけ空けたまま。Codex 12/30）
assert.match(integrated, /\.catch\(\(cause\) => \{ if \(\(cause as Error\)\.name !== 'AbortError'\) setSparklines\(\{ response, series: \{\} \}\) \}\)/)
// 箱の位置の決め方（components/screener/table-scroll.ts）
const base = { asOf: '', conditions: [{ metric: 'roe', operator: 'gte', value: 10 }], sort: 'marketCap', direction: 'desc', page: 0 }
const keyA = tableSearchKey(base)
assert.equal(tableSearchKey({ ...base, columns: ['per'] } as typeof base), keyA, '表示列は検索に入れない')
assert.notEqual(tableSearchKey({ ...base, sort: 'roe' }), keyA, '並べ替えが変われば別の検索')
assert.notEqual(tableSearchKey({ ...base, page: 1 }), keyA, 'ページが変われば別の検索')
assert.notEqual(tableSearchKey({ ...base, asOf: '2026-12-01' }), keyA, '基準日が変われば別の検索')
const keyB = tableSearchKey({ ...base, sort: 'roe' })
assert.equal(tableScrollAfterResponse(null, keyA, keyA), null, '表示列だけを変えた（同じ検索）時は動かさない')
assert.equal(tableScrollAfterResponse(null, keyB, keyA), 0, '検索が変わったら上から')
assert.equal(tableScrollAfterResponse(null, keyA, null), 0, '最初の結果は上から')
assert.equal(tableScrollAfterResponse({ key: keyA, top: 480 }, keyA, null), 480, '詳細から戻った時は同じ検索の結果に前の位置')
assert.equal(tableScrollAfterResponse({ key: keyA, top: 480 }, keyB, null), 0, '戻る前に別の検索にしたら前の位置を使わない')
assert.deepEqual(parsePendingTableScroll(JSON.stringify({ key: keyA, top: 480 })), { key: keyA, top: 480 })
for (const raw of [null, '', '480', 'not json', 'null', JSON.stringify({ key: keyA }), JSON.stringify({ key: keyA, top: 0 }), JSON.stringify({ top: 480 })]) {
  assert.equal(parsePendingTableScroll(raw), null, `読めない形・前の形は使わない: ${raw}`)
}
// 長い名前の指標の列は広げる（見出しは折り返さない）
assert.match(integrated, /width: definition\.label\.length > 8 \? 'w-\[152px\]' : 'w-\[112px\]'/)
// 終値は結んだ ohlcv_daily の終値で並べ替える（T3b）。前日比・20日騰落・出来高・売買代金・確率は並べ替えだけのキー
assert.match(integrated, /\{ key: 'price', label: '終値', group: '値動き', sortKey: 'price', align: 'right', width: 'w-\[84px\]', className: 'font-mono', cell: \(row\) => formatPrice\(row\.price\) \}/)
assert.match(serving, /\bprice: 'ohlcv_close'/)
for (const key of ['change1d', 'return20d', 'volume', 'turnover', 'probUp10', 'probDown10', 'probUp20', 'probDown20']) {
  assert.match(integrated, new RegExp(`sortKey: '${key}'|\\b(?:pct|prob)\\('${key}'`), `${key} の列は並べ替えられる`)
  assert.match(serving, new RegExp(`\\b${key}: '[a-z0-9_]+'`), `${key} はサーバーの SORT_ONLY_COLUMN に有る`)
}
// 売買代金は終値×出来高（見出しの title と表の下の文）
assert.match(integrated, /label: <span title="終値×出来高で代用">売買代金<\/span>/)
assert.match(integrated, /売買代金は終値×出来高で代用/)
// 20日の値動きは描いている行の銘柄だけを、一覧と同じ日で読む（T4 の API）
assert.match(integrated, /fetch\(`\/api\/screener\/sparklines\?\$\{new URLSearchParams\(\{ date: response\.snapshotDate, tickers \}\)\}`/)

console.log('data-table tests passed')
