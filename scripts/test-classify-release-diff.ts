// 「軽い配置」の判定（scripts/classify-release-diff.ts）を、一時フォルダの合成の git の repo で確かめる。
// 本物の repo・本番には触らない。合成の repo のファイルの形は、この repo の決まり（scripts/ の処理が @/lib を読む、
// app/api の route、package.json の test: の行、lib/db/migrate.ts、scripts/bench/ の文字の決まらない import()）に合わせた。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { classify, importNames, locationProblem, packageJsonProblem, resolveImport } from './classify-release-diff'

const repo = mkdtempSync(path.join(os.tmpdir(), 'classify-release-diff-'))

function git(...args: string[]): string {
  const result = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' })
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`)
  return result.stdout.trim()
}
function write(file: string, content: string): void {
  mkdirSync(path.join(repo, path.dirname(file)), { recursive: true })
  writeFileSync(path.join(repo, file), content)
}

const BASE_FILES: Record<string, string> = {
  'scripts/job.ts': `import { helper } from '@/lib/shared'\nhelper()\n`,
  'scripts/bench/dyn.ts': `const name = process.argv[2]\nvoid import(name)\n`, // 開発の測る道具（入口から外す）
  'scripts/test-thing.ts': `// INSERT INTO t VALUES (1)\n`,
  'lib/shared.ts': `export function helper() { return 1 }\n`,
  'lib/ui-only.ts': `export const label = 'a'\n`,
  'lib/writer.ts': `import { execRun } from '@/lib/db/client'\nexport type T = number\nexport const reader = () => 1\nexport function save() { return execRun('INSERT INTO t VALUES (1)') }\n`,
  'lib/regex.ts': `export const m = (text: string) => /a/.exec(text)\n`,
  'lib/db/client.ts': `export function execRun(sql: string) { return sql }\n`,
  'lib/db/migrate.ts': `export const STATEMENTS = []\n`,
  'components/Saver.tsx': `import { save } from '@/lib/writer'\nexport const s = save\n`, // 前から書くファイルを読んでいる部品
  'components/Card.tsx': `import { label } from '@/lib/ui-only'\nimport type { T } from '@/lib/writer'\nexport function Card(): T { return label.length }\n`,
  'app/page.tsx': `export default function Page() { return null }\n`,
  'app/x/XClient.tsx': `'use client'\nexport function XClient() { return null }\n`,
  'app/globals.css': `body { margin: 0 }\n`,
  'app/api/a/route.ts': `export async function GET() { return new Response('ok') }\n`,
  'docs/a.md': `# a\n`,
  'next.config.ts': `export default {}\n`,
  'package.json': JSON.stringify({ name: 't', scripts: { 'test:a': 'tsx a', build: 'next build' }, dependencies: { a: '1' } }, null, 2),
  'package-lock.json': `{}\n`,
}

function commitAll(message: string): string {
  git('add', '-A')
  git('commit', '-q', '-m', message)
  return git('rev-parse', 'HEAD')
}

let caseIndex = 0
/** base から枝を作って変え、commit を返す（終わったら base に戻る）。 */
function variant(change: () => void): string {
  caseIndex += 1
  git('checkout', '-q', '-b', `case-${caseIndex}`, 'base')
  change()
  const commit = commitAll(`case ${caseIndex}`)
  git('checkout', '-q', 'base')
  return commit
}

function expectVerdict(candidate: string, verdict: 'LIGHT' | 'FULL', rule?: string, file?: string): void {
  const result = classify(repo, 'base', candidate)
  assert.equal(result.verdict, verdict, JSON.stringify(result.reasons))
  if (rule) assert.ok(result.reasons.some((reason) => reason.rule === rule && (!file || reason.path === file)), `${rule} ${file ?? ''}: ${JSON.stringify(result.reasons)}`)
}

function pureChecks(): void {
  assert.equal(locationProblem('components/a/B.tsx'), null)
  assert.equal(locationProblem('app/explore/ranking/PeriodExplorerClient.tsx'), null)
  assert.equal(locationProblem('app/stock/[ticker]/page.tsx'), null)
  assert.equal(locationProblem('app/x/route.ts'), 'route file')
  assert.equal(locationProblem('app/api/x/helpers.ts'), 'app/api')
  assert.equal(locationProblem('app/sitemap.ts'), 'metadata route file')
  for (const file of ['lib/db/x.ts', 'lib/storage/x.ts', 'lib/release/x.ts', 'lib/runtime/x.ts', 'scripts/batch-x.ts', 'middleware.ts', 'proxy.ts',
    'instrumentation.ts', 'next.config.ts', 'tsconfig.json', 'package-lock.json', '.env.local', '.github/workflows/ci.yml']) {
    assert.notEqual(locationProblem(file), null, file)
  }
  for (const file of ['lib/x.ts', 'public/a.png', 'docs/a.md', 'scripts/test-x.ts']) assert.equal(locationProblem(file), null, file)

  const pkg = (scripts: Record<string, string>, extra: Record<string, unknown> = {}) => JSON.stringify({ name: 't', scripts, ...extra })
  assert.equal(packageJsonProblem(pkg({ build: 'b' }), pkg({ build: 'b', 'test:x': 'tsx x' })), null)
  assert.equal(packageJsonProblem(pkg({ build: 'b', 'test:x': 'a' }), pkg({ build: 'b', 'test:x': 'b' })), null)
  assert.notEqual(packageJsonProblem(pkg({ build: 'b' }), pkg({ build: 'c' })), null)
  assert.notEqual(packageJsonProblem(pkg({}), pkg({}, { dependencies: { a: '1' } })), null)
  assert.notEqual(packageJsonProblem('{', pkg({})), null)

  const imports = importNames('a.tsx', [
    `import type { A } from './types'`, `import { type B, c } from './mixed'`, `import d, * as e from './both'`,
    `import './side'`, `export { f } from './re'`, `export type { G } from './re-type'`, `export * from './all'`,
    `const h = require('./req')`, `void import('./lazy')`,
  ].join('\n')).names
  assert.equal(imports.has('./types'), false)
  assert.deepEqual([...imports.get('./mixed')!], ['c'])
  assert.deepEqual([...imports.get('./both')!].sort(), ['*', 'default'])
  assert.deepEqual([...imports.get('./side')!], ['#side-effect'])
  assert.deepEqual([...imports.get('./re')!], ['f'])
  assert.equal(imports.has('./re-type'), false)
  for (const specifier of ['./all', './req', './lazy']) assert.deepEqual([...imports.get(specifier)!], ['*'], specifier)
  assert.equal(importNames('a.ts', `const x = 'm'\nvoid import(x)`).nonLiteral, true)

  const files = new Set(['lib/a.ts', 'lib/b/index.tsx', 'components/c.tsx'])
  assert.equal(resolveImport('@/lib/a', 'app/page.tsx', files), 'lib/a.ts')
  assert.equal(resolveImport('../lib/b', 'components/c.tsx', files), 'lib/b/index.tsx')
  assert.equal(resolveImport('./c.js', 'components/x.tsx', files), 'components/c.tsx')
  assert.equal(resolveImport('react', 'components/c.tsx', files), null)
}

function repoChecks(): void {
  git('init', '-q', '-b', 'base')
  git('config', 'user.name', 'test')
  git('config', 'user.email', 'test@example.invalid')
  git('config', 'commit.gpgsign', 'false')
  for (const [file, content] of Object.entries(BASE_FILES)) write(file, content)
  commitAll('base')

  // LIGHT: 画面の部品・app の中のファイル・CSS・docs（SQL の語があっても）・試験のファイル（INSERT があっても）・名前を変えるだけ
  expectVerdict(variant(() => write('components/Card.tsx', BASE_FILES['components/Card.tsx'] + 'export const x = 1\n')), 'LIGHT')
  expectVerdict(variant(() => {
    write('app/x/XClient.tsx', BASE_FILES['app/x/XClient.tsx'] + 'export const y = 2\n')
    write('app/page.tsx', `export default function Page() { return 'p' }\n`)
    write('app/globals.css', 'body { margin: 1px }\n')
    write('docs/a.md', '# a\nDELETE FROM t は運用の会話が打つ\n')
    write('scripts/test-thing.ts', `// INSERT INTO t VALUES (2)\nimport { save } from '@/lib/writer'\nvoid save\n`)
  }), 'LIGHT')
  expectVerdict(variant(() => git('mv', 'components/Card.tsx', 'components/Card2.tsx')), 'LIGHT')
  // 前からある import は数えない（新しく読む名前だけ）
  expectVerdict(variant(() => write('components/Saver.tsx', BASE_FILES['components/Saver.tsx'] + 'export const t = 1\n')), 'LIGHT')
  // RegExp.exec・小文字の .replace( は書く形にしない。書かないファイルを新しく読むのもよい。型だけの import も数えない
  expectVerdict(variant(() => write('components/Card.tsx', `import { m } from '@/lib/regex'\nimport type { T } from '@/lib/writer'\n`
    + `export const a = /x/.exec('x')\nexport const b = 'a'.replace('a', 'b')\nexport const c = m('a')\nexport type U = T\n`)), 'LIGHT')
  // package.json は test: の行だけなら LIGHT
  expectVerdict(variant(() => write('package.json', JSON.stringify({ name: 't', scripts: { 'test:a': 'tsx a', 'test:b': 'tsx b', build: 'next build' }, dependencies: { a: '1' } }, null, 2))), 'LIGHT')

  // FULL: 場所
  expectVerdict(variant(() => write('app/api/a/route.ts', `export async function GET() { return new Response('ng') }\n`)), 'FULL', 'location', 'app/api/a/route.ts')
  expectVerdict(variant(() => write('app/other/route.ts', `export async function GET() { return new Response('ok') }\n`)), 'FULL', 'location', 'app/other/route.ts')
  expectVerdict(variant(() => write('app/sitemap.ts', `export default function sitemap() { return [] }\n`)), 'FULL', 'location', 'app/sitemap.ts')
  expectVerdict(variant(() => write('next.config.ts', `export default { poweredByHeader: false }\n`)), 'FULL', 'location', 'next.config.ts')
  expectVerdict(variant(() => write('lib/db/migrate.ts', `export const STATEMENTS = ['x']\n`)), 'FULL', 'schema-or-lock')
  expectVerdict(variant(() => write('package-lock.json', `{ "x": 1 }\n`)), 'FULL', 'schema-or-lock')
  expectVerdict(variant(() => write('package.json', JSON.stringify({ name: 't', scripts: { 'test:a': 'tsx a', build: 'next build --x' }, dependencies: { a: '1' } }, null, 2))), 'FULL', 'location', 'package.json')
  expectVerdict(variant(() => write('package.json', JSON.stringify({ name: 't', scripts: { 'test:a': 'tsx a', build: 'next build' }, dependencies: { a: '2' } }, null, 2))), 'FULL', 'location', 'package.json')
  // FULL: "use server"（関数の中の印も）
  expectVerdict(variant(() => write('components/Actions.tsx', `export async function act() {\n  'use server'\n  return 1\n}\n`)), 'FULL', 'use-server', 'components/Actions.tsx')
  // FULL: 定期処理から届く（直に・名前を変えても）
  expectVerdict(variant(() => write('lib/shared.ts', `export function helper() { return 2 }\n`)), 'FULL', 'reachable-from-jobs', 'lib/shared.ts')
  expectVerdict(variant(() => { git('mv', 'lib/shared.ts', 'lib/shared2.ts'); write('scripts/job.ts', `import { helper } from '@/lib/shared2'\nhelper()\n`) }),
    'FULL', 'reachable-from-jobs', 'lib/shared.ts')
  // 入口に文字の決まらない import() があれば、すべてに届くとして扱う（scripts/bench/ は入口でない: 上の LIGHT が通ること）
  expectVerdict(variant(() => {
    write('scripts/job2.ts', `const name = process.argv[2]\nvoid import(name)\n`)
    write('components/Card.tsx', BASE_FILES['components/Card.tsx'] + 'export const z = 3\n')
  }), 'FULL', 'reachable-from-jobs', 'components/Card.tsx')
  // FULL: 足した行に書く形
  expectVerdict(variant(() => write('components/Card.tsx', BASE_FILES['components/Card.tsx']
    + `export const post = () => fetch('/api/a', { method: 'POST' })\n`)), 'FULL', 'added-write', 'components/Card.tsx')
  expectVerdict(variant(() => write('lib/ui-only.ts', `export const label = 'a'\nexport const sql = 'UPDATE t SET a = 1'\n`)), 'FULL', 'added-write', 'lib/ui-only.ts')
  expectVerdict(variant(() => write('lib/ui-only.ts', `import { writeFileSync } from 'node:fs'\nexport const label = 'a'\nexport const w = () => writeFileSync('x', 'y')\n`)), 'FULL', 'added-write')
  expectVerdict(variant(() => write('lib/ui-only.ts', `export const label = 'a'\nexport const load = (name: string) => import(name)\n`)), 'FULL', 'added-write')
  // FULL: 新しく読むファイルに書く形（1 段）。複数行の import に名前を 1 つ足しただけでも
  expectVerdict(variant(() => write('components/Card.tsx', `import { label } from '@/lib/ui-only'\nimport {\n  type T,\n  reader,\n} from '@/lib/writer'\n`
    + `export function Card(): T { return label.length + reader() }\n`)), 'FULL', 'new-import-writes', 'components/Card.tsx')
  expectVerdict(variant(() => write('components/New.tsx', `import { save } from '../lib/writer'\nexport const n = save\n`)), 'FULL', 'new-import-writes', 'components/New.tsx')
  // FULL: base が候補の祖先でない
  const left = variant(() => write('docs/b.md', 'b\n'))
  const right = variant(() => write('docs/c.md', 'c\n'))
  const sideways = classify(repo, left, right)
  assert.deepEqual([sideways.verdict, sideways.reasons.map((reason) => reason.rule)], ['FULL', ['ancestor']])

  // 出力の形
  const light = classify(repo, 'base', variant(() => write('docs/d.md', 'd\n')), 'abc')
  assert.deepEqual([light.verdict, light.toolSha256, light.schemaAndLockUnchanged, light.changed], ['LIGHT', 'abc', true, [{ status: 'A', path: 'docs/d.md' }]])
  assert.equal(light.base, git('rev-parse', 'base'))
  assert.ok(light.entryCount >= 1 && light.reachableCount >= 2)
}

try {
  pureChecks()
  repoChecks()
  console.log('classify release diff: PASS')
} finally {
  rmSync(repo, { recursive: true, force: true })
}
