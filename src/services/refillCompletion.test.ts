import assert from 'node:assert/strict'
import test from 'node:test'
import { hasRequiredRefillItems, isSameCompletedRefill } from './refillCompletion.js'

test('refill quantities are combined across split orders and duplicate snapshot lines', () => {
  const required = [{ productId: 'a', quantity: 2 }, { productId: 'a', quantity: 2 }, { productId: 'b', quantity: 1 }]
  assert.equal(hasRequiredRefillItems(required, [{ productId: 'a', quantity: 3 }, { productId: 'b', quantity: 1 }]), false)
  assert.equal(hasRequiredRefillItems(required, [
    { productId: 'a', quantity: 2 }, { productId: 'b', quantity: 1 }, { productId: 'a', quantity: 2 },
  ]), true)
  assert.equal(hasRequiredRefillItems([], []), false)
  assert.equal(hasRequiredRefillItems([{ productId: 'a', quantity: -1 }], []), false)
})

test('only a retry for the same completed order is idempotent', () => {
  const refill = { status: 'ordered', orderNumber: 'RX-1' }
  assert.equal(isSameCompletedRefill(refill, 'RX-1'), true)
  assert.equal(isSameCompletedRefill(refill, 'RX-2'), false)
  assert.equal(isSameCompletedRefill(refill), false)
  assert.equal(isSameCompletedRefill({ ...refill, status: 'approved' }, 'RX-1'), false)
})
