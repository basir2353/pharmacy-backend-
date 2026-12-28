import assert from 'node:assert/strict'
import test from 'node:test'
import { financialCheckoutBlocker, promoDiscountFitsMerchandise } from './loyaltyCheckoutRules.js'

test('loyalty and promotion stacking stays blocked until Admin enables stacking', () => {
  assert.equal(financialCheckoutBlocker({ split: false, hasPromotion: true, hasLoyaltyRedemption: true }),
    'Loyalty redemption cannot be combined with a promotion')
  assert.equal(financialCheckoutBlocker({ split: false, hasPromotion: true, hasLoyaltyRedemption: true, allowPromotionStacking: true }), null)
})

test('split pharmacy checkout fails closed until promotion and redemption allocation is defined', () => {
  assert.equal(financialCheckoutBlocker({ split: true, hasPromotion: true, hasLoyaltyRedemption: false }),
    'Promotion discounts cannot be allocated across split pharmacies yet')
  assert.equal(financialCheckoutBlocker({ split: true, hasPromotion: false, hasLoyaltyRedemption: true }),
    'Loyalty redemption requires a single pharmacy checkout')
  assert.equal(financialCheckoutBlocker({ split: true, hasPromotion: false, hasLoyaltyRedemption: false }), null)
})

test('promotion amount cannot exceed eligible merchandise or consume non-merchandise charges', () => {
  assert.equal(promoDiscountFitsMerchandise(500n, 10_000n), true)
  assert.equal(promoDiscountFitsMerchandise(10_001n, 10_000n), false)
  assert.equal(promoDiscountFitsMerchandise(-1n, 10_000n), false)
})
