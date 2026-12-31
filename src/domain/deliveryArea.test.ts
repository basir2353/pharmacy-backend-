import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DEFAULT_MAX_DELIVERY_DISTANCE_KM,
  DELIVERY_RADIUS_KM,
  normalizeDeliveryRadiusKm,
  resolveEffectiveMaxDeliveryKm,
  validateDeliveryCity,
} from './deliveryArea.js'

const base = {
  storeName: 'Ali Pharmacy',
  storeCity: 'Karachi',
  storeAddress: 'Tariq Road, Karachi',
  storeCountry: 'Pakistan',
  customerCountry: 'Pakistan',
  deliveryRadiusKm: 1825,
}

test('default platform delivery radius is 1825 km', () => {
  assert.equal(DEFAULT_MAX_DELIVERY_DISTANCE_KM, 1825)
  assert.equal(DELIVERY_RADIUS_KM, 1825)
  assert.equal(normalizeDeliveryRadiusKm(undefined), 1825)
  assert.equal(normalizeDeliveryRadiusKm(null), 1825)
  assert.equal(normalizeDeliveryRadiusKm(0), 1825)
  assert.equal(normalizeDeliveryRadiusKm(-5), 1825)
  assert.equal(normalizeDeliveryRadiusKm(Number.NaN), 1825)
  assert.equal(normalizeDeliveryRadiusKm(Number.POSITIVE_INFINITY), 1825)
  assert.equal(normalizeDeliveryRadiusKm(1825.01), 1825)
  assert.equal(normalizeDeliveryRadiusKm(500), 500)
  assert.equal(normalizeDeliveryRadiusKm(1825), 1825)
})

test('legacy per-store radius helper never exceeds the platform ceiling', () => {
  assert.equal(resolveEffectiveMaxDeliveryKm(null), 1825)
  assert.equal(resolveEffectiveMaxDeliveryKm(10), 10)
  assert.equal(resolveEffectiveMaxDeliveryKm(2000), 1825)
})

test('within configured platform radius is eligible', () => {
  const result = validateDeliveryCity({ ...base, distanceKm: 1824.99 })
  assert.equal(result.allowed, true)
  assert.equal(result.maxDistanceKm, 1825)
})

test('exactly the configured radius is eligible and above is rejected', () => {
  const exact = validateDeliveryCity({ ...base, deliveryRadiusKm: 10, distanceKm: 10 })
  assert.equal(exact.allowed, true)
  assert.equal(exact.maxDistanceKm, 10)

  const beyond = validateDeliveryCity({ ...base, deliveryRadiusKm: 10, distanceKm: 10.01 })
  assert.equal(beyond.allowed, false)
  assert.equal(beyond.maxDistanceKm, 10)
  assert.match(beyond.reason ?? '', /10 km/i)
})

test('configured radius is used instead of the 1825 km default', () => {
  const allowed = validateDeliveryCity({ ...base, deliveryRadiusKm: 150, distanceKm: 150 })
  assert.equal(allowed.allowed, true)
  const rejected = validateDeliveryCity({ ...base, deliveryRadiusKm: 150, distanceKm: 150.01 })
  assert.equal(rejected.allowed, false)
  assert.match(rejected.reason ?? '', /150 km/i)
})

test('missing or invalid distance fails closed', () => {
  for (const distanceKm of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY, -1]) {
    const result = validateDeliveryCity({
      ...base,
      distanceKm: distanceKm as number | null | undefined,
    })
    assert.equal(result.allowed, false, `distance ${String(distanceKm)} should fail closed`)
    assert.match(result.reason ?? '', /outside delivery area|could not verify/i)
  }
})

test('legacy city lists, city text and per-store radius are ignored for eligibility', () => {
  const legacyInput = {
    ...base,
    storeCity: 'Islamabad',
    storeAddress: 'Blue Area, Islamabad',
    deliveryCities: ['Islamabad', 'Rawalpindi'],
    maxDeliveryDistanceKm: 40,
    customerCity: 'Karachi',
    customerLine: 'Lane, Karachi',
    deliveryRadiusKm: 1825,
    distanceKm: 1435.11,
  }
  const result = validateDeliveryCity(legacyInput)
  assert.equal(result.allowed, true)
  assert.equal(result.maxDistanceKm, 1825)
})

test('Pakistan-only delivery rejects non-Pakistan countries', () => {
  const foreignAddress = validateDeliveryCity({
    ...base,
    customerCountry: 'United States',
    distanceKm: 5,
  })
  assert.equal(foreignAddress.allowed, false)
  assert.match(foreignAddress.reason ?? '', /Pakistan/i)

  const foreignStore = validateDeliveryCity({
    ...base,
    storeCountry: 'United States',
    distanceKm: 5,
  })
  assert.equal(foreignStore.allowed, false)
  assert.match(foreignStore.reason ?? '', /Pakistan/i)
})

test('legacy delivered city list cannot lift a smaller configured platform radius', () => {
  const legacyInput = {
    ...base,
    deliveryCities: ['Karachi', 'Lahore'],
    maxDeliveryDistanceKm: 1825,
    deliveryRadiusKm: 10,
    customerCity: 'Lahore',
    distanceKm: 10.01,
  }
  const result = validateDeliveryCity(legacyInput)
  assert.equal(result.allowed, false)
  assert.match(result.reason ?? '', /10 km/i)
})
