import assert from 'node:assert/strict'
import {
  decideJQuantsLegacyAdjustment,
  hasJQuantsCorporateAction,
  isLikelyJQuantsCorporateActionBoundary,
  shouldApplyJQuantsLegacyAdjustment,
} from '@/lib/jquants'

assert.equal(hasJQuantsCorporateAction(1), false)
assert.equal(hasJQuantsCorporateAction(null), false)
assert.equal(hasJQuantsCorporateAction(undefined), false)
assert.equal(hasJQuantsCorporateAction(Number.NaN), false)
assert.equal(hasJQuantsCorporateAction(0.1), true)
assert.equal(hasJQuantsCorporateAction(2), true)

assert.equal(isLikelyJQuantsCorporateActionBoundary({
  previousDate: '2026-06-26',
  currentDate: '2026-06-29',
  previousClose: 14_370,
  currentClose: 1_887,
}), true)
assert.equal(isLikelyJQuantsCorporateActionBoundary({
  previousDate: '2026-06-26',
  currentDate: '2026-06-29',
  previousClose: 8_520,
  currentClose: 2_772,
}), true)
assert.equal(isLikelyJQuantsCorporateActionBoundary({
  previousDate: '2026-06-26',
  currentDate: '2026-06-29',
  previousClose: 1_556,
  currentClose: 791,
}), true)
assert.equal(isLikelyJQuantsCorporateActionBoundary({
  previousDate: '2026-06-26',
  currentDate: '2026-06-29',
  previousClose: 1_000,
  currentClose: 820,
}), false)
assert.equal(isLikelyJQuantsCorporateActionBoundary({
  previousDate: '2026-05-01',
  currentDate: '2026-06-29',
  previousClose: 1_000,
  currentClose: 500,
}), false)

assert.equal(shouldApplyJQuantsLegacyAdjustment({
  adjustmentFactor: 0.1,
  adjustedProviderStartClose: 268,
  existingProviderStartClose: 2680,
  legacyLastClose: 2670,
}), true)
assert.equal(shouldApplyJQuantsLegacyAdjustment({
  adjustmentFactor: 0.1,
  adjustedProviderStartClose: 268,
  existingProviderStartClose: 268,
  legacyLastClose: 2670,
}), true)
assert.equal(shouldApplyJQuantsLegacyAdjustment({
  adjustmentFactor: 0.1,
  adjustedProviderStartClose: 268,
  existingProviderStartClose: 268,
  legacyLastClose: 267,
}), false)
assert.equal(shouldApplyJQuantsLegacyAdjustment({
  adjustmentFactor: 1,
  adjustedProviderStartClose: 268,
  existingProviderStartClose: 2680,
  legacyLastClose: 2670,
}), false)

// Decide before writing a full-history refetch. The range start is whatever the refetch returns first
// (the 10-year window moves every day); here it is day 0 of a 20-day series.
type Row = { date: string; close: number }
const dates = Array.from({ length: 20 }, (_, i) => `2016-12-${String(i + 1).padStart(2, '0')}`)
const rows = (closes: number[]): Row[] => closes.map((close, i) => ({ date: dates[i], close }))
const flat = (base: number) => dates.map((_, i) => base + i)
const decide = (adjustmentFactor: number | null, fresh: Row[], stored: Row[], legacyCloses: number[]) =>
  decideJQuantsLegacyAdjustment({
    adjustmentFactor, freshRows: fresh, storedCloses: new Map(stored.map((r) => [r.date, r.close])), legacyCloses,
  })
const hold = (reason: string) => ({ action: 'hold', reason })
const scale = (closes: number[], by: number) => closes.map((c) => c * by)
const stored = flat(1_010) // stored first days of the range
const legacy = [1_000, 1_002, 998, 1_001, 999] // stored closes before the range, newest first

// No rows before the range (listed later): nothing to adjust.
assert.deepEqual(decide(null, rows(stored), [], []), { action: 'write' })
// Confirmed factor: the refetch rescales the stored range by exactly the factor.
assert.deepEqual(decide(0.1, rows(scale(stored, 0.1)), rows(stored), legacy), { action: 'adjust', factor: 0.1 })
// A boundary candidate that is not a split: the refetch returns the stored values, so write as is.
assert.deepEqual(decide(null, rows(stored), rows(stored), legacy), { action: 'write' })
// Already adjusted by an earlier run: nothing rescales and the boundary is continuous.
assert.deepEqual(decide(0.1, rows(scale(stored, 0.1)), rows(scale(stored, 0.1)), scale(legacy, 0.1)), { action: 'write' })
// An earlier refetch left the older rows unadjusted (large factor, unambiguous): adjust them now.
assert.deepEqual(decide(0.1, rows(scale(stored, 0.1)), rows(scale(stored, 0.1)), legacy), { action: 'adjust', factor: 0.1 })
// Factor unknown, or known but not matching, while the refetch rescales the range: hold.
assert.deepEqual(decide(null, rows(scale(stored, 0.1)), rows(stored), legacy), hold('factor_unknown'))
assert.deepEqual(decide(1, rows(scale(stored, 0.1)), rows(stored), legacy), hold('factor_unknown'))
assert.deepEqual(decide(0.5, rows(scale(stored, 0.1)), rows(stored), legacy), hold('values_do_not_connect'))
// Too few stored days overlapping the refetch (fewer than 10): hold rather than guess.
assert.deepEqual(decide(null, rows(stored), rows(stored).slice(0, 9), legacy), hold('too_few_overlapping_days'))
assert.deepEqual(decide(0.1, rows(scale(stored, 0.1)), [], legacy), hold('too_few_overlapping_days'))
// Unusable closes are not counted as overlap.
assert.deepEqual(decide(null, rows(stored.map((c, i) => (i < 11 ? 0 : c))), rows(stored), legacy), hold('too_few_overlapping_days'))

// Small splits, a reverse split, and a large move on the split day must never be written as is.
// A refetch after a split of 1:s returns the whole range divided by s; J-Quants' factor is 1/s.
for (const shares of [1.1, 1.2, 1.25, 1.5, 0.1]) {
  const factor = 1 / shares
  const fresh = rows(scale(stored, factor))
  assert.deepEqual(decide(factor, fresh, rows(stored), legacy), { action: 'adjust', factor }, `1:${shares} known`)
  assert.deepEqual(decide(null, fresh, rows(stored), legacy), hold('factor_unknown'), `1:${shares} unknown`)
  // An earlier refetch already wrote the rescaled range but left the older rows: never write as is
  // while the factor is known (small factors cannot be told from a one-day move, so they are held).
  assert.notDeepEqual(decide(factor, fresh, fresh, legacy), { action: 'write' }, `1:${shares} leftover`)
}
// A 1:1.1 split on a day the market also fell 8%: the decision reads only the start of the range,
// not the split day, so the result is the same.
assert.deepEqual(decide(1 / 1.1, rows(scale(stored, 1 / 1.1)), rows(stored), legacy), { action: 'adjust', factor: 1 / 1.1 })

// The first day of the range was a suspended day (no refetched close, the stored row carried the
// previous close): the median of the other days still decides.
const suspended = rows(scale(stored, 1 / 1.1)).map((r, i) => (i === 0 ? { ...r, close: Number.NaN } : r))
assert.deepEqual(decide(1 / 1.1, suspended, rows(stored), legacy), { action: 'adjust', factor: 1 / 1.1 })
assert.deepEqual(decide(null, rows(stored).slice(1), rows(stored), legacy), { action: 'write' })
// One broken stored value (10 times too large) inside the overlap does not change the decision.
const broken = rows(stored.map((c, i) => (i === 3 ? c * 10 : c)))
assert.deepEqual(decide(null, rows(stored), broken, legacy), { action: 'write' })
assert.deepEqual(decide(1 / 1.1, rows(scale(stored, 1 / 1.1)), broken, legacy), { action: 'adjust', factor: 1 / 1.1 })
assert.deepEqual(decide(null, rows(scale(stored, 1 / 1.1)), broken, legacy), hold('factor_unknown'))

// A very low price rounded to 0.1 yen: single days can be off by several percent, the median is not.
const cheap = dates.map((_, i) => Math.round((0.5 + i * 0.1) * 10) / 10)
const cheapFresh = cheap.map((c) => Math.round((c / 1.1) * 10) / 10)
assert.ok(cheap.some((c, i) => Math.abs(Math.log(cheapFresh[i] / c / (1 / 1.1))) > Math.log(1.03)))
assert.deepEqual(decide(1 / 1.1, rows(cheapFresh), rows(cheap), [0.5, 0.5, 0.5, 0.5, 0.5]), { action: 'adjust', factor: 1 / 1.1 })

console.log('J-Quants adjustment detection tests passed')
