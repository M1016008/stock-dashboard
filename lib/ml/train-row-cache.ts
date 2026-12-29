// lib/ml/train-row-cache.ts
//
// 週次を速くする直し 2（weekly-speed-design-20261228.md の 4 章・11 章）: batch-ml-train の all_paged は、同じページを
// 3 回の epoch と evaluate の 4 回、DB から読む。1 回目に読んだ行を、その回だけの一時ファイルに書き、2 回目からはそこから
// 読む。学習（lib/ml/online-logistic.ts）は変えず、同じ行を同じ順に同じ値（64 ビットのまま）で渡すので、結果は同じ。
//
// - 置き場: DB と同じフォルダに、その回だけの名前（決まった名前＋処理の番号＋乱数）で作り、開いたらすぐ名前を消す（中身は
//   開いている間だけあり、処理が終われば強く止められても残らない。開いてから名前を消すまでのごく短い間に止められたときだけ、
//   空のファイルの名前が残りうる）。ほかのファイルは消さない（Codex 12/30、同じ名前を消していた）。
//   外付けの置き場（/Volumes、置き場の確かめが通る、DB と同じ装置）か、隔離した試験の中か、本当の DB の写しの比べの根
//   （OWC の StockBoard Development/stockboard-verify-* の下、隔離した development）の中だけ。本体の開発の DB では使わない。
// - 空き: 書く前に、残りが「置き場の確かめの最小（50 GiB か 5%）」と「週次のバックアップが残す 300 GB」の大きい方を
//   下回らないことを確かめる。足りなければ、それより後は書かない（書いたページは読む）。
// - 次のときは、それより後は DB から読むだけ: DB が途中で変わった（PRAGMA data_version）、読めない、大きさ・行の数・
//   CRC が合わない。
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

import { assertOwcDevelopmentVolume, OWC_WORKTREE_ROOT, resolveThroughExistingAncestor } from '@/lib/runtime/isolation'
import { assertWritableTargetPath, requiresExternalStorageGuard } from '@/lib/storage/external-storage-guard'
import { MINIMUM_SOURCE_RESERVE_BYTES } from '@/lib/storage/weekly-backup-policy'

/** A feature row that trains at least one model: its numbers, and per model (horizon) SKIP or up | down << 1. */
export type CachedRow = { vector: number[]; marks: Uint8Array }
export const SKIP = 0xff
export const CACHE_FILE_NAME = '.ml-train-cache.bin'

export type CachePlace = { file: string; floorBytes: number; floorPercent: number } | { file: null; reason: string }
type Space = { bavail: number; bsize: number; blocks: number }

const VERIFY_COPY_PREFIX = 'stockboard-verify-'

/** The "strictly below" test of resolvedIsolationRoot (lib/runtime/isolation.ts:149-157). */
function below(parent: string, child: string): boolean {
  const relative = path.relative(parent, child)
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

/**
 * Why the run's file may not go into this isolated development root, or null: the root must be, after realpath, below
 * `<base>/stockboard-verify-<name>`, and the file below the root. `base` is only given by the test.
 */
export function verifyCopyProblem(root: string | undefined, file: string, base = OWC_WORKTREE_ROOT): string | null {
  if (!root || !path.isAbsolute(root) || !below(path.resolve(base), path.resolve(root))) return 'not a stockboard-verify- copy'
  const realBase = resolveThroughExistingAncestor(base)
  const realRoot = resolveThroughExistingAncestor(root)
  const first = below(realBase, realRoot) ? path.relative(realBase, realRoot).split(path.sep)[0] : ''
  if (first.length <= VERIFY_COPY_PREFIX.length || !first.startsWith(VERIFY_COPY_PREFIX)) return 'not a stockboard-verify- copy'
  if (!below(realRoot, resolveThroughExistingAncestor(file))) return 'outside the isolation root'
  return null
}

/** A free-space setting: blank is the default, not 0 (Codex 12/30, round 2); anything else must be a number. */
export function freeSpaceSetting(value: string | undefined, fallback: number): number {
  return value?.trim() ? Number(value) : fallback
}

/** Where the run's file goes, or why there is none (then every page is read from the database, as before). */
export function planRowCache(dbPath: string, env: NodeJS.ProcessEnv = process.env): CachePlace {
  if (env.ML_TRAIN_FEATURE_CACHE === '0') return { file: null, reason: 'ML_TRAIN_FEATURE_CACHE=0' }
  if (typeof zlib.crc32 !== 'function') return { file: null, reason: 'zlib.crc32 is missing (Node older than 20.15 or 22.2)' }
  // The development path skips the storage check's own test of these (external-storage-guard.ts:565): NaN would let every page
  // be written, below the 300 GB floor too (Codex 12/30).
  const minBytes = freeSpaceSetting(env.STOCK_DATA_MIN_FREE_BYTES, 50 * 1024 ** 3)
  const minPercent = freeSpaceSetting(env.STOCK_DATA_MIN_FREE_PERCENT, 5)
  if (!Number.isFinite(minBytes) || minBytes < 0 || !Number.isFinite(minPercent) || minPercent < 0 || minPercent > 100) {
    return { file: null, reason: 'invalid STOCK_DATA_MIN_FREE_BYTES or STOCK_DATA_MIN_FREE_PERCENT' }
  }
  const file = path.join(path.dirname(path.resolve(dbPath)), CACHE_FILE_NAME)
  const scope = env.STOCKBOARD_RUNTIME_SCOPE
  try {
    if (scope === 'test') {
      // The isolated test runtime: a small database inside its own temporary root.
      if (requiresExternalStorageGuard(file)) return { file: null, reason: 'outside the test root' }
      return { file, floorBytes: 0, floorPercent: 0 }
    }
    if (scope === 'development') {
      // Only for the real-copy comparison (real-copy-compare-plan-20261228.md, VR3): a copy on the OWC, below
      // StockBoard Development/stockboard-verify-*. The free-space floor is the production one.
      const problem = verifyCopyProblem(env.STOCKBOARD_ISOLATION_ROOT, file)
      if (problem) return { file: null, reason: `runtime scope development (${problem})` }
      assertOwcDevelopmentVolume()
    } else if (scope) return { file: null, reason: `runtime scope ${scope}` }
    if (!file.startsWith('/Volumes/')) return { file: null, reason: 'the database is not on an external volume' }
    assertWritableTargetPath(file, 'ml-train-cache')
    if (fs.statSync(path.dirname(file)).dev !== fs.statSync(dbPath).dev) return { file: null, reason: 'not on the database device' }
  } catch (error) {
    return { file: null, reason: `storage check: ${error instanceof Error ? error.message : String(error)}` }
  }
  return { file, floorBytes: Math.max(minBytes, MINIMUM_SOURCE_RESERVE_BYTES), floorPercent: minPercent }
}

export class RunRowCache {
  readonly fd: number
  /** Pages given from the file, in all. */
  hits = 0
  /** Why the file is no longer used, once it is not. */
  reason: string | null = null
  private full = false
  private end = 0
  private start: number | null = null
  private readonly pages = new Map<number, { offset: number; rows: number; bytes: number; crc: number }>()

  constructor(
    private readonly place: { file: string; floorBytes: number; floorPercent: number },
    private readonly width: number,
    private readonly models: number,
    /** PRAGMA data_version on the reading connection. */
    private readonly version: () => Promise<number | null>,
    private readonly space: (dir: string) => Space = (dir) => fs.statfsSync(dir),
  ) {
    // A name of this run only, made new ('wx+'): no other file, and no other run's file, is removed or opened.
    const file = `${place.file}.${process.pid}.${randomBytes(6).toString('hex')}`
    this.fd = fs.openSync(file, 'wx+')
    try {
      fs.unlinkSync(file)
    } catch (error) {
      this.close()
      fs.rmSync(file, { force: true })
      throw error
    }
  }

  /** The page's rows: from the file if the database has not changed since the run's first page, else from load. */
  async rows(page: number, load: () => Promise<CachedRow[]>): Promise<CachedRow[]> {
    await this.check()
    const at = this.reason == null ? this.pages.get(page) : undefined
    if (at) {
      const rows = this.read(at)
      if (rows) {
        this.hits += 1
        return rows
      }
    }
    const rows = await load()
    if (this.reason == null && !this.full && !this.pages.has(page)) {
      await this.check()
      if (this.reason == null) this.write(page, rows)
    }
    return rows
  }

  close(): void {
    try { fs.closeSync(this.fd) } catch { /* already closed */ }
  }

  private async check(): Promise<void> {
    if (this.reason != null) return
    const now = await this.version()
    this.start ??= now
    if (now == null) this.stop('PRAGMA data_version gave nothing')
    else if (now !== this.start) this.stop('the database changed during the run')
  }

  private stop(reason: string): void {
    this.reason ??= reason
  }

  private write(page: number, rows: CachedRow[]): void {
    try {
      const vectors = rows.length * this.width
      const buffer = Buffer.allocUnsafeSlow(vectors * 8 + rows.length * this.models)
      const numbers = new Float64Array(buffer.buffer, buffer.byteOffset, vectors)
      rows.forEach((row, index) => {
        if (row.vector.length !== this.width || row.marks.length !== this.models) throw new Error('row of another size')
        numbers.set(row.vector, index * this.width)
        buffer.set(row.marks, vectors * 8 + index * this.models)
      })
      const { bavail, bsize, blocks } = this.space(path.dirname(this.place.file))
      const floor = Math.max(this.place.floorBytes, blocks * bsize * this.place.floorPercent / 100)
      if (bavail * bsize - buffer.length < floor) {
        this.full = true
        console.log(`ml train cache: stops writing at page ${page}, free space would go below ${Math.round(floor / 1024 ** 3)} GiB`)
        return
      }
      if (fs.writeSync(this.fd, buffer, 0, buffer.length, this.end) !== buffer.length) throw new Error('short write')
      this.pages.set(page, { offset: this.end, rows: rows.length, bytes: buffer.length, crc: zlib.crc32(buffer) })
      this.end += buffer.length
    } catch (error) {
      this.stop(`write: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private read(at: { offset: number; rows: number; bytes: number; crc: number }): CachedRow[] | null {
    try {
      const vectors = at.rows * this.width
      if (at.bytes !== vectors * 8 + at.rows * this.models) throw new Error('size and rows differ')
      const buffer = Buffer.allocUnsafeSlow(at.bytes)
      if (fs.readSync(this.fd, buffer, 0, at.bytes, at.offset) !== at.bytes) throw new Error('short read')
      if (zlib.crc32(buffer) !== at.crc) throw new Error('CRC differs')
      const numbers = new Float64Array(buffer.buffer, buffer.byteOffset, vectors)
      return Array.from({ length: at.rows }, (_, index) => ({
        vector: Array.from(numbers.subarray(index * this.width, (index + 1) * this.width)),
        marks: buffer.subarray(vectors * 8 + index * this.models, vectors * 8 + (index + 1) * this.models),
      }))
    } catch (error) {
      this.stop(`read: ${error instanceof Error ? error.message : String(error)}`)
      return null
    }
  }
}
