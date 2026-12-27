// The update lock's heartbeat, and where the large-holder runs extend the lock. Runs in the isolated test runtime
// (its own temporary DB): the lock rows here are made by this test, not copied from a real run.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import { client } from '@/lib/db/client'
import {
  acquireExclusiveUpdateLock, acquireJpStockboardUpdateLock, acquireUpdateLock, acquireUsStockboardUpdateLock, getActiveUpdateLocks,
} from '@/lib/server/update-lock'

const lockRow2 = async () => (await client.execute({
  sql: 'SELECT status, owner FROM update_locks WHERE job_type = ?', args: ['stage_transitions'],
})).rows[0]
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

  // A late heartbeat goes on, as before this check: whether nobody looked at the lock meanwhile (a), or a cleanup set
  // it idle: another job's acquire of a lock that does not conflict with it (b, c: every acquire cleans the expired
  // leases of all jobs), or a status read (d: getActiveUpdateLocks cleans them; the freshness guard reads all locks
  // every 15 minutes).
  const late = async (take: () => Promise<{ release: () => Promise<void> } | void>, us = false) => {
    const job = (us ? await acquireUsStockboardUpdateLock('us_update_latest', 1) : await acquireExclusiveUpdateLock('stage_transitions', 1))!
    await new Promise((resolve) => setTimeout(resolve, 2_100))
    const other = await take()
    const outcome = await job.heartbeat().then(() => 'extended', (error: Error) => error.message)
    await other?.release()
    await job.release()
    return outcome
  }
  assert.equal(await late(async () => undefined), 'extended')
  // (b) The US daily update, isolated from the Japanese jobs, while the Japanese earnings refresh takes its lock.
  assert.equal(await late(async () => (await acquireJpStockboardUpdateLock('earnings_refresh', 60))!, true), 'extended')
  assert.equal(await late(async () => (await acquireUpdateLock('trigger_historical_worker', 60))!), 'extended')
  assert.equal(await late(async () => { await getActiveUpdateLocks() }), 'extended')
  // It is lost when a conflicting job took its own lock once the lease ran out (e: that acquire always cleans first),
  // also one that does not wait for this job (the US update), or when another run of the same job took the lock (f),
  // even when that run released it already (g).
  assert.equal(await late(async () => (await acquireExclusiveUpdateLock('sector_structure', 60))!), 'update_lock_lost:stage_transitions')
  assert.equal(await late(async () => (await acquireUsStockboardUpdateLock('us_update_latest', 60))!), 'update_lock_lost:stage_transitions')
  assert.equal(await late(async () => (await acquireExclusiveUpdateLock('stage_transitions', 60))!), 'update_lock_lost:stage_transitions')
  assert.equal(await late(async () => { await (await acquireExclusiveUpdateLock('stage_transitions', 60))!.release() }), 'update_lock_lost:stage_transitions')
  // (h) That run's lease ran out in turn and a cleanup set the row idle with no owner, while it still runs: the first
  // run stops, and the later one takes the row back at its own heartbeat.
  let later: Awaited<ReturnType<typeof acquireExclusiveUpdateLock>> = null
  assert.equal(await late(async () => {
    later = (await acquireExclusiveUpdateLock('stage_transitions', 1))!
    await new Promise((resolve) => setTimeout(resolve, 2_100))
    await getActiveUpdateLocks()
    assert.equal((await client.execute({ sql: 'SELECT owner FROM update_locks WHERE job_type = ?', args: ['stage_transitions'] })).rows[0]?.owner, null)
  }), 'update_lock_lost:stage_transitions')
  await later!.heartbeat()
  assert.equal((await lockRow2())?.owner, later!.owner)
  assert.equal((await lockRow2())?.status, 'running')
  await later!.release()
  // (i) A released handle is not brought back, even when a later claim got the same started_at (the same second)
  // and a cleanup set that claim idle.
  const done = (await acquireExclusiveUpdateLock('stage_transitions', 60))!
  const doneStart = (await client.execute({ sql: 'SELECT started_at FROM update_locks WHERE job_type = ?', args: ['stage_transitions'] })).rows[0]?.started_at
  await done.release()
  const next = (await acquireExclusiveUpdateLock('stage_transitions', 1))!
  await client.execute({ sql: 'UPDATE update_locks SET started_at = ? WHERE job_type = ?', args: [doneStart ?? null, 'stage_transitions'] })
  await new Promise((resolve) => setTimeout(resolve, 2_100))
  await getActiveUpdateLocks()
  await assert.rejects(done.heartbeat(), /update_lock_lost:stage_transitions/)
  await next.release()
  // (j) A row another run holds is never taken, even with the same started_at (a clock set back).
  const old = (await acquireExclusiveUpdateLock('stage_transitions', 1))!
  const oldStart = (await client.execute({ sql: 'SELECT started_at FROM update_locks WHERE job_type = ?', args: ['stage_transitions'] })).rows[0]?.started_at
  await new Promise((resolve) => setTimeout(resolve, 2_100))
  const holder = (await acquireExclusiveUpdateLock('stage_transitions', 60))!
  await client.execute({ sql: 'UPDATE update_locks SET started_at = ? WHERE job_type = ?', args: [oldStart ?? null, 'stage_transitions'] })
  await assert.rejects(old.heartbeat(), /update_lock_lost:stage_transitions/)
  assert.equal((await lockRow2())?.owner, holder.owner)
  await holder.release()
  // Taken back, the lock is held again: the conflicting job now waits.
  const back = (await acquireExclusiveUpdateLock('stage_transitions', 1))!
  await new Promise((resolve) => setTimeout(resolve, 2_100))
  await getActiveUpdateLocks()
  await back.heartbeat()
  assert.equal(await acquireExclusiveUpdateLock('sector_structure', 60), null, 'taken back: a conflicting job waits')
  assert.equal((await client.execute({ sql: 'SELECT owner FROM update_locks WHERE job_type = ?', args: ['stage_transitions'] })).rows[0]?.owner, back.owner)
  await back.release()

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
