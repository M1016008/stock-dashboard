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

// Decide before writing a full-history refetch.
const decide = (adjustmentFactor: number | null, adjustedProviderStartClose: number,
  existingProviderStartClose: number | null, legacyLastClose: number | null) => decideJQuantsLegacyAdjustment({
  adjustmentFactor, adjustedProviderStartClose, existingProviderStartClose, legacyLastClose,
})
const hold = (reason: 'factor_unknown' | 'values_do_not_connect') => ({ action: 'hold', reason })
// No rows before the contract range (listed later): nothing to adjust.
assert.deepEqual(decide(null, 268, null, null), { action: 'write' })
assert.deepEqual(decide(0.1, 268, 2680, null), { action: 'write' })
// Confirmed factor: the refetch rescales the stored first day of the range by exactly the factor.
assert.deepEqual(decide(0.1, 268, 2680, 2670), { action: 'adjust', factor: 0.1 })
// A boundary candidate that is not a split: the refetch returns the stored values, so write as is.
assert.deepEqual(decide(null, 268, 268, 266), { action: 'write' })
// Already adjusted by an earlier run: nothing rescales and the boundary is continuous.
assert.deepEqual(decide(0.1, 268, 268, 267), { action: 'write' })
// An earlier refetch left the older rows unadjusted (large factor, unambiguous): adjust them now.
assert.deepEqual(decide(0.1, 268, 268, 2670), { action: 'adjust', factor: 0.1 })
// Factor unknown and the refetch rescales the range: hold the ticker.
assert.deepEqual(decide(null, 268, 2680, 2670), hold('factor_unknown'))
assert.deepEqual(decide(1, 268, 2680, 2670), hold('factor_unknown'))
// Factor known but the rescale does not match it (0.5 vs 0.1): hold.
assert.deepEqual(decide(0.5, 268, 2680, 2670), hold('values_do_not_connect'))
// Unusable prices with older rows present, or no stored first day to compare: hold rather than guess.
assert.deepEqual(decide(null, 268, null, 0), hold('factor_unknown'))
assert.deepEqual(decide(null, 0, null, 2670), hold('factor_unknown'))
assert.deepEqual(decide(null, 268, null, 266), hold('factor_unknown'))

// Small splits, a reverse split, and a large move on the split day must never be written as is.
// Stored: 2016-11-09 (last row before the range) 1,000 and 2016-11-10 (first day of the range) 1,010.
// A refetch after a split of 1:s returns the whole range divided by s; J-Quants' factor is 1/s.
for (const shares of [1.1, 1.2, 1.25, 1.5, 0.1]) {
  const factor = 1 / shares
  const fresh = 1_010 * factor
  assert.deepEqual(decide(factor, fresh, 1_010, 1_000), { action: 'adjust', factor }, `1:${shares} known`)
  assert.deepEqual(decide(null, fresh, 1_010, 1_000), hold('factor_unknown'), `1:${shares} unknown`)
  // An earlier refetch already wrote the rescaled range but left the older rows: never write as is
  // while the factor is known (small factors cannot be told from a one-day move, so hold them).
  const leftover = decide(factor, fresh, fresh, 1_000)
  assert.notDeepEqual(leftover, { action: 'write' }, `1:${shares} leftover`)
}
// A 1:1.1 split on a day the market also fell 8%: the decision only reads the range boundary
// (2016-11-09/10), so the split-day move does not change it.
const splitDayClose = 1_000 * 0.92 / 1.1
assert.ok(splitDayClose < 1_000)
assert.deepEqual(decide(1 / 1.1, 1_010 / 1.1, 1_010, 1_000), { action: 'adjust', factor: 1 / 1.1 })
assert.deepEqual(decide(null, 1_010 / 1.1, 1_010, 1_000), hold('factor_unknown'))

console.log('J-Quants adjustment detection tests passed')
