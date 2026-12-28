import assert from 'node:assert/strict'
import test from 'node:test'
import { changeCustomerAppointment } from './consultationSchedule.js'

test('a cancelled appointment requests one inbox update after commit, including on retry', async () => {
  const now = Date.now()
  const appointment = { id: 'test-appointment', customerId: 'test-customer', slotId: 'test-slot', status: 'booked',
    slot: { startsAt: new Date(now + 86_400_000), policy: {
      enabled: true, approvalReference: 'test-only', approvedAt: new Date(now - 60_000),
      cancellationLeadMinutes: 10, rescheduleLeadMinutes: 10, slotDurationMinutes: 30,
      consultationFee: '0.00', feeCurrency: 'PKR', timeZone: 'Asia/Karachi', operatingHours: [],
    } } }
  let event: Record<string, unknown> | null = null
  let committed = false
  const inbox: Array<Record<string, unknown>> = []
  const tx = {
    consultationAppointmentEvent: {
      findUnique: async () => event && { ...event, appointment },
      create: async ({ data }: { data: Record<string, unknown> }) => { event = data },
    },
    consultationAppointment: {
      findFirst: async () => appointment,
      updateMany: async () => { appointment.status = 'cancelled'; return { count: 1 } },
      findUniqueOrThrow: async () => appointment,
    },
    consultationSlot: { update: async () => ({}) },
  }
  const transaction = (async (work: (client: typeof tx) => Promise<unknown>) => {
    const result = await work(tx)
    committed = true
    return result
  }) as never
  const notify = (async (data: Record<string, unknown>) => {
    assert.equal(committed, true)
    inbox.push(data)
    return null
  }) as never
  const input = { customerId: 'test-customer', appointmentId: 'test-appointment', requestKey: 'test-cancel', action: 'cancel' as const }
  assert.equal((await changeCustomerAppointment(input, { transaction, notify })).status, 'cancelled')
  assert.equal((await changeCustomerAppointment(input, { transaction, notify })).status, 'cancelled')
  assert.equal(inbox.length, 1)
  assert.equal(inbox[0].action, 'cancel')
})
