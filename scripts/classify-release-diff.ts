// 「軽い配置」の判定（設計書 light-deploy-design-20261221.md の 2 章、12/22 のオーナーの答えを含む）。
// 今の本番の commit（base）と候補の commit の差を読み、次の 1〜6 を全部満たすときだけ LIGHT、ほかは FULL を JSON で出す。
// 迷ったら FULL。判定は「どの段を省いてよいか」を決めるだけで、証明・配置の道具の確かめはそのまま全部動く。
//   1. 場所: 変わったファイルが「入れてよい場所」だけ。route.* と "use server" のあるファイルは場所によらず FULL。
//      package.json は scripts の test: の行の足し引きだけ。
//   2. 定期処理に届かない: scripts/ の試験でないファイル（scripts/bench/ を除く）から import でたどれるファイルに入らない。
//   3. 足した行に、DB・ファイルに書く文や呼び出し、書く API の呼び方、文字の決まらない import() が無い。
//   4. lib/db/schema.ts・lib/db/migrate.ts・package-lock.json が同じ（別に出力する）。
//   5. base が候補の祖先。差は git diff --name-status -M で数える。
//   6. 足した import で新しく読む repo の中のファイル（1 段だけ）の中身に、3 の書く形が無い。
// 使い方: tsx scripts/classify-release-diff.ts --base=<commit> --candidate=<commit> [--repo=<path>]
// 本番には触らない（git の読む操作だけ）。

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

export type Verdict = 'LIGHT' | 'FULL'
export type Reason = { path: string; rule: string; detail: string }
export type Classification = {
  tool: 'classify-release-diff'; toolSha256: string; base: string; candidate: string; verdict: Verdict; reasons: Reason[]
  changed: { status: string; path: string; oldPath?: string }[]; schemaAndLockUnchanged: boolean; entryCount: number; reachableCount: number
}

const CODE_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']
const isCode = (file: string) => CODE_EXTENSIONS.includes(path.posix.extname(file))
const isTest = (file: string) => /^scripts\/test-[^/]+\.ts$/.test(file)

// 3 の書く形。.exec( は RegExp.exec に当たるので数えない（設計書 2 の 3）。SQL の語は大文字だけ（JS の .replace( に当てない）。
export const WRITE_PATTERNS: { name: string; re: RegExp }[] = [
  { name: 'sql-write', re: /\b(?:INSERT|DELETE|REPLACE|CREATE|DROP|ALTER|ATTACH|VACUUM)\b/ },
  { name: 'sql-update', re: /\bUPDATE\b.*\bSET\b/ },
  { name: 'sql-pragma-set', re: /\bPRAGMA\b[^;'"`]*=/ },
  { name: 'db-call', re: /\.run\(|\bexecRun\(|\bexecBatch\(|\bexecuteMultiple\(|\.batch\(|\bdb\.(?:insert|update|delete)\(/ },
  { name: 'fs-write', re: /\b(?:writeFile|writeFileSync|appendFile|appendFileSync|rm|rmSync|unlink|unlinkSync|rename|renameSync|mkdir|mkdirSync|copyFile|copyFileSync|createWriteStream)\s*\(/ },
  { name: 'child-process', re: /child_process/ },
  { name: 'use-server', re: /['"]use server['"]/ },
  { name: 'write-method', re: /method\s*:\s*['"](?:POST|PUT|PATCH|DELETE)['"]/i },
  { name: 'non-literal-import', re: /\bimport\s*\(\s*(?!['"][^'"]*['"]\s*\))|\brequire\s*\(\s*(?!['"])/ },
]
const writeMatch = (text: string) => WRITE_PATTERNS.find((pattern) => pattern.re.test(text))?.name ?? null

/** 1 の場所の決まり。入れてよい場所なら null、だめなら理由。 */
export function locationProblem(file: string): string | null {
  if (/^app\/(?:.*\/)?route\.(?:ts|tsx|js|jsx|mjs|cjs)$/.test(file)) return 'route file'
  if (/^app\/api\//.test(file)) return 'app/api'
  // 応答を作るメタデータのファイル（sitemap・robots など）は route と同じに扱う
  if (/^app\/(?:.*\/)?(?:sitemap|robots|manifest|opengraph-image|twitter-image|icon|apple-icon)\.(?:ts|tsx|js|jsx|mjs|cjs)$/.test(file)) return 'metadata route file'
  // app の中のほかのファイル（page・layout・loading・error・not-found・css と、同じ所に置いた画面の部品）は入れてよい
  // （設計書 2 の 1 の試し: #179 の app/**/…Client.tsx は LIGHT）。"use server" と 2・3・6 は別に見る。
  if (/^app\//.test(file)) return null
  if (/^lib\/(?:db|storage|release|runtime)\//.test(file)) return 'lib/db, lib/storage, lib/release or lib/runtime'
  if (/^(?:components|public|docs)\//.test(file) || /^lib\//.test(file) || isTest(file)) return null
  if (file === 'package.json') return null // 中身は packageJsonProblem で見る
  return 'outside the allowed places'
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

/** package.json は、scripts の test: で始まる行の足し引き・書き換えだけを認める。 */
export function packageJsonProblem(baseText: string | null, candidateText: string | null): string | null {
  try {
    const strip = (text: string) => {
      const parsed = JSON.parse(text) as { scripts?: Record<string, string> }
      const scripts = Object.fromEntries(Object.entries(parsed.scripts ?? {}).filter(([key]) => !key.startsWith('test:')))
      return canonical({ ...parsed, scripts })
    }
    if (baseText == null || candidateText == null) return 'package.json added or removed'
    return strip(baseText) === strip(candidateText) ? null : 'package.json changes other than test: scripts'
  } catch {
    return 'package.json does not parse'
  }
}

/** import の読み込む先 → 名前の集まり（型だけの import は数えない）。文字の決まらない import()・require() があれば nonLiteral。 */
export function importNames(fileName: string, content: string): { names: Map<string, Set<string>>; nonLiteral: boolean } {
  const kind = fileName.endsWith('.tsx') || fileName.endsWith('.jsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const source = ts.createSourceFile(fileName, content, ts.ScriptTarget.Latest, true, kind)
  const names = new Map<string, Set<string>>()
  let nonLiteral = false
  const add = (specifier: string, name: string) => {
    if (!names.has(specifier)) names.set(specifier, new Set())
    names.get(specifier)!.add(name)
  }
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const specifier = node.moduleSpecifier.text
      const clause = node.importClause
      if (!clause) add(specifier, '#side-effect')
      else if (!clause.isTypeOnly) {
        if (clause.name) add(specifier, 'default')
        const bindings = clause.namedBindings
        if (bindings && ts.isNamespaceImport(bindings)) add(specifier, '*')
        if (bindings && ts.isNamedImports(bindings)) {
          for (const element of bindings.elements) if (!element.isTypeOnly) add(specifier, (element.propertyName ?? element.name).text)
        }
      }
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && !node.isTypeOnly) {
      const clause = node.exportClause
      if (clause && ts.isNamedExports(clause)) {
        for (const element of clause.elements) if (!element.isTypeOnly) add(node.moduleSpecifier.text, (element.propertyName ?? element.name).text)
      } else add(node.moduleSpecifier.text, '*')
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)
      && ts.isStringLiteral(node.moduleReference.expression)) {
      add(node.moduleReference.expression.text, '*')
    } else if (ts.isCallExpression(node)
      && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
      const [argument] = node.arguments
      if (argument && ts.isStringLiteralLike(argument)) add(argument.text, '*')
      else nonLiteral = true
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return { names, nonLiteral }
}

/** repo の中の読み込む先を、ファイルの一覧から探す（'@/' は repo の頭）。repo の外（node_modules）は null。 */
export function resolveImport(specifier: string, fromFile: string, files: ReadonlySet<string>): string | null {
  let target: string
  if (specifier.startsWith('@/')) target = specifier.slice(2)
  else if (specifier.startsWith('.')) target = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), specifier))
  else return null
  const stem = target.replace(/\.(?:js|jsx|mjs|cjs)$/, '')
  const tries = [target, ...CODE_EXTENSIONS.map((ext) => stem + ext), ...CODE_EXTENSIONS.map((ext) => `${target}/index${ext}`)]
  return tries.find((item) => files.has(item)) ?? null
}

class GitTree {
  readonly files: Set<string>
  private readonly cache = new Map<string, string | null>()
  constructor(private readonly repo: string, readonly commit: string) {
    this.files = new Set(git(repo, ['ls-tree', '-r', '--name-only', '-z', commit]).toString('utf8').split('\0').filter(Boolean))
  }
  /** まとめて読む（git cat-file --batch を 1 回）。 */
  load(paths: readonly string[]): void {
    const wanted = [...new Set(paths)].filter((file) => !this.cache.has(file))
    if (wanted.length === 0) return
    const out = git(this.repo, ['cat-file', '--batch'], wanted.map((file) => `${this.commit}:${file}`).join('\n') + '\n')
    let offset = 0
    for (const file of wanted) {
      const headerEnd = out.indexOf(0x0a, offset)
      const header = out.subarray(offset, headerEnd).toString('utf8')
      if (header.endsWith(' missing')) { this.cache.set(file, null); offset = headerEnd + 1; continue }
      const size = Number(header.split(' ')[2])
      this.cache.set(file, out.subarray(headerEnd + 1, headerEnd + 1 + size).toString('utf8'))
      offset = headerEnd + 1 + size + 1
    }
  }
  read(file: string): string | null {
    if (!this.files.has(file)) return null
    this.load([file])
    return this.cache.get(file) ?? null
  }
}

function git(repo: string, args: string[], input?: string): Buffer {
  const result = spawnSync('git', ['-C', repo, ...args], { input, maxBuffer: 1024 * 1024 * 1024 })
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr?.toString('utf8').trim()}`)
  return result.stdout
}

/** 定期処理の入口（scripts/ の試験でないファイル。scripts/bench/ は開発の測る道具なので除く）から届くファイル。 */
function reachableFromJobs(tree: GitTree): { reachable: Set<string>; reachAll: boolean; entries: number } {
  const entries = [...tree.files].filter((file) => file.startsWith('scripts/') && isCode(file) && !isTest(file) && !file.startsWith('scripts/bench/'))
  const reachable = new Set<string>()
  let reachAll = false
  let frontier = entries
  while (frontier.length > 0) {
    tree.load(frontier)
    const next: string[] = []
    for (const file of frontier) {
      if (reachable.has(file)) continue
      reachable.add(file)
      const content = tree.read(file) ?? ''
      if (/\bimport\s*\(\s*(?!['"][^'"]*['"]\s*\))|\brequire\s*\(\s*(?!['"])/.test(content)) reachAll = true
      for (const item of ts.preProcessFile(content, true, true).importedFiles) {
        const target = resolveImport(item.fileName, file, tree.files)
        if (target && !reachable.has(target)) next.push(target)
      }
    }
    frontier = next
  }
  return { reachable, reachAll, entries: entries.length }
}

export function classify(repo: string, baseRev: string, candidateRev: string, toolSha256 = ''): Classification {
  const resolve = (rev: string) => git(repo, ['rev-parse', '--verify', `${rev}^{commit}`]).toString('utf8').trim()
  const base = resolve(baseRev)
  const candidate = resolve(candidateRev)
  const reasons: Reason[] = []
  const result = (changed: Classification['changed'], extra: Partial<Classification> = {}): Classification => ({
    tool: 'classify-release-diff', toolSha256, base, candidate, verdict: reasons.length ? 'FULL' : 'LIGHT', reasons, changed,
    schemaAndLockUnchanged: false, entryCount: 0, reachableCount: 0, ...extra,
  })
  // 5. base が候補の祖先でなければ、ほかは見ずに FULL
  if (spawnSync('git', ['-C', repo, 'merge-base', '--is-ancestor', base, candidate]).status !== 0) {
    reasons.push({ path: '-', rule: 'ancestor', detail: 'base is not an ancestor of the candidate' })
    return result([])
  }
  const changed: Classification['changed'] = []
  const tokens = git(repo, ['diff', '--name-status', '-M', '-z', base, candidate]).toString('utf8').split('\0').filter(Boolean)
  for (let index = 0; index < tokens.length;) {
    const status = tokens[index]
    if (status.startsWith('R') || status.startsWith('C')) { changed.push({ status, oldPath: tokens[index + 1], path: tokens[index + 2] }); index += 3 }
    else { changed.push({ status, path: tokens[index + 1] }); index += 2 }
  }
  const baseTree = new GitTree(repo, base)
  const candidateTree = new GitTree(repo, candidate)
  const touched = [...new Set(changed.flatMap((item) => (item.oldPath ? [item.oldPath, item.path] : [item.path])))]
  baseTree.load(touched.filter((file) => baseTree.files.has(file)))
  candidateTree.load(touched.filter((file) => candidateTree.files.has(file)))

  // 1. 場所・route・"use server"・package.json
  for (const file of touched) {
    const problem = file === 'package.json'
      ? packageJsonProblem(baseTree.read(file), candidateTree.read(file))
      : locationProblem(file)
    if (problem) reasons.push({ path: file, rule: 'location', detail: problem })
    if ([baseTree.read(file), candidateTree.read(file)].some((text) => text != null && /['"]use server['"]/.test(text))) {
      reasons.push({ path: file, rule: 'use-server', detail: '"use server" in the base or the candidate' })
    }
  }
  // 2. 定期処理に届かない（base と候補の両方の入口から）
  const fromBase = reachableFromJobs(baseTree)
  const fromCandidate = reachableFromJobs(candidateTree)
  const reachAll = fromBase.reachAll || fromCandidate.reachAll
  for (const file of touched) {
    if (fromBase.reachable.has(file) || fromCandidate.reachable.has(file)) {
      reasons.push({ path: file, rule: 'reachable-from-jobs', detail: 'imported (directly or not) by a scripts/ job' })
    } else if (reachAll && isCode(file)) {
      reasons.push({ path: file, rule: 'reachable-from-jobs', detail: 'a scripts/ job has a non-literal import(); treated as reaching every file' })
    }
  }
  // 3. 足した行（コードのファイルだけ。scripts/test-*.ts は本番で動かないので見ない）
  let current: string | null = null
  for (const line of git(repo, ['diff', '-U0', '--no-color', '--no-ext-diff', '-M', base, candidate]).toString('utf8').split('\n')) {
    if (line.startsWith('+++ ')) { current = line === '+++ /dev/null' ? null : line.slice(6); continue }
    if (!current || !line.startsWith('+') || !isCode(current) || isTest(current)) continue
    const hit = writeMatch(line.slice(1))
    if (hit) reasons.push({ path: current, rule: 'added-write', detail: `${hit}: ${line.slice(1).trim().slice(0, 160)}` })
  }
  // 6. 足した import で新しく読む repo の中のファイル（1 段）
  for (const item of changed) {
    if (item.status.startsWith('D') || !isCode(item.path) || isTest(item.path)) continue
    const before = importNames(item.oldPath ?? item.path, baseTree.read(item.oldPath ?? item.path) ?? '').names
    const after = importNames(item.path, candidateTree.read(item.path) ?? '').names
    for (const [specifier, names] of after) {
      const known = before.get(specifier) ?? new Set<string>()
      if (![...names].some((name) => !known.has(name))) continue
      const target = resolveImport(specifier, item.path, candidateTree.files)
      const hit = target ? writeMatch(candidateTree.read(target) ?? '') : null
      if (hit) reasons.push({ path: item.path, rule: 'new-import-writes', detail: `${specifier} -> ${target} (${hit})` })
    }
  }
  // 4. DB の形・束
  const blob = (commit: string, file: string) => spawnSync('git', ['-C', repo, 'rev-parse', '--verify', '-q', `${commit}:${file}`]).stdout?.toString('utf8').trim() ?? ''
  const schemaAndLockUnchanged = ['lib/db/schema.ts', 'lib/db/migrate.ts', 'package-lock.json'].every((file) => blob(base, file) === blob(candidate, file))
  if (!schemaAndLockUnchanged) reasons.push({ path: '-', rule: 'schema-or-lock', detail: 'lib/db/schema.ts, lib/db/migrate.ts or package-lock.json changed' })
  return result(changed, {
    schemaAndLockUnchanged, entryCount: fromCandidate.entries,
    reachableCount: new Set([...fromBase.reachable, ...fromCandidate.reachable]).size,
  })
}

function main(): void {
  const arg = (name: string) => process.argv.find((item) => item.startsWith(`--${name}=`))?.slice(name.length + 3)
  const base = arg('base')
  const candidate = arg('candidate')
  if (!base || !candidate) {
    console.error('usage: tsx scripts/classify-release-diff.ts --base=<commit> --candidate=<commit> [--repo=<path>]')
    process.exit(2)
  }
  const toolSha256 = createHash('sha256').update(readFileSync(__filename)).digest('hex')
  console.log(JSON.stringify(classify(arg('repo') ?? process.cwd(), base, candidate, toolSha256), null, 2))
}

if (require.main === module) main()
