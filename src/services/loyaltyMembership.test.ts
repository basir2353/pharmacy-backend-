import assert from 'node:assert/strict'
import test from 'node:test'
import { mapLoyaltyMembershipHistory } from './loyalty.js'

test('membership history exposes persisted transitions and policy/tier labels without private account identifiers', () => {
  const occurredAt = new Date('2026-12-25T12:30:00.000Z')
  assert.deepEqual(mapLoyaltyMembershipHistory({ kind: 'tier_changed', occurredAt,
    policy: { version: 'policy-v3' }, fromTier: { name: 'Silver' }, toTier: { name: 'Gold' } }), {
    kind: 'tier_changed', occurredAt: '2026-12-25T12:30:00.000Z', policyVersion: 'policy-v3',
    fromTier: 'Silver', toTier: 'Gold',
  })
  assert.deepEqual(mapLoyaltyMembershipHistory({ kind: 'ended', occurredAt,
    policy: { version: 'policy-v3' }, fromTier: { name: 'Gold' }, toTier: null }), {
    kind: 'ended', occurredAt: '2026-12-25T12:30:00.000Z', policyVersion: 'policy-v3',
    fromTier: 'Gold', toTier: null,
  })
})
