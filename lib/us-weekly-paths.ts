// lib/us-weekly-paths.ts
//
// The places the US weekly foundation (scripts/ensure-us-adjusted-foundation.ts) works on, from its settings. With no settings
// (env {}), these are the production places: the practice entry and the validate compare against them (report-15 13-3), so the
// production places are not written out a second time.
import fs from 'node:fs'
import path from 'node:path'

import { MA_SEQUENCE_VERSION } from '@/lib/ml/ma-sequence'
import { resolveConfiguredStoragePath } from '@/lib/storage-paths'
import { US_ADJUSTED_PRICE_BASIS } from '@/lib/us-adjusted-ohlcv'

export type UsFoundationPaths = { analytics: string; building: string; analog: string; analogBuilding: string }

export function usFoundationPaths(env: Record<string, string | undefined> = process.env): UsFoundationPaths {
  const analytics = resolveConfiguredStoragePath(path.resolve(
    env.US_ANALYTICS_DB_PATH?.trim()
    || '/Volumes/OWC Express 1M2 80G/stockboard-data/us/stockboard-us.db',
  ))
  const analog = path.resolve(
    env.ANALOG_US_DB_PATH?.trim()
    || path.join(path.dirname(analytics), `analog-sequence-us-v${MA_SEQUENCE_VERSION}.db`),
  )
  return {
    analytics,
    building: path.resolve(env.US_ADJUSTED_FOUNDATION_SHADOW_PATH?.trim() || `${analytics}.${US_ADJUSTED_PRICE_BASIS}.building`),
    analog,
    analogBuilding: path.resolve(
      env.US_ADJUSTED_FOUNDATION_ANALOG_SHADOW_PATH?.trim() || `${analog}.${US_ADJUSTED_PRICE_BASIS}.building`,
    ),
  }
}

/** A promoted generation's backup (`.pre-<basis>-<time>`), not one of its companions. */
function isPromotedBackupPrimary(fileName: string, prefix: string): boolean {
  return fileName.startsWith(prefix) && !/-(?:wal|shm)$/.test(fileName)
}

/**
 * The promotion's backups beside `basePath` (moved here from run-us-ml-weekly-efficient.ts for the practice): the newest `keep`
 * stay, the rest go with their companions. F9 (report-15 13-5): with `within` (the practice root), every file to be removed is
 * first checked to be a regular file of its own whose real place is under it; when one is not, nothing is removed.
 */
export function pruneBackupFamily(basePath: string, keep: number, within?: string): { files: string[]; bytes: number } {
  const directory = path.dirname(basePath)
  const prefix = `${path.basename(basePath)}.pre-${US_ADJUSTED_PRICE_BASIS}-`
  const removed = fs.readdirSync(directory)
    .filter((fileName) => isPromotedBackupPrimary(fileName, prefix))
    .map((fileName) => path.join(directory, fileName))
    .sort((left, right) => fs.statSync(right).mtimeMs - fs.statSync(left).mtimeMs)
    .slice(keep)
    .flatMap((primary) => ['', '-wal', '-shm', '.promoted-shadow-wal', '.promoted-shadow-shm'].map((suffix) => `${primary}${suffix}`))
    .filter((candidate) => fs.existsSync(candidate))
  for (const file of within ? removed : []) {
    const stat = fs.lstatSync(file)
    const real = path.join(fs.realpathSync(directory), path.basename(file))
    if (!stat.isFile() || stat.nlink > 1 || !real.startsWith(`${within}${path.sep}`)) {
      throw new Error(`backup ${file} is not a file of its own under the practice root ${within}: nothing removed`)
    }
  }
  let bytes = 0
  for (const file of removed) {
    bytes += fs.statSync(file).size
    fs.unlinkSync(file)
  }
  return { files: removed, bytes }
}
