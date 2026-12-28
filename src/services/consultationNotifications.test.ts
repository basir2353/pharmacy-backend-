import assert from 'node:assert/strict'
import test from 'node:test'
import { consultationNotification, notifyConsultationUpdate } from './consultationNotifications.js'

test('consultation updates identify the appointment and remain inbox-only', () => {
  for (const action of ['book', 'cancel', 'reschedule', 'complete', 'no_show'] as const) {
    const message = consultationNotification({ customerId: 'test-customer', appointmentId: 'test-appointment', requestId: `test-${action}`, action })
    assert.equal(message.customerId, 'test-customer')
    assert.equal(message.data.appointmentId, 'test-appointment')
    assert.equal(message.data.status, action)
    assert.equal(message.inboxOnly, true)
    assert.ok(message.title && message.body)
  }
})

test('consultation notification passes the inbox-only message to the delivery service', async () => {
  const saved: Array<ReturnType<typeof consultationNotification>> = []
  await notifyConsultationUpdate({ customerId: 'test-customer', appointmentId: 'test-appointment', requestId: 'test-book', action: 'book' },
    (async (message: ReturnType<typeof consultationNotification>) => { saved.push(message); return null }) as never)
  assert.equal(saved[0]?.customerId, 'test-customer')
  assert.equal(saved[0]?.inboxOnly, true)
  assert.equal(saved[0]?.data.appointmentId, 'test-appointment')
})
