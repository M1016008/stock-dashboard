import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { StageCode, normalizeStageValues, stageCodeLabel } from '@/components/ui/StageCode'

// 値をそろえる
assert.deepEqual(normalizeStageValues('123456'), [1, 2, 3, 4, 5, 6])
assert.deepEqual(normalizeStageValues('12x4'), [1, 2, null, 4, null, null])
assert.deepEqual(normalizeStageValues('1234567'), [1, 2, 3, 4, 5, 6])
assert.deepEqual(normalizeStageValues([0, 7, null, undefined, 3, 2.5]), [null, null, null, null, 3, null])
assert.deepEqual(normalizeStageValues(null), [null, null, null, null, null, null])
assert.equal(stageCodeLabel([1, 2, null, 4, 5, 6]), '6ステージ 日A1 日B2 週A不明 週B4 月A5 月B6')

const render = (props: Parameters<typeof StageCode>[0]) => renderToStaticMarkup(createElement(StageCode, props))

// 全部ないときは「—」だけ
const empty = render({ stages: null })
assert.match(empty, /aria-label="6ステージ 未計算"/)
assert.match(empty, />—</)
assert.equal(render({ stages: '------' }), empty)

// row: 6 つの四角と読み上げの文
const row = render({ stages: '123456' })
assert.match(row, /role="img" aria-label="6ステージ 日A1 日B2 週A3 週B4 月A5 月B6"/)
assert.equal(row.match(/var\(--color-stage-\d-bg\)/g)?.length, 6)
assert.match(row, /title="日足A 1 安定上昇期"/)
assert.doesNotMatch(row, /grid-cols-6/)

// 1 つだけ欠けたときは、その四角を「−」で出す
const partial = render({ stages: [1, null, 3, 4, 5, 6] })
assert.match(partial, /title="日足B 不明"/)
assert.equal(partial.match(/var\(--color-stage-\d-bg\)/g)?.length, 5)

// grouped / stacked は日・週・月の見出しを持つ
for (const layout of ['grouped', 'stacked'] as const) {
  const html = render({ stages: '123456', layout })
  for (const caption of ['日', '週', '月']) assert.match(html, new RegExp(`aria-hidden="true" class="[^"]*">${caption}<`))
}
assert.match(render({ stages: '123456', layout: 'stacked' }), /grid-cols-3/)

// summary と fill
assert.match(render({ stages: [1, 2, 3, 4, null, 6], summary: true }), /日 1\/2.*週 3\/4.*月 -\/6/)
const filled = render({ stages: '123456', fill: true })
assert.match(filled, /grid w-full grid-cols-6/)
assert.equal(filled.match(/w-full/g)?.length, 8)

// ③銘柄を探すの画面は、共通の部品を使い、自前の 6 ステージ表示を持たない
const screens = [
  'app/screener/page.tsx',
  'components/screener/IntegratedScreener.tsx',
  'app/us/screener/UsScreenerClient.tsx',
  'app/commodities/screener/page.tsx',
  'app/period-explorer/PeriodExplorerClient.tsx',
  'app/ma25m-monitor/page.tsx',
  'app/us/ma25m-monitor/page.tsx',
  'app/trigger-discovery/TriggerDiscoveryClient.tsx',
  'components/us/trigger-discovery/UsTriggerResultsTable.tsx',
  'components/us/trigger-discovery/UsTriggerResultCards.tsx',
]
for (const file of screens) {
  const source = readFileSync(file, 'utf8')
  assert.match(source, /import \{ StageCode \} from '@\/components\/ui\/StageCode'/, file)
  assert.match(source, /<StageCode /, file)
  assert.doesNotMatch(source, /function (StageCode|StageCell|StageCells|GroupedStageCode|stageTone)\b/, file)
  assert.doesNotMatch(source, /StageDots/, file)
}
assert.doesNotMatch(readFileSync('components/us/trigger-discovery/UsTriggerControls.tsx', 'utf8'), /StageCells/)

console.log('stage-code tests passed')
