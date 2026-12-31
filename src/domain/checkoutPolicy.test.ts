import assert from 'node:assert/strict'
import test from 'node:test'
import { HttpError } from '../lib/http.js'
import {
  amountsMatchInMinorUnits,
  assertCheckoutReplayOwner,
  assertPaymentAmountMatches,
  assertPaymentSimulationReplayAllowed,
  checkoutRiderContact,
  isUniqueConstraintViolation,
  moneyToMinorUnits,
  IDEMPOTENCY_KEY_CONFLICT,
} from './checkoutPolicy.js'

test('amount comparisons work in integer minor units without rounding tolerance', () => {
  assert.equal(moneyToMinorUnits(50.93), 5093)
  assert.equal(moneyToMinorUnits(0.1 + 0.2), 30)
  assert.equal(amountsMatchInMinorUnits(0.1 + 0.2, 0.3), true)
  assert.equal(amountsMatchInMinorUnits(100, 100.0), true)
  assert.equal(amountsMatchInMinorUnits(100, 100.01), false)
  assert.equal(amountsMatchInMinorUnits(Number.NaN, 100), false)
  assert.equal(amountsMatchInMinorUnits(Number.POSITIVE_INFINITY, 100), false)
})

test('assertPaymentAmountMatches accepts exact totals and rejects even a one-cent gap', () => {
  assert.doesNotThrow(() => assertPaymentAmountMatches(5093 / 100, 50.93))
  assert.throws(
    () => assertPaymentAmountMatches(50.92, 50.93),
    (error: unknown) => {
      assert.ok(error instanceof HttpError)
      assert.equal(error.status, 409)
      assert.equal(error.code, 'PAYMENT_AMOUNT_MISMATCH')
      assert.match(error.message, /50\.92/)
      assert.match(error.message, /50\.93/)
      return true
    },
  )
})

test('checkout replay is allowed only for the owning customer', () => {
  assert.doesNotThrow(() => assertCheckoutReplayOwner({ customerId: 'cust-a' }, 'cust-a'))
  assert.throws(
    () => assertCheckoutReplayOwner({ customerId: 'cust-a' }, 'cust-b'),
    (error: unknown) => {
      assert.ok(error instanceof HttpError)
      assert.equal(error.status, 409)
      assert.equal(error.code, IDEMPOTENCY_KEY_CONFLICT)
      assert.doesNotMatch(error.message, /cust-a/)
      assert.match(error.message, /checkout/i)
      return true
    },
  )
})

test('payment simulation retries must match owner, method and amount', () => {
  const existing = { customerId: 'cust-a', amount: 50.93, method: 'debit_card' }
  assert.doesNotThrow(() =>
    assertPaymentSimulationReplayAllowed(existing, {
      customerId: 'cust-a',
      amount: 50.93,
      method: 'debit_card',
    }),
  )
  assert.doesNotThrow(() =>
    assertPaymentSimulationReplayAllowed(existing, {
      customerId: 'cust-a',
      amount: 50.93000000000001,
      method: 'debit_card',
    }),
  )

  assert.throws(
    () =>
      assertPaymentSimulationReplayAllowed(existing, {
        customerId: 'cust-b',
        amount: 50.93,
        method: 'debit_card',
      }),
    (error: unknown) => {
      assert.ok(error instanceof HttpError)
      assert.equal(error.status, 409)
      assert.equal(error.code, IDEMPOTENCY_KEY_CONFLICT)
      assert.doesNotMatch(error.message, /cust-a/)
      return true
    },
  )
  assert.throws(
    () =>
      assertPaymentSimulationReplayAllowed(existing, {
        customerId: 'cust-a',
        amount: 50.94,
        method: 'debit_card',
      }),
    (error: unknown) => {
      assert.ok(error instanceof HttpError)
      assert.equal(error.status, 409)
      assert.equal(error.code, IDEMPOTENCY_KEY_CONFLICT)
      assert.match(error.message, /different payment details/)
      return true
    },
  )
  assert.throws(
    () =>
      assertPaymentSimulationReplayAllowed(existing, {
        customerId: 'cust-a',
        amount: 50.93,
        method: 'credit_card',
      }),
    (error: unknown) => {
      assert.ok(error instanceof HttpError)
      assert.equal(error.status, 409)
      assert.equal(error.code, IDEMPOTENCY_KEY_CONFLICT)
      return true
    },
  )
})

test('recognizes Prisma unique-constraint violations only', () => {
  assert.equal(isUniqueConstraintViolation({ code: 'P2002' }), true)
  assert.equal(isUniqueConstraintViolation({ code: 'P2025' }), false)
  assert.equal(isUniqueConstraintViolation(new Error('P2002')), false)
  assert.equal(isUniqueConstraintViolation(null), false)
  assert.equal(isUniqueConstraintViolation(undefined), false)
})

test('checkout rider contact reflects the assigned rider or reports none', () => {
  assert.deepEqual(checkoutRiderContact({ rider: { name: 'Sara Rider', phone: '+92000' } }), {
    riderName: 'Sara Rider',
    riderPhone: '+92000',
  })
  assert.deepEqual(checkoutRiderContact({ rider: null }), {
    riderName: null,
    riderPhone: null,
  })
  assert.deepEqual(checkoutRiderContact({}), {
    riderName: null,
    riderPhone: null,
  })
  assert.deepEqual(checkoutRiderContact(null), {
    riderName: null,
    riderPhone: null,
  })
})
