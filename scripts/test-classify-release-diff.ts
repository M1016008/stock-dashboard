// 軽い配置の判定（scripts/classify-release-diff.ts）の境目の試験。一時フォルダに合成の git repo を作り、
// base の commit から 1 つずつ変えた候補の commit を作って、LIGHT・FULL と理由の決まりの番号を確かめる。
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { classifyReleaseDiff } from './classify-release-diff'

const BASE_FILES: Record<string, string> = {
  'package.json': '{\n  "scripts": {\n    "build": "next build",\n    "test:a": "tsx scripts/test-a.ts"\n  }\n}\n',
  'scripts/batch-job.ts': "import { write } from '@/lib/jobs/writer'\nwrite()\n",
  'lib/jobs/writer.ts': "import { execRun } from '@/lib/db/client'\nimport { label } from './format'\nexport const write = () => execRun(`INSERT INTO t VALUES ('${label}')`)\n",
  'lib/jobs/format.ts': "export const label = 'a'\n",
  'lib/db/client.ts': 'export const execRun = (sql: string, args: unknown[] = []) => [sql, args]\n',
  'lib/db/schema.ts': 'export const tables = 1\n',
  'lib/server/read.ts': 'export const read = () => 1\n',
  'lib/server/store.ts': "import { execRun } from '@/lib/db/client'\nexport type Row = { a: number }\nexport const save = (x: number) => execRun(\n  'UPDATE t SET a = ? WHERE id = 1',\n  [x],\n)\n",
  'lib/server/mixed.ts': "import { execRun } from '@/lib/db/client'\nexport const look = () => 1\nexport const keep = () => execRun('DELETE FROM t')\n",
  'components/Card.tsx': "import {\n  look,\n} from '@/lib/server/mixed'\nimport { read } from '@/lib/server/read'\nexport function Card() { return <p>{read() + look()}</p> }\n",
  'components/Old.tsx': 'export const Old = () => null\n',
  'app/page.tsx': "import { Card } from '@/components/Card'\nexport default function Page() { return <Card /> }\n",
  'app/api/x/route.ts': 'export async function GET() { return Response.json({}) }\n',
  'scripts/bench/run.ts': 'await import(process.argv[2])\n', // 開発の測る道具。入口から外すので「すべてに届く」にしない
  'scripts/test-a.ts': 'export {}\n',
  'docs/a.md': '# a\n',
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stockboard-classify-'))
const git = (...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.email=test@example.invalid', '-c', 'user.name=test', ...args], { encoding: 'utf8' }).trim()
const put = (files: Record<string, string | null>) => {
  for (const [file, text] of Object.entries(files)) {
    const full = path.join(dir, file)
    if (text === null) fs.rmSync(full)
    else { fs.mkdirSync(path.dirname(full), { recursive: true }); fs.writeFileSync(full, text) }
  }
}
git('init', '-q', '-b', 'main')
put(BASE_FILES)
git('add', '-A')
git('commit', '-q', '-m', 'base')
const BASE = git('rev-parse', 'HEAD')

let n = 0
function candidate(files: Record<string, string | null>, renames: Array<[string, string]> = [], from = BASE): string {
  git('checkout', '-q', '-B', `case-${++n}`, from)
  for (const [a, b] of renames) { fs.mkdirSync(path.dirname(path.join(dir, b)), { recursive: true }); git('mv', a, b) }
  put(files)
  git('add', '-A')
  git('commit', '-q', '--allow-empty', '-m', `case ${n}`)
  return git('rev-parse', 'HEAD')
}
function check(name: string, expected: 'LIGHT' | 'FULL', rules: string[], files: Record<string, string | null>, renames: Array<[string, string]> = [], base = BASE) {
  const result = classifyReleaseDiff(dir, base, candidate(files, renames, base))
  const got = [...new Set(result.reasons.map((r) => r.rule))].sort()
  assert.equal(result.verdict, expected, `${name}: ${JSON.stringify(result.reasons)}`)
  assert.deepEqual(got, [...rules].sort(), `${name}: rules ${JSON.stringify(result.reasons)}`)
  return result
}
const card = BASE_FILES['components/Card.tsx']

// LIGHT: 画面・部品・定期処理から届かない lib・文書（SQL の例を含む）・試験（書く文を含む）・正規表現の exec
const light = check('screen only', 'LIGHT', [], {
  'app/page.tsx': BASE_FILES['app/page.tsx'].replace('<Card />', '<main><Card /></main>'),
  'components/Card.tsx': card.replace('<p>', '<p className="x">') + 'export const m = /a/.exec("a")\n',
  'lib/server/read.ts': 'export const read = () => 2\n', // scripts/bench の import(変数) があっても届かない扱い
  'docs/a.md': '# a\n\n`INSERT INTO t VALUES (1)` の例\n',
  'scripts/test-a.ts': "export const sql = 'DELETE FROM t'\n",
  'package.json': BASE_FILES['package.json'].replace('"test:a"', '"test:b": "tsx scripts/test-b.ts",\n    "test:a"'),
})
assert.equal(light.schemaAndLockUnchanged, true)
assert.equal(light.baseIsAncestor, true)
assert.match(light.toolSha256, /^[0-9a-f]{64}$/)
check('import type only', 'LIGHT', [], { 'components/Card.tsx': "import type { Row } from '@/lib/server/store'\n" + card })
check('removed component', 'LIGHT', [], { 'components/Old.tsx': null })

// 1: 場所
check('app/api', 'FULL', ['1'], { 'app/api/x/route.ts': 'export async function GET() { return Response.json({ a: 1 }) }\n' })
check('route outside app/api', 'FULL', ['1'], { 'app/report/route.ts': 'export async function GET() { return new Response("a") }\n' })
check('use server in a function', 'FULL', ['1', '3'], { 'components/Card.tsx': card + "export async function act() {\n  'use server'\n  return 1\n}\n" })
check('use server only in base', 'FULL', ['1'], { 'components/Card.tsx': card.replace('export function', '// x\nexport function') }, [],
  candidate({ 'components/Card.tsx': '"use server"\n' + card }))
check('package.json other line', 'FULL', ['1'], { 'package.json': BASE_FILES['package.json'].replace('next build', 'next build --debug') })
check('unknown place', 'FULL', ['1'], { '.github/workflows/ci.yml': 'on: push\n' })
check('rename into scripts', 'FULL', ['1', '2'], {}, [['components/Old.tsx', 'scripts/old.ts']])
// 2: 定期処理から届く（書く文の無いファイルでも）
check('reached by a job', 'FULL', ['2'], { 'lib/jobs/format.ts': "export const label = 'b'\n" })
const dynamicBase = candidate({ 'scripts/run-any.ts': 'await import(process.env.TARGET as string)\n' })
check('job with a non-literal import reaches all', 'FULL', ['2'], { 'lib/server/read.ts': 'export const read = () => 3\n' }, [], dynamicBase)
// 2 の境目：コメント・文字列の中の import( と require( は読み込みでない（12/30 found-issues 25：道具自身のコメントで、いつも FULL だった）
const quietBase = candidate({ 'scripts/run-note.ts': "// const x = require()/await import() はコメント\nexport const s = 'import(name) require(x)'\nexport const t = `${s} await import(y)`\n" })
check('import( only in a comment or a string', 'LIGHT', [], { 'lib/server/read.ts': 'export const read = () => 3\n' }, [], quietBase)
const memberBase = candidate({ 'scripts/run-mod.ts': "import { createRequire } from 'node:module'\nconst m = { require: createRequire(import.meta.url) }\nm.require(process.argv[2])\n" })
check('a member require with a non-literal name reaches all', 'FULL', ['2'], { 'lib/server/read.ts': 'export const read = () => 4\n' }, [], memberBase)
const templateBase = candidate({ 'scripts/run-tmpl.ts': "await import(`./fixed`)\n" })
check('a backtick name still reaches all (as before)', 'FULL', ['2'], { 'lib/server/read.ts': 'export const read = () => 5\n' }, [], templateBase)
const optionalBase = candidate({ 'scripts/run-opt.ts': "const name = process.argv[2]\nrequire?.(name)\nawait import /* x */ (name)\n" })
check('an optional call or a comment inside the call still reaches all', 'FULL', ['2'], { 'lib/server/read.ts': 'export const read = () => 7\n' }, [], optionalBase)
const brokenBase = candidate({ 'scripts/run-broken.ts': "const s = `${a} require(name)\n" }) // 閉じていない ` の中
check('a file with a syntax error reaches all', 'FULL', ['2'], { 'lib/server/read.ts': 'export const read = () => 8\n' }, [], brokenBase)
// 本物の道具を scripts に置いても 2 にならない（元のコードでは、この道具の 44 行目のコメントで FULL になった）
const selfBase = candidate({ 'scripts/classify-release-diff.ts': fs.readFileSync(new URL('./classify-release-diff.ts', import.meta.url), 'utf8') })
check('the classifier itself is not a non-literal import', 'LIGHT', [], { 'lib/server/read.ts': 'export const read = () => 6\n' }, [], selfBase)
// 3: 足した行に書く形・lib の書くファイル
check('POST from a component', 'FULL', ['3'], { 'components/Card.tsx': card + "export const send = () => fetch('/api/x', { method: 'POST' })\n" })
check('UPDATE and SET on two lines', 'FULL', ['3'], { 'components/Card.tsx': card + "export const q = `UPDATE t\n  SET a = 1`\n" })
check('one line inside a lib write', 'FULL', ['3'], { 'lib/server/store.ts': BASE_FILES['lib/server/store.ts'].replace('[x],', '[x + 1],') })
// 4: DB の形
const shape = check('schema', 'FULL', ['1', '2', '4'], { 'lib/db/schema.ts': 'export const tables = 2\n', 'scripts/batch-job.ts': "import '@/lib/db/schema'\n" + BASE_FILES['scripts/batch-job.ts'] })
assert.equal(shape.schemaAndLockUnchanged, false)
// 5: base が祖先でない
const side = candidate({ 'docs/b.md': 'b\n' })
const notAncestor = classifyReleaseDiff(dir, side, candidate({ 'docs/c.md': 'c\n' }))
assert.equal(notAncestor.verdict, 'FULL')
assert.equal(notAncestor.baseIsAncestor, false)
assert.deepEqual([...new Set(notAncestor.reasons.map((r) => r.rule))], ['5'])
// 6: 新しく import したファイルに書く形（1 段）
check('new import of a write file', 'FULL', ['6'], { 'components/Card.tsx': "import { save } from '@/lib/server/store'\n" + card + 'export const s = save\n' })
check('name added to a multi-line import', 'FULL', ['6'], { 'components/Card.tsx': card.replace('  look,\n', '  look,\n  keep,\n') })
// 手元の名前は同じまま、読み込む名前だけを書く関数に替える（Codex PR189-R1）
check('aliased import swapped to a write function', 'FULL', ['6'], { 'components/Card.tsx': card.replace('  look,\n', '  keep as look,\n') })
// node の fs に好きな名前を付けた書き込み（Codex 2 周目。前は fs・fsp などの名前でしか拾わず LIGHT だった）
check('fs namespace alias write', 'FULL', ['3'], { 'components/Card.tsx': "import * as io from 'node:fs/promises'\n" + card + "export const drop = (p: string) => io.rm(p)\n" })
const ioCard = "import io from 'node:fs'\n" + card + 'export const size = (p: string) => io.statSync(p).size\n'
check('fs alias imported before, write added', 'FULL', ['3'], { 'components/Card.tsx': ioCard + "export const put = (p: string) => io.writeFile(p, '')\n" }, [],
  candidate({ 'components/Card.tsx': ioCard }))
check('fs promises named alias', 'FULL', ['3'], { 'components/Card.tsx': "import { promises as files } from 'node:fs'\n" + card + 'export const drop = (p: string) => files.unlink(p)\n' })
check('fs required and destructured', 'FULL', ['3'], { 'components/Card.tsx': card + "export const drop = async (p: string) => { const { rm: gone } = await import('node:fs/promises'); await gone(p) }\n" })
// Codex 2 周目の直しの確かめで足した形（名前の付け替え、前からある名前に足した呼び出し、Sync の書く関数、promises を読むだけ）
check('fs alias rebound', 'FULL', ['3'], { 'components/Card.tsx': "import * as x from 'node:fs'\n" + card + "const y = x\nexport const drop = (p: string) => y.rmSync(p)\n" })
const promisesCard = "import { promises as files } from 'node:fs'\n" + card + 'export const text = (p: string) => files.readFile(p)\n'
check('fs promises alias before, write added', 'FULL', ['3'], { 'components/Card.tsx': promisesCard + "export const drop = (p: string) => files.rm(p)\n" }, [], candidate({ 'components/Card.tsx': promisesCard }))
const goneCard = card + "const { rm: gone } = require('node:fs/promises')\nexport const keepIt = () => 1\n"
check('fs destructured before, call added', 'FULL', ['3'], { 'components/Card.tsx': goneCard + 'export const drop = (p: string) => gone(p)\n' }, [], candidate({ 'components/Card.tsx': goneCard }))
check('fs writeSync through alias', 'FULL', ['3'], { 'components/Card.tsx': "import * as io from 'node:fs'\n" + card + 'export const put = (fd: number) => io.writeSync(fd, "a")\n' })
check('fs promises alias read only', 'LIGHT', [], { 'components/Card.tsx': promisesCard })
check('fs alias read only', 'LIGHT', [], { 'components/Card.tsx': "import * as io from 'node:fs/promises'\n" + card + 'export const text = (p: string) => io.readFile(p)\n' })
check('local rename only', 'LIGHT', [], { 'components/Card.tsx': card.replace('  look,\n', '  look as seen,\n').replace('look()', 'seen()') })
check('non-literal dynamic import', 'FULL', ['6'], { 'components/Card.tsx': card + 'export const load = (name: string) => import(name)\n' })

// 道具として: JSON を出す。判定できないときは FULL で終わりの番号 1
const tsx = path.join(process.cwd(), 'node_modules/.bin/tsx')
const ok = spawnSync(tsx, ['scripts/classify-release-diff.ts', '--repo', dir, '--base', BASE, '--candidate', 'case-1'], { encoding: 'utf8' })
assert.equal(ok.status, 0, ok.stderr)
assert.equal(JSON.parse(ok.stdout).verdict, 'LIGHT')
const bad = spawnSync(tsx, ['scripts/classify-release-diff.ts', '--repo', dir, '--base', BASE, '--candidate', 'no-such-commit'], { encoding: 'utf8' })
assert.equal(bad.status, 1)
assert.equal(JSON.parse(bad.stdout).verdict, 'FULL')

fs.rmSync(dir, { recursive: true, force: true })
console.log(`classify-release-diff: PASS (${n} candidates)`)
