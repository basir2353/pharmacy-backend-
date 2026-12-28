import { prisma } from '../lib/prisma.js'
import { HttpError } from '../lib/http.js'

export function pharmacistVerificationIsCurrent(record: {
  suspended: boolean
  registrationExpiresAt: Date
  verifiedAt: Date
} | null | undefined, now = new Date()) {
  return Boolean(record && !record.suspended && record.verifiedAt <= now && record.registrationExpiresAt > now)
}

export async function assertCurrentPharmacistVerification(userId: string, now = new Date()) {
  const record = await prisma.pharmacistVerification.findUnique({ where: { userId } })
  if (!pharmacistVerificationIsCurrent(record, now)) {
    throw new HttpError(403, 'A current pharmacist registration verification is required')
  }
  return record
}

export async function recordPharmacistVerification(input: {
  actorId: string
  userId: string
  registrationNumber: string
  issuingCouncil: string
  registrationExpiresAt: Date
}) {
  const registrationNumber = input.registrationNumber.trim()
  const issuingCouncil = input.issuingCouncil.trim()
  if (!registrationNumber || !issuingCouncil) throw new HttpError(400, 'Registration number and issuing council are required')
  if (!Number.isFinite(input.registrationExpiresAt.getTime()) || input.registrationExpiresAt <= new Date()) {
    throw new HttpError(400, 'Registration expiry must be a future date')
  }
  const pharmacist = await prisma.user.findUnique({
    where: { id: input.userId },
    select: { id: true, role: true, assignments: { select: { deskRole: true, store: { select: { status: true } } } } },
  })
  if (!pharmacist || pharmacist.role !== 'STAFF' || !pharmacist.assignments.some((assignment) =>
    assignment.deskRole === 'PHARMACIST' && assignment.store.status !== 'archived')) {
    throw new HttpError(409, 'Verification can be recorded only for an assigned staff pharmacist')
  }
  return prisma.pharmacistVerification.upsert({
    where: { userId: pharmacist.id },
    create: {
      userId: pharmacist.id, registrationNumber, issuingCouncil,
      registrationExpiresAt: input.registrationExpiresAt, verifiedAt: new Date(), verifiedById: input.actorId, suspended: false,
    },
    update: {
      registrationNumber, issuingCouncil, registrationExpiresAt: input.registrationExpiresAt,
      verifiedAt: new Date(), verifiedById: input.actorId, suspended: false,
    },
  })
}
