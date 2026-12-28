// npm run batch:us-weekly-precheck: the weekly's step right before the US step (scripts/run-weekly-optimization.ts). Reads
// only, in seconds: the universe gate of the US step's final health check, as it will be at the end of the run
// (lib/us-weekly-precheck.ts). Exit 1 stops the weekly before the US step.
import path from 'node:path'
import { openExistingGuardedClient } from '@/lib/storage/guarded-libsql-client'
import { US_WEEKLY_PRECHECK_HORIZON_HOURS, runUsWeeklyInputPrecheck } from '@/lib/us-weekly-precheck'

const sourceDbPath = process.env.STOCKBOARD_SOURCE_DB_PATH?.trim()
if (!sourceDbPath) throw new Error('STOCKBOARD_SOURCE_DB_PATH is required: the DB that holds market_universe')
const horizonHours = Number(process.env.US_WEEKLY_PRECHECK_HORIZON_HOURS ?? US_WEEKLY_PRECHECK_HORIZON_HOURS)
if (!Number.isFinite(horizonHours) || horizonHours < 0) {
  throw new Error(`US_WEEKLY_PRECHECK_HORIZON_HOURS must be a number of hours, 0 or more: ${process.env.US_WEEKLY_PRECHECK_HORIZON_HOURS}`)
}
const client = openExistingGuardedClient(path.resolve(sourceDbPath), 'us-weekly-precheck')

async function main(): Promise<void> {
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
      'US weekly input precheck failed: the US step would fail its universe gate at the end of the run. '
      + 'Run the US universe sync (the US daily) or decide with the owner before starting the weekly again.',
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
