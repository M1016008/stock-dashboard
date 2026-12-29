// The guard a test puts first when it makes, rewrites or deletes a database or a folder (12/30): the isolated test runtime, its
// temporary root (stockboard-test-…), the database's folder really inside that root, and the database and its -wal/-shm
// neither a link nor a second name (hard link) of another file.
import fs from 'node:fs'
import path from 'node:path'
import { assertIsolatedRuntimeEnvironment } from '@/lib/runtime/isolation'

export function assertIsolatedTestDatabase(dbPath: string | undefined, script: string): { root: string; db: string; folder: string } {
  const root = process.env.STOCKBOARD_ISOLATION_ROOT?.trim() ?? ''
  if (process.env.STOCKBOARD_RUNTIME_SCOPE !== 'test' || assertIsolatedRuntimeEnvironment() !== 'test'
    || !path.basename(root).startsWith('stockboard-test-') || !dbPath) {
    throw new Error(`Run with npm run -s ${script} (the isolated test runtime)`)
  }
  const realRoot = fs.realpathSync(root)
  fs.mkdirSync(path.dirname(dbPath), { recursive: true })
  const folder = fs.realpathSync(path.dirname(dbPath))
  if (!folder.startsWith(realRoot + path.sep)) throw new Error(`${script} refuses ${dbPath}: outside the isolated test root`)
  for (const file of ['', '-wal', '-shm'].map((suffix) => path.join(folder, path.basename(dbPath) + suffix))) {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    if (stat && (stat.isSymbolicLink() || stat.nlink > 1)) throw new Error(`${script} refuses ${file}: a link or a second name of another file`)
  }
  return { root: realRoot, db: path.join(folder, path.basename(dbPath)), folder }
}
