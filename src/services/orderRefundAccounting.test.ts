import assert from 'node:assert/strict'
import test from 'node:test'
import { accountReturnedOrderLine, allocateOrderDiscount, cumulativeEligibleMerchandiseRefund, eligibleMerchandiseRefundBasis, isSameSalesReturnRequest, resolveSalesReturnLines, retrySerializableTransaction, salesReturnRequestHash } from './orderRefundAccounting.js'

test('allocates an order-level discount across multiple merchandise lines deterministically', () => {
  const allocation = allocateOrderDiscount([{ key: 'line-a', grossMinor: 10_000n }, { key: 'line-b', grossMinor: 5_000n }], 1_000n)
  assert.deepEqual(allocation, [
    { key: 'line-a', grossMinor: 10_000n, allocatedDiscountMinor: 667n, eligibleMerchandiseMinor: 9_333n },
    { key: 'line-b', grossMinor: 5_000n, allocatedDiscountMinor: 333n, eligibleMerchandiseMinor: 4_667n },
  ])
  assert.equal(allocation.reduce((sum, line) => sum + line.allocatedDiscountMinor, 0n), 1_000n)
  assert.throws(() => allocateOrderDiscount([{ key: 'x', grossMinor: 100n }], 101n), /exceeds merchandise/)
})

test('partial returns use cumulative per-line discount allocation and sum to the original eligible amount', () => {
  const discount = allocateOrderDiscount([{ key: 'line-a', grossMinor: 10_000n }], 667n)[0]!
  const first = accountReturnedOrderLine({ totalQuantity: 2, unitPriceMinor: 5_000n,
    allocatedOrderDiscountMinor: discount.allocatedDiscountMinor, previouslyReturnedQuantity: 0, returnQuantity: 1 })
  const second = accountReturnedOrderLine({ totalQuantity: 2, unitPriceMinor: 5_000n,
    allocatedOrderDiscountMinor: discount.allocatedDiscountMinor, previouslyReturnedQuantity: 1, returnQuantity: 1 })
  assert.equal(first.eligibleMerchandiseMinor + second.eligibleMerchandiseMinor, discount.eligibleMerchandiseMinor)
  assert.equal(first.cumulativeReturnedQuantity, 1)
  assert.equal(second.cumulativeReturnedQuantity, 2)
  assert.throws(() => accountReturnedOrderLine({ totalQuantity: 2, unitPriceMinor: 5_000n,
    allocatedOrderDiscountMinor: 667n, previouslyReturnedQuantity: 2, returnQuantity: 1 }), /quantities/)
})

test('eligible merchandise refunds do not include shipping, tax or unrelated fee values', () => {
  const returned = [
    accountReturnedOrderLine({ totalQuantity: 2, unitPriceMinor: 5_000n, allocatedOrderDiscountMinor: 667n,
      previouslyReturnedQuantity: 0, returnQuantity: 1 }),
    accountReturnedOrderLine({ totalQuantity: 1, unitPriceMinor: 2_000n, allocatedOrderDiscountMinor: 133n,
      previouslyReturnedQuantity: 0, returnQuantity: 1 }),
  ]
  assert.equal(cumulativeEligibleMerchandiseRefund(returned), 6_534n)
  assert.equal(cumulativeEligibleMerchandiseRefund([]), 0n, 'tax/shipping-only cash refund has no eligible merchandise basis')
  assert.equal(eligibleMerchandiseRefundBasis([{ eligibleMerchandiseMinor: 0n, shippingRefundMinor: 1_200n,
    taxRefundMinor: 500n, otherFeeRefundMinor: 900n }], 'partially_refunded'), 0n)
  assert.equal(eligibleMerchandiseRefundBasis([], 'partially_refunded'), null, 'unclassified refund fails closed')
  assert.equal(eligibleMerchandiseRefundBasis([{ eligibleMerchandiseMinor: null }], 'partially_refunded'), null, 'legacy return cannot fabricate basis')
})

test('sales-return request fingerprints are stable for retries and differ when return intent changes', () => {
  const request = { orderId: 'order-1', actorId: 'staff-1', reason: 'damaged', restock: false,
    items: [{ productId: 'p2', quantity: 1 }, { productId: 'p1', quantity: 2 }] }
  assert.equal(salesReturnRequestHash(request), salesReturnRequestHash({ ...request, items: [...request.items].reverse() }))
  assert.notEqual(salesReturnRequestHash(request), salesReturnRequestHash({ ...request, items: [{ productId: 'p1', quantity: 1 }] }))
  const hash = salesReturnRequestHash(request)
  assert.equal(isSameSalesReturnRequest(hash, hash), true, 'duplicate request is recognized as the same return')
  assert.equal(isSameSalesReturnRequest(hash, salesReturnRequestHash({ ...request, reason: 'different reason' })), false,
    'reusing an idempotency key with different intent is rejected')
  assert.equal(isSameSalesReturnRequest(null, hash), false, 'legacy row without a fingerprint cannot be treated as a safe replay')
})

test('return quantity resolution addresses duplicate products by immutable order-line id', () => {
  const lines = [
    { id: 'order-line-a', productId: 'same-product', quantity: 2 },
    { id: 'order-line-b', productId: 'same-product', quantity: 3 },
    { id: 'order-line-c', productId: 'other-product', quantity: 1 },
  ]
  assert.deepEqual(resolveSalesReturnLines(lines, [
    { productId: 'same-product', orderItemId: 'order-line-a', quantity: 1 },
    { productId: 'other-product', quantity: 1 },
  ], [{ orderItemId: 'order-line-a', quantity: 1 }]), [
    { orderItemId: 'order-line-a', productId: 'same-product', quantity: 1, previouslyReturnedQuantity: 1 },
    { orderItemId: 'order-line-c', productId: 'other-product', quantity: 1, previouslyReturnedQuantity: 0 },
  ])
  assert.throws(() => resolveSalesReturnLines(lines, [{ productId: 'same-product', quantity: 1 }], []), /ambiguous order lines/)
  assert.throws(() => resolveSalesReturnLines(lines, [{ productId: 'same-product', orderItemId: 'order-line-b', quantity: 1 }],
    [{ productId: 'same-product', quantity: 1 }]), /Previous return has no safe order-line mapping/)
  assert.throws(() => resolveSalesReturnLines(lines, [{ productId: 'same-product', orderItemId: 'order-line-a', quantity: 1 }],
    [{ orderItemId: 'order-line-a', quantity: 2 }]), /remain returnable/)
})

test('serializable return transaction retries only known Prisma conflicts', async () => {
  let attempts = 0
  const value = await retrySerializableTransaction(async () => {
    attempts++
    if (attempts === 1) throw Object.assign(new Error('serialization conflict'), { code: 'P2034' })
    return 'committed'
  })
  assert.equal(value, 'committed')
  assert.equal(attempts, 2)
  await assert.rejects(retrySerializableTransaction(async () => { throw new Error('validation failure') }), /validation failure/)
  await assert.rejects(retrySerializableTransaction(async () => { throw Object.assign(new Error('conflict'), { code: 'P2034' }) }, 2), /conflict/)
})
