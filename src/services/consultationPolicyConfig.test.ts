import test from 'node:test'
import assert from 'node:assert/strict'
import {
  consultationPolicyConfigurationSchema,
  isCompleteConsultationPolicyConfiguration,
  slotMatchesConsultationPolicy,
} from './consultationPolicyConfig.js'

const configured = {
  slotDurationMinutes: 30,
  feeAmount: '0.00',
  feeCurrency: 'PKR',
  timeZone: 'Asia/Karachi',
  operatingHours: [{ weekday: 4, startLocal: '14:00', endLocal: '18:00' }],
}

test('consultation policies stay incomplete until every company-controlled schedule and fee value is supplied', () => {
  assert.equal(isCompleteConsultationPolicyConfiguration(configured), true)
  assert.equal(isCompleteConsultationPolicyConfiguration({ ...configured, slotDurationMinutes: null }), false)
  assert.equal(isCompleteConsultationPolicyConfiguration({ ...configured, feeAmount: null, feeCurrency: null }), false)
  assert.equal(isCompleteConsultationPolicyConfiguration({ ...configured, operatingHours: [] }), true)
  assert.equal(isCompleteConsultationPolicyConfiguration({ ...configured, timeZone: 'Not/A_Zone' }), false)
})

test('consultation policy rejects partial fee pairs, overlapping hours and malformed local times', () => {
  assert.equal(consultationPolicyConfigurationSchema.safeParse({ ...configured, feeCurrency: null }).success, false)
  assert.equal(consultationPolicyConfigurationSchema.safeParse({ ...configured, operatingHours: [
    { weekday: 4, startLocal: '14:00', endLocal: '16:00' },
    { weekday: 4, startLocal: '15:59', endLocal: '18:00' },
  ] }).success, false)
  assert.equal(consultationPolicyConfigurationSchema.safeParse({ ...configured,
    operatingHours: [{ weekday: 4, startLocal: '9:00', endLocal: '18:00' }] }).success, false)
})

test('consultation slots must fit configured duration, local day and operating window', () => {
  const startsAt = new Date('2026-01-01T09:00:00.000Z') // Thursday 14:00 in Asia/Karachi
  assert.equal(slotMatchesConsultationPolicy({ startsAt, endsAt: new Date('2026-01-01T09:30:00.000Z'), configuration: configured }), true)
  assert.equal(slotMatchesConsultationPolicy({ startsAt, endsAt: new Date('2026-01-01T09:45:00.000Z'), configuration: configured }), false)
  assert.equal(slotMatchesConsultationPolicy({ startsAt: new Date('2026-01-01T08:30:00Z'), endsAt: new Date('2026-01-01T09:00:00Z'), configuration: configured }), false)
  assert.equal(slotMatchesConsultationPolicy({ startsAt: new Date('2026-01-01T09:00:30Z'), endsAt: new Date('2026-01-01T09:30:30Z'), configuration: configured }), false)
})
