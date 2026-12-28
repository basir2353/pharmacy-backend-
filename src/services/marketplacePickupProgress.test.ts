import assert from 'node:assert/strict'
import test from 'node:test'
import { marketplaceProgress } from './marketplaceProgress.js'

test('split pickup progress distinguishes partial and complete collection', () => {
  assert.equal(marketplaceProgress([{ status: 'collected' }, { status: 'ready_for_pickup' }]).status, 'partially_collected')
  assert.equal(marketplaceProgress([{ status: 'collected' }, { status: 'collected' }]).status, 'collected')
  assert.equal(marketplaceProgress([{ status: 'collected' }, { status: 'cancelled' }]).status, 'partially_collected')
  assert.equal(marketplaceProgress([{ status: 'collected' }, { status: 'delivery_failed' }]).status, 'needs_attention')
})
