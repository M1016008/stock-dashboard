// 米国株の Physics の注意書き（components/us/UsPhysicsNotice.tsx）の試験。文が 1 か所にあり、決めた画面が呼び、
// 切りにすれば何も出ないことを見る。DB は使わない。
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { US_PHYSICS_NOTICE_TEXT, UsPhysicsNotice } from '@/components/us/UsPhysicsNotice'

const NOTICE_FILE = 'components/us/UsPhysicsNotice.tsx'
const read = (file: string) => readFileSync(file, 'utf8')

// 1. 呼ぶ所（画面ごとに出す種類）。
const CALLERS: Record<string, string[]> = {
  'app/us/page.tsx': ['signal', 'prediction'],
  'app/us/analysis/ml-lens/page.tsx': ['prediction', 'evaluation'],
  'app/us/trade/workbench/page.tsx': ['prediction'],
  'app/us/analysis/backtest/page.tsx': ['evaluation'],
  'components/us/stock-detail/UsMlDataStatus.tsx': ['prediction'],
  // The chart tab's observation plan shows the Physics ML direction and candidates (Codex 12/30).
  'components/us/stock-detail/UsPhysicalMomentumSection.tsx': ['prediction'],
  // The scenario tab: its scores use the Physics ML candidates' rank (Codex 12/30, round 2).
  'app/us/stock/[ticker]/UsStockDetailClient.tsx': ['prediction'],
}
for (const [file, kinds] of Object.entries(CALLERS)) {
  const source = read(file)
  assert.match(source, /from '@\/components\/us\/UsPhysicsNotice'/, `${file} imports the notice`)
  for (const kind of kinds) assert.ok(source.includes(`<UsPhysicsNotice kind="${kind}"`), `${file} shows the ${kind} notice`)
}
assert.match(read('app/us/page.tsx'), /US_PHYSICS_NOTICE_ON \? '・参考' : ''/, 'the home agenda follows the same switch')

// 2. 文はこのファイルにだけある（ほかの画面に写していない）。
const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const full = path.join(dir, name)
  return statSync(full).isDirectory() ? walk(full) : /\.(ts|tsx)$/.test(name) ? [full] : []
})
for (const file of [...walk('app'), ...walk('components'), ...walk('lib')]) {
  if (file === NOTICE_FILE) continue
  const source = read(file)
  for (const text of Object.values(US_PHYSICS_NOTICE_TEXT)) assert.ok(!source.includes(text), `${file} copies the notice text`)
}

// 3. 出る文と、切りにしたときに何も出ないこと。
for (const [kind, text] of Object.entries(US_PHYSICS_NOTICE_TEXT)) {
  const html = renderToStaticMarkup(createElement(UsPhysicsNotice, { kind: kind as keyof typeof US_PHYSICS_NOTICE_TEXT }))
  assert.ok(html.includes(text) && html.includes('role="note"'), `${kind} renders its text`)
}
const off = read(NOTICE_FILE).replace('export const US_PHYSICS_NOTICE_ON = true', 'export const US_PHYSICS_NOTICE_ON = false')
assert.notEqual(off, read(NOTICE_FILE), 'the switch is the one line the comment names')
assert.match(off, /if \(!US_PHYSICS_NOTICE_ON\) return null/)

console.log(`ok: us-physics-notice (${Object.keys(CALLERS).length} files, ${Object.keys(US_PHYSICS_NOTICE_TEXT).length} texts in one place)`)
