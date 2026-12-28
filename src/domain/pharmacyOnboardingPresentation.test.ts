import assert from 'node:assert/strict'
import test from 'node:test'
import { pharmacyOnboardingPresentation } from './pharmacyOnboardingPresentation.js'

test('onboarding presentation retains revision history and formats dates for the forms', () => {
  const result = pharmacyOnboardingPresentation({
    application: { id: 'application', status: 'corrections_requested', revision: 2 },
    store: { name: 'Test pharmacy', address: '', city: '', country: '', phone: '', mapLat: null, mapLng: null },
    documents: [{ id: 'document', revision: 2, category: 'registration', mediaType: 'application/pdf', byteSize: 42 }],
    events: [{ id: 'event', revision: 2, fromStatus: 'submitted', toStatus: 'corrections_requested',
      reason: 'Update address', createdAt: new Date('2026-12-28T12:00:00Z') }],
  }, [' registration ', 'registration', ''])
  assert.deepEqual(result.requiredCategories, ['registration'])
  assert.equal(result.events[0].createdAt, '2026-12-28T12:00:00.000Z')
  assert.equal(result.documents[0].revision, 2)
  assert.equal(result.application.status, 'corrections_requested')
})
