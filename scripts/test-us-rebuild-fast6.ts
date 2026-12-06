// fast6 restart (2026-12-07): the Classic labels/training are taken as finished from the rebuild log, which the restart
// block checks with ops/us-rebuild-20261127/classic-log-evidence.py. Synthetic logs in a throwaway folder only.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { classicProofSource, classicSkipPlan, keptClassicSteps } from '@/lib/ml/us-rebuild-finished-steps'

const OPS = path.join(process.cwd(), 'ops', 'us-rebuild-20261127')

function command(plist: string): string {
  const json = execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path.join(OPS, plist)], { encoding: 'utf8' })
  return (JSON.parse(json) as { ProgramArguments: string[] }).ProgramArguments[2]
}

// The switch: unset keeps the shadow proof; only the exact value turns it off.
assert.equal(classicProofSource({}), 'shadow')
assert.equal(classicProofSource({ US_FOUNDATION_CLASSIC_PROOF: '' }), 'shadow')
assert.equal(classicProofSource({ US_FOUNDATION_CLASSIC_PROOF: ' rebuild-log ' }), 'rebuild-log')
for (const bad of ['1', 'log', 'Rebuild-Log']) {
  assert.throws(() => classicProofSource({ US_FOUNDATION_CLASSIC_PROOF: bad }), /unset or rebuild-log/)
}

// The decision: rebuild-log only with a skip asked, prices untouched and forward_extrema kept; otherwise as before.
for (const labelsRequested of [false, true]) {
  for (const trainRequested of [false, true]) {
    for (const pricesUntouched of [false, true]) {
      for (const keepExtrema of [false, true]) {
        for (const source of ['shadow', 'rebuild-log'] as const) {
          const plan = classicSkipPlan({ labelsRequested, trainRequested, pricesUntouched, keepExtrema, source })
          const expected = !labelsRequested && !trainRequested ? 'redo'
            : !pricesUntouched || !keepExtrema ? 'ignored'
            : source === 'rebuild-log' ? 'rebuild-log' : 'shadow-proof'
          assert.equal(plan, expected, JSON.stringify({ labelsRequested, trainRequested, pricesUntouched, keepExtrema, source }))
        }
      }
    }
  }
}
// Training is kept only with the labels, and only what was asked and finished.
assert.deepEqual(keptClassicSteps(true, true, { labels: true, train: true }), { labels: true, train: true })
assert.deepEqual(keptClassicSteps(false, true, { labels: true, train: true }), { labels: false, train: false })
assert.deepEqual(keptClassicSteps(true, false, { labels: true, train: true }), { labels: true, train: false })
assert.deepEqual(keptClassicSteps(true, true, { labels: false, train: true }), { labels: false, train: false })
assert.deepEqual(keptClassicSteps(true, true, { labels: true, train: false }), { labels: true, train: false })
// The foundation uses them: the shadow proof is still the only other way to keep the steps.
const foundation = fs.readFileSync(path.join(process.cwd(), 'scripts/ensure-us-adjusted-foundation.ts'), 'utf8')
assert.ok(foundation.includes('pricesUntouched: pricesUntouchedThisRun,\n      keepExtrema: keepForwardExtrema,\n      source: classicProof,'))
assert.ok(foundation.includes("keptClassicSteps(labelsSkipRequested, trainSkipRequested, { labels: true, train: true })"))
assert.ok(foundation.includes("} else if (classicPlan === 'shadow-proof') {"))
assert.ok(foundation.includes('keptClassicSteps(labelsSkipRequested, trainSkipRequested, proof)'))
assert.equal(foundation.match(/keepClassic(Labels|Train) = (?!false)/g)?.length ?? 0, 0)

// fast6 = fast5 + one export.
const fast5 = command('com.stockboard.us-rebuild-20261127-fast5.plist')
const fast6 = command('com.stockboard.us-rebuild-20261127-fast6.plist')
assert.equal(fast6, fast5.replace(' && npm run batch:weekly-optimize', ' && export US_FOUNDATION_CLASSIC_PROOF=rebuild-log && npm run batch:weekly-optimize'))

// The log evidence.
const H = 'horizons=5/10/20/40/60/90/200'
const RUN = '[weekly-optimization] START us-features-models: npm run batch:us-ml-weekly-efficient'
const models = [5, 10, 20, 40, 60, 90, 200].flatMap((h) => ['up', 'down'].map((d) => `ml train horizon=${h} direction=${d}: rows=100 cutoff=2026-11-19 acc=0.6`))
function run(features: string[] = ['batch:ml-features chunk 1/2: A..B (checkpoint complete, skipped)', 'batch:ml-features chunk 2/2: C..D']): string[] {
  return [
    RUN,
    ...features,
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
}
const next = ['[weekly-optimization] START us-features-models-rollback-batch:ml-candidates: npm run batch:ml-candidates', RUN,
  'batch:ml-features chunk 1/2: A..B (checkpoint complete, skipped)', 'batch:ml-features chunk 2/2: C..D (checkpoint complete, skipped)']
const good = ['older run', RUN, 'ml labels start: other', ...run(), ...next]
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stockboard-classic-log-'))
function evidence(lines: string[]): { status: number | null; out: string } {
  const file = path.join(directory, 'log')
  fs.writeFileSync(file, lines.join('\n') + '\n')
  const result = spawnSync('/usr/bin/python3', ['-I', path.join(OPS, 'classic-log-evidence.py'), file, '202612040644', '823', '2026-11-19'], { encoding: 'utf8' })
  return { status: result.status, out: result.stdout + result.stderr }
}
try {
  assert.deepEqual(evidence(good), { status: 0, out: 'CLASSIC_LOG_OK version=202612040644 pages=823/823 labels_end=2026-11-19\n' })
  const without = (pattern: RegExp) => good.filter((line) => !pattern.test(line))
  const replaced = (from: string, to: string) => good.map((line) => (line === from ? to : line))
  const bad: Array<[string, string[], RegExp]> = [
    ['a label chunk missing', without(/^ml labels chunk 1 done/), /chunks done 2, not 1\.\.2 once each in order/],
    ['labels not synced', without(/^ml labels synced/), /labels: not one/],
    ['labels incremental', good.map((l) => l.replace('incremental_upsert=off', 'incremental_upsert=on')), /labels: not one/],
    ['labels end early', good.map((l) => l.replace('end=2026-11-19', 'end=2026-10-19')), /last chunk ends 2026-10-19/],
    ['one model missing', without(/horizon=200 direction=down/), /13 model lines/],
    ['two sets of models', [...good, ...models], /28 model lines/],
    ['epoch short', good.map((l) => l.replace('epoch=3/3: page=823/823', 'epoch=3/3: page=822/823')), /epoch=3\/3 did not reach/],
    ['evaluate missing', without(/multi evaluate/), /evaluate did not reach/],
    ['other version', good.map((l) => l.replace('version=202612040644', 'version=202612040645')), /not one full-history training start/],
    ['no candidates', without(/batch:ml-candidates$/), /candidates step did not start/],
    ['candidates only in the next run', [...without(/^> stock-dashboard@0\.1\.0 batch:ml-candidates$|^ml candidates /), ...next.slice(0, 1), '> stock-dashboard@0.1.0 batch:ml-candidates', 'ml candidates 2026-11-27: up=1'], /candidates step did not start/],
    ['labels rerun later', [...good, 'ml labels start: again'], /starts labels or training again/],
    ['training rerun later', [...good, 'ml train: version=2'], /starts labels or training again/],
    ['feature chunk ran later', replaced('batch:ml-features chunk 2/2: C..D (checkpoint complete, skipped)', 'batch:ml-features chunk 2/2: C..D'), /runs a feature chunk after the label step/],
    ['training not launched through npm', without(/batch:ml-train$/), /0 npm launches of batch:ml-train/],
    ['training launched twice', (() => { const i = good.indexOf('> stock-dashboard@0.1.0 batch:ml-train'); return [...good.slice(0, i), good[i], ...good.slice(i)] })(), /2 npm launches of batch:ml-train/],
    ['labels changed only', good.map((l) => l.replace('changed_only=off', 'changed_only=on')), /labels: not one/],
    ['labels with a start date', good.map((l) => l.replace('tickers=all, start=-,', 'tickers=all, start=2020-01-01,')), /labels: not one/],
    ['a label chunk twice', (() => { const i = good.findIndex((l) => l.startsWith('ml labels chunk 1 done')); return [...good.slice(0, i + 1), good[i], ...good.slice(i + 1)] })(), /not 1\.\.2 once each in order/],
    ['label chunks out of order', (() => { const a = good.findIndex((l) => l.startsWith('ml labels chunk 1 done')); const g = [...good]; [g[a], g[a + 1]] = [g[a + 1], g[a]]; return g })(), /not 1\.\.2 once each in order/],
    ['labels started again in the run', (() => { const i = good.findIndex((l) => l.startsWith('ml train multi epoch')); return [...good.slice(0, i), good.find((l) => l.startsWith('ml labels start:'))!, ...good.slice(i)] })(), /starts labels or training again/],
    ['training started again in the run', (() => { const i = good.findIndex((l) => l.startsWith('ml train multi evaluate')); return [...good.slice(0, i), 'ml train: version=202612040700, mode=all_paged', ...good.slice(i)] })(), /starts labels or training again/],
    ['features run directly later', [...good, '> stock-dashboard@0.1.0 batch:ml-features'], /runs batch:ml-features after the label step/],
    ['labels run directly later', [...good, '> stock-dashboard@0.1.0 batch:ml-labels'], /runs batch:ml-labels after the label step/],
    ['the shadow proof said not proven', [...good, 'US adjusted foundation: Classic steps not proven finished: labels:h5:1/2 keys'], /already holds the shadow proof result/],
    ['the shadow proof said proven', [...good, 'US adjusted foundation: keeping the finished Classic labels of this shadow (proven)'], /already holds the shadow proof result/],
    ['models split across runs', (() => { const i = good.indexOf(models[7]); return [...good.slice(0, i), '[weekly-optimization] START other', ...good.slice(i)] })(), /not all in one run/],
  ]
  for (const [name, lines, reason] of bad) {
    const result = evidence(lines)
    assert.equal(result.status, 1, name)
    assert.match(result.out, /^CLASSIC_LOG_MISSING: /, name)
    assert.match(result.out, reason, name)
  }
} finally {
  fs.rmSync(directory, { recursive: true, force: true })
}
console.log('us rebuild fast6: ok')
