// npm run batch:us-weekly-precheck: the weekly's step right before the US step (scripts/run-weekly-optimization.ts). Reads
// only, in seconds: the universe gate of the US step's final health check, as it will be at the end of the run
// (lib/us-weekly-precheck.ts). Exit 1 stops the weekly before the US step.
import fs from 'node:fs'
import path from 'node:path'
import { openExistingGuardedClient } from '@/lib/storage/guarded-libsql-client'
import { precheckHorizonHours, runUsWeeklyInputPrecheck } from '@/lib/us-weekly-precheck'

const sourceDbPath = process.env.STOCKBOARD_SOURCE_DB_PATH?.trim()
if (!sourceDbPath) throw new Error('STOCKBOARD_SOURCE_DB_PATH is required: the DB that holds market_universe')
const horizonHours = precheckHorizonHours(process.env.US_WEEKLY_PRECHECK_HORIZON_HOURS)
// Opening a missing file would make an empty database at its place (Codex 12/30, #215 round 2): stop first.
if (!fs.statSync(path.resolve(sourceDbPath), { throwIfNoEntry: false })?.isFile()) {
  throw new Error(`US weekly input precheck: ${path.resolve(sourceDbPath)} is not a database file; nothing opened or made`)
}
const client = openExistingGuardedClient(path.resolve(sourceDbPath), 'us-weekly-precheck')

async function main(): Promise<void> {
  // SELECT only, and the connection refuses writes (Codex 12/30). The usual SQLite read locks still apply.
  await client.execute('PRAGMA query_only=ON')
  const result = await runUsWeeklyInputPrecheck({
    source: async (sql, args) => {
      const rows = (await client.execute({ sql, args })).rows
      return rows[0] ? { ...rows[0] } : undefined
    },
    now: new Date(),
    horizonHours,
  })
  for (const line of result.lines) console.log(line)
  if (!result.ok) {
    throw new Error(
      'US weekly input precheck failed: the US step is expected to fail its universe gate at the end of the run '
      + '(the end is an estimate: this check + the horizon). Run the US universe sync (the US daily) or decide with the owner '
      + 'before starting the weekly again. The JP step is resumed only while the week, the data dates and the implementation '
      + 'are the same; a daily run that moves a price date starts the weekly again from the JP step.',
    )
  }
}

main()
  .then(() => {
    client.close()
    process.exit(0)
  })
  .catch((error) => {
    console.error(error)
    client.close()
    process.exit(1)
  })
