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
// No rows before the contract range (listed later): nothing to adjust.
assert.deepEqual(decide(null, 268, null, null), { action: 'write' })
assert.deepEqual(decide(0.1, 268, 2680, null), { action: 'write' })
// Confirmed factor and the values connect: adjust the rows before the range.
assert.deepEqual(decide(0.1, 268, 2680, 2670), { action: 'adjust', factor: 0.1 })
// A boundary candidate that is not a split: no split-like step remains, so write as is.
assert.deepEqual(decide(null, 268, 270, 266), { action: 'write' })
// Already adjusted by an earlier run: the boundary stays continuous.
assert.deepEqual(decide(0.1, 268, 268, 267), { action: 'write' })
// Factor unknown and a split-like step would remain: hold the ticker.
assert.deepEqual(decide(null, 268, 2680, 2670), { action: 'hold', reason: 'factor_unknown' })
assert.deepEqual(decide(1, 268, 2680, 2670), { action: 'hold', reason: 'factor_unknown' })
// Factor known but the observed step does not match it (0.5 vs 0.1): hold.
assert.deepEqual(decide(0.5, 268, 2680, 2670), { action: 'hold', reason: 'values_do_not_connect' })
// Unusable reference prices with legacy rows present: hold rather than guess.
assert.deepEqual(decide(null, 268, null, 0), { action: 'hold', reason: 'factor_unknown' })
assert.deepEqual(decide(null, 0, null, 2670), { action: 'hold', reason: 'factor_unknown' })

console.log('J-Quants adjustment detection tests passed')
