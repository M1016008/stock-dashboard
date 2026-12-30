// 「今日」の売買代金の下限: 段・URL の読み・金額の欄の読み・5 段の部品。DB は読まない。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { TurnoverFloorSelect } from '@/components/ui/TurnoverFloorSelect'
import { parseTurnoverFloor, TURNOVER_FLOOR_PARAM, TURNOVER_FLOOR_STEPS, turnoverFloorFromInput, turnoverFloorInputText } from '@/lib/turnover-floor'

// 段と初めの段（オーナー 12/30: 日本株 1・5・10・50・100 億円、米国株 $1M〜$100M、初めは一番下）
assert.deepEqual(TURNOVER_FLOOR_STEPS.JP, [1e8, 5e8, 1e9, 5e9, 1e10])
assert.deepEqual(TURNOVER_FLOOR_STEPS.US, [1e6, 5e6, 1e7, 5e7, 1e8])
assert.deepEqual(parseTurnoverFloor('JP', undefined), { market: 'JP', min: 1e8, step: 0, custom: false, label: '1億円以上' })
assert.deepEqual(parseTurnoverFloor('US', null), { market: 'US', min: 1e6, step: 0, custom: false, label: '$1M以上' })
assert.deepEqual(TURNOVER_FLOOR_PARAM, { JP: 'jpMinTurnover', US: 'usMinTurnover' })

// 読めない値は初めの段に戻す（黙ってほかの段にしない）
for (const raw of ['', 'abc', '-100000000', '1e9', '2.5', '0x10', ' 500000000', '1000000000000000', '500000000-', '100000000-1000000000', ['500000000', '1000000000']]) {
  assert.deepEqual(parseTurnoverFloor('JP', raw), parseTurnoverFloor('JP', undefined), JSON.stringify(raw))
}
assert.equal(parseTurnoverFloor('JP', '999999999999999').min, 999999999999999, '15 digits still fit')

// 段と同じ額は段、段に無い額は自分で入れた額
assert.deepEqual(parseTurnoverFloor('JP', '5000000000'), { market: 'JP', min: 5e9, step: 3, custom: false, label: '50億円以上' })
assert.deepEqual(parseTurnoverFloor('JP', '250000000'), { market: 'JP', min: 2.5e8, step: null, custom: true, label: '2.5億円以上' })
assert.deepEqual(parseTurnoverFloor('US', '2500000'), { market: 'US', min: 2.5e6, step: null, custom: true, label: '$2.5M以上' })
assert.equal(parseTurnoverFloor('JP', '120000000000').label, '1,200億円以上', 'large amounts keep the input unit')
assert.equal(parseTurnoverFloor('JP', '0').label, '0億円以上', '0 is a floor (only stocks without turnover are left out)')
// 日米を混ぜない: 値はその市場の通貨で読む
assert.equal(parseTurnoverFloor('US', '500000000').label, '$500M以上')
assert.equal(parseTurnoverFloor('US', '500000000').custom, true)
assert.equal(parseTurnoverFloor('US', '100000000').step, 4, '$100M is the top US step, not 1億円')

// 金額の欄: 億円・$M を円・ドルの整数にする。URL に戻すと同じ下限になる
assert.equal(turnoverFloorFromInput('JP', '2.5'), 2.5e8)
assert.equal(turnoverFloorFromInput('US', '2.5'), 2.5e6)
assert.equal(turnoverFloorFromInput('JP', '0'), 0)
assert.equal(turnoverFloorFromInput('JP', '9999999'), 999999900000000, '15 digits still fit')
for (const text of ['', '  ', '-1', 'abc', '1e300', '10000000']) assert.equal(turnoverFloorFromInput('JP', text), null, JSON.stringify(text))
assert.deepEqual(parseTurnoverFloor('JP', String(turnoverFloorFromInput('JP', '5'))), parseTurnoverFloor('JP', '500000000'), '5 億円 typed in is the 5 億 step')
assert.equal(parseTurnoverFloor('US', String(turnoverFloorFromInput('US', '0.25'))).label, '$0.25M以上')
// 欄に入れておく字: 段が選ばれているときは空（見本どおり）。覚えた字は自分で入れた額で、同じ額のときだけ
assert.equal(turnoverFloorInputText('JP', null, '2.5'), '', 'the field is empty while a step is chosen')
assert.equal(turnoverFloorInputText('JP', 2.5e8, '2.50'), '2.50')
assert.equal(turnoverFloorInputText('JP', 3e8, '2.5'), '3', 'the URL decides, not the remembered text')
assert.equal(turnoverFloorInputText('US', 2.5e6, undefined), '2.5')
assert.equal(turnoverFloorInputText('US', 2.5e6, 2.5), '2.5', 'a non-string in storage is not used')

// 5 段の部品: Link・aria-current・URL は呼ぶ側の hrefFor
const render = (floor: ReturnType<typeof parseTurnoverFloor>, children?: string) => renderToStaticMarkup(createElement(
  TurnoverFloorSelect,
  { floor, hrefFor: (min: number) => `/today?${TURNOVER_FLOOR_PARAM[floor.market]}=${min}` },
  children,
))
const jp = render(parseTurnoverFloor('JP', '1000000000'), '[欄]')
assert.match(jp, /role="group" aria-label="売買代金の下限（①と③）"/)
assert.match(jp, />売買代金の下限</)
assert.equal(jp.match(/<a /g)?.length, 5)
assert.equal(jp.match(/aria-current="true"/g)?.length, 1)
assert.doesNotMatch(jp, /aria-pressed/, 'links mark the chosen step like the other Link tabs')
assert.match(jp, /<a aria-current="true" [^>]*href="\/today\?jpMinTurnover=1000000000">10億<\/a>/)
for (const [min, text] of [[1e8, '1億'], [5e8, '5億'], [5e9, '50億'], [1e10, '100億']] as const) {
  assert.match(jp, new RegExp(`<a class="[^"]*" href="/today\\?jpMinTurnover=${min}">${text}</a>`))
}
assert.match(jp, /100億<\/a>\[欄\]<\/div>$/, 'the amount field goes after the steps')
assert.doesNotMatch(render(parseTurnoverFloor('JP', '250000000')), /aria-current/, 'a typed amount marks no step')
const us = render(parseTurnoverFloor('US', undefined))
assert.match(us, /<a aria-current="true" [^>]*href="\/today\?usMinTurnover=1000000">\$1M<\/a>/)
assert.match(us, />\$5M<.*>\$10M<.*>\$50M<.*>\$100M</)
assert.doesNotMatch(us, /億|jpMinTurnover/)

// 部品の分け方と覚える所（金額の欄は useRouter を使うので文で確かめる）
const select = readFileSync('components/ui/TurnoverFloorSelect.tsx', 'utf8')
const input = readFileSync('components/ui/TurnoverFloorInput.tsx', 'utf8')
const lib = readFileSync('lib/turnover-floor.ts', 'utf8')
assert.doesNotMatch(select, /^'use client'|from 'next\/navigation'|\buse(State|Effect|Router)\(/m, 'the steps are drawn on the server')
assert.ok(input.startsWith("'use client'\n"))
assert.match(input, /const FLOOR_STORAGE_KEY = 'stockboard\.turnover-floor\.v1'/)
assert.doesNotMatch(input, /stockboard\.turnover-custom\.v1/, 'not the trade-signal tabs key')
assert.match(input, /url\.searchParams\.set\(TURNOVER_FLOOR_PARAM\[market\], String\(min\)\)\s+\/\/[^\n]*\n\s+if \(url\.search === window\.location\.search\) return\s+router\.push\(`\$\{url\.pathname\}\$\{url\.search\}\$\{url\.hash\}`, \{ scroll: false \}\)/, 'only this market\'s floor changes in the URL')
assert.match(input, /if \(min == null\) return/, 'an unreadable amount does not move the page')
assert.match(input, /setText\(turnoverFloorInputText\(market, parseTurnoverFloor\(market, String\(min\)\)\.custom \? min : null, text\.trim\(\)\)\)/, 'typing a step amount empties the field')
assert.equal(turnoverFloorInputText('JP', parseTurnoverFloor('JP', String(turnoverFloorFromInput('JP', '1'))).custom ? 1e8 : null, '1'), '', '1 億円 typed while 1億 is chosen leaves the field empty')
assert.equal(turnoverFloorInputText('JP', parseTurnoverFloor('JP', String(turnoverFloorFromInput('JP', '2.5'))).custom ? 2.5e8 : null, '2.5'), '2.5')
assert.match(input, /setText\(turnoverFloorInputText\(market, floor\.custom \? floor\.min : null, readStoredText\(\)\[market\]\)\)/, 'a chosen step empties the field')
assert.match(input, /if \(text\.trim\(\) === ''\) resetText\(\)\s+else apply\(\)/, 'clearing the field and leaving puts the URL amount back')
for (const source of [select, input, lib]) assert.doesNotMatch(source, /import \{[^}]*\b(TURNOVER_BANDS|formatTurnover|parseTurnoverSelection)\b/, 'bands are ranges, not floors')

console.log('turnover floor: PASS')
