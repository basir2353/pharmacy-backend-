import test from 'node:test'
import assert from 'node:assert/strict'
import { decideStoreDeliveryAvailability } from './availableStores.js'

const baseStore = {
  storeName: 'Ali Pharmacy',
  storeCity: 'Karachi',
  storeAddress: 'Tariq Road, Karachi',
  storeCountry: 'Pakistan',
}

test('nearby coordinates stay available within default platform radius', () => {
  const result = decideStoreDeliveryAvailability({
    ...baseStore,
    customerCountry: 'Pakistan',
    distanceKm: 4.2,
  })
  assert.equal(result.available, true)
  assert.equal(result.maxDistanceKm, 1825)
})

test('far coordinates beyond the platform radius are unavailable', () => {
  const result = decideStoreDeliveryAvailability({
    ...baseStore,
    customerCountry: 'Pakistan',
    distanceKm: 11_000,
  })
  assert.equal(result.available, false)
  assert.match(result.reason ?? '', /outside|delivery|km/i)
})

test('exactly the configured platform radius is eligible and beyond is not', () => {
  const exact = decideStoreDeliveryAvailability({
    ...baseStore,
    deliveryRadiusKm: 1825,
    customerCountry: 'Pakistan',
    distanceKm: 1825,
  })
  assert.equal(exact.available, true)
  assert.equal(exact.maxDistanceKm, 1825)

  const beyond = decideStoreDeliveryAvailability({
    ...baseStore,
    deliveryRadiusKm: 1825,
    customerCountry: 'Pakistan',
    distanceKm: 1825.01,
  })
  assert.equal(beyond.available, false)
  assert.match(beyond.reason ?? '', /outside delivery area|1825 km/i)
})

test('configured platform radius smaller than 1825 is honored', () => {
  const allowed = decideStoreDeliveryAvailability({
    ...baseStore,
    deliveryRadiusKm: 50,
    customerCountry: 'Pakistan',
    distanceKm: 50,
  })
  assert.equal(allowed.available, true)
  assert.equal(allowed.maxDistanceKm, 50)

  const rejected = decideStoreDeliveryAvailability({
    ...baseStore,
    deliveryRadiusKm: 50,
    customerCountry: 'Pakistan',
    distanceKm: 50.01,
  })
  assert.equal(rejected.available, false)
  assert.match(rejected.reason ?? '', /50 km/i)
})

test('missing or invalid distance fails closed', () => {
  const missing = decideStoreDeliveryAvailability({
    ...baseStore,
    customerCountry: 'Pakistan',
    distanceKm: null,
  })
  assert.equal(missing.available, false)
  assert.match(missing.reason ?? '', /outside delivery area|could not verify/i)

  const invalid = decideStoreDeliveryAvailability({
    ...baseStore,
    customerCountry: 'Pakistan',
    distanceKm: Number.NaN,
  })
  assert.equal(invalid.available, false)
})

test('non-Pakistan customer country is rejected', () => {
  const result = decideStoreDeliveryAvailability({
    ...baseStore,
    customerCountry: 'United States',
    distanceKm: 5,
  })
  assert.equal(result.available, false)
  assert.match(result.reason ?? '', /Pakistan/i)
})
