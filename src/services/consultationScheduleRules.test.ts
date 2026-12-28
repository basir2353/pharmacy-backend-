import test from 'node:test'
import assert from 'node:assert/strict'
import { approvedSchedulePolicy, canChangeAppointment, validConsultationPolicySlot, validSlotRange, withinConsultationBookingWindow } from './consultationScheduleRules.js'

test('consultation availability requires an approved, enabled policy', () => {
  const now = new Date('2026-01-01T00:00:00.000Z')
  const policy = { enabled: true, approvalReference: 'approved-1', approvedAt: new Date('2025-12-31'),
    cancellationLeadMinutes: 10, rescheduleLeadMinutes: 20, slotDurationMinutes: 30, consultationFee: '0.00',
    feeCurrency: 'PKR', timeZone: 'Asia/Karachi', operatingHours: [{ weekday: 4, startLocal: '14:00', endLocal: '18:00' }] }
  assert.equal(approvedSchedulePolicy(policy, now), true)
  assert.equal(approvedSchedulePolicy({ ...policy, enabled: false }, now), false)
  assert.equal(approvedSchedulePolicy({ ...policy, approvalReference: ' ' }, now), false)
  assert.equal(approvedSchedulePolicy({ ...policy, approvedAt: new Date('2026-01-02') }, now), false)
  assert.equal(approvedSchedulePolicy({ ...policy, slotDurationMinutes: null }, now), false)
  assert.equal(approvedSchedulePolicy({ ...policy, feeCurrency: null }, now), false)
  assert.equal(approvedSchedulePolicy({ ...policy, cancellationLeadMinutes: null }, now), false)
  assert.equal(approvedSchedulePolicy({ ...policy, rescheduleLeadMinutes: null }, now), false)
})

test('slot times and customer change windows are validated against real time', () => {
  const now = new Date('2026-01-01T00:00:00.000Z')
  assert.equal(validSlotRange(new Date('2026-01-01T01:00:00.000Z'), new Date('2026-01-01T01:30:00.000Z'), now), true)
  assert.equal(validSlotRange(new Date('2025-12-31T23:59:00.000Z'), new Date('2026-01-01T01:00:00.000Z'), now), false)
  assert.equal(canChangeAppointment(new Date('2026-01-01T00:30:00.000Z'), 20, now), true)
  assert.equal(canChangeAppointment(new Date('2026-01-01T00:10:00.000Z'), 20, now), false)
})

test('published consultation slots match the approved duration, time zone and hours', () => {
  const policy = { enabled: true, approvalReference: 'approved-1', approvedAt: new Date('2025-12-31'),
    cancellationLeadMinutes: 10, rescheduleLeadMinutes: 20, slotDurationMinutes: 30, consultationFee: '0.00',
    feeCurrency: 'PKR', timeZone: 'Asia/Karachi', operatingHours: [{ weekday: 4, startLocal: '14:00', endLocal: '18:00' }] }
  const startsAt = new Date('2026-01-01T09:00:00.000Z')
  const endsAt = new Date('2026-01-01T09:30:00.000Z')
  assert.equal(validConsultationPolicySlot({ startsAt, endsAt, policy }), true)
  assert.equal(validConsultationPolicySlot({ startsAt, endsAt: new Date('2026-01-01T09:45:00Z'), policy }), false)
  assert.equal(validConsultationPolicySlot({ startsAt: new Date('2026-01-01T13:30:00Z'), endsAt: new Date('2026-01-01T14:00:00Z'), policy }), false)
})

test('booking and rescheduling share inclusive notice and horizon boundaries', () => {
  const now = new Date('2026-01-01T00:00:00Z')
  const policy = { minNoticeMinutes: 60, bookingHorizonDays: 2 }
  const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000)
  assert.equal(withinConsultationBookingWindow(at(59), policy, now), false)
  assert.equal(withinConsultationBookingWindow(at(60), policy, now), true)
  assert.equal(withinConsultationBookingWindow(at(2880), policy, now), true)
  assert.equal(withinConsultationBookingWindow(at(2881), policy, now), false)
  assert.equal(withinConsultationBookingWindow(at(0), {}, now), false)
  assert.equal(withinConsultationBookingWindow(at(60), { minNoticeMinutes: -1 }, now), false)
  assert.equal(withinConsultationBookingWindow(new Date('invalid'), policy, now), false)
})
