// scripts/practice-us-weekly-tail.ts
//
// report-15 10-4・10-5・13: practise the last part of the US full-history weekly (from the derived_* records to the US DB
// maintenance) on copies under a practice root. The weekly, the daily and the LaunchAgent installers never call it (13-3).
//   PRACTICE_ROOT=<root> npm run -s practice:us-weekly-tail -- --root <root> --analytics-db <file> --building-db <file> \
//     --analog-db <file> --source-db <file> --expected-date YYYY-MM-DD --record <new file>
// The package.json line runs it in the isolated development runtime with <root> as its root. Every argument is required (no
// default places). The backups are beside the databases under the root, so there is no --backup-dir (F9).
import fs from 'node:fs'

import { expectedLatestUsTradingDate } from '@/lib/server/us-data-freshness'
import { openExistingGuardedClient } from '@/lib/storage/guarded-libsql-client'
import { assertUsTradingDate, checkPracticePlaces } from '@/lib/us-weekly-practice'

const OPTIONS = {
  '--root': 'root', '--analytics-db': 'analytics', '--building-db': 'building', '--analog-db': 'analog', '--source-db': 'source',
  '--expected-date': 'expectedDate', '--record': 'record',
} as const
type Name = (typeof OPTIONS)[keyof typeof OPTIONS]

function parseArguments(argv: string[]): Record<Name, string> {
  const given: Partial<Record<Name, string>> = {}
  for (let index = 0; index < argv.length; index += 2) {
    const name = OPTIONS[argv[index] as keyof typeof OPTIONS]
    if (!name) {
      throw new Error(argv[index] === '--backup-dir'
        ? '--backup-dir is gone (F9): the backups are beside the databases, under the root'
        : `unknown argument ${argv[index]}`)
    }
    if (!argv[index + 1] || given[name]) throw new Error(`${argv[index]} takes one value, once`)
    given[name] = argv[index + 1]
  }
  const missing = (Object.keys(OPTIONS) as Array<keyof typeof OPTIONS>).filter((option) => !given[OPTIONS[option]])
  if (missing.length > 0) throw new Error(`required: ${missing.join(' ')} (no default places)`)
  return given as Record<Name, string>
}

async function rows(file: string, sql: string): Promise<Array<Record<string, unknown>>> {
  const client = openExistingGuardedClient(file, 'us-weekly-practice')
  try {
    // The entry only reads the copies so far (Codex 12/30, #219).
    await client.execute('PRAGMA query_only=ON')
    return (await client.execute(sql)).rows as unknown as Array<Record<string, unknown>>
  } finally {
    client.close()
  }
}

async function main(): Promise<void> {
  const args = parseArguments(process.argv.slice(2))
  assertUsTradingDate(args.expectedDate)
  const places = checkPracticePlaces(args)
  const record = fs.openSync(places.record, 'wx', 0o600)
  const wallClock = expectedLatestUsTradingDate()
  const steps: Array<{ step: string; result: string }> = []
  let failure: string | null = null
  console.log(`US weekly tail practice: expected date ${args.expectedDate} from the practice entry (--expected-date); wall clock ${wallClock}`)
  try {
    // 13-5: a lock that was live in production when the copy was made would stop the foundation or the maintenance: stop here,
    // and never remove it quietly.
    const locks = await rows(places.source, `SELECT job_type, owner, lease_expires_at FROM update_locks
      WHERE status = 'running' AND lease_expires_at > unixepoch() ORDER BY job_type`)
    steps.push({ step: 'live locks in the source copy', result: locks.map((lock) => String(lock.job_type)).join(', ') || 'none' })
    if (locks.length > 0) throw new Error(`live locks in the source copy: ${steps.at(-1)!.result}`)
    // 13-2: the date is the copy's own; an older one would loosen the validate, a newer one only fails it.
    const [latest] = await rows(places.building, 'SELECT MAX(date) AS value FROM ohlcv_daily')
    const copyDate = latest?.value == null ? null : String(latest.value)
    if (copyDate !== args.expectedDate) {
      throw new Error(`--expected-date ${args.expectedDate} is not the latest price date of the .building copy (${copyDate ?? 'none'})`)
    }
    steps.push({ step: 'expected date', result: `${copyDate}, the .building copy's latest price date` })
    // The tail itself (derived_* records, analog index, strict validate, promotion, the 4 checks, backups, maintenance) is not
    // here yet: its child steps pass database places by settings that the isolated runtime pins (question to ②).
    throw new Error('the tail steps are not built in this commit (they cannot run in the isolated runtime as written)')
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error)
    throw error
  } finally {
    fs.writeSync(record, `${JSON.stringify({
      expectedDate: args.expectedDate, wallClockDate: wallClock, root: places.root, steps, failure, finishedAt: new Date().toISOString(),
    }, null, 2)}\n`)
    fs.closeSync(record)
  }
}

main().catch((error) => {
  console.error('US weekly tail practice stopped:', error instanceof Error ? error.message : error)
  process.exit(1)
})
