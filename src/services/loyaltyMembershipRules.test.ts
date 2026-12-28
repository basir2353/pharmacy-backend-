import assert from 'node:assert/strict'
import test from 'node:test'
import { membershipTransitionKind, qualifyingWindowStart, sumEligibleSpendMinor, tierThresholdMinor } from './loyaltyMembershipRules.js'

test('membership history records only state transitions and recognizes enrollment, change, reactivation and end', () => {
  assert.equal(membershipTransitionKind(null, 'silver'), 'enrolled')
  assert.equal(membershipTransitionKind({ tierId: 'silver', ended: false }, 'silver'), 'none')
  assert.equal(membershipTransitionKind({ tierId: 'silver', ended: false }, 'gold'), 'tier_changed')
  assert.equal(membershipTransitionKind({ tierId: 'silver', ended: false }, null), 'ended')
  assert.equal(membershipTransitionKind({ tierId: 'silver', ended: true }, 'gold'), 'reactivated')
  assert.equal(membershipTransitionKind(null, null), 'none')
})

test('membership qualification uses rolling eligible spend, not lifetime points', () => {
  const now = new Date('2026-12-27T00:00:00.000Z')
  assert.equal(qualifyingWindowStart(now, 365).toISOString(), '2025-12-27T00:00:00.000Z')
  assert.equal(sumEligibleSpendMinor([2_500_000n, null, 0n, 100n]), 2_500_100n)
  assert.equal(tierThresholdMinor({ minEligibleSpendMinor: 2_500_000 }), 2_500_000)
  assert.equal(tierThresholdMinor({ minNetPurchasePointsMinor: 25_000 }), null)
})
