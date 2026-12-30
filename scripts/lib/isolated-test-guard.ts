// The guard a test puts first when it makes, rewrites or deletes a database, a folder or a file (12/30): the isolated test
// runtime, its temporary root (stockboard-test-…), the place really inside that root, and the file (a database and its
// -wal/-shm) neither a link nor a second name (hard link) of another file.
import fs from 'node:fs'
import path from 'node:path'
import { assertIsolatedRuntimeEnvironment } from '@/lib/runtime/isolation'

function isolatedTestRoot(script: string): string {
  const root = process.env.STOCKBOARD_ISOLATION_ROOT?.trim() ?? ''
  if (process.env.STOCKBOARD_RUNTIME_SCOPE !== 'test' || assertIsolatedRuntimeEnvironment() !== 'test' || !path.basename(root).startsWith('stockboard-test-')) {
    throw new Error(`Run with npm run -s ${script} (the isolated test runtime)`)
  }
  return fs.realpathSync(root)
}

function assertNoLink(file: string, script: string): void {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  if (stat && (stat.isSymbolicLink() || stat.nlink > 1)) throw new Error(`${script} refuses ${file}: a link or a second name of another file`)
}

/**
 * The nearest folder that exists, by its real path, is inside the root, and no link to a missing place is on the way. Checked
 * before any folder is made, so a refused path makes nothing outside the root, not even through a link (12/30, ②-3 Codex 1).
 */
function assertInsideRoot(file: string, realRoot: string, script: string): void {
  // path.resolve drops `..` by text, but the OS follows a link before `..`, so a path with `..` is refused (②-3 Codex 2).
  if (file.split(/[\\/]/).includes('..')) throw new Error(`${script} refuses ${file}: a path with ..`)
  let folder = path.dirname(path.resolve(file))
  while (!fs.existsSync(folder) && path.dirname(folder) !== folder) {
    if (fs.lstatSync(folder, { throwIfNoEntry: false })) throw new Error(`${script} refuses ${file}: a link to a missing place`)
    folder = path.dirname(folder)
  }
  if (!fs.realpathSync(folder).startsWith(realRoot + path.sep)) throw new Error(`${script} refuses ${file}: outside the isolated test root`)
}

export function assertIsolatedTestDatabase(dbPath: string | undefined, script: string): { root: string; db: string; folder: string } {
  const realRoot = isolatedTestRoot(script)
  if (!dbPath) throw new Error(`Run with npm run -s ${script} (the isolated test runtime)`)
  assertInsideRoot(dbPath, realRoot, script)
  fs.mkdirSync(path.dirname(dbPath), { recursive: true })
  const folder = fs.realpathSync(path.dirname(dbPath))
  if (!folder.startsWith(realRoot + path.sep)) throw new Error(`${script} refuses ${dbPath}: outside the isolated test root`)
  for (const suffix of ['', '-wal', '-shm']) assertNoLink(path.join(folder, path.basename(dbPath) + suffix), script)
  return { root: realRoot, db: path.join(folder, path.basename(dbPath)), folder }
}

/**
 * #221 9: a file a test writes or deletes beside its databases (the weekly's state or a lock under HOME). Checked before any
 * folder is made: the nearest folder that exists, by its real path, is inside the root, and the file is no link or second name.
 */
export function assertIsolatedTestFile(file: string, script: string): string {
  assertInsideRoot(file, isolatedTestRoot(script), script)
  assertNoLink(file, script)
  return file
}
