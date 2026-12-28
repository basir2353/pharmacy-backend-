import type { AuthUser } from '../lib/auth.js'
import type { Prisma } from '@prisma/client'
import { HttpError } from '../lib/http.js'
import { prisma } from '../lib/prisma.js'
import { assertStoreAccess } from './permissions.js'
import { approvedSchedulePolicy, canChangeAppointment, validConsultationPolicySlot, validSlotRange, withinConsultationBookingWindow } from './consultationScheduleRules.js'
import { createConsultationVideoSession as createAuthorizedConsultationVideoSession } from './consultationVideoCall.js'
import { assertCurrentPharmacistVerification, pharmacistVerificationIsCurrent } from './pharmacistVerification.js'
import { notifyConsultationUpdate } from './consultationNotifications.js'

async function pharmacistStore(actor: AuthUser, storeId: string) {
  const access = await assertStoreAccess(actor, storeId, { roles: ['PHARMACIST'] })
  if (actor.role !== 'STAFF' || access.deskRole !== 'PHARMACIST') throw new HttpError(403, 'Pharmacist access is required')
  await assertCurrentPharmacistVerification(actor.id)
}

async function scheduleTransaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await prisma.$transaction(work, { isolationLevel: 'Serializable' }) }
    catch (error) {
      const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
      if (attempt >= 2 || (code !== 'P2034' && code !== 'P2002')) throw error
    }
  }
}

export async function listAvailableConsultationSlots(storeId?: string) {
  const now = new Date()
  const slots = await prisma.consultationSlot.findMany({ where: { status: 'open', startsAt: { gt: now },
    ...(storeId ? { storeId } : {}), policy: { enabled: true } },
    include: { policy: true, pharmacist: { select: { name: true, pharmacistVerification: { select: { suspended: true, registrationExpiresAt: true, verifiedAt: true } } } }, store: { select: { name: true } } },
    orderBy: [{ startsAt: 'asc' }, { id: 'asc' }], take: 200 })
  return slots.filter((slot) => approvedSchedulePolicy(slot.policy, now) &&
    pharmacistVerificationIsCurrent(slot.pharmacist.pharmacistVerification, now) &&
    validConsultationPolicySlot({ startsAt: slot.startsAt, endsAt: slot.endsAt, policy: slot.policy }) &&
    withinConsultationBookingWindow(slot.startsAt, slot.policy, now)
  ).map((slot) => ({ id: slot.id,
    storeId: slot.storeId, storeName: slot.store.name, pharmacistName: slot.pharmacist.name,
    startsAt: slot.startsAt, endsAt: slot.endsAt, timeZone: slot.policy.timeZone }))
}

export async function publishConsultationSlot(actor: AuthUser, input: { storeId: string; policyId: string; startsAt: Date; endsAt: Date }) {
  await pharmacistStore(actor, input.storeId)
  if (!validSlotRange(input.startsAt, input.endsAt)) throw new HttpError(400, 'Choose a future start and later end')
  return scheduleTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${actor.id} FOR UPDATE`
    const policy = await tx.consultationSchedulePolicy.findUnique({ where: { id: input.policyId } })
    if (!policy || !approvedSchedulePolicy(policy)) throw new HttpError(409, 'Scheduling policy is not approved')
    if (!validConsultationPolicySlot({ startsAt: input.startsAt, endsAt: input.endsAt, policy })) {
      throw new HttpError(409, 'Slot must match the approved duration and pharmacy hours')
    }
    const overlap = await tx.consultationSlot.findFirst({ where: { pharmacistId: actor.id, status: { not: 'withdrawn' },
      startsAt: { lt: input.endsAt }, endsAt: { gt: input.startsAt } } })
    if (overlap) throw new HttpError(409, 'This time overlaps an existing slot')
    return tx.consultationSlot.create({ data: { ...input, pharmacistId: actor.id } })
  })
}

export async function listCustomerAppointments(customerId: string) {
  return prisma.consultationAppointment.findMany({ where: { customerId }, include: {
    slot: { include: { pharmacist: { select: { name: true } }, store: { select: { name: true } },
      policy: { select: { timeZone: true } } } },
  }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 200 })
}

export async function changeCustomerAppointment(input: {
  customerId: string; requestKey: string; action: 'book' | 'cancel' | 'reschedule'; appointmentId?: string; slotId?: string
}, dependencies: { transaction?: typeof scheduleTransaction; notify?: typeof notifyConsultationUpdate } = {}) {
  const key = `${input.customerId}:${input.requestKey}`
  const result = await (dependencies.transaction ?? scheduleTransaction)(async (tx) => {
    const prior = await tx.consultationAppointmentEvent.findUnique({ where: { requestKey: key }, include: { appointment: true } })
    if (prior) {
      if (prior.appointment.customerId !== input.customerId || prior.action !== input.action ||
        (input.appointmentId && prior.appointmentId !== input.appointmentId) ||
        (input.slotId && prior.nextSlotId !== input.slotId)) throw new HttpError(409, 'Request reference already used')
      return { appointment: prior.appointment, changed: false }
    }
    const now = new Date()
    if (input.action === 'book') {
      if (!input.slotId) throw new HttpError(400, 'Choose a slot')
      const slot = await tx.consultationSlot.findUnique({ where: { id: input.slotId }, include: { policy: true, pharmacist: { select: { pharmacistVerification: { select: { suspended: true, registrationExpiresAt: true, verifiedAt: true } } } } } })
      if (!slot || slot.startsAt <= now || !approvedSchedulePolicy(slot.policy, now) ||
        !pharmacistVerificationIsCurrent(slot.pharmacist.pharmacistVerification, now) ||
        !validConsultationPolicySlot({ startsAt: slot.startsAt, endsAt: slot.endsAt, policy: slot.policy })) {
        throw new HttpError(409, 'Slot is unavailable')
      }
      const customer = await tx.user.findUnique({ where: { id: input.customerId }, select: { consultationBookingPausedUntil: true } })
      if (customer?.consultationBookingPausedUntil && customer.consultationBookingPausedUntil > now) {
        throw new HttpError(409, 'Consultation booking is paused after repeated no-shows')
      }
      if (!withinConsultationBookingWindow(slot.startsAt, slot.policy, now)) {
        throw new HttpError(409, 'This slot is outside the booking window')
      }
      const claimed = await tx.consultationSlot.updateMany({ where: { id: slot.id, status: 'open' }, data: { status: 'booked' } })
      if (claimed.count !== 1) throw new HttpError(409, 'Slot is unavailable')
      const appointment = await tx.consultationAppointment.create({ data: { customerId: input.customerId, slotId: slot.id } })
      await tx.consultationAppointmentEvent.create({ data: { appointmentId: appointment.id, requestKey: key, action: 'book', nextSlotId: slot.id } })
      return { appointment, changed: true }
    }
    const appointment = input.appointmentId && await tx.consultationAppointment.findFirst({
      where: { id: input.appointmentId, customerId: input.customerId }, include: { slot: { include: { policy: true } } },
    })
    if (!appointment || appointment.status !== 'booked') throw new HttpError(409, 'Appointment is unavailable')
    const lead = input.action === 'cancel' ? appointment.slot.policy.cancellationLeadMinutes : appointment.slot.policy.rescheduleLeadMinutes
    if (!approvedSchedulePolicy(appointment.slot.policy, now) || lead == null || !canChangeAppointment(appointment.slot.startsAt, lead, now)) {
      throw new HttpError(409, 'The approved change window has closed')
    }
    let nextSlotId: string | undefined
    if (input.action === 'reschedule') {
      if (!input.slotId || input.slotId === appointment.slotId) throw new HttpError(400, 'Choose a different slot')
      const slot = await tx.consultationSlot.findUnique({ where: { id: input.slotId }, include: { policy: true, pharmacist: { select: { pharmacistVerification: { select: { suspended: true, registrationExpiresAt: true, verifiedAt: true } } } } } })
      if (!slot || slot.startsAt <= now || !approvedSchedulePolicy(slot.policy, now) ||
        !pharmacistVerificationIsCurrent(slot.pharmacist.pharmacistVerification, now) ||
        !validConsultationPolicySlot({ startsAt: slot.startsAt, endsAt: slot.endsAt, policy: slot.policy }) ||
        !withinConsultationBookingWindow(slot.startsAt, slot.policy, now)) {
        throw new HttpError(409, 'Slot is unavailable')
      }
      const claimed = await tx.consultationSlot.updateMany({ where: { id: slot.id, status: 'open' }, data: { status: 'booked' } })
      if (claimed.count !== 1) throw new HttpError(409, 'Slot is unavailable')
      nextSlotId = slot.id
    }
    const changed = await tx.consultationAppointment.updateMany({ where: { id: appointment.id, status: 'booked', slotId: appointment.slotId },
      data: nextSlotId ? { slotId: nextSlotId } : { status: 'cancelled' } })
    if (changed.count !== 1) throw new HttpError(409, 'Appointment changed')
    await tx.consultationSlot.update({ where: { id: appointment.slotId }, data: { status: 'open' } })
    await tx.consultationAppointmentEvent.create({ data: { appointmentId: appointment.id, requestKey: key,
      action: input.action, previousSlotId: appointment.slotId, nextSlotId } })
    return { appointment: await tx.consultationAppointment.findUniqueOrThrow({ where: { id: appointment.id } }), changed: true }
  })
  if (result.changed) await (dependencies.notify ?? notifyConsultationUpdate)({ customerId: input.customerId,
    appointmentId: result.appointment.id, requestId: input.requestKey, action: input.action })
  return result.appointment
}

export async function listPharmacistAppointments(actor: AuthUser, storeId: string) {
  await pharmacistStore(actor, storeId)
  return prisma.consultationAppointment.findMany({ where: { slot: { pharmacistId: actor.id, storeId } },
    include: { slot: { include: { policy: { select: { timeZone: true } } } }, customer: { select: { name: true } } }, orderBy: { createdAt: 'desc' }, take: 200 })
}

export async function getPharmacistSchedule(actor: AuthUser, storeId: string) {
  await pharmacistStore(actor, storeId)
  const [policies, slots, appointments] = await Promise.all([
    prisma.consultationSchedulePolicy.findMany({ where: { enabled: true }, orderBy: { version: 'desc' } }),
    prisma.consultationSlot.findMany({ where: { pharmacistId: actor.id, storeId }, include: { policy: { select: { timeZone: true } } },
      orderBy: [{ startsAt: 'desc' }, { id: 'desc' }], take: 200 }),
    listPharmacistAppointments(actor, storeId),
  ])
  return { policies: policies.filter((policy) => approvedSchedulePolicy(policy)), slots, appointments }
}

export async function withdrawConsultationSlot(actor: AuthUser, id: string) {
  const slot = await prisma.consultationSlot.findUnique({ where: { id } })
  if (!slot || slot.pharmacistId !== actor.id) throw new HttpError(404, 'Slot not found')
  await pharmacistStore(actor, slot.storeId)
  const changed = await prisma.consultationSlot.updateMany({ where: { id, status: 'open' }, data: { status: 'withdrawn' } })
  if (!changed.count && slot.status !== 'withdrawn') throw new HttpError(409, 'A booked slot cannot be withdrawn')
  return prisma.consultationSlot.findUniqueOrThrow({ where: { id } })
}

export async function joinConsultationAppointment(customerId: string, id: string) {
  const appointment = await prisma.consultationAppointment.findFirst({
    where: { id, customerId }, include: { slot: true },
  })
  if (!appointment) throw new HttpError(404, 'Appointment not found')
  const now = new Date()
  if (appointment.status !== 'booked' || now < appointment.slot.startsAt || now >= appointment.slot.endsAt) {
    throw new HttpError(409, 'The appointment session is not open')
  }
  if (appointment.joinedAt) return appointment
  return prisma.consultationAppointment.update({ where: { id: appointment.id }, data: { joinedAt: now } })
}

export async function markConsultationNoShows(now = new Date()) {
  const policies = await prisma.consultationSchedulePolicy.findMany({ where: { enabled: true } })
  for (const policy of policies) {
    if (!approvedSchedulePolicy(policy, now) || policy.noShowAfterMinutes == null) continue
    const cutoff = new Date(now.getTime() - policy.noShowAfterMinutes * 60_000)
    const missed = await prisma.consultationAppointment.findMany({
      where: { status: 'booked', joinedAt: null, slot: { policyId: policy.id, startsAt: { lte: cutoff } } },
      include: { slot: true },
    })
    for (const appointment of missed) {
      const marked = await prisma.$transaction(async (tx) => {
        const changed = await tx.consultationAppointment.updateMany({
          where: { id: appointment.id, status: 'booked', joinedAt: null }, data: { status: 'no_show' },
        })
        if (changed.count !== 1) return false
        await tx.consultationSlot.update({ where: { id: appointment.slotId }, data: { status: 'open' } })
        await tx.consultationAppointmentEvent.create({ data: {
          appointmentId: appointment.id, requestKey: `no-show:${appointment.id}`, action: 'no_show', previousSlotId: appointment.slotId,
        } })
        if (policy.noShowLimitCount && policy.noShowWindowDays && policy.bookingPauseDays) {
          const since = new Date(now.getTime() - policy.noShowWindowDays * 86_400_000)
          const strikes = await tx.consultationAppointment.count({
            where: { customerId: appointment.customerId, status: 'no_show', updatedAt: { gte: since } },
          })
          if (strikes >= policy.noShowLimitCount) {
            await tx.user.update({ where: { id: appointment.customerId }, data: {
              consultationBookingPausedUntil: new Date(now.getTime() + policy.bookingPauseDays * 86_400_000),
            } })
          }
        }
        return true
      })
      if (marked) await notifyConsultationUpdate({ customerId: appointment.customerId, appointmentId: appointment.id,
        requestId: `no-show:${appointment.id}`, action: 'no_show' })
    }
  }
}

export function startConsultationOperationsWorker() {
  const run = () => {
    void markConsultationNoShows().catch(() => undefined)
    void import('./consultationVideoCall.js').then((mod) => mod.expireStaleVideoCalls()).catch(() => undefined)
  }
  void run()
  setInterval(run, 60_000).unref()
}

export async function completeConsultationAppointment(actor: AuthUser, id: string) {
  const appointment = await prisma.consultationAppointment.findUnique({ where: { id }, include: { slot: true } })
  if (!appointment || appointment.slot.pharmacistId !== actor.id) throw new HttpError(404, 'Appointment not found')
  await pharmacistStore(actor, appointment.slot.storeId)
  if (appointment.slot.startsAt > new Date()) throw new HttpError(409, 'Appointment has not started')
  const result = await scheduleTransaction(async (tx) => {
    const changed = await tx.consultationAppointment.updateMany({ where: { id, status: 'booked' }, data: { status: 'completed' } })
    const current = await tx.consultationAppointment.findUniqueOrThrow({ where: { id } })
    if (!changed.count && current.status !== 'completed') throw new HttpError(409, 'Appointment is no longer booked')
    if (changed.count) await tx.consultationAppointmentEvent.create({ data: { appointmentId: id,
      requestKey: `complete:${id}`, action: 'complete', previousSlotId: appointment.slotId } })
    return { appointment: current, changed: changed.count === 1 }
  })
  if (result.changed) await notifyConsultationUpdate({ customerId: result.appointment.customerId,
    appointmentId: id, requestId: `complete:${id}`, action: 'complete' })
  return result.appointment
}

export async function createConsultationVideoSession(actor: AuthUser, id: string) {
  return createAuthorizedConsultationVideoSession(actor, id)
}
