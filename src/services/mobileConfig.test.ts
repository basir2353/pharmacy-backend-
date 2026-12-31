import assert from 'node:assert/strict'
import test from 'node:test'
import { DELIVERY_RADIUS_KM } from '../domain/deliveryArea.js'
import {
  DEFAULT_MOBILE_CONFIG,
  isValidDeliveryRadiusKm,
  normalizeDeliveryRadiusKm,
  normalizeMobileConfig,
} from './mobileConfig.js'

test('mobile config defaults delivery radius to 1825 km', () => {
  assert.equal(DELIVERY_RADIUS_KM, 1825)
  assert.equal(DEFAULT_MOBILE_CONFIG.deliveryRadiusKm, 1825)
  assert.equal(normalizeMobileConfig(null).deliveryRadiusKm, 1825)
  assert.equal(normalizeMobileConfig({}).deliveryRadiusKm, 1825)
})

test('stored valid radius is preserved, invalid/legacy values normalize to 1825 km', () => {
  assert.equal(normalizeMobileConfig({ deliveryRadiusKm: 250 }).deliveryRadiusKm, 250)
  assert.equal(normalizeMobileConfig({ deliveryRadiusKm: 1825 }).deliveryRadiusKm, 1825)
  for (const invalid of [0, -10, 1825.01, 5000, '250', null, true, Number.NaN]) {
    assert.equal(
      normalizeMobileConfig({ deliveryRadiusKm: invalid }).deliveryRadiusKm,
      1825,
      `deliveryRadiusKm=${String(invalid)} should normalize to default`,
    )
  }
})

test('Admin validators accept only finite numbers above 0 and at most 1825', () => {
  for (const valid of [0.1, 1, 100, 1825]) {
    assert.equal(isValidDeliveryRadiusKm(valid), true)
  }
  for (const invalid of [0, -1, 1825.01, 10000, Number.NaN, Number.POSITIVE_INFINITY, '100', null, undefined]) {
    assert.equal(isValidDeliveryRadiusKm(invalid), false)
  }
  assert.equal(normalizeDeliveryRadiusKm(undefined), 1825)
})

test('mobile config keeps unrelated values and applies stored currency override', () => {
  const normalized = normalizeMobileConfig(
    {
      heroLight: 'Find Your',
      heroBold: 'Medicines Fast',
      deliveryRadiusKm: 600,
      quickActions: [{ id: 'upload', label: 'Upload', icon: 'camera-outline', href: '/scan' }],
      tracking: { riderName: 'Alex', expressEtaMinutes: 25, standardEtaMinutes: 45, defaultDistanceKm: 2.4 },
    },
    'USD',
  )
  assert.equal(normalized.deliveryRadiusKm, 600)
  assert.equal(normalized.currencyCode, 'USD')
  assert.equal(normalized.quickActions[0]?.id, 'upload')
  assert.equal(normalized.tracking.expressEtaMinutes, 25)
})
