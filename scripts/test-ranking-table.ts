import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { RankingTable, type RankingColumn } from '@/components/ui/RankingTable'

type Row = { rank: number; code: string; value: number }
const rows: Row[] = [{ rank: 1, code: 'A', value: 12.5 }, { rank: 2, code: 'B', value: -3 }]
const columns: Array<RankingColumn<Row>> = [
  { key: 'code', label: '銘柄', width: 'w-[100px]', cell: (row) => row.code },
  { key: 'value', label: '値', align: 'right', sortKey: 'value', className: (row) => (row.value < 0 ? 'text-blue' : 'text-red'), title: (row) => `値 ${row.value}`, cell: (row) => row.value },
  { key: 'wide', label: '広い画面だけ', wideOnly: true, cell: () => 'x' },
]
const render = (extra: Partial<Parameters<typeof RankingTable<Row>>[0]> = {}) => renderToStaticMarkup(createElement(RankingTable<Row>, {
  caption: '見本の表', rows, rowKey: (row) => row.code, rank: (row) => row.rank, columns, minWidth: 'min-w-[600px]', ...extra,
}))

// 順位の列が先頭に付き、列ごとの幅が <col> に入る
const html = render({ onSort: () => {} })
assert.match(html, /<caption class="sr-only">見本の表<\/caption>/)
assert.match(html, /<col class="w-\[44px\]"\/><col class="w-\[100px\]"\/>/)
assert.match(html, /<th scope="col" class="[^"]*text-right">順位<\/th>/)
assert.match(html, /min-w-\[600px\]/)
assert.equal(html.match(/<tr /g)?.length, 3) // 見出し 1 行と本文 2 行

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

// 期間ランキングは銘柄と業種の両方の表をこの部品で出し、自前の <table> を持たない
const period = readFileSync('app/period-explorer/PeriodExplorerClient.tsx', 'utf8')
assert.equal(period.match(/<RankingTable /g)?.length, 2)
assert.doesNotMatch(period, /<table|function SortButton/)
assert.match(period, /<RankingStockCell /)
// 業種の表: 幅の決まった列は順位を含めて 732px。業種の列に 150px 以上を残す（760px だと 28px で読めなかった。Codex R3）
assert.match(period, /caption="期間ランキング（業種）"[^\n]*minWidth="min-w-\[900px\]"/)
assert.match(period, /key: 'sector', label: taxonomies[^\n]*title: \(row\) => row\.sector/, 'a cut-off industry name can be read on hover')

console.log('ranking-table tests passed')
