import type { AuthUser } from '../lib/auth.js'
import { HttpError } from '../lib/http.js'
import { prisma } from '../lib/prisma.js'
import { assertStoreAccess } from './permissions.js'
import { assertCurrentPharmacistVerification } from './pharmacistVerification.js'
import { agoraAppId, agoraChannelName, agoraUid, buildAgoraRtcToken, consultationVideoConfigured,
  hdStandardMinutes, validConsultationVideoSession, videoFreeStandardMinutes, videoPaidUsageEnabled,
  videoQuotaAlertReached, videoQuotaBlocked } from './consultationVideo.js'

const RING_TIMEOUT_MS = 45_000
const HEARTBEAT_STALE_MS = 20_000

type AppointmentAccess = {
  appointment: { id: string; customerId: string; status: string; slot: { pharmacistId: string; storeId: string; startsAt: Date; endsAt: Date } }
  role: 'customer' | 'pharmacist'
}

function yearMonth(now: Date) {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`
}

async function loadAuthorizedAppointment(actor: AuthUser, appointmentId: string): Promise<AppointmentAccess> {
  const appointment = await prisma.consultationAppointment.findUnique({ where: { id: appointmentId }, include: { slot: true } })
  if (!appointment) throw new HttpError(404, 'Appointment not found')
  const isCustomer = actor.role === 'CUSTOMER' && appointment.customerId === actor.id
  const isPharmacist = actor.role === 'STAFF' && appointment.slot.pharmacistId === actor.id
  if (!isCustomer && !isPharmacist) throw new HttpError(404, 'Appointment not found')
  if (isPharmacist) {
    const access = await assertStoreAccess(actor, appointment.slot.storeId, { roles: ['PHARMACIST'] })
    if (access.deskRole !== 'PHARMACIST') throw new HttpError(403, 'Pharmacist access is required')
    await assertCurrentPharmacistVerification(actor.id)
  }
  return { appointment, role: isCustomer ? 'customer' : 'pharmacist' }
}

function assertAppointmentOpen(appointment: AppointmentAccess['appointment'], now: Date) {
  if (appointment.status !== 'booked' || now < appointment.slot.startsAt || now >= appointment.slot.endsAt) {
    throw new HttpError(409, 'The appointment session is not open')
  }
}

async function usageMonth(now: Date) {
  const key = yearMonth(now)
  return prisma.consultationVideoUsageMonth.upsert({
    where: { yearMonth: key },
    update: {},
    create: { yearMonth: key },
  })
}

async function assertQuotaAvailable(now: Date) {
  const usage = await usageMonth(now)
  const free = videoFreeStandardMinutes()
  if (videoQuotaAlertReached(usage.standardMinutes, free) && !usage.alertedAt) {
    await prisma.consultationVideoUsageMonth.update({ where: { id: usage.id }, data: { alertedAt: now } })
    await prisma.auditLog.create({ data: { action: 'consultation.video.quota_alert',
      detail: `Video usage reached ${usage.standardMinutes} of ${free} free standard minutes` } })
  }
  if (videoQuotaBlocked(usage.standardMinutes, free)) {
    if (!usage.blockedAt) await prisma.consultationVideoUsageMonth.update({ where: { id: usage.id }, data: { blockedAt: now } })
    throw new HttpError(409, 'The free video quota is exhausted. Paid video usage is disabled.')
  }
  return usage
}

async function addParticipantSeconds(callId: string, participantId: string, seconds: number, now: Date) {
  if (seconds <= 0) return
  const usage = await usageMonth(now)
  const participantSeconds = usage.participantSeconds + seconds
  await prisma.$transaction([
    prisma.consultationVideoParticipant.updateMany({ where: { callId, participantId }, data: { seconds: { increment: seconds }, leftAt: now } }),
    prisma.consultationVideoUsageMonth.update({ where: { id: usage.id }, data: {
      participantSeconds, standardMinutes: hdStandardMinutes(participantSeconds),
    } }),
  ])
}

export async function expireStaleVideoCalls(now = new Date()) {
  const ringingCutoff = new Date(now.getTime() - RING_TIMEOUT_MS)
  const stale = await prisma.consultationVideoCall.findMany({
    where: { status: 'ringing', startedAt: { lte: ringingCutoff } },
  })
  for (const call of stale) {
    await prisma.consultationVideoCall.updateMany({ where: { id: call.id, status: 'ringing' }, data: { status: 'missed', endedAt: now } })
  }
  const heartbeatCutoff = new Date(now.getTime() - HEARTBEAT_STALE_MS)
  const abandoned = await prisma.consultationVideoCall.findMany({
    where: { status: 'active', OR: [
      { customerLastSeenAt: { lte: heartbeatCutoff }, pharmacistLastSeenAt: { lte: heartbeatCutoff } },
      { customerLastSeenAt: null, pharmacistLastSeenAt: { lte: heartbeatCutoff } },
      { pharmacistLastSeenAt: null, customerLastSeenAt: { lte: heartbeatCutoff } },
    ] },
    include: { participants: true },
  })
  for (const call of abandoned) await endVideoCallRecord(call.id, null, now)
}

async function endVideoCallRecord(callId: string, actorId: string | null, now: Date) {
  const call = await prisma.consultationVideoCall.findUnique({ where: { id: callId }, include: { participants: true } })
  if (!call || call.status === 'ended' || call.status === 'rejected' || call.status === 'missed') return call
  for (const participant of call.participants.filter((row) => !row.leftAt)) {
    const seconds = Math.max(0, Math.floor((now.getTime() - participant.joinedAt.getTime()) / 1000))
    await addParticipantSeconds(call.id, participant.participantId, seconds, now)
  }
  const durationSeconds = call.acceptedAt ? Math.max(0, Math.floor((now.getTime() - call.acceptedAt.getTime()) / 1000)) : 0
  return prisma.consultationVideoCall.update({ where: { id: call.id }, data: {
    status: call.status === 'ringing' ? 'missed' : 'ended', endedAt: now, endedById: actorId, durationSeconds,
  } })
}

function publicCall(call: { id: string; appointmentId: string; status: string; startedByRole: string; startedAt: Date;
  acceptedAt: Date | null; endedAt: Date | null; durationSeconds: number }) {
  return { id: call.id, appointmentId: call.appointmentId, status: call.status, startedByRole: call.startedByRole,
    startedAt: call.startedAt.toISOString(), acceptedAt: call.acceptedAt?.toISOString() ?? null,
    endedAt: call.endedAt?.toISOString() ?? null, durationSeconds: call.durationSeconds }
}

export async function createConsultationVideoSession(actor: AuthUser, appointmentId: string) {
  const now = new Date()
  await expireStaleVideoCalls(now)
  const access = await loadAuthorizedAppointment(actor, appointmentId)
  if (!consultationVideoConfigured()) throw new HttpError(503, 'Video consultations are not configured')
  assertAppointmentOpen(access.appointment, now)
  await assertQuotaAvailable(now)
  const channel = agoraChannelName(appointmentId)
  const uid = agoraUid(actor.id)
  let call = await prisma.consultationVideoCall.findUnique({ where: { appointmentId } })
  if (!call || call.status === 'ended' || call.status === 'rejected' || call.status === 'missed') {
    call = await prisma.consultationVideoCall.upsert({
      where: { appointmentId },
      update: { channelName: channel, status: 'ringing', startedById: actor.id, startedByRole: access.role,
        startedAt: now, acceptedAt: null, endedAt: null, endedById: null, durationSeconds: 0,
        customerJoinedAt: access.role === 'customer' ? now : null, pharmacistJoinedAt: access.role === 'pharmacist' ? now : null,
        customerLastSeenAt: access.role === 'customer' ? now : null, pharmacistLastSeenAt: access.role === 'pharmacist' ? now : null },
      create: { appointmentId, channelName: channel, startedById: actor.id, startedByRole: access.role,
        customerJoinedAt: access.role === 'customer' ? now : null, pharmacistJoinedAt: access.role === 'pharmacist' ? now : null,
        customerLastSeenAt: access.role === 'customer' ? now : null, pharmacistLastSeenAt: access.role === 'pharmacist' ? now : null },
    })
  } else {
    const otherJoined = access.role === 'customer' ? Boolean(call.pharmacistJoinedAt) : Boolean(call.customerJoinedAt)
    call = await prisma.consultationVideoCall.update({ where: { id: call.id }, data: {
      status: otherJoined || call.status === 'active' ? 'active' : call.status,
      acceptedAt: otherJoined ? (call.acceptedAt ?? now) : call.acceptedAt,
      customerJoinedAt: access.role === 'customer' ? (call.customerJoinedAt ?? now) : call.customerJoinedAt,
      pharmacistJoinedAt: access.role === 'pharmacist' ? (call.pharmacistJoinedAt ?? now) : call.pharmacistJoinedAt,
      customerLastSeenAt: access.role === 'customer' ? now : call.customerLastSeenAt,
      pharmacistLastSeenAt: access.role === 'pharmacist' ? now : call.pharmacistLastSeenAt,
    } })
  }
  await prisma.consultationVideoParticipant.upsert({
    where: { callId_participantId: { callId: call.id, participantId: actor.id } },
    update: { uid, joinedAt: now, leftAt: null },
    create: { callId: call.id, participantId: actor.id, role: access.role, uid },
  })
  const session = { provider: 'agora' as const, appId: agoraAppId(), channel, uid,
    token: buildAgoraRtcToken({ channel, uid, expiresAt: access.appointment.slot.endsAt, now }),
    expiresAt: access.appointment.slot.endsAt, recording: false as const }
  if (!validConsultationVideoSession(session, now, access.appointment.slot.endsAt)) {
    throw new HttpError(503, 'The video session could not be opened. Please try again.')
  }
  return { ...session, expiresAt: session.expiresAt.toISOString(), call: publicCall(call) }
}

export async function getConsultationVideoCall(actor: AuthUser, appointmentId: string) {
  await expireStaleVideoCalls()
  await loadAuthorizedAppointment(actor, appointmentId)
  const call = await prisma.consultationVideoCall.findUnique({ where: { appointmentId } })
  return { call: call ? publicCall(call) : null }
}

export async function listIncomingVideoCalls(actor: AuthUser) {
  await expireStaleVideoCalls()
  if (actor.role === 'CUSTOMER') {
    const calls = await prisma.consultationVideoCall.findMany({
      where: { status: 'ringing', startedByRole: 'pharmacist', appointment: { customerId: actor.id, status: 'booked' } },
      orderBy: { startedAt: 'desc' }, take: 20,
    })
    return { calls: calls.map(publicCall) }
  }
  if (actor.role === 'STAFF') {
    await assertCurrentPharmacistVerification(actor.id)
    const calls = await prisma.consultationVideoCall.findMany({
      where: { status: 'ringing', startedByRole: 'customer', appointment: { status: 'booked', slot: { pharmacistId: actor.id } } },
      orderBy: { startedAt: 'desc' }, take: 20,
    })
    return { calls: calls.map(publicCall) }
  }
  throw new HttpError(403, 'Video calls are limited to the booked customer and assigned pharmacist')
}

export async function rejectConsultationVideoCall(actor: AuthUser, appointmentId: string) {
  const now = new Date()
  await expireStaleVideoCalls(now)
  await loadAuthorizedAppointment(actor, appointmentId)
  const call = await prisma.consultationVideoCall.findUnique({ where: { appointmentId } })
  if (!call || call.status !== 'ringing') throw new HttpError(409, 'There is no incoming video call to reject')
  if (call.startedById === actor.id) throw new HttpError(409, 'The caller cannot reject their own video call')
  const updated = await prisma.consultationVideoCall.update({ where: { id: call.id }, data: { status: 'rejected', endedAt: now, endedById: actor.id } })
  return { call: publicCall(updated) }
}

export async function heartbeatConsultationVideoCall(actor: AuthUser, appointmentId: string) {
  const now = new Date()
  const access = await loadAuthorizedAppointment(actor, appointmentId)
  const call = await prisma.consultationVideoCall.findUnique({ where: { appointmentId } })
  if (!call || (call.status !== 'ringing' && call.status !== 'active')) throw new HttpError(409, 'The video call is not active')
  const updated = await prisma.consultationVideoCall.update({ where: { id: call.id }, data: access.role === 'customer'
    ? { customerLastSeenAt: now } : { pharmacistLastSeenAt: now } })
  return { call: publicCall(updated) }
}

export async function endConsultationVideoCall(actor: AuthUser, appointmentId: string) {
  const now = new Date()
  await loadAuthorizedAppointment(actor, appointmentId)
  const call = await prisma.consultationVideoCall.findUnique({ where: { appointmentId } })
  if (!call) throw new HttpError(404, 'Video call not found')
  const updated = await endVideoCallRecord(call.id, actor.id, now)
  return { call: updated ? publicCall(updated) : null }
}

export async function consultationVideoUsageStatus() {
  const now = new Date()
  const usage = await usageMonth(now)
  const free = videoFreeStandardMinutes()
  return {
    providerConfigured: consultationVideoConfigured(),
    recording: false,
    paidUsageEnabled: videoPaidUsageEnabled(),
    yearMonth: usage.yearMonth,
    participantSeconds: usage.participantSeconds,
    standardMinutes: usage.standardMinutes,
    freeStandardMinutes: free,
    remainingStandardMinutes: Math.max(0, free - usage.standardMinutes),
    alert: videoQuotaAlertReached(usage.standardMinutes, free),
    blocked: videoQuotaBlocked(usage.standardMinutes, free),
  }
}
