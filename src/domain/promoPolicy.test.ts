import assert from 'node:assert/strict'
import test from 'node:test'
import {
  allocateFixedPromoDiscount,
  applyFixedDiscount,
  checkPromoRestrictions,
  planPromoRedemption,
  promoGroupRedemptionBlocked,
  promoStatus,
  promoStoreIds,
  type PromoPolicyRecord,
} from './promoPolicy.js'

const NOW = new Date('2026-06-01T12:00:00.000Z')

function promo(overrides: Partial<PromoPolicyRecord> = {}): PromoPolicyRecord {
  return {
    active: true,
    startsAt: null,
    endsAt: null,
    maxUses: null,
    perCustomerLimit: null,
    storeIds: [],
    ...overrides,
  }
}

test('promoStoreIds keeps string ids and treats malformed values as no restriction', () => {
  assert.deepEqual(promoStoreIds({ storeIds: [] }), [])
  assert.deepEqual(promoStoreIds({ storeIds: ['s1', 's2'] }), ['s1', 's2'])
  assert.deepEqual(promoStoreIds({ storeIds: ['s1', 7] }), ['s1', '7'])
  assert.deepEqual(promoStoreIds({ storeIds: null }), [])
  assert.deepEqual(promoStoreIds({ storeIds: { s1: true } }), [])
})

test('promoStatus reports paused, scheduled, expired, used_up and live states', () => {
  assert.equal(promoStatus(promo({ active: false }), 0, NOW), 'paused')
  assert.equal(
    promoStatus(promo({ startsAt: new Date(NOW.getTime() + 1000) }), 0, NOW),
    'scheduled',
  )
  assert.equal(
    promoStatus(promo({ endsAt: new Date(NOW.getTime() - 1000) }), 0, NOW),
    'expired',
  )
  assert.equal(promoStatus(promo({ maxUses: 2 }), 2, NOW), 'used_up')
  assert.equal(promoStatus(promo({ maxUses: 2 }), 1, NOW), 'live')
  // Boundary instants are still valid (strict comparisons).
  assert.equal(
    promoStatus(promo({ startsAt: NOW, endsAt: NOW }), 0, NOW),
    'live',
  )
})

test('active promos without restrictions are usable', () => {
  assert.equal(checkPromoRestrictions(promo(), { storeId: 'any', customerId: 'c1', now: NOW }), null)
})

test('inactive, scheduled and expired promos are rejected even if limits allow', () => {
  assert.deepEqual(checkPromoRestrictions(promo({ active: false }), { now: NOW }), {
    status: 400,
    code: 'PROMO_INVALID',
    message: 'Promo code is not valid',
  })
  assert.deepEqual(
    checkPromoRestrictions(promo({ startsAt: new Date(NOW.getTime() + 60_000) }), { now: NOW }),
    {
      status: 400,
      code: 'PROMO_NOT_STARTED',
      message: 'This promo has not started yet',
    },
  )
  assert.deepEqual(
    checkPromoRestrictions(promo({ endsAt: new Date(NOW.getTime() - 60_000) }), { now: NOW }),
    {
      status: 400,
      code: 'PROMO_EXPIRED',
      message: 'This promo has expired',
    },
  )
  // Start/end boundaries are inclusive in the existing policy.
  assert.equal(
    checkPromoRestrictions(promo({ startsAt: NOW, endsAt: NOW }), { storeId: 's1', now: NOW }),
    null,
  )
})

test('empty storeIds allows every store and non-empty storeIds restricts stores', () => {
  assert.equal(checkPromoRestrictions(promo({ storeIds: [] }), { storeId: 's2', now: NOW }), null)
  assert.equal(
    checkPromoRestrictions(promo({ storeIds: ['s1'] }), { storeId: 's1', now: NOW }),
    null,
  )
  assert.deepEqual(
    checkPromoRestrictions(promo({ storeIds: ['s1'] }), { storeId: 's2', now: NOW }),
    {
      status: 400,
      code: 'PROMO_STORE',
      message: 'This promo is not available at this store',
    },
  )
  // Without a store context (e.g. public validation), store targeting is deferred.
  assert.equal(checkPromoRestrictions(promo({ storeIds: ['s1'] }), { now: NOW }), null)
})

test('maxUses is enforced once usage reaches the limit', () => {
  const limited = promo({ maxUses: 2 })
  assert.equal(checkPromoRestrictions(limited, { used: 0, now: NOW }), null)
  assert.equal(checkPromoRestrictions(limited, { used: 1, now: NOW }), null)
  assert.deepEqual(checkPromoRestrictions(limited, { used: 2, now: NOW }), {
    status: 400,
    code: 'PROMO_LIMIT',
    message: 'This promo has reached its usage limit',
  })
  assert.deepEqual(checkPromoRestrictions(limited, { used: 5, now: NOW })?.code, 'PROMO_LIMIT')
})

test('perCustomerLimit requires a customer context and is enforced per customer', () => {
  const limited = promo({ perCustomerLimit: 1 })
  assert.equal(checkPromoRestrictions(limited, { customerUsed: 1, now: NOW }), null)
  assert.equal(
    checkPromoRestrictions(limited, { customerId: 'c1', customerUsed: 0, now: NOW }),
    null,
  )
  assert.deepEqual(
    checkPromoRestrictions(limited, { customerId: 'c1', customerUsed: 1, now: NOW }),
    {
      status: 400,
      code: 'PROMO_CUSTOMER_LIMIT',
      message: 'You have already used this promo the maximum number of times',
    },
  )
})

test('restriction failures follow the existing validation order', () => {
  // Matches assertPromoUsable: active -> startsAt -> endsAt -> store -> maxUses -> perCustomer.
  const allFailing = promo({
    active: false,
    startsAt: new Date(NOW.getTime() + 60_000),
    endsAt: new Date(NOW.getTime() - 60_000),
    storeIds: ['s1'],
    maxUses: 0,
    perCustomerLimit: 0,
  })
  assert.equal(
    checkPromoRestrictions(allFailing, { storeId: 's2', customerId: 'c1', now: NOW })?.code,
    'PROMO_INVALID',
  )
  // Contradictory schedule: startsAt is checked before endsAt per existing policy.
  assert.equal(
    checkPromoRestrictions(
      promo({
        startsAt: new Date(NOW.getTime() + 60_000),
        endsAt: new Date(NOW.getTime() - 60_000),
        storeIds: ['s1'],
        maxUses: 0,
      }),
      { storeId: 's2', customerId: 'c1', now: NOW },
    )?.code,
    'PROMO_NOT_STARTED',
  )
  assert.equal(
    checkPromoRestrictions(
      promo({
        startsAt: new Date(NOW.getTime() + 60_000),
        storeIds: ['s1'],
        maxUses: 0,
      }),
      { storeId: 's2', customerId: 'c1', now: NOW },
    )?.code,
    'PROMO_NOT_STARTED',
  )
  assert.equal(
    checkPromoRestrictions(promo({ storeIds: ['s1'], maxUses: 0 }), {
      storeId: 's2',
      customerId: 'c1',
      now: NOW,
    })?.code,
    'PROMO_STORE',
  )
  assert.equal(
    checkPromoRestrictions(promo({ maxUses: 0, perCustomerLimit: 0 }), {
      customerId: 'c1',
      now: NOW,
    })?.code,
    'PROMO_LIMIT',
  )
})

function discountsByStore(result: ReturnType<typeof allocateFixedPromoDiscount>) {
  return Object.fromEntries(result.allocations.map((row) => [row.storeId, row.discount]))
}

test('fixed promo discount splits equally across equal eligible pharmacy subtotals', () => {
  const result = allocateFixedPromoDiscount({
    discount: 100,
    stores: [
      { storeId: 'a', subtotal: 200 },
      { storeId: 'b', subtotal: 200 },
    ],
  })
  assert.equal(result.appliedDiscount, 100)
  assert.equal(result.eligibleSubtotalMinor, 40_000)
  assert.deepEqual(discountsByStore(result), { a: 50, b: 50 })
  assert.equal(
    result.allocations.reduce((sum, row) => sum + row.discountMinor, 0),
    result.appliedDiscountMinor,
  )
})

test('unequal subtotals allocate proportionally with largest-remainder cents summing exactly', () => {
  const result = allocateFixedPromoDiscount({
    discount: 10,
    stores: [
      { storeId: 'a', subtotal: 10 },
      { storeId: 'b', subtotal: 20 },
      { storeId: 'c', subtotal: 30 },
    ],
  })
  assert.equal(result.appliedDiscount, 10)
  // Exact shares: 1.666..., 3.333..., 5.00. Largest remainder gives the extra cent to a.
  assert.deepEqual(discountsByStore(result), { a: 1.67, b: 3.33, c: 5 })
  assert.equal(
    result.allocations.reduce((sum, row) => sum + row.discountMinor, 0),
    1000,
  )
})

test('equal remainders use a stable storeId tie-breaker independent of input order', () => {
  const forward = allocateFixedPromoDiscount({
    discount: 1,
    stores: [
      { storeId: 'a', subtotal: 10 },
      { storeId: 'b', subtotal: 10 },
      { storeId: 'c', subtotal: 10 },
    ],
  })
  const reversed = allocateFixedPromoDiscount({
    discount: 1,
    stores: [
      { storeId: 'c', subtotal: 10 },
      { storeId: 'b', subtotal: 10 },
      { storeId: 'a', subtotal: 10 },
    ],
  })
  assert.deepEqual(discountsByStore(forward), { a: 0.34, b: 0.33, c: 0.33 })
  assert.deepEqual(discountsByStore(reversed), { c: 0.33, b: 0.33, a: 0.34 })
})

test('one minor unit distributes deterministically and never loses precision', () => {
  const result = allocateFixedPromoDiscount({
    discount: 0.01,
    stores: [
      { storeId: 'b', subtotal: 5 },
      { storeId: 'a', subtotal: 5 },
      { storeId: 'c', subtotal: 5 },
    ],
  })
  assert.equal(result.appliedDiscountMinor, 1)
  assert.deepEqual(discountsByStore(result), { b: 0, a: 0.01, c: 0 })
  assert.equal(
    result.allocations.reduce((sum, row) => sum + row.discountMinor, 0),
    1,
  )
})

test('multiple pharmacies on a cart: only store-targeted pharmacies are eligible', () => {
  const result = allocateFixedPromoDiscount({
    discount: 40,
    storeIds: ['a', 'c'],
    stores: [
      { storeId: 'a', subtotal: 100 },
      { storeId: 'b', subtotal: 200 },
      { storeId: 'c', subtotal: 100 },
    ],
  })
  assert.deepEqual(result.eligibleStoreIds, ['a', 'c'])
  assert.equal(result.eligibleSubtotalMinor, 20_000)
  assert.equal(result.appliedDiscount, 40)
  assert.deepEqual(discountsByStore(result), { a: 20, b: 0, c: 20 })
  assert.equal(result.allocations.find((row) => row.storeId === 'b')?.eligible, false)
})

test('discount is capped at eligible subtotal even when the promo advertises more', () => {
  const result = allocateFixedPromoDiscount({
    discount: 500,
    stores: [
      { storeId: 'a', subtotal: 30 },
      { storeId: 'b', subtotal: 20 },
      { storeId: 'c', subtotal: 100 },
    ],
    storeIds: ['a', 'b'],
  })
  assert.equal(result.eligibleSubtotalMinor, 5000)
  assert.equal(result.appliedDiscount, 50)
  assert.deepEqual(discountsByStore(result), { a: 30, b: 20, c: 0 })
  for (const row of result.allocations) {
    assert.ok(row.discountMinor <= row.subtotalMinor)
    assert.ok(row.discountMinor <= result.appliedDiscountMinor)
  }
})

test('no eligible store yields zero allocation and keeps the existing store-restriction error', () => {
  const result = allocateFixedPromoDiscount({
    discount: 25,
    storeIds: ['missing-store'],
    stores: [
      { storeId: 'a', subtotal: 100 },
      { storeId: 'b', subtotal: 50 },
    ],
  })
  assert.deepEqual(result.eligibleStoreIds, [])
  assert.equal(result.eligibleSubtotalMinor, 0)
  assert.equal(result.appliedDiscountMinor, 0)
  assert.equal(result.appliedDiscount, 0)
  assert.deepEqual(discountsByStore(result), { a: 0, b: 0 })

  assert.deepEqual(
    checkPromoRestrictions(promo({ storeIds: ['missing-store'] }), {
      storeId: 'a',
      now: NOW,
    }),
    {
      status: 400,
      code: 'PROMO_STORE',
      message: 'This promo is not available at this store',
    },
  )
})

test('percentage regression: promo values stay fixed monetary amounts, not percentages', () => {
  const result = allocateFixedPromoDiscount({
    discount: 10,
    stores: [
      { storeId: 'a', subtotal: 100 },
      { storeId: 'b', subtotal: 400 },
    ],
  })
  // 10 is a fixed 10 (paisa/currency units), never 10% of the 500 subtotal.
  assert.equal(result.appliedDiscount, 10)
  assert.deepEqual(discountsByStore(result), { a: 2, b: 8 })
})

test('allocation invariants hold across rounding-heavy cases', () => {
  const cases = [
    {
      discount: 0.99,
      stores: [
        { storeId: 's1', subtotal: 19.99 },
        { storeId: 's2', subtotal: 0.01 },
        { storeId: 's3', subtotal: 33.33 },
      ],
    },
    {
      discount: 7.77,
      stores: [
        { storeId: 'x', subtotal: 0.1 + 0.2 },
        { storeId: 'y', subtotal: 49.95 },
        { storeId: 'z', subtotal: 50.05 },
      ],
    },
    {
      discount: 1000,
      storeIds: ['x', 'y', 'z'],
      stores: [
        { storeId: 'x', subtotal: 0 },
        { storeId: 'y', subtotal: 0.01 },
        { storeId: 'z', subtotal: 12.34 },
      ],
    },
  ]
  for (const input of cases) {
    const result = allocateFixedPromoDiscount(input)
    const sum = result.allocations.reduce((total, row) => total + row.discountMinor, 0)
    assert.equal(sum, result.appliedDiscountMinor)
    assert.ok(result.appliedDiscountMinor <= Math.round(input.discount * 100))
    assert.ok(result.appliedDiscountMinor <= result.eligibleSubtotalMinor)
    for (const row of result.allocations) {
      assert.ok(row.discountMinor >= 0)
      assert.ok(row.discountMinor <= row.subtotalMinor)
      if (!row.eligible) assert.equal(row.discountMinor, 0)
    }
  }
})

test('applyFixedDiscount keeps payable totals in exact minor units and non-negative', () => {
  assert.equal(applyFixedDiscount(100, 30), 70)
  assert.equal(applyFixedDiscount(50.93, 0.93), 50)
  assert.equal(applyFixedDiscount(105.5, 5.5), 100)
  assert.equal(applyFixedDiscount(10, 25), 0)
})

test('single-store and single-discounted-store checkouts produce one order redemption target', () => {
  const singleStore = allocateFixedPromoDiscount({
    discount: 25,
    stores: [{ storeId: 'a', subtotal: 100 }],
  })
  assert.deepEqual(planPromoRedemption(singleStore), {
    kind: 'order',
    storeId: 'a',
    discountMinor: 2500,
  })

  // Store-targeted promo in a split cart only discounts store c.
  const targetedSplit = allocateFixedPromoDiscount({
    discount: 25,
    storeIds: ['c'],
    stores: [
      { storeId: 'a', subtotal: 100 },
      { storeId: 'b', subtotal: 50 },
      { storeId: 'c', subtotal: 80 },
    ],
  })
  assert.deepEqual(planPromoRedemption(targetedSplit), {
    kind: 'order',
    storeId: 'c',
    discountMinor: 2500,
  })
})

test('split allocation spanning orders requires one group redemption, not per-order duplicates', () => {
  const allocation = allocateFixedPromoDiscount({
    discount: 40,
    stores: [
      { storeId: 'a', subtotal: 100 },
      { storeId: 'b', subtotal: 300 },
    ],
  })
  const redemption = planPromoRedemption(allocation)
  assert.deepEqual(redemption, {
    kind: 'group',
    discountMinor: 4000,
    storeIds: ['a', 'b'],
  })
  // The group applies one 40 discount (a: 10, b: 30), never 40 twice.
  assert.equal(allocation.appliedDiscountMinor, 4000)
  assert.deepEqual(discountsByStore(allocation), { a: 10, b: 30 })
  assert.notEqual(redemption.kind, 'order')
})

test('store-targeted promo spanning two eligible split orders is a group redemption', () => {
  const allocation = allocateFixedPromoDiscount({
    discount: 30,
    storeIds: ['a', 'c'],
    stores: [
      { storeId: 'a', subtotal: 100 },
      { storeId: 'b', subtotal: 500 },
      { storeId: 'c', subtotal: 100 },
    ],
  })
  assert.deepEqual(planPromoRedemption(allocation), {
    kind: 'group',
    discountMinor: 3000,
    storeIds: ['a', 'c'],
  })
})

test('no applied discount yields no redemption target', () => {
  assert.deepEqual(
    planPromoRedemption(
      allocateFixedPromoDiscount({
        discount: 0,
        stores: [{ storeId: 'a', subtotal: 100 }],
      }),
    ),
    { kind: 'none' },
  )
  assert.deepEqual(
    planPromoRedemption(
      allocateFixedPromoDiscount({
        discount: 50,
        storeIds: ['missing'],
        stores: [{ storeId: 'a', subtotal: 100 }],
      }),
    ),
    { kind: 'none' },
  )
})

test('limited promos spanning multiple discounted split orders are blocked while single-order targets are allowed', () => {
  const multiOrder = allocateFixedPromoDiscount({
    discount: 10,
    stores: [
      { storeId: 'a', subtotal: 10 },
      { storeId: 'b', subtotal: 20 },
      { storeId: 'c', subtotal: 30 },
    ],
  })
  assert.equal(promoGroupRedemptionBlocked(promo({ maxUses: 1 }), multiOrder), true)
  assert.equal(promoGroupRedemptionBlocked(promo({ perCustomerLimit: 1 }), multiOrder), true)
  // Uncapped promos can still apply allocation; group-row persistence is the blocked part.
  assert.equal(promoGroupRedemptionBlocked(promo(), multiOrder), false)

  const singleDiscountedOrder = allocateFixedPromoDiscount({
    discount: 10,
    storeIds: ['b'],
    stores: [
      { storeId: 'a', subtotal: 10 },
      { storeId: 'b', subtotal: 20 },
    ],
  })
  assert.equal(promoGroupRedemptionBlocked(promo({ maxUses: 1 }), singleDiscountedOrder), false)
  assert.equal(
    promoGroupRedemptionBlocked(promo({ perCustomerLimit: 1 }), singleDiscountedOrder),
    false,
  )
})
