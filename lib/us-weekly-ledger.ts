// lib/us-weekly-ledger.ts
//
// report-15 3-2・4-2（部品 3・5）: what the US full-history ML run has done, kept so that a run started again goes on from there.
import fs from 'node:fs'

/**
 * A database file's generation: its inode. A clone, a copy or a .building made again gets a new one; the same file keeps it
 * (SQLite writes in place). The device is left out: it can change when the external volume is mounted again.
 */
export function dbGeneration(dbPath: string): string {
  return `ino:${fs.statSync(dbPath, { bigint: true }).ino}`
}
