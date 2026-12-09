// fast7 restart (2026-12-09): fast6 plus the full-history short labels and RL states taken as finished from the
// rebuild log (classic-log-evidence.py --fast7), and the RL policy scored from the last RL-state date only.
// Synthetic logs in a throwaway folder only.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const OPS = path.join(process.cwd(), 'ops', 'us-rebuild-20261127')

function command(plist: string): string {
  const json = execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path.join(OPS, plist)], { encoding: 'utf8' })
  return (JSON.parse(json) as { ProgramArguments: string[] }).ProgramArguments[2]
}

// fast7 = fast6 + the F1 exports (short labels/RL states kept, RL scored from 2026-11-19) + the F1+ exports (physics
// status evaluation over 420 days; walk-forward physics evaluation for 2025-2026 trained from 2024-01-01, the weekly window).
const fast6 = command('com.stockboard.us-rebuild-20261127-fast6.plist')
const fast7 = command('com.stockboard.us-rebuild-20261127-fast7.plist')
assert.equal(fast7, fast6.replace(' && npm run batch:weekly-optimize',
  ' && export US_FOUNDATION_SKIP_SHORT_LABELS=1 && export US_FOUNDATION_RL_START_DATE=2026-11-19'
  + ' && export US_FOUNDATION_STATUS_RECENT_DAYS=420 && export US_ML_PHYSICS_EVAL_TRAIN_START_DATE=2024-01-01'
  + ' && export US_ML_PHYSICS_EVAL_START_YEAR=2025 && export US_ML_PHYSICS_EVAL_END_YEAR=2026 && npm run batch:weekly-optimize'))

// The watchdog for the fast7 restart (ext5) is ext4 with only the deadline moved to Thursday 12/11 22:00.
function definition(plist: string): Record<string, unknown> {
  return JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path.join(OPS, plist)], { encoding: 'utf8' }))
}
const ext4 = definition('com.stockboard.us-rebuild-watchdog-20261127-ext4.plist') as { ProgramArguments: string[] }
const ext5 = definition('com.stockboard.us-rebuild-watchdog-20261127-ext5.plist') as { ProgramArguments: string[] }
assert.equal(ext4.ProgramArguments[2].match(/ 202612121200 /g)?.length, 1)
assert.deepEqual(ext5, { ...ext4, ProgramArguments: [ext4.ProgramArguments[0], ext4.ProgramArguments[1],
  ext4.ProgramArguments[2].replace(' 202612121200 ', ' 202612112200 ')] })

// The foundation keeps the short labels only on the rebuild-log path with forward_extrema kept (which already needs
// prices untouched), and passes the RL start date through; the job uses it only for the RL policy.
const foundation = fs.readFileSync(path.join(process.cwd(), 'scripts/ensure-us-adjusted-foundation.ts'), 'utf8')
assert.ok(foundation.includes("const keepShortLabels = shortLabelsSkipRequested && classicProof === 'rebuild-log' && keepForwardExtrema"))
assert.ok(foundation.includes("const keepForwardExtrema = process.env.US_FOUNDATION_SKIP_FORWARD_EXTREMA === '1' && pricesUntouchedThisRun"))
assert.ok(foundation.includes("US_ML_SKIP_SHORT_LABELS: keepShortLabels ? '1' : '0',"))
assert.ok(foundation.includes('US_ML_RL_START_DATE: rlStartDate,'))
assert.ok(foundation.includes("throw new Error('US_FOUNDATION_RL_START_DATE must be YYYY-MM-DD')"))
assert.ok(foundation.includes('scoring the RL policy from ${rlStartDate} only (US_FOUNDATION_RL_START_DATE)'))
// F1+: the foundation forces US_ML_STATUS_RECENT_DAYS, so its opt-in replaces that value only when set.
assert.ok(foundation.includes("US_ML_STATUS_RECENT_DAYS: statusRecentDays || physicsLabelRecentDays,"))
assert.ok(foundation.includes("throw new Error('US_FOUNDATION_STATUS_RECENT_DAYS must be a positive integer')"))
assert.ok(foundation.includes('evaluating physics statuses over the recent ${statusRecentDays} days (US_FOUNDATION_STATUS_RECENT_DAYS)'))
assert.equal(foundation.match(/US_ML_PHYSICS_EVAL_/g), null)
const job = fs.readFileSync(path.join(process.cwd(), 'scripts/run-us-ml-job.ts'), 'utf8')
// The walk-forward window comes from the job's existing settings, which nothing between the plist and the job overrides.
for (const name of ['TRAIN_START_DATE', 'START_YEAR', 'END_YEAR']) {
  assert.equal(job.match(new RegExp(`env\\.US_ML_PHYSICS_EVAL_${name} \\?\\? physicsEvalWindow\\.`, 'g'))?.length, 1, name)
}
assert.equal(job.match(/US_ML_RL_START_DATE/g)?.length, 1)
assert.ok(job.includes('ML_RL_START_DATE: env.US_ML_RL_START_DATE?.trim() || startDate,'))
// One switch skips both the label stage and the RL-state stage (unchanged).
assert.equal(job.match(/if \(env\.US_ML_SKIP_SHORT_LABELS === '1'\)/g)?.length, 2)

// The log evidence.
const H = 'horizons=5/10/20/40/60/90/200'
const RUN = '[weekly-optimization] START us-features-models: npm run batch:us-ml-weekly-efficient'
const models = [5, 10, 20, 40, 60, 90, 200].flatMap((h) => ['up', 'down'].map((d) => `ml train horizon=${h} direction=${d}: rows=100 cutoff=2026-11-19 acc=0.6`))
const classicRun = [
  RUN,
  'batch:ml-features chunk 1/2: A..B (checkpoint complete, skipped)',
  `ml labels start: ${H}, tickers=all, start=-, requested_start=-, recent_start=-, end=-, recent_days=-, chunk_days=365, incremental_upsert=off, changed_only=off`,
  `ml labels chunk 1 done: ${H}, start=1962-01-02, end=1963-01-01`,
  `ml labels chunk 2 done: ${H}, start=2025-12-17, end=2026-11-19`,
  `ml labels synced: ${H}, start=-, end=-, recent_days=-, chunks=2`,
  '> stock-dashboard@0.1.0 batch:ml-train',
  `ml train: version=202612040644, mode=all_paged, label_source=extrema, limit=all, per_year=5000, page_dates=20, start=1900-01-01, end=auto, ${H}`,
  'ml train multi epoch=3/3: page=823/823, rows=[5:1]',
  'ml train multi evaluate: page=823/823, rows=[5:1]',
  ...models,
  '> stock-dashboard@0.1.0 batch:ml-candidates',
  'ml candidates 2026-11-27: up=80, down=80, rows=11508, horizon=40',
  'US ML step failed: batch:ml-physics-features',
]
const head = `ml short labels start: ${H}, tickers=all, start=1900-01-01, requested_start=1900-01-01, recent_start=-, end=-, recent_days=-, `
const fast6Run = [
  '[weekly-optimization] START jp-features-models: npm run batch:ml-learning-daily',
  RUN,
  'US adjusted foundation: keeping the finished Classic labels of this shadow (proven by the rebuild log)',
  'US adjusted foundation: keeping the finished Classic training of this shadow (proven by the rebuild log)',
  'batch:ml-features chunk 1/2: A..B (checkpoint complete, skipped)',
  '> stock-dashboard@0.1.0 batch:ml-short-labels',
  `${head}label_chunk_days=365, rl_chunk_days=90, skip_labels=0, rl_states=off`,
  `ml short labels chunk 1 done: ${H}, start=1962-01-02, end=1963-01-01`,
  `ml short labels chunk 2 done: ${H}, start=1963-01-02, end=2026-11-19`,
  `ml short labels synced: ${H}, start=1900-01-01, end=-, recent_days=-, label_chunks=2, rl_states=off`,
  '> stock-dashboard@0.1.0 batch:ml-physics-train',
  '> stock-dashboard@0.1.0 batch:ml-short-labels',
  `${head}label_chunk_days=30, rl_chunk_days=90, skip_labels=1, rl_states=on`,
  `ml short labels: label sync skipped, using existing labels for ${H}`,
  `ml short rl states chunk 1 start: ${H}, start=1962-01-02, end=1962-04-01`,
  `ml short rl states chunk 1 done: ${H}, start=1962-01-02, end=1962-04-01`,
  `ml short rl states chunk 2 done: ${H}, start=1962-04-02, end=2026-11-19`,
  `ml short rl states synced: ${H}, chunks=2`,
  `ml short labels synced: ${H}, start=1900-01-01, end=-, recent_days=-, label_chunks=-, rl_states=on`,
  '> stock-dashboard@0.1.0 batch:ml-rl-policy',
  '[weekly-optimization] received SIGTERM; stopping every step process',
  '[weekly-optimization] START us-features-models-rollback-batch:ml-candidates: npm run batch:ml-candidates',
]
const good = ['older run', ...classicRun, ...fast6Run]
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stockboard-fast7-log-'))
function evidence(lines: string[], fast7Args = true): { status: number | null; out: string } {
  const file = path.join(directory, 'log')
  fs.writeFileSync(file, lines.join('\n') + '\n')
  const args = ['-I', path.join(OPS, 'classic-log-evidence.py'), file, '202612040644', '823', '2026-11-19',
    ...(fast7Args ? ['--fast7', '1962-01-02', '2026-11-19', '2', '2'] : [])]
  const result = spawnSync('/usr/bin/python3', args, { encoding: 'utf8' })
  return { status: result.status, out: result.stdout + result.stderr }
}
try {
  assert.deepEqual(evidence(good), {
    status: 0,
    out: 'FAST7_LOG_OK version=202612040644 pages=823/823 labels_end=2026-11-19 short=1962-01-02..2026-11-19 label_chunks=2 rl_chunks=2\n',
  })
  // Without --fast7 the fast6 skip lines still stop the restart (fast6 cannot be reused).
  const plain = evidence(good, false)
  assert.equal(plain.status, 1)
  assert.match(plain.out, /already holds the shadow proof result/)
  const without = (pattern: RegExp) => good.filter((line) => !pattern.test(line))
  const insertBefore = (pattern: RegExp, line: string) => { const i = good.findIndex((l) => pattern.test(l)); return [...good.slice(0, i), line, ...good.slice(i)] }
  const bad: Array<[string, string[], RegExp]> = [
    ['the shadow proof said proven', [...good, 'US adjusted foundation: keeping the finished Classic labels of this shadow (proven)'], /already holds the shadow proof result/],
    ['the shadow proof said not proven', [...good, 'US adjusted foundation: Classic steps not proven finished: x'], /already holds the shadow proof result/],
    ['a short label chunk missing', without(/^ml short labels chunk 1 done/), /label chunks are not 1\.\.2/],
    ['a gap between label chunks', good.map((l) => l.replace(`labels chunk 2 done: ${H}, start=1963-01-02`, `labels chunk 2 done: ${H}, start=1963-01-05`)), /label chunks are not 1\.\.2 .* without gaps/],
    ['labels start later', good.map((l) => l.replace(`labels chunk 1 done: ${H}, start=1962-01-02`, `labels chunk 1 done: ${H}, start=1990-01-02`)), /label chunks are not 1\.\.2 .* without gaps/],
    ['a gap between RL chunks', good.map((l) => l.replace(`states chunk 2 done: ${H}, start=1962-04-02`, `states chunk 2 done: ${H}, start=1970-01-01`)), /RL-state chunks are not 1\.\.2 .* without gaps/],
    ['other label chunk size', good.map((l) => l.replace('label_chunk_days=365, rl_chunk_days=90, skip_labels=0', 'label_chunk_days=30, rl_chunk_days=90, skip_labels=0')), /exactly the full-history label step/],
    ['other RL chunk size', good.map((l) => l.replace('rl_chunk_days=90, skip_labels=1', 'rl_chunk_days=7, skip_labels=1')), /exactly the full-history label step/],
    ['prices seeded after the labels', [...good, 'US adjusted foundation: seeded shadow from current adjusted analytics baseline (2026-11-27)'], /touches prices or forward_extrema after the label step/],
    ['prices copied after the labels', [...good, '> stock-dashboard@0.1.0 batch:us-analytics-db'], /touches prices or forward_extrema after the label step/],
    ['forward_extrema not kept after the labels', [...good, 'US adjusted foundation: ignoring the opt-in skip of forward_extrema: this run seeded or copied prices'], /touches prices or forward_extrema after the label step/],
    ['a changed fast6 line', good.map((l) => l.replace('Classic labels of this shadow (proven by the rebuild log)', 'Classic labels of this shadow (proven by the rebuild log) again')), /already holds the shadow proof result/],
    ['fast6 skip lines missing in the run', without(/Classic training of this shadow \(proven by the rebuild log\)$/), /did not take the Classic steps from the rebuild log/],
    ['labels synced fewer chunks', good.map((l) => l.replace('label_chunks=2, rl_states=off', 'label_chunks=1, rl_states=off')), /did not sync 2 chunks before the RL-state step/],
    ['labels end early', good.map((l) => l.replace(`labels chunk 2 done: ${H}, start=1963-01-02, end=2026-11-19`, `labels chunk 2 done: ${H}, start=1963-01-02, end=2026-10-19`)), /label chunks are not 1\.\.2 .* without gaps/],
    ['an RL chunk missing', without(/^ml short rl states chunk 1 done/), /RL-state chunks are not 1\.\.2/],
    ['RL states synced fewer chunks', good.map((l) => l.replace(`ml short rl states synced: ${H}, chunks=2`, `ml short rl states synced: ${H}, chunks=1`)), /RL-state step did not sync 2 chunks/],
    ['RL step not closed', without(/rl_states=on$/).concat(`${head}label_chunk_days=30, rl_chunk_days=90, skip_labels=1, rl_states=on`), /exactly the full-history label step and then the RL-state step|did not sync 2 chunks and close/],
    ['a third short-label run', [...good, `${head}label_chunk_days=365, rl_chunk_days=90, skip_labels=0, rl_states=off`], /exactly the full-history label step/],
    ['labels with a recent window', good.map((l) => l.replace('recent_days=-, label_chunk_days=365', 'recent_days=420, label_chunk_days=365')), /exactly the full-history label step/],
    ['RL states without skipping labels', good.map((l) => l.replace('skip_labels=1, rl_states=on', 'skip_labels=0, rl_states=on')), /exactly the full-history label step/],
    ['forward_extrema rewritten after', [...good, '> stock-dashboard@0.1.0 batch:forward-extrema:ml'], /touches prices or forward_extrema after the label step/],
    ['RL step in another run', insertBefore(/skip_labels=1, rl_states=on$/, '[weekly-optimization] START us-features-models-rollback-batch:x'), /did not sync 2 chunks and close in that run/],
  ]
  for (const [name, lines, reason] of bad) {
    const result = evidence(lines)
    assert.equal(result.status, 1, name)
    assert.match(result.out, /^CLASSIC_LOG_MISSING: /, name)
    assert.match(result.out, reason, name)
  }
  // Wrong arguments are refused.
  const wrong = spawnSync('/usr/bin/python3', ['-I', path.join(OPS, 'classic-log-evidence.py'), 'x', '1', '2', '3', '--fast7', 'a'], { encoding: 'utf8' })
  assert.notEqual(wrong.status, 0)
} finally {
  fs.rmSync(directory, { recursive: true, force: true })
}
console.log('us rebuild fast7: ok')
