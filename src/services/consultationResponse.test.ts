import assert from 'node:assert/strict'
import test from 'node:test'
import { measureConsultationResponse } from './consultationResponse.js'

test('response tracking uses the first pharmacist reply and the 15-minute target', () => {
  const start = new Date('2026-12-27T10:00:00Z')
  const pending = measureConsultationResponse([{ from: 'patient', createdAt: start }])
  assert.equal(pending.metTarget, null)
  const onTime = measureConsultationResponse([
    { from: 'patient', createdAt: start },
    { from: 'staff', createdAt: new Date('2026-12-27T10:12:00Z') },
  ])
  assert.equal(onTime.responseMinutes, 12)
  assert.equal(onTime.metTarget, true)
  const late = measureConsultationResponse([
    { from: 'patient', createdAt: start },
    { from: 'staff', createdAt: new Date('2026-12-27T10:20:00Z') },
  ])
  assert.equal(late.responseMinutes, 20)
  assert.equal(late.metTarget, false)
})
