// The update lock's heartbeat, and where the large-holder runs extend the lock. Runs in the isolated test runtime
// (its own temporary DB): the lock rows here are made by this test, not copied from a real run.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import { client } from '@/lib/db/client'
import { acquireExclusiveUpdateLock } from '@/lib/server/update-lock'

const lockRow = async () => (await client.execute({
  sql: 'SELECT status, owner FROM update_locks WHERE job_type = ?', args: ['large_holder_daily'],
})).rows[0]

async function main() {
  // A lease of 1 second runs out; another job then takes the lock, as one would after a long step with no heartbeat.
  const first = await acquireExclusiveUpdateLock('large_holder_daily', 1)
  assert.ok(first)
  await first.heartbeat()
  assert.equal(await acquireExclusiveUpdateLock('large_holder_daily', 1), null, 'held: no one else takes it')
  await new Promise((resolve) => setTimeout(resolve, 2_100))
  const second = await acquireExclusiveUpdateLock('large_holder_daily', 60)
  assert.ok(second, 'after the lease ran out another job takes the lock')
  assert.notEqual(second.owner, first.owner)

  // The job that lost the lock is told so at its next heartbeat, rather than going on beside the new holder.
  await assert.rejects(first.heartbeat(), /update_lock_lost:large_holder_daily/)
  await second.heartbeat()
  // Its release leaves the new holder's lock as it is.
  await first.release()
  assert.equal((await lockRow())?.owner, second.owner)
  assert.equal((await lockRow())?.status, 'running')
  await second.release()
  assert.equal((await lockRow())?.status, 'idle')
  await assert.rejects(second.heartbeat(), /update_lock_lost/, 'a released lock is not extended')

  // The large-holder runs extend the lock after every child, and after a backfill part's lists are read. The
  // parent's connection stays closed while a child runs, so a child (at most 120 minutes) always starts with a
  // fresh lease of 3 hours. The script runs on import, so this reads its source.
  const operations = fs.readFileSync(path.join(process.cwd(), 'scripts/run-large-holder-operations.ts'), 'utf8')
  const childBody = operations.slice(operations.indexOf('async function child('), operations.indexOf('function finalJson'))
  assert.match(childBody, /else lock\.heartbeat\(\)\.then\(\(\) => resolve\(stdout\), reject\)/)
  assert.equal((childBody.match(/resolve\(/g) ?? []).length, 1, 'a child resolves only after the heartbeat')
  assert.match(childBody, /Math\.min\(120,/)
  assert.match(operations, /acquireExclusiveUpdateLock\('large_holder_daily', 3 \* 60 \* 60\)/)
  const calls = [...operations.matchAll(/await child\(([\s\S]*?)\)\)?\n/g)].map((match) => match[1])
  assert.equal(calls.length, 5)
  for (const call of calls) assert.match(call, /, lock\)?$/, `every child is given the lock: ${call.slice(0, 60)}`)
  assert.match(operations, /const source = await discover\(cursor, end\)\n.*\n {4}await lock\.heartbeat\(\)/)
  // The daily update's ML step keeps going past its own failures, but not past a lost lock.
  const updateLatest = fs.readFileSync(path.join(process.cwd(), 'scripts/update-latest.ts'), 'utf8')
  assert.match(updateLatest, /\} catch \(err\) \{\n(?:\s*\/\/.*\n)+\s*if \(\/update_lock_lost:\/\.test\(errorMessage\(err\)\)\) throw err\n\s*await lock\.heartbeat\(\)\n\s*const mlError = `daily-ml:/)
  console.log(JSON.stringify({ ok: true }))
}

main().then(() => process.exit(0), (error) => { console.error(error); process.exit(1) })
