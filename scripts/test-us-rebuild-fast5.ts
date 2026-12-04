// fast5 restart (2026-12-05): the larger heap reaches only the physics feature children, and the new plists differ
// from fast4 / ext3 by exactly one setting. Reads files in this worktree only.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { withMemoryGuardEnv, withPhysicsHeap } from '@/lib/system/memory-guard'

const OPS = path.join(process.cwd(), 'ops', 'us-rebuild-20261127')

function command(plist: string): string {
  const json = execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path.join(OPS, plist)], { encoding: 'utf8' })
  return (JSON.parse(json) as { ProgramArguments: string[] }).ProgramArguments[2]
}

// Not set: unchanged (every normal run).
assert.deepEqual(withPhysicsHeap({ NODE_OPTIONS: '--max-old-space-size=3072' }), { NODE_OPTIONS: '--max-old-space-size=3072' })
// Set: replaces the inherited limit, keeps other options; the memory guard then keeps it for the child.
const physics = withPhysicsHeap({ US_ML_PHYSICS_MAX_OLD_SPACE_MB: '8192', NODE_OPTIONS: '--trace-warnings --max-old-space-size=3072' })
assert.equal(physics.NODE_OPTIONS, '--trace-warnings --max-old-space-size=8192')
assert.equal(withMemoryGuardEnv(physics).NODE_OPTIONS, '--trace-warnings --max-old-space-size=8192')
const noOptions: Record<string, string | undefined> = { US_ML_PHYSICS_MAX_OLD_SPACE_MB: '8192' }
assert.equal(withPhysicsHeap(noOptions).NODE_OPTIONS, '--max-old-space-size=8192')
for (const bad of ['8 GB', '512', '20000', '8192.5']) {
  assert.throws(() => withPhysicsHeap({ US_ML_PHYSICS_MAX_OLD_SPACE_MB: bad }), /between 1024 and 12288/)
}

// Only the physics chunk children receive it; the checkpoint signature also covers the sector-context helper.
const job = fs.readFileSync(path.join(process.cwd(), 'scripts/run-us-ml-job.ts'), 'utf8')
assert.equal(job.match(/withPhysicsHeap\(/g)?.length, 1)
assert.ok(job.includes("const physicsEnv = withPhysicsHeap(deferPhysicsIndexes ? { ...env, SKIP_SCHEMA_ENSURE: '1' } : env)"))
assert.ok(job.includes("await runFeatureJobInTickerChunks('batch:ml-physics-features', physicsEnv, {"))
assert.ok(job.includes("path.join(process.cwd(), 'lib', 'ml', 'physics-sector-context.ts')"))

// fast5 = fast4 + one export; ext4 = ext3 with the deadline moved to 12/12 12:00.
const fast4 = command('com.stockboard.us-rebuild-20261127-fast4.plist')
const fast5 = command('com.stockboard.us-rebuild-20261127-fast5.plist')
assert.equal(fast5, fast4.replace(' && npm run batch:weekly-optimize', ' && export US_ML_PHYSICS_MAX_OLD_SPACE_MB=8192 && npm run batch:weekly-optimize'))
assert.ok(!fast5.includes('NODE_OPTIONS'))
const ext3 = command('com.stockboard.us-rebuild-watchdog-20261127-ext3.plist')
const ext4 = command('com.stockboard.us-rebuild-watchdog-20261127-ext4.plist')
assert.equal(ext4, ext3.replace(' 202612082200 ', ' 202612121200 '))
assert.notEqual(ext4, ext3)
console.log('us rebuild fast5: ok')
