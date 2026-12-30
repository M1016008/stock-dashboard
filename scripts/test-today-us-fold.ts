// 「今日」の米国株（U-T1、案 B）のたたむ 1 行と「変わった桁」の文の試験（DB を読まない）。
// 文は見本 design-20261230/us-01-today.html の foldedLine（:456-463）と moveText（:285）から写した。
// 6 桁の向きの決まりは lib/hex-stage.ts（ここでは向きを使わず、桁と数字だけを文にする）。
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { TodayUsFoldedLine } from '@/components/today/TodayUsFoldedLine'
import { stageMoveText, usTodayFoldedItems } from '@/lib/today-us-fold'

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
assert.equal(items[1].value, '参考・精度検証中 — 米国株は確率を残さない')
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
assert.match(html, /title="S&amp;P 500 などの構成銘柄と比率を持っていない"/)
assert.doesNotMatch(html, /\d+(\.\d+)?\s*%/, '的中率・基準率などの数字（%）を出さない')

console.log('today US folded line tests passed')
