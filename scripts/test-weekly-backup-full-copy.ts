// Full-copy acquisition (2026-12-07): no prior generation; the checkpointed snapshot clone is copied with /bin/cp.
// Throwaway temporary folders only (the copy test writes a few KB under os.tmpdir()).
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  MINIMUM_DESTINATION_RESERVE_BYTES,
  WEEKLY_BACKUP_READER_LABELS,
  WEEKLY_BACKUP_SCHEMA_VERSION,
  WEEKLY_BACKUP_WRITER_LABELS,
  WEEKLY_INTEGRITY_CHECK,
  validateWeeklyBackupPlan,
  weeklyBackupPlanSha256,
  type Market,
  type WeeklyBackupObservation,
  type WeeklyBackupPlan,
} from '@/lib/storage/weekly-backup-policy'
import { fileSha256, publishVerifiedGeneration, runMonitoredSqliteRsync } from '@/lib/storage/sqlite-rsync-generation'
import { runWeeklyBackupGeneration, type WeeklyBackupRunnerArguments } from '@/lib/storage/weekly-backup-runner'
import type { ApprovedWriterIdentity, WriterHoldDriver, WriterRuntimeIdentity } from '@/lib/storage/weekly-writer-hold'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stockboard-weekly-full-copy-'))
const sha = (value: string) => createHash('sha256').update(value).digest('hex')

async function main(): Promise<void> {
  // The plans written before 2026-12-07 have no acquisitionMode, so their approved hashes do not change.
  const postRebuild = JSON.parse(fs.readFileSync(path.join(process.cwd(),
    'docs/production-weekly-backup-plan-20261205-post-rebuild.json'), 'utf8')) as WeeklyBackupPlan
  assert.equal(weeklyBackupPlanSha256(postRebuild), '003d56fd4ffab4c6171b4ea90b96373f748320cd69668a969b3c519f4ff3e0d2')
  validateWeeklyBackupPlan(postRebuild)

  const sourceMount = path.join(root, 'source')
  const destinationMount = path.join(root, 'destination')
  const toolsRoot = path.join(root, 'tools')
  for (const directory of [sourceMount, destinationMount, toolsRoot]) fs.mkdirSync(directory, { recursive: true })
  const tool = (name: string) => { const file = path.join(toolsRoot, name); fs.writeFileSync(file, `${name}\n`); return file }
  const sqliteBinaryPath = tool('sqlite3')
  const sqliteRsyncBinaryPath = tool('sqlite3_rsync')
  const cloneBinaryPath = tool('apfs-clone-file')
  const runbookPath = path.join(root, 'runbook.md')
  fs.writeFileSync(runbookPath, '# runbook\n')
  const sourceDatabasePaths = {} as Record<Market, string>
  for (const market of ['JP', 'US'] as const) {
    sourceDatabasePaths[market] = path.join(sourceMount, `${market.toLowerCase()}.db`)
    fs.writeFileSync(sourceDatabasePaths[market], `${market}-current\n`)
  }
  const now = Date.now()
  const plan: WeeklyBackupPlan = {
    schemaVersion: WEEKLY_BACKUP_SCHEMA_VERSION,
    runId: 'weekly-full-copy-fixture',
    oneShot: true,
    startsAt: new Date(now - 60_000).toISOString(),
    mustStartBefore: new Date(now + 60 * 60_000).toISOString(),
    mustFinishBefore: new Date(now + 49 * 60 * 60_000).toISOString(),
    destinationReserveBytes: MINIMUM_DESTINATION_RESERVE_BYTES,
    maximumCandidateGrowthBytes: 1_600_000_000_000,
    maximumCombinedWalBytes: 1_000_000_000,
    maximumWalGrowthBytes: 0,
    maximumWriterHoldMs: 8 * 60 * 60_000,
    maximumVerificationMs: 40 * 60 * 60_000,
    sourceMount,
    destinationMount,
    sourcePhysicalSerial: 'source-serial',
    destinationPhysicalSerial: 'destination-serial',
    sourceVolumeUuid: 'source-uuid',
    destinationVolumeUuid: 'destination-uuid',
    acquisitionMode: 'full-copy',
    sourceDatabasePaths,
    priorDatabasePaths: null,
    destinationRoot: path.join(destinationMount, 'weekly'),
    priorGenerationId: null,
    priorGenerationStatus: null,
    writerLabels: [...WEEKLY_BACKUP_WRITER_LABELS],
    readerLabelsKeptOnline: [...WEEKLY_BACKUP_READER_LABELS],
    runbookSha256: fileSha256(runbookPath),
    priorManifestPath: null,
    priorManifestSha256: null,
    sqliteVersion: '3.54.1',
    sqliteBinaryPath,
    sqliteBinarySha256: fileSha256(sqliteBinaryPath),
    sqliteRsyncBinaryPath,
    sqliteRsyncBinarySha256: fileSha256(sqliteRsyncBinaryPath),
    sqliteToolsArchiveSha3: sha('tools'),
    stagingRoot: path.join(sourceMount, 'staging'),
    cloneBinaryPath,
    cloneBinarySha256: fileSha256(cloneBinaryPath),
    sourceReserveBytes: 300_000_000_000,
    maximumSnapshotLockMs: 60_000,
  }
  fs.mkdirSync(plan.stagingRoot)
  fs.mkdirSync(plan.destinationRoot)
  validateWeeklyBackupPlan(plan)

  // A full copy has no prior at all, and a seeded plan needs all of it.
  for (const [mode, change] of [
    ['full-copy', { priorGenerationId: 'left-over' }],
    ['full-copy', { priorManifestSha256: sha('x') }],
    ['seeded-rsync', {}],
    [undefined, {}],
  ] as const) {
    const bad = { ...structuredClone(plan), acquisitionMode: mode, ...change } as WeeklyBackupPlan
    if (mode === undefined) delete bad.acquisitionMode
    assert.throws(() => validateWeeklyBackupPlan(bad), /PRIOR_GENERATION_FIELDS_INVALID_FOR_ACQUISITION_MODE/)
  }
  assert.throws(() => validateWeeklyBackupPlan({ ...plan, acquisitionMode: 'rsync' as never }), /ACQUISITION_MODE_INVALID/)

  // The runner: no seed clone, the copy runs with plainCopy from the private snapshot, and the manifest says so.
  const approvedWriters: ApprovedWriterIdentity[] = plan.writerLabels.map((label) => ({
    label, definitionSha256: sha(label), program: `/fixture/${label}` }))
  const writerState = new Map<string, WriterRuntimeIdentity>(approvedWriters.map((writer, index) => [writer.label,
    { ...writer, loaded: index === 0, disabled: index !== 0, instances: index === 0 ? 1 : 0 }]))
  let clock = now
  const writerDriver: WriterHoldDriver = {
    observe: async (label) => structuredClone(writerState.get(label)!),
    bootout: async (label) => { writerState.set(label, { ...writerState.get(label)!, loaded: false, instances: 0 }) },
    bootstrap: async (label) => { writerState.set(label, { ...writerState.get(label)!, loaded: true, instances: 1 }) },
    processGroupAlive: async () => false,
    sleep: async (milliseconds) => { clock += milliseconds },
    now: () => ++clock,
  }
  const observation: WeeklyBackupObservation = {
    now: new Date(now).toISOString(), sourceMount, destinationMount,
    sourcePhysicalSerial: plan.sourcePhysicalSerial, destinationPhysicalSerial: plan.destinationPhysicalSerial,
    sourceVolumeUuid: plan.sourceVolumeUuid, destinationVolumeUuid: plan.destinationVolumeUuid,
    destinationFreeBytes: 1_990_000_000_000, sourceFreeBytes: 1_300_000_000_000, combinedWalBytes: 0,
    activeWriterLabels: [plan.writerLabels[0]], unknownWriterLabels: [], writerLockOwners: [],
    updateWindowConflict: false, webHealthy: true, analogHealthy: true,
    existingCandidatePath: false, existingCompleteManifest: false, priorManifestSha256: null,
    sqliteVersion: plan.sqliteVersion, sqliteBinarySha256: plan.sqliteBinarySha256,
    sqliteRsyncBinarySha256: plan.sqliteRsyncBinarySha256, sqliteToolsArchiveSha3: plan.sqliteToolsArchiveSha3,
  }
  const events: string[] = []
  const operations: NonNullable<WeeklyBackupRunnerArguments['operations']> = {
    cloneReplicaSeed: () => { events.push('seed'); throw new Error('a full copy must not clone a seed') },
    createLockedSqliteSnapshot: async ({ sources, stagingDirectory }) => {
      fs.mkdirSync(stagingDirectory)
      const files = sources.map(({ label, databasePath }) => {
        const clonePath = path.join(stagingDirectory, label, path.basename(databasePath))
        fs.mkdirSync(path.dirname(clonePath))
        fs.copyFileSync(databasePath, clonePath)
        return { label, kind: 'db' as const, sourcePath: databasePath, clonePath, bytes: fs.statSync(clonePath).size }
      })
      return { stagingDirectory, files, lockHeldMs: 100 }
    },
    checkpointSnapshotClone: async () => undefined,
    runMonitoredSqliteRsync: async (copyArgs) => {
      events.push(`copy:${copyArgs.plainCopy}:${copyArgs.monitorSourceWal}:${path.relative(plan.stagingRoot, copyArgs.sourceDatabasePath)}`)
      assert.equal(fs.existsSync(copyArgs.candidateDatabasePath), false)
      fs.mkdirSync(path.dirname(copyArgs.candidateDatabasePath), { recursive: true })
      fs.copyFileSync(copyArgs.sourceDatabasePath, copyArgs.candidateDatabasePath)
      return { elapsedMs: 1, sourceWalGrowthBytes: 0, stderr: '' }
    },
    verifyReplica: async ({ candidateDatabasePath, restoreDatabasePath, snapshotDatabasePath }) => {
      fs.mkdirSync(path.dirname(restoreDatabasePath), { recursive: true })
      fs.copyFileSync(candidateDatabasePath, restoreDatabasePath)
      return {
        databaseSha256: fileSha256(candidateDatabasePath), contentSha256: fileSha256(candidateDatabasePath),
        snapshotContentSha256: fileSha256(snapshotDatabasePath), quickCheck: 'ok', integrityCheck: WEEKLY_INTEGRITY_CHECK,
        readOnlyReopen: true, restoreSha256: fileSha256(restoreDatabasePath), restoreReadOnlyReopen: true,
      }
    },
    publishVerifiedGeneration,
  }
  const result = await runWeeklyBackupGeneration({
    plan, expectedPlanSha256: weeklyBackupPlanSha256(plan), observation, runbookPath, approvedWriters, writerDriver,
    assertRuntimeIdentity: () => undefined,
    observeDynamicGate: async () => {
      const { existingCandidatePath: _a, existingCompleteManifest: _b, ...dynamic } = observation
      return { ...dynamic, now: new Date().toISOString() }
    },
    readDestinationFreeBytes: () => 1_990_000_000_000,
    readSourceFreeBytes: () => 1_300_000_000_000,
    observePostflight: async () => ({ dailySchedulesUnchanged: true, webHealthy: true, analogHealthy: true }),
    operations,
  })
  assert.deepEqual(events, ['copy:true:false:weekly-full-copy-fixture/JP/jp.db', 'copy:true:false:weekly-full-copy-fixture/US/us.db'])
  const manifest = JSON.parse(fs.readFileSync(result.manifestPath, 'utf8'))
  assert.equal(manifest.status, 'VERIFIED')
  assert.equal(manifest.acquisitionMode, 'full-copy')
  assert.equal(manifest.priorGeneration, null)
  assert.equal(fs.readFileSync(path.join(result.generationRoot, 'US', 'stockboard-us.db'), 'utf8'), 'US-current\n')

  // The real copy: byte for byte, private mode, a fresh file only, and the same once-a-second limits.
  const snapshot = path.join(root, 'snapshot.db')
  fs.writeFileSync(snapshot, Buffer.alloc(3 * 1024 * 1024, 7))
  fs.chmodSync(snapshot, 0o444)
  const stat = fs.statSync(snapshot)
  const limits = (overrides: Partial<Parameters<typeof runMonitoredSqliteRsync>[0]['limits']> = {}) => ({
    deadlineMs: Date.now() + 60_000, destinationMount: root, destinationReserveBytes: 1,
    destinationFreeBytesAtStart: 10_000_000, maximumCandidateGrowthBytes: 10_000_000,
    sourceWalPath: `${snapshot}-wal`, sourceWalBytesAtStart: 0, maximumWalGrowthBytes: 0,
    sourceDatabaseSizeAtStart: stat.size, sourceDatabaseMtimeMsAtStart: stat.mtimeMs, ...overrides,
  })
  const candidate = path.join(root, 'copy', 'JP', 'stockboard.db')
  const copy = (target: string, extra: Partial<Parameters<typeof runMonitoredSqliteRsync>[0]> = {}) => runMonitoredSqliteRsync({
    sqliteRsyncBinary: sqliteRsyncBinaryPath, sourceDatabasePath: snapshot, candidateDatabasePath: target,
    limits: limits(), assertRuntimeIdentity: () => undefined, readDestinationFreeBytes: () => 10_000_000,
    monitorSourceWal: false, plainCopy: true, ...extra,
  })
  await copy(candidate)
  assert.equal(fileSha256(candidate), fileSha256(snapshot))
  assert.equal(fs.statSync(candidate).mode & 0o777, 0o600)
  await assert.rejects(() => copy(candidate), /CANDIDATE_DATABASE_ALREADY_EXISTS/)
  await assert.rejects(() => copy(path.join(root, 'copy', 'wal2'), { monitorSourceWal: true }),
    /SNAPSHOT_COPY_REQUIRES_PRIVATE_SNAPSHOT/)
  await assert.rejects(() => copy(path.join(root, 'copy', 'reserve'), { readDestinationFreeBytes: () => 0 }),
    /DESTINATION_RESERVE_BREACHED/)
  await assert.rejects(() => copy(path.join(root, 'copy', 'growth'),
    { limits: limits({ maximumCandidateGrowthBytes: 0 }), readDestinationFreeBytes: () => 9_000_000 }),
  /CANDIDATE_GROWTH_LIMIT_EXCEEDED/)
  await assert.rejects(() => copy(path.join(root, 'copy', 'late'), { limits: limits({ deadlineMs: Date.now() - 1 }) }),
    /SNAPSHOT_COPY_DEADLINE_EXCEEDED/)
  await assert.rejects(() => copy(path.join(root, 'copy', 'changed'), { limits: limits({ sourceDatabaseSizeAtStart: 1 }) }),
    /SOURCE_DATABASE_CHANGED_DURING_SYNC|SNAPSHOT_COPY_SIZE_MISMATCH/)
  console.log('weekly backup full copy: ok')
}

main().catch((error) => { console.error(error); process.exitCode = 1 }).finally(() => {
  fs.rmSync(root, { recursive: true, force: true })
})
