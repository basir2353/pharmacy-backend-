import assert from 'node:assert/strict'
import test from 'node:test'
import { missingPharmacyPublicationDetails } from './pharmacyPublication.js'

const complete = {
  name: 'Test Pharmacy',
  address: '12 Test Street',
  city: 'Karachi',
  country: 'Pakistan',
  phone: '+92 21 1234567',
  mapLat: 24.86,
  mapLng: 67.01,
}

test('complete publication details accept Pakistan and PK', () => {
  assert.deepEqual(missingPharmacyPublicationDetails(complete), [])
  assert.deepEqual(missingPharmacyPublicationDetails({ ...complete, country: ' PK ' }), [])
})

test('drafts can identify missing publication details', () => {
  assert.deepEqual(missingPharmacyPublicationDetails({}), [
    'store name', 'full street address', 'city', 'country (Pakistan)', 'contact phone', 'Pakistan map pin',
  ])
})

test('partial and out-of-range map pins cannot publish', () => {
  for (const map of [{ mapLat: null }, { mapLng: -74 }, { mapLat: Number.NaN }]) {
    assert.deepEqual(missingPharmacyPublicationDetails({ ...complete, ...map }), ['Pakistan map pin'])
  }
})

test('blank contact details and non-Pakistan country are reported', () => {
  assert.deepEqual(missingPharmacyPublicationDetails({ ...complete, phone: ' ', country: 'US' }), [
    'country (Pakistan)', 'contact phone',
  ])
})
