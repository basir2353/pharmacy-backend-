import assert from 'node:assert/strict'
import test from 'node:test'
import {
  calculateCharges,
  DeliveryRuleConfigurationError,
  type ChargeRuleInput,
} from './charges.js'
import { validateDeliveryCity } from './deliveryArea.js'

const rules: ChargeRuleInput[] = [
  { kind: 'DELIVERY', label: 'Express delivery', mode: 'FIXED', amount: 4.5, percentBase: null, deliveryType: 'express' },
  { kind: 'DELIVERY', label: 'Standard delivery', mode: 'FIXED', amount: 0, percentBase: null, deliveryType: 'standard' },
  { kind: 'SERVICE', label: 'Dispensing', mode: 'PERCENT', amount: 10, percentBase: 'PRODUCT_SUBTOTAL', deliveryType: null },
  { kind: 'BFP', label: 'BFP', mode: 'PERCENT', amount: 5, percentBase: 'SUBTOTAL_BEFORE_BFP', deliveryType: null },
]

test('percent charges use the selected base and do not depend on later edits', () => {
  const result = calculateCharges(40, 'express', rules)
  assert.equal(result.productSubtotal, 40)
  assert.equal(result.deliveryCharge, 4.5)
  assert.equal(result.serviceCharge, 4)
  assert.equal(result.bfpCharge, 2.43)
  assert.equal(result.total, 50.93)
  assert.equal(result.lines.find((line) => line.kind === 'BFP')?.baseAmount, 48.5)
})

test('standard delivery ignores the express rule', () => {
  const result = calculateCharges(20, 'standard', rules)
  assert.equal(result.deliveryCharge, 0)
  assert.equal(result.serviceCharge, 2)
  assert.equal(result.bfpCharge, 1.1)
})

test('a delivery percent cannot use a charge that is calculated later', () => {
  assert.throws(() =>
    calculateCharges(10, 'standard', [
      { kind: 'DELIVERY', label: 'Bad', mode: 'PERCENT', amount: 5, percentBase: 'SERVICE', deliveryType: null },
    ]),
  )
})

test('distance-based delivery charges lower fees for nearby places and raise fees for far places', () => {
  const tieredRules: ChargeRuleInput[] = [
    {
      kind: 'DELIVERY',
      label: 'Nearby (0-3 km)',
      mode: 'FIXED',
      amount: 2,
      percentBase: null,
      deliveryType: 'standard',
      minDistanceKm: 0,
      maxDistanceKm: 3,
      perKmRate: 0,
    },
    {
      kind: 'DELIVERY',
      label: 'Mid-range (3-8 km)',
      mode: 'FIXED',
      amount: 4.5,
      percentBase: null,
      deliveryType: 'standard',
      minDistanceKm: 3,
      maxDistanceKm: 8,
      perKmRate: 0,
    },
    {
      kind: 'DELIVERY',
      label: 'Far (8+ km)',
      mode: 'FIXED',
      amount: 7.5,
      percentBase: null,
      deliveryType: 'standard',
      minDistanceKm: 8,
      maxDistanceKm: null,
      perKmRate: 0.6,
    },
  ]

  const near = calculateCharges(30, 'standard', tieredRules, 1.5)
  assert.equal(near.deliveryCharge, 2)
  assert.equal(near.deliveryZoneLabel, 'Nearby (0-3 km)')

  const mid = calculateCharges(30, 'standard', tieredRules, 5.2)
  assert.equal(mid.deliveryCharge, 4.5)
  assert.equal(mid.deliveryZoneLabel, 'Mid-range (3-8 km)')

  const far = calculateCharges(30, 'standard', tieredRules, 13)
  assert.equal(far.deliveryCharge, 10.5)
  assert.equal(far.deliveryZoneLabel, 'Far (8+ km)')
})

test('platform radius eligibility ignores city text and legacy city lists', () => {
  const otherCityText = {
    storeName: 'Ali Pharmacy',
    storeCity: 'Karachi',
    storeAddress: 'Tariq Road, Karachi',
    storeCountry: 'Pakistan',
    deliveryCities: ['Karachi'],
    maxDeliveryDistanceKm: 40,
    customerCity: 'Islamabad',
    customerLine: 'F-10, Islamabad',
    customerCountry: 'Pakistan',
    deliveryRadiusKm: 1825,
    distanceKm: 1435.11,
  }
  assert.equal(validateDeliveryCity(otherCityText).allowed, true)

  const tooFar = validateDeliveryCity({ ...otherCityText, distanceKm: 1825.01 })
  assert.equal(tooFar.allowed, false)
  assert.match(tooFar.reason ?? '', /1825 km/i)
})

test('delivery pricing applies the configured platform radius inclusively', () => {
  const exact = calculateCharges(20, 'standard', rules, 1825, 1825)
  assert.equal(exact.deliveryCharge, 0)
  assert.throws(
    () => calculateCharges(20, 'standard', rules, 1825.01, 1825),
    {
      name: 'DeliveryRuleConfigurationError',
      message: /Delivery is unavailable beyond 1825 km/,
    },
  )

  const smallerRadiusExact = calculateCharges(20, 'standard', rules, 10, 10)
  assert.equal(smallerRadiusExact.deliveryCharge, 0)
  assert.throws(
    () => calculateCharges(20, 'standard', rules, 10.01, 10),
    {
      name: 'DeliveryRuleConfigurationError',
      message: /Delivery is unavailable beyond 10 km/,
    },
  )
})

test('flat delivery rules stay flat and zero-rule delivery keeps zero charge', () => {
  const flatExpress = calculateCharges(20, 'express', rules, 1400, 1825)
  assert.equal(flatExpress.deliveryCharge, 4.5)

  const noRules = calculateCharges(20, 'standard', [], 100, 1825)
  assert.equal(noRules.deliveryCharge, 0)
  assert.equal(noRules.total, 20)
})

test('distances beyond the last bounded tier use the highest configured tier', () => {
  const legacyBoundedTiers: ChargeRuleInput[] = [
    { kind: 'DELIVERY', label: 'Nearby', mode: 'FIXED', amount: 2, percentBase: null, deliveryType: 'standard', minDistanceKm: 0, maxDistanceKm: 3 },
    { kind: 'DELIVERY', label: 'Top tier', mode: 'FIXED', amount: 5, percentBase: null, deliveryType: 'standard', minDistanceKm: 3, maxDistanceKm: 10 },
  ]

  const beyond = calculateCharges(30, 'standard', legacyBoundedTiers, 250, 1825)
  assert.equal(beyond.deliveryCharge, 5)
  assert.equal(beyond.deliveryZoneLabel, 'Top tier')
})



test('exact distance boundaries select the correct delivery tier', () => {
  const tieredRules: ChargeRuleInput[] = [
    { kind: 'DELIVERY', label: 'Nearby', mode: 'FIXED', amount: 2, percentBase: null, deliveryType: 'standard', minDistanceKm: 0, maxDistanceKm: 3 },
    { kind: 'DELIVERY', label: 'Mid-range', mode: 'FIXED', amount: 4.5, percentBase: null, deliveryType: 'standard', minDistanceKm: 3, maxDistanceKm: 8 },
    { kind: 'DELIVERY', label: 'Far', mode: 'FIXED', amount: 7.5, percentBase: null, deliveryType: 'standard', minDistanceKm: 8, maxDistanceKm: null },
  ]

  const cases = [
    { distance: 0, expected: 2, label: 'Nearby' },
    { distance: 2.99, expected: 2, label: 'Nearby' },
    { distance: 3, expected: 4.5, label: 'Mid-range' },
    { distance: 7.99, expected: 4.5, label: 'Mid-range' },
    { distance: 8, expected: 7.5, label: 'Far' },
  ]

  for (const item of cases) {
    const result = calculateCharges(30, 'standard', tieredRules, item.distance)
    assert.equal(result.deliveryCharge, item.expected, `${item.distance} km fee`)
    assert.equal(result.deliveryZoneLabel, item.label, `${item.distance} km tier`)
  }
})

test('a distance gap does not silently fall back to another delivery tier', () => {
  const gapRules: ChargeRuleInput[] = [
    { kind: 'DELIVERY', label: 'First', mode: 'FIXED', amount: 2, percentBase: null, deliveryType: 'standard', minDistanceKm: 0, maxDistanceKm: 3 },
    { kind: 'DELIVERY', label: 'Second', mode: 'FIXED', amount: 5, percentBase: null, deliveryType: 'standard', minDistanceKm: 4, maxDistanceKm: null },
  ]

  assert.throws(
    () => calculateCharges(20, 'standard', gapRules, 3.5),
    DeliveryRuleConfigurationError,
  )
})

test('overlapping distance tiers are rejected as a configuration error', () => {
  const overlapRules: ChargeRuleInput[] = [
    { kind: 'DELIVERY', label: 'First', mode: 'FIXED', amount: 2, percentBase: null, deliveryType: 'standard', minDistanceKm: 0, maxDistanceKm: 4 },
    { kind: 'DELIVERY', label: 'Second', mode: 'FIXED', amount: 5, percentBase: null, deliveryType: 'standard', minDistanceKm: 3, maxDistanceKm: null },
  ]

  assert.throws(
    () => calculateCharges(20, 'standard', overlapRules, 3.5),
    DeliveryRuleConfigurationError,
  )
})
