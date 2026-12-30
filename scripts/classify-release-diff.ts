// 軽い配置の判定（設計書 light-deploy-design-20261221.md の 2 章、12/22 オーナーの答えを含む）。
// base（今の本番の commit）から候補の commit への差が「画面だけの変更」なら LIGHT、それ以外は FULL を JSON で出す。
// git の中身（commit の中のファイル）だけを読む。作業フォルダ・DB・本番のフォルダには触らない。迷ったら FULL。
//   使い方: tsx scripts/classify-release-diff.ts --base <commit> --candidate <commit> [--repo <フォルダ>]
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

export type Reason = { rule: string; path?: string; detail: string }
type Change = { status: string; path: string; oldPath?: string }

const CODE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/
const RUNS = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|sql)$/ // 3 で足した行を見るファイル（文書の SQL の例は数えない）
const isTest = (file: string) => /^scripts\/test-[^/]+\.ts$/.test(file)
// node の fs の書く関数（後ろの Sync も同じ）と、fs を読み込む形
const FS_MODULE = String.raw`['"](?:node:)?fs(?:\/promises)?['"]`
const FS_WRITES = 'writeFile|appendFile|rm|rmdir|unlink|rename|mkdir|mkdtemp|copyFile|cp|truncate|ftruncate|symlink|link|open|write|writev|chmod|lchmod|fchmod|chown|lchown|fchown|utimes|lutimes|futimes|createWriteStream'
const FS_CALL = String.raw`(?:promises\s*\.\s*)?(?:${FS_WRITES})(?:Sync)?\b`
const IMPORTS_FS = new RegExp(String.raw`(?:\bfrom\s*|\b(?:require|import)\(\s*)${FS_MODULE}`)
// 3・6 の「書く形」。足した行はつなげてから当てる（UPDATE と SET が別の行でも拾う）
export const WRITE_PATTERNS: Array<[string, RegExp]> = [
  ['SQL INSERT', /\bINSERT\s+(?:OR\s+\w+\s+)?INTO\b/i],
  ['SQL UPDATE', /\bUPDATE\s+[\w."`[\]]+\s+SET\b/i],
  ['SQL DELETE', /\bDELETE\s+FROM\b/i],
  ['SQL REPLACE', /\bREPLACE\s+INTO\b/i],
  ['SQL CREATE', /\bCREATE\s+(?:UNIQUE\s+|TEMP(?:ORARY)?\s+|VIRTUAL\s+)?(?:TABLE|INDEX|VIEW|TRIGGER)\b/i],
  ['SQL DROP', /\bDROP\s+(?:TABLE|INDEX|VIEW|TRIGGER)\b/i],
  ['SQL ALTER', /\bALTER\s+TABLE\b/i],
  ['SQL ATTACH', /\bATTACH\s+(?:DATABASE\b|['"?:$@])/i],
  ['SQL VACUUM', /\bVACUUM\b/i],
  ['SQL PRAGMA =', /\bPRAGMA\s+[\w.]+\s*=/i],
  ['.run(', /\.run\(/],
  ['execRun/execBatch/executeMultiple', /\b(?:execRun|execBatch|executeMultiple)\(/],
  ['.batch(', /\.batch\(/],
  ['db.insert/update/delete', /\bdb\.(?:insert|update|delete)\(/],
  ['fs write', new RegExp(String.raw`\b(?:fs|fsp|fsPromises|promises)\s*\.\s*${FS_CALL}|\b(?:${FS_WRITES})Sync\b|\bcreateWriteStream\b|import\s*\{[^}]*\b(?:${FS_WRITES})(?:Sync)?\b[^}]*\}\s*from\s*${FS_MODULE}`)],
  ['child_process', /\bchild_process\b/],
  ['write API (method)', /\bmethod\s*:\s*['"`](?:POST|PUT|PATCH|DELETE)['"`]/i],
  ['"use server"', /['"]use server['"]/],
]
// node の fs に付けた好きな名前（import * as io・import x・{ promises as p }・const x = require()/await import()・const y = x）からの書き込み（Codex 2 周目と、その確かめ）
const FS_ALIAS = [
  new RegExp(String.raw`\bimport\s+(?:\w+\s*,\s*)?\*\s*as\s+(\w+)\s+from\s*${FS_MODULE}`, 'g'),
  new RegExp(String.raw`\bimport\s+(\w+)\s*(?:,\s*(?:\{[^}]*\}|\*\s*as\s+\w+)\s*)?from\s*${FS_MODULE}`, 'g'),
  new RegExp(String.raw`\b(?:const|let|var)\s+(\w+)\s*=\s*(?:await\s+)?(?:require|import)\(\s*${FS_MODULE}\s*\)`, 'g'),
]
// 分けて受け取った promises（import { promises as p } from 'fs'・const { promises: p } = require('fs')）
const FS_PROMISES_IMPORT = new RegExp(String.raw`\bimport\s*(?:\w+\s*,\s*)?\{[^}]*\bpromises\b(?:\s+as\s+(\w+))?[^}]*\}\s*from\s*${FS_MODULE}`, 'g')
const FS_PROMISES_REQUIRE = new RegExp(String.raw`\{[^}]*\bpromises\b(?:\s*:\s*(\w+))?[^}]*\}\s*=\s*(?:await\s+)?(?:require|import)\(\s*${FS_MODULE}`, 'g')
// 名前に付けない import()・require() からそのまま呼ぶ形と、書く関数を分けて受け取る形（const { rm } = require('fs')）
const FS_DIRECT = new RegExp(String.raw`(?:require|import)\(\s*${FS_MODULE}\s*\)\s*\)?\s*\.\s*${FS_CALL}|\{[^}]*\b(?:${FS_WRITES})(?:Sync)?\b[^}]*\}\s*=\s*(?:await\s+)?(?:require|import)\(\s*${FS_MODULE}`)
/** fs に付けた名前を集める（付け替え `const y = x`・`const y = x.promises` も 5 段までたどる）。 */
function fsAliases(source: string): Set<string> {
  const aliases = new Set<string>()
  for (const pattern of FS_ALIAS) for (const match of source.matchAll(pattern)) aliases.add(match[1])
  for (const pattern of [FS_PROMISES_IMPORT, FS_PROMISES_REQUIRE]) for (const match of source.matchAll(pattern)) aliases.add(match[1] ?? 'promises')
  for (let round = 0; round < 5 && aliases.size > 0; round++) {
    const before = aliases.size
    const rebind = new RegExp(String.raw`\b(?:const|let|var)\s+(\w+)\s*=\s*(?:${[...aliases].join('|')})(?:\s*\.\s*promises)?\s*(?:[;,)\n]|$)`, 'gm')
    for (const match of source.matchAll(rebind)) aliases.add(match[1])
    if (aliases.size === before) break
  }
  return aliases
}
/** 書く形を探す。fileText はそのファイルの中身（足した行だけを見るときに、前からある fs の名前を知るため）。 */
export function findWrite(text: string, fileText: string = text): string | null {
  for (const [name, pattern] of WRITE_PATTERNS) if (pattern.test(text)) return name
  if (FS_DIRECT.test(text)) return 'fs write'
  const aliases = new Set([...fsAliases(text), ...fsAliases(fileText)])
  if (aliases.size === 0) return null
  const names = [...aliases].join('|')
  // x.rm(…)・x.promises.rm(…) と、名前から書く関数を分けて受け取る形（const { rm } = x）
  if (new RegExp(String.raw`\b(?:${names})\s*\.\s*${FS_CALL}|\{[^}]*\b(?:${FS_WRITES})(?:Sync)?\b[^}]*\}\s*=\s*(?:${names})\b`).test(text)) return 'fs write'
  return null
}
// 1: 入れてはいけない場所（どれかに当たれば FULL）と、入れてよい場所（どれにも当たらなければ FULL）
const DENY: Array<[RegExp, string]> = [
  [/^scripts\/(?!test-[^/]+\.ts$)/, 'scripts の試験でないファイル'],
  [/^lib\/(?:db|storage|release|runtime)\//, 'lib の DB・保存・配置の部品'],
  [/^app\/api\//, 'app/api'],
  [/^app\/(?:.*\/)?route\.(?:ts|tsx|js|mjs)$/, 'app の route（app/api の外も）'],
  [/^(?:middleware|proxy|instrumentation)\.[cm]?[jt]s$/, 'middleware・proxy・instrumentation'],
  [/^next\.config\./, 'next.config'],
  [/^tsconfig\.json$/, 'tsconfig.json'],
  [/^package-lock\.json$/, 'package-lock.json'],
  [/^\.env/, '.env'],
]
const ALLOW = [/^app\//, /^components\//, /^public\//, /^docs\//, /^scripts\/test-[^/]+\.ts$/, /^lib\//, /^[^/]+\.md$/]
const SHAPE_FILES = ['lib/db/schema.ts', 'lib/db/migrate.ts', 'package-lock.json']
// 先が決まらない読み込み（import(x)・require(x)・m.require(x) で、最初の引数が文字の定数でないもの）。文字の正規表現でなく
// 構文の木で探すので、コメントと文字列の中は数えない（12/30 found-issues 25：道具自身のコメントで、いつも FULL になっていた）
function hasNonLiteralImport(file: string, text: string): boolean {
  if (!/\b(?:import|require)\b/.test(text)) return false // require?.(x)・import /* x */ (y) も木で見る（Codex 1 周目）
  let found = false
  const visit = (node: ts.Node): void => {
    if (found) return
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      const loader = callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === 'require')
        || (ts.isPropertyAccessExpression(callee) && (callee.name.text === 'require' || callee.name.text === 'import'))
      const first = node.arguments[0]
      // ' と " の定数だけを決まった先とする（前の正規表現と同じ。` は、たどれるか確かめていないので、決まらない側に倒す）
      if (loader && !(first && ts.isStringLiteral(first))) { found = true; return }
    }
    ts.forEachChild(node, visit)
  }
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  // 構文の誤りがあると木が読み違えうるので、決まらない側に倒す（前の正規表現は、壊れた文字列の中の require(x) にも当たっていた。Codex 1 周目）
  const errors = (source as unknown as { parseDiagnostics?: readonly unknown[] }).parseDiagnostics
  if (!Array.isArray(errors) || errors.length > 0) return true
  visit(source)
  return found
}

function git(repo: string, args: string[], input?: string): Buffer {
  return execFileSync('git', ['-C', repo, ...args], { input, maxBuffer: 1 << 30, stdio: ['pipe', 'pipe', 'pipe'] })
}
function revParse(repo: string, rev: string): string {
  return git(repo, ['rev-parse', '--verify', `${rev}^{commit}`]).toString('utf8').trim()
}
function lsTree(repo: string, rev: string): string[] {
  return git(repo, ['ls-tree', '-r', '-z', '--name-only', rev]).toString('utf8').split('\0').filter(Boolean)
}
// 多くのファイルを 1 つの git の処理で読む（`git cat-file --batch`）。無いファイルは null
function readBlobs(repo: string, rev: string, files: string[]): Map<string, string | null> {
  const result = new Map<string, string | null>()
  if (files.length === 0) return result
  const out = git(repo, ['cat-file', '--batch'], files.map((file) => `${rev}:${file}`).join('\n') + '\n')
  let pos = 0
  for (const file of files) {
    const end = out.indexOf(10, pos)
    const [, type, size] = out.subarray(pos, end).toString('utf8').split(' ')
    pos = end + 1
    if (size === undefined) { result.set(file, null); continue } // missing
    result.set(file, type === 'blob' ? out.subarray(pos, pos + Number(size)).toString('utf8') : null)
    pos += Number(size) + 1
  }
  return result
}
function changes(repo: string, base: string, candidate: string): Change[] {
  const parts = git(repo, ['diff', '--name-status', '-z', '-M', '-l0', base, candidate])
    .toString('utf8').split('\0').filter(Boolean)
  const out: Change[] = []
  for (let i = 0; i < parts.length;) {
    const status = parts[i++]
    if (/^[RC]/.test(status)) out.push({ status, oldPath: parts[i++], path: parts[i++] })
    else out.push({ status, path: parts[i++] })
  }
  return out
}
function resolve(known: Set<string>, from: string, spec: string): string | null {
  let base: string
  if (spec.startsWith('@/')) base = spec.slice(2)
  else if (spec.startsWith('.')) base = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec))
  else return null // node_modules（差は package-lock.json で止める）
  const stem = base.replace(/\.(?:js|mjs|cjs)$/, '')
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}.mts`, `${base}.js`, `${base}.mjs`, `${stem}.ts`, `${stem}.tsx`,
    `${base}/index.ts`, `${base}/index.tsx`, `${base}/index.js`]) if (known.has(candidate)) return candidate
  return null
}
// 2: 候補の中の scripts の試験でないファイル（scripts/bench は開発の測る道具なので外す）を入口に、import でたどれるファイルの集まり
function jobClosure(repo: string, rev: string): { reached: Set<string>; everything: string | null } {
  const files = lsTree(repo, rev).filter((file) => CODE.test(file))
  const known = new Set(files)
  const blobs = readBlobs(repo, rev, files)
  const stack = files.filter((file) => file.startsWith('scripts/') && !isTest(file) && !file.startsWith('scripts/bench/'))
  const reached = new Set<string>()
  let everything: string | null = null
  while (stack.length > 0) {
    const file = stack.pop() as string
    if (reached.has(file)) continue
    reached.add(file)
    const text = blobs.get(file) ?? ''
    if (!everything && hasNonLiteralImport(file, text)) everything = file // 先が決まらない読み込みは「すべてに届く」
    for (const ref of ts.preProcessFile(text, true, true).importedFiles) {
      const target = resolve(known, file, ref.fileName)
      if (target && !reached.has(target)) stack.push(target)
    }
  }
  return { reached, everything }
}
// 6: 読み込む先 → 動く時に使う名前の集まり（import type・型だけの名前は数えない）
function importMap(text: string | null, file: string): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>()
  if (!text) return map
  const add = (spec: string, names: string[]) => {
    const set = map.get(spec) ?? new Set<string>()
    for (const name of names) set.add(name)
    map.set(spec, set)
  }
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause
      if (!clause) add(node.moduleSpecifier.text, ['*side-effect*'])
      else if (!clause.isTypeOnly) {
        const names: string[] = clause.name ? [clause.name.text] : []
        const bindings = clause.namedBindings
        if (bindings && ts.isNamespaceImport(bindings)) names.push(`* as ${bindings.name.text}`)
        // 読み込む名前で数える（`{ keep as look }` の keep。手元の名前だけを比べると、同じ手元の名前のまま中身を替えられる）
        if (bindings && ts.isNamedImports(bindings)) for (const el of bindings.elements) if (!el.isTypeOnly) names.push((el.propertyName ?? el.name).text)
        if (names.length > 0) add(node.moduleSpecifier.text, names)
      }
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && !node.isTypeOnly) {
      const clause = node.exportClause
      const names = !clause ? ['*'] : ts.isNamedExports(clause) ? clause.elements.filter((el) => !el.isTypeOnly).map((el) => (el.propertyName ?? el.name).text) : [`* as ${clause.name.text}`]
      if (names.length > 0) add(node.moduleSpecifier.text, names)
    } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
      || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
      const arg = node.arguments[0]
      add(arg && ts.isStringLiteralLike(arg) ? arg.text : '*non-literal*', ['*dynamic*'])
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return map
}

export function classifyReleaseDiff(repo: string, baseRev: string, candidateRev: string) {
  const base = revParse(repo, baseRev)
  const candidate = revParse(repo, candidateRev)
  const reasons: Reason[] = []
  const full = (rule: string, file: string | undefined, detail: string) => reasons.push({ rule, ...(file ? { path: file } : {}), detail })
  // 5: base が候補の祖先であること
  const baseIsAncestor = spawnSync('git', ['-C', repo, 'merge-base', '--is-ancestor', base, candidate]).status === 0
  if (!baseIsAncestor) full('5', undefined, 'base が候補の祖先ではない')
  const changed = changes(repo, base, candidate)
  const paths = [...new Set(changed.flatMap((c) => (c.oldPath ? [c.oldPath, c.path] : [c.path])))]
  const before = readBlobs(repo, base, paths)
  const after = readBlobs(repo, candidate, paths)
  const jobs = jobClosure(repo, candidate) // base の側は足さない（届く道を切る変更は、その道のファイル自身が届くので FULL になる）
  for (const file of paths) {
    // 1: 場所
    const denied = DENY.find(([pattern]) => pattern.test(file))
    if (denied) full('1', file, denied[1])
    else if (file === 'package.json') {
      const diff = git(repo, ['diff', '-U0', base, candidate, '--', 'package.json']).toString('utf8').split('\n')
      const other = diff.filter((line) => /^[+-]/.test(line) && !/^(?:\+\+\+|---) /.test(line) && !/^[+-]\s*"test:[^"]*"\s*:/.test(line))
      if (other.length > 0) full('1', file, 'package.json の scripts の test: の行のほかに差がある')
    } else if (!ALLOW.some((pattern) => pattern.test(file))) full('1', file, '入れてよい場所の一覧に無い')
    if (CODE.test(file) && !isTest(file) && [before.get(file), after.get(file)].some((text) => text && /['"]use server['"]/.test(text))) {
      full('1', file, '"use server" がある')
    }
    // 4: DB の形・束
    if (SHAPE_FILES.includes(file)) full('4', file, 'DB の形か束（package-lock.json）が変わる')
    // 2: 定期処理から届く
    if (jobs.reached.has(file)) full('2', file, '定期処理の入口から import でたどれる')
    else if (jobs.everything && CODE.test(file) && !isTest(file)) full('2', file, `入口から先が決まらない読み込みがある（${jobs.everything}）`)
  }
  const candidateFiles = new Set(lsTree(repo, candidate))
  for (const change of changed) {
    const file = change.path
    if (!RUNS.test(file) || isTest(file)) continue
    // 3: 足した行に書く形（lib と fs を読み込むファイルは、ファイルの中身にあれば、書く文の中の 1 行を直しただけでも FULL）
    const hunks = git(repo, ['diff', '-U0', '-M', base, candidate, '--', ...(change.oldPath ? [change.oldPath] : []), file]).toString('utf8')
    const added = hunks.split('\n').filter((line) => line.startsWith('+') && !line.startsWith('+++ ')).map((line) => line.slice(1)).join('\n')
    const hit = findWrite(added, after.get(file) ?? '')
    if (hit) full('3', file, `足した行に書く形（${hit}）`)
    else if (change.status !== 'D' && (file.startsWith('lib/') || IMPORTS_FS.test(after.get(file) ?? '') || IMPORTS_FS.test(before.get(change.oldPath ?? file) ?? ''))) {
      const inFile = findWrite(after.get(file) ?? '') ?? findWrite(before.get(change.oldPath ?? file) ?? '')
      if (inFile) full('3', file, `${file.startsWith('lib/') ? 'lib' : 'fs を読み込む'}の書くファイルを変える（${inFile}）`)
    }
    // 6: 新しく import したファイルの中身に書く形（1 段だけ）
    if (!CODE.test(file) || change.status === 'D') continue
    const oldImports = importMap(before.get(change.oldPath ?? file) ?? null, file)
    for (const [spec, names] of importMap(after.get(file) ?? null, file)) {
      const prev = oldImports.get(spec) ?? new Set<string>()
      if ([...names].every((name) => prev.has(name))) continue
      if (spec === '*non-literal*') { full('6', file, '先が決まらない import() か require() を足した'); continue }
      const target = resolve(candidateFiles, file, spec)
      if (!target) continue
      const text = readBlobs(repo, candidate, [target]).get(target) ?? ''
      const write = findWrite(text)
      if (write) full('6', file, `新しく import した ${target} に書く形（${write}）`)
    }
  }
  const shapeChanged = changed.some((c) => SHAPE_FILES.includes(c.path) || SHAPE_FILES.includes(c.oldPath ?? ''))
  const tool = fs.readFileSync(fileURLToPath(import.meta.url))
  return {
    tool: 'classify-release-diff',
    toolSha256: createHash('sha256').update(tool).digest('hex'),
    base, candidate, baseIsAncestor,
    verdict: reasons.length === 0 ? 'LIGHT' as const : 'FULL' as const,
    reasons,
    schemaAndLockUnchanged: !shapeChanged,
    changedFiles: changed,
  }
}

function argValue(name: string): string | undefined {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : undefined
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const base = argValue('--base')
  const candidate = argValue('--candidate')
  const repo = argValue('--repo') ?? process.cwd()
  if (!base || !candidate) {
    console.error('usage: tsx scripts/classify-release-diff.ts --base <commit> --candidate <commit> [--repo <dir>]')
    process.exit(2)
  }
  try {
    console.log(JSON.stringify(classifyReleaseDiff(repo, base, candidate), null, 2))
  } catch (error) {
    // 判定できないときも FULL（迷ったら FULL）。終わりの番号でも分かるようにする
    console.log(JSON.stringify({ tool: 'classify-release-diff', verdict: 'FULL', reasons: [{ rule: 'error', detail: String(error) }] }, null, 2))
    process.exit(1)
  }
}
