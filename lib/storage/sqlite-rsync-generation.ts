import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { stableJson, WEEKLY_INTEGRITY_CHECK, type WeeklyBackupCompleteManifest } from '@/lib/storage/weekly-backup-policy'

export type RsyncMonitorLimits = {
  deadlineMs: number
  destinationMount: string
  destinationReserveBytes: number
  destinationFreeBytesAtStart: number
  maximumCandidateGrowthBytes: number
  sourceWalPath: string
  sourceWalBytesAtStart: number
  maximumWalGrowthBytes: number
  sourceDatabaseSizeAtStart: number
  sourceDatabaseMtimeMsAtStart: number
}

export type RsyncProgress = {
  at: string
  elapsedMs: number
  destinationFreeBytes: number
  sourceWalBytes: number
  sourceWalGrowthBytes: number
  candidatePhysicalGrowthBytes: number
}

export type ReplicaVerification = {
  databaseSha256: string
  contentSha256: string
  snapshotContentSha256: string
  quickCheck: string
  integrityCheck: string
  readOnlyReopen: boolean
  restoreSha256: string
  restoreReadOnlyReopen: boolean
}

function command(binary: string, args: string[], timeoutMs: number): string {
  const result = spawnSync(binary, args, {
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 16_000_000,
  })
  if (result.error || result.status !== 0) {
    throw new Error(`COMMAND_FAILED:${path.basename(binary)}:${result.status}:${result.signal}:${result.error?.message ?? result.stderr.trim()}`)
  }
  return result.stdout.trim()
}

function assertWithin(root: string, candidate: string): void {
  const normalizedRoot = path.resolve(root)
  const normalizedCandidate = path.resolve(candidate)
  if (normalizedCandidate !== normalizedRoot && !normalizedCandidate.startsWith(`${normalizedRoot}${path.sep}`)) {
    throw new Error(`PATH_OUTSIDE_APPROVED_ROOT:${candidate}`)
  }
}

function assertRegularFile(filePath: string): void {
  const stat = fs.lstatSync(filePath)
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`REGULAR_FILE_REQUIRED:${filePath}`)
}

// sqlite3_rsync commits on the replica, and that commit rewrites three header fields: the file change
// counter (bytes 24-27), version-valid-for (92-95) and the SQLite version number of the library that
// wrote it (96-99). Production writes with libsql (3.45.1) while sqlite3_rsync is 3.54.1, so the
// version number always differs (2026-11-17 failure). The content digest zeroes only those 12 bytes,
// so a replica and its source compare equal exactly when every other byte matches.
export const SQLITE_RSYNC_HEADER_FIELDS = [[24, 28], [92, 100]] as const

export function fileDigests(filePath: string, deadlineMs?: number, check?: () => void): {
  sha256: string
  sqliteContentSha256: string
} {
  assertRegularFile(filePath)
  const full = createHash('sha256')
  const content = createHash('sha256')
  const descriptor = fs.openSync(filePath, 'r')
  const buffer = Buffer.allocUnsafe(8 * 1024 * 1024)
  let offset = 0
  let chunks = 0
  try {
    for (;;) {
      if (deadlineMs !== undefined && Date.now() >= deadlineMs) {
        throw new Error('VERIFICATION_DEADLINE_EXCEEDED')
      }
      const bytes = fs.readSync(descriptor, buffer, 0, buffer.length, null)
      if (bytes === 0) break
      if (check && ++chunks % 128 === 0) check()
      const chunk = buffer.subarray(0, bytes)
      full.update(chunk)
      if (offset === 0) {
        const masked = Buffer.from(chunk)
        for (const [start, end] of SQLITE_RSYNC_HEADER_FIELDS) if (end <= bytes) masked.fill(0, start, end)
        content.update(masked)
      } else content.update(chunk)
      offset += bytes
    }
  } finally {
    fs.closeSync(descriptor)
  }
  return { sha256: full.digest('hex'), sqliteContentSha256: content.digest('hex') }
}

export function fileSha256(filePath: string, deadlineMs?: number, check?: () => void): string {
  return fileDigests(filePath, deadlineMs, check).sha256
}

function readFully(descriptor: number, buffer: Buffer, position: number): number {
  let total = 0
  while (total < buffer.length) {
    const bytes = fs.readSync(descriptor, buffer, total, buffer.length - total, position + total)
    if (bytes === 0) break
    total += bytes
  }
  return total
}

/**
 * Where two database files differ, for the log of a failed comparison: the differing header bytes
 * (0-99, masked fields included), the first differing offsets outside the masked fields and the
 * number of differing 4 KiB blocks. It reads both files once more; at the deadline it stops early.
 */
export function describeFileDifference(left: string, right: string, deadlineMs?: number, check?: () => void): {
  leftBytes: number
  rightBytes: number
  headerOffsets: number[]
  firstOffsets: number[]
  differingBlocks: number
  complete: boolean
} {
  const masked = (offset: number) => SQLITE_RSYNC_HEADER_FIELDS.some(([start, end]) => offset >= start && offset < end)
  const leftBytes = fs.statSync(left).size
  const rightBytes = fs.statSync(right).size
  const headerOffsets: number[] = []
  const firstOffsets: number[] = []
  let differingBlocks = 0
  let complete = true
  const leftDescriptor = fs.openSync(left, 'r')
  const rightDescriptor = fs.openSync(right, 'r')
  const a = Buffer.allocUnsafe(8 * 1024 * 1024)
  const b = Buffer.allocUnsafe(8 * 1024 * 1024)
  try {
    for (let position = 0, chunks = 0; ; position += a.length) {
      if (deadlineMs !== undefined && Date.now() >= deadlineMs) { complete = false; break }
      if (check && ++chunks % 128 === 0) check()
      const readA = readFully(leftDescriptor, a, position)
      const readB = readFully(rightDescriptor, b, position)
      if (readA === 0 && readB === 0) break
      const length = Math.max(readA, readB)
      if (readA === readB && a.subarray(0, readA).equals(b.subarray(0, readB))) continue
      for (let block = 0; block < length; block += 4096) {
        const end = Math.min(block + 4096, length)
        const inHeader = position + block < 100
        if (!inHeader && a.subarray(block, Math.min(end, readA)).equals(b.subarray(block, Math.min(end, readB)))) continue
        if (!inHeader && firstOffsets.length >= 8) { differingBlocks += 1; continue }
        let differs = false
        for (let i = block; i < end; i += 1) {
          if (i < readA && i < readB && a[i] === b[i]) continue
          const offset = position + i
          if (offset < 100) headerOffsets.push(offset)
          if (masked(offset)) continue
          differs = true
          if (firstOffsets.length < 8) firstOffsets.push(offset)
          else if (offset >= 100) break
        }
        if (differs) differingBlocks += 1
      }
    }
  } finally {
    fs.closeSync(leftDescriptor)
    fs.closeSync(rightDescriptor)
  }
  return { leftBytes, rightBytes, headerOffsets, firstOffsets, differingBlocks, complete }
}

export function cloneReplicaSeed(args: {
  priorGenerationRoot: string
  priorDatabasePath: string
  candidateRoot: string
  candidateDatabasePath: string
  deadlineMs?: number
}): void {
  assertWithin(args.priorGenerationRoot, args.priorDatabasePath)
  assertWithin(args.candidateRoot, args.candidateDatabasePath)
  assertRegularFile(args.priorDatabasePath)
  if (fs.existsSync(args.candidateDatabasePath)) throw new Error('CANDIDATE_DATABASE_ALREADY_EXISTS')
  fs.mkdirSync(path.dirname(args.candidateDatabasePath), { recursive: true, mode: 0o700 })
  const timeoutMs = args.deadlineMs === undefined
    ? 30 * 60_000
    : Math.min(30 * 60_000, remainingMs(args.deadlineMs))
  command('/bin/cp', ['-c', args.priorDatabasePath, args.candidateDatabasePath], timeoutMs)
  assertRegularFile(args.candidateDatabasePath)
  // cp -c keeps the prior's mode; a read-only (0400) prior made the replica unwritable on 2026-11-15.
  // Change only the candidate (no symlink following), then prove it opens for writing before any long sync.
  const fd = fs.openSync(args.candidateDatabasePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error('CANDIDATE_DATABASE_NOT_REGULAR_FILE')
    fs.fchmodSync(fd, 0o600)
  } finally { fs.closeSync(fd) }
  try {
    fs.closeSync(fs.openSync(args.candidateDatabasePath, fs.constants.O_RDWR | fs.constants.O_NOFOLLOW))
  } catch (error) {
    throw new Error(`CANDIDATE_DATABASE_NOT_WRITABLE:${(error as NodeJS.ErrnoException).code ?? 'UNKNOWN'}`)
  }
}

function walBytes(filePath: string): number {
  try {
    const stat = fs.lstatSync(filePath)
    if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`WAL_FILE_INVALID:${filePath}`)
    return stat.size
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0
    throw error
  }
}

function freeBytes(mountPath: string): number {
  const stat = fs.statfsSync(mountPath, { bigint: true })
  const bytes = stat.bsize * stat.bavail
  if (bytes > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('DESTINATION_FREE_BYTES_UNSAFE')
  return Number(bytes)
}

export async function runMonitoredSqliteRsync(args: {
  sqliteRsyncBinary: string
  sourceDatabasePath: string
  candidateDatabasePath: string
  limits: RsyncMonitorLimits
  assertRuntimeIdentity: () => void
  readDestinationFreeBytes?: () => number
  onProgress?: (progress: RsyncProgress) => void
  /** False when the origin is a private snapshot clone: sqlite3_rsync, its only user, creates and removes its WAL. */
  monitorSourceWal?: boolean
  /** Extra fail-closed condition sampled every second (for example the source volume reserve). */
  extraCheck?: () => void
  /**
   * Full copy (2026-12-07): copy the unchanging snapshot clone with /bin/cp into a new candidate file
   * instead of syncing it into a seed, under the same once-a-second limits. sqliteRsyncBinary is unused.
   */
  plainCopy?: boolean
}): Promise<{ elapsedMs: number; sourceWalGrowthBytes: number; stderr: string }> {
  const monitorWal = args.monitorSourceWal !== false
  const label = args.plainCopy ? 'SNAPSHOT_COPY' : 'SQLITE_RSYNC'
  const binary = args.plainCopy ? '/bin/cp' : args.sqliteRsyncBinary
  if (args.plainCopy && monitorWal) throw new Error('SNAPSHOT_COPY_REQUIRES_PRIVATE_SNAPSHOT')
  assertRegularFile(binary)
  fs.accessSync(binary, fs.constants.X_OK)
  assertRegularFile(args.sourceDatabasePath)
  if (args.plainCopy) {
    // A fresh file: nothing may be there yet, and only its own directory is created.
    if (fs.existsSync(args.candidateDatabasePath)) throw new Error('CANDIDATE_DATABASE_ALREADY_EXISTS')
    fs.mkdirSync(path.dirname(args.candidateDatabasePath), { recursive: true, mode: 0o700 })
  } else assertRegularFile(args.candidateDatabasePath)
  args.assertRuntimeIdentity()
  // Writers are stopped, so any WAL write (even one reusing the same length) changes its mtime.
  const walMtimeMs = () => (fs.existsSync(args.limits.sourceWalPath) ? fs.lstatSync(args.limits.sourceWalPath).mtimeMs : null)
  const walMtimeMsAtStart = walMtimeMs()
  const started = Date.now()
  let stderr = ''
  let stdout = ''
  let peakWalGrowthBytes = 0
  const child = spawn(binary,
    args.plainCopy
      ? [args.sourceDatabasePath, args.candidateDatabasePath]
      : ['--wal-only', '-vv', args.sourceDatabasePath, args.candidateDatabasePath],
    { stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.on('data', (chunk) => { stdout = `${stdout}${String(chunk)}`.slice(-4_000_000) })
  child.stderr.on('data', (chunk) => { stderr = `${stderr}${String(chunk)}`.slice(-4_000_000) })
  // A spawn failure is reported through 'error' and never through 'exit'.
  // Without this handler Node would exit before the writer hold restores writers.
  // 'error' also fires when a kill fails; only a missing pid means the spawn failed.
  // Otherwise keep waiting for 'exit' so writers are never restored while the child runs.
  let spawnError: Error | null = null
  let monitorError: Error | null = null
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }))
    child.on('error', (error) => {
      if (child.pid !== undefined) { monitorError ??= error; return }
      spawnError = error
      resolve({ code: child.exitCode, signal: child.signalCode })
    })
  })

  while (child.exitCode === null && child.signalCode === null && spawnError === null) {
    // Check the hold deadline first: the identity probe below can block.
    if (Date.now() >= args.limits.deadlineMs) {
      monitorError = new Error(`${label}_DEADLINE_EXCEEDED`)
      child.kill('SIGTERM')
      break
    }
    try { args.assertRuntimeIdentity() } catch (error) {
      monitorError = error instanceof Error ? error : new Error(String(error))
    }
    // Any probe failure (for example a disconnected volume) must still stop and
    // reap the child below before the writer hold restores writers.
    try {
      const currentWalBytes = walBytes(args.limits.sourceWalPath)
      const growth = Math.abs(currentWalBytes - args.limits.sourceWalBytesAtStart)
      const available = args.readDestinationFreeBytes?.() ?? freeBytes(args.limits.destinationMount)
      const candidateGrowth = Math.max(0, args.limits.destinationFreeBytesAtStart - available)
      const sourceStat = fs.lstatSync(args.sourceDatabasePath)
      peakWalGrowthBytes = Math.max(peakWalGrowthBytes, growth)
      const progress: RsyncProgress = {
        at: new Date().toISOString(),
        elapsedMs: Date.now() - started,
        destinationFreeBytes: available,
        sourceWalBytes: currentWalBytes,
        sourceWalGrowthBytes: growth,
        candidatePhysicalGrowthBytes: candidateGrowth,
      }
      try { args.onProgress?.(progress); args.extraCheck?.() } catch (error) {
        monitorError = error instanceof Error ? error : new Error(String(error))
      }
      if (Date.now() >= args.limits.deadlineMs) monitorError = new Error(`${label}_DEADLINE_EXCEEDED`)
      else if (available < args.limits.destinationReserveBytes) monitorError = new Error('DESTINATION_RESERVE_BREACHED')
      else if (candidateGrowth > args.limits.maximumCandidateGrowthBytes) {
        monitorError = new Error('CANDIDATE_GROWTH_LIMIT_EXCEEDED')
      }
      else if (monitorWal && growth > args.limits.maximumWalGrowthBytes) monitorError = new Error('SOURCE_WAL_GROWTH_LIMIT_EXCEEDED')
      else if (sourceStat.size !== args.limits.sourceDatabaseSizeAtStart
        || sourceStat.mtimeMs !== args.limits.sourceDatabaseMtimeMsAtStart) {
        monitorError = new Error('SOURCE_DATABASE_CHANGED_DURING_SYNC')
      }
      else if (monitorWal && walMtimeMs() !== walMtimeMsAtStart) monitorError = new Error('SOURCE_WAL_CHANGED_DURING_SYNC')
    } catch (error) {
      monitorError ??= error instanceof Error ? error : new Error(String(error))
    }
    if (monitorError) {
      child.kill('SIGTERM')
      break
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000))
  }

  const killTimer = monitorError ? setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }, 5_000) : null
  const result = spawnError !== null || child.exitCode !== null || child.signalCode !== null
    ? { code: child.exitCode, signal: child.signalCode }
    : await exited
  if (killTimer) clearTimeout(killTimer)
  if (monitorError) throw monitorError
  if (spawnError !== null) throw new Error(`${label}_SPAWN_FAILED:${(spawnError as Error).message}`)
  if (result.code !== 0) {
    throw new Error(`${label}_FAILED:${result.code}:${result.signal}:${stderr.trim() || stdout.trim()}`)
  }
  if (args.plainCopy) {
    // The hard floors hold after the last sample and after the flush: checked right after cp exits and again below.
    const assertFloors = () => {
      if (Date.now() >= args.limits.deadlineMs) throw new Error('SNAPSHOT_COPY_DEADLINE_EXCEEDED')
      const available = args.readDestinationFreeBytes?.() ?? freeBytes(args.limits.destinationMount)
      if (available < args.limits.destinationReserveBytes) throw new Error('DESTINATION_RESERVE_BREACHED')
      if (Math.max(0, args.limits.destinationFreeBytesAtStart - available) > args.limits.maximumCandidateGrowthBytes) {
        throw new Error('CANDIDATE_GROWTH_LIMIT_EXCEEDED')
      }
      args.extraCheck?.()
    }
    assertFloors()
    // cp keeps the snapshot's mode and does not flush: make the candidate a private regular file, prove it is
    // complete, and write it (and its directory entry) to the device before it is verified and published.
    const fd = fs.openSync(args.candidateDatabasePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
    try {
      const stat = fs.fstatSync(fd)
      if (!stat.isFile()) throw new Error('CANDIDATE_DATABASE_NOT_REGULAR_FILE')
      if (stat.size !== args.limits.sourceDatabaseSizeAtStart) throw new Error('SNAPSHOT_COPY_SIZE_MISMATCH')
      fs.fchmodSync(fd, 0o600)
      fs.fsyncSync(fd)
    } finally { fs.closeSync(fd) }
    // The new directories up to the generation's parent, so the run's name survives a crash too.
    const generationRoot = path.dirname(path.dirname(args.candidateDatabasePath))
    for (const directory of [path.dirname(args.candidateDatabasePath), generationRoot, path.dirname(generationRoot)]) {
      const descriptor = fs.openSync(directory, fs.constants.O_RDONLY)
      try { fs.fsyncSync(descriptor) } finally { fs.closeSync(descriptor) }
    }
    assertFloors()
  }
  // Sample once more after exit: a source write after the last one-second sample must still fail the run.
  const finalStat = fs.lstatSync(args.sourceDatabasePath)
  peakWalGrowthBytes = Math.max(peakWalGrowthBytes,
    Math.abs(walBytes(args.limits.sourceWalPath) - args.limits.sourceWalBytesAtStart))
  if (monitorWal && peakWalGrowthBytes > args.limits.maximumWalGrowthBytes) throw new Error('SOURCE_WAL_GROWTH_LIMIT_EXCEEDED')
  if (finalStat.size !== args.limits.sourceDatabaseSizeAtStart
    || finalStat.mtimeMs !== args.limits.sourceDatabaseMtimeMsAtStart) throw new Error('SOURCE_DATABASE_CHANGED_DURING_SYNC')
  if (monitorWal && walMtimeMs() !== walMtimeMsAtStart) throw new Error('SOURCE_WAL_CHANGED_DURING_SYNC')
  args.assertRuntimeIdentity()
  return { elapsedMs: Date.now() - started, sourceWalGrowthBytes: monitorWal ? peakWalGrowthBytes : 0, stderr: stderr.trim() }
}

function remainingMs(deadlineMs: number): number {
  const remaining = deadlineMs - Date.now()
  if (!Number.isFinite(deadlineMs) || remaining <= 0) throw new Error('VERIFICATION_DEADLINE_EXCEEDED')
  return Math.max(1, Math.floor(remaining))
}

/** Runs a long command without blocking, stopping it at the deadline or when `check` throws. */
export async function runMonitoredCommand(binary: string, args: string[],
  options: { deadlineMs: number; check?: () => void }): Promise<string> {
  remainingMs(options.deadlineMs)
  const child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (chunk) => { stdout = `${stdout}${String(chunk)}`.slice(-4_000_000) })
  child.stderr.on('data', (chunk) => { stderr = `${stderr}${String(chunk)}`.slice(-100_000) })
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }>((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }))
    child.once('error', (error) => { if (child.pid === undefined) resolve({ code: null, signal: null, error }) })
  })
  let stopError: Error | null = null
  for (;;) {
    const done = await Promise.race([exited, new Promise<null>((resolve) => setTimeout(() => resolve(null), 1_000))])
    if (done) {
      if (stopError) throw stopError
      if (done.error || done.code !== 0) {
        throw new Error(`COMMAND_FAILED:${path.basename(binary)}:${done.code}:${done.signal}:${done.error?.message ?? stderr.trim()}`)
      }
      return stdout.trim()
    }
    if (stopError) continue
    try {
      if (Date.now() >= options.deadlineMs) throw new Error('VERIFICATION_DEADLINE_EXCEEDED')
      options.check?.()
    } catch (error) {
      // Wait for the child to exit before reporting, so nothing keeps reading the file afterwards.
      stopError = error instanceof Error ? error : new Error(String(error))
      child.kill('SIGTERM')
      setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL') }, 5_000).unref()
    }
  }
}

function pragma(sqliteBinary: string, databasePath: string, statement: string, deadlineMs: number,
  check?: () => void): Promise<string> {
  return runMonitoredCommand(sqliteBinary, ['-readonly', databasePath, statement], { deadlineMs, check })
}

/**
 * Folds a snapshot clone's WAL into its main file. This writes only the private clone, never production.
 * Its connection is the last one, so SQLite also removes the clone's WAL on close.
 */
export async function checkpointSnapshotClone(args: {
  sqliteBinary: string
  snapshotRoot: string
  databasePath: string
  deadlineMs: number
  check?: () => void
}): Promise<void> {
  assertWithin(args.snapshotRoot, args.databasePath)
  assertRegularFile(args.databasePath)
  const result = await runMonitoredCommand(args.sqliteBinary,
    ['-bail', args.databasePath, 'PRAGMA wal_checkpoint(TRUNCATE);'], { deadlineMs: args.deadlineMs, check: args.check })
  if (!/^0\|/.test(result)) throw new Error(`SNAPSHOT_CHECKPOINT_INCOMPLETE:${result}`)
  assertNoPendingWal(args.databasePath)
}

function assertNoPendingWal(databasePath: string): void {
  const walPath = `${databasePath}-wal`
  if (fs.existsSync(walPath) && fs.lstatSync(walPath).size !== 0) {
    throw new Error(`WAL_NOT_CHECKPOINTED:${databasePath}`)
  }
}

export async function verifyReplica(args: {
  sqliteBinary: string
  candidateRoot: string
  candidateDatabasePath: string
  restoreDatabasePath: string
  /** The checkpointed source clone the replica was synced from (on the faster source volume). */
  snapshotDatabasePath: string
  deadlineMs: number
  check?: () => void
  /** Receives the check result and, on a mismatch, where the two files differ (for the run log). */
  report?: (event: Record<string, unknown>) => void
  /** Full copy: the candidate is a plain copy, so every byte (header included) must equal the snapshot's. */
  exactIdentity?: boolean
}): Promise<ReplicaVerification> {
  assertWithin(args.candidateRoot, args.candidateDatabasePath)
  assertWithin(args.candidateRoot, args.restoreDatabasePath)
  assertRegularFile(args.sqliteBinary)
  assertRegularFile(args.candidateDatabasePath)
  assertRegularFile(args.snapshotDatabasePath)
  if (fs.existsSync(args.restoreDatabasePath)) throw new Error('RESTORE_SMOKE_PATH_ALREADY_EXISTS')
  // quick_check reads the source clone, not the USB copy; byte identity then carries it to the replica.
  // The weekly run skips integrity_check (the index-versus-table comparison): it takes days on these
  // databases, so it runs separately, table by table, on a published copy (check-backup-integrity-by-table).
  assertNoPendingWal(args.snapshotDatabasePath)
  const quickCheck = await pragma(args.sqliteBinary, args.snapshotDatabasePath,
    'PRAGMA quick_check;', args.deadlineMs, args.check)
  args.report?.({ check: 'quick_check', result: quickCheck })
  await pragma(args.sqliteBinary, args.candidateDatabasePath,
    'SELECT count(*) FROM sqlite_schema;', args.deadlineMs, args.check)
  // The restore clone copies only the main database file. Committed pages
  // still in a WAL would be missing from it, so require a checkpointed candidate.
  assertNoPendingWal(args.candidateDatabasePath)
  cloneReplicaSeed({
    priorGenerationRoot: args.candidateRoot,
    priorDatabasePath: args.candidateDatabasePath,
    candidateRoot: args.candidateRoot,
    candidateDatabasePath: args.restoreDatabasePath,
    deadlineMs: args.deadlineMs,
  })
  // The restore smoke copy is an APFS clone of the candidate, so it shares the
  // candidate's blocks. Re-running integrity_check on it would read the same
  // blocks again; byte identity plus a read-only reopen proves the restore path.
  const snapshot = fileDigests(args.snapshotDatabasePath, args.deadlineMs, args.check)
  const candidate = fileDigests(args.candidateDatabasePath, args.deadlineMs, args.check)
  if (candidate.sqliteContentSha256 !== snapshot.sqliteContentSha256
    || (args.exactIdentity === true && candidate.sha256 !== snapshot.sha256)) {
    args.report?.({
      replicaDiffers: {
        snapshotContentSha256: snapshot.sqliteContentSha256,
        contentSha256: candidate.sqliteContentSha256,
        ...describeFileDifference(args.snapshotDatabasePath, args.candidateDatabasePath, args.deadlineMs, args.check),
      },
    })
    throw new Error('REPLICA_DIFFERS_FROM_SNAPSHOT')
  }
  const databaseSha256 = candidate.sha256
  const restoreSha256 = fileSha256(args.restoreDatabasePath, args.deadlineMs, args.check)
  await pragma(args.sqliteBinary, args.restoreDatabasePath,
    'SELECT count(*) FROM sqlite_schema;', args.deadlineMs, args.check)
  assertNoPendingWal(args.candidateDatabasePath)
  assertNoPendingWal(args.restoreDatabasePath)
  return {
    databaseSha256,
    contentSha256: candidate.sqliteContentSha256,
    snapshotContentSha256: snapshot.sqliteContentSha256,
    quickCheck,
    integrityCheck: WEEKLY_INTEGRITY_CHECK,
    readOnlyReopen: true,
    restoreSha256,
    restoreReadOnlyReopen: true,
  }
}

export function publishVerifiedGeneration(args: {
  generationRoot: string
  manifest: WeeklyBackupCompleteManifest
}): { manifestPath: string; manifestSha256: string } {
  fs.mkdirSync(args.generationRoot, { recursive: true, mode: 0o700 })
  const manifestPath = path.join(args.generationRoot, 'COMPLETE.manifest.json')
  const temporaryPath = path.join(args.generationRoot, `.COMPLETE.manifest.${process.pid}.tmp`)
  if (fs.existsSync(manifestPath) || fs.existsSync(temporaryPath)) throw new Error('COMPLETE_MANIFEST_COLLISION')
  const descriptor = fs.openSync(temporaryPath, 'wx', 0o600)
  try {
    fs.writeFileSync(descriptor, stableJson(args.manifest))
    fs.fsyncSync(descriptor)
  } finally {
    fs.closeSync(descriptor)
  }
  fs.renameSync(temporaryPath, manifestPath)
  const directory = fs.openSync(args.generationRoot, 'r')
  try { fs.fsyncSync(directory) } finally { fs.closeSync(directory) }
  return { manifestPath, manifestSha256: fileSha256(manifestPath) }
}
