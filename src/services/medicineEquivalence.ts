import { prisma } from '../lib/prisma.js'
import { HttpError } from '../lib/http.js'
import {
  canTransitionEquivalence, hasFormulationDetails, hasRecordedPharmacistDecision, matchesConservativeClinicalFormulation,
  matchesMedicineIdentity, medicineIdentitySnapshot,
  type EquivalenceDecision,
} from './medicineEquivalenceRules.js'

/** Internal clinical records only. No policy or approval is created automatically. */
export async function recordMedicineFormulation(input: {
  medicineId: string
  activeIngredients: string[]
  route: string
  releaseCharacteristics: string
  evidenceReference: string
}) {
  if (!hasFormulationDetails(input)) throw new HttpError(400, 'Complete formulation evidence is required')
  return prisma.$transaction(async (tx) => {
    const medicine = await tx.medicine.findUnique({ where: { id: input.medicineId } })
    if (!medicine) throw new HttpError(404, 'Medicine not found')
    if (!medicine.strength.trim() || !medicine.dosageForm.trim()) {
      throw new HttpError(400, 'Medicine strength and dosage form are required')
    }
    const latest = await tx.medicineFormulationRecord.findFirst({
      where: { medicineId: medicine.id }, orderBy: { version: 'desc' },
    })
    return tx.medicineFormulationRecord.create({ data: {
      medicineId: medicine.id,
      version: (latest?.version ?? 0) + 1,
      identitySnapshot: medicineIdentitySnapshot(medicine),
      activeIngredients: input.activeIngredients.map((item) => item.trim()),
      route: input.route.trim(),
      releaseCharacteristics: input.releaseCharacteristics.trim(),
      evidenceReference: input.evidenceReference.trim(),
    } })
  }, { isolationLevel: 'Serializable' })
}

export async function requestMedicineEquivalence(input: {
  sourceFormulationId: string
  alternativeFormulationId: string
  evidenceReference: string
}) {
  if (!input.evidenceReference.trim()) throw new HttpError(400, 'Evidence reference is required')
  return prisma.$transaction(async (tx) => {
    const forms = await tx.medicineFormulationRecord.findMany({
      where: { id: { in: [input.sourceFormulationId, input.alternativeFormulationId] } },
    })
    if (forms.length !== 2 || forms[0].medicineId === forms[1].medicineId) {
      throw new HttpError(400, 'Two distinct medicine formulations are required')
    }
    return tx.medicineEquivalenceReview.create({ data: {
      sourceFormulationId: input.sourceFormulationId,
      alternativeFormulationId: input.alternativeFormulationId,
      evidenceReference: input.evidenceReference.trim(),
    } })
  }, { isolationLevel: 'Serializable' })
}

/** Records an explicit clinical decision. Call only from an independently approved clinical workflow. */
export async function recordEquivalenceDecision(input: {
  reviewId: string
  reviewerId: string
  decision: EquivalenceDecision
  reason: string
  policyId?: string
  validUntil?: Date
}) {
  if (!input.reason.trim() || !input.reviewerId.trim()) throw new HttpError(400, 'Reviewer and reason are required')
  const reviewer = await prisma.user.findUnique({ where: { id: input.reviewerId }, select: { role: true,
    assignments: { select: { deskRole: true, canVerifyMedicines: true, store: { select: { status: true } } } },
    pharmacistVerification: { select: { suspended: true, registrationExpiresAt: true, verifiedAt: true } } } })
  const assigned = reviewer?.role === 'STAFF' && reviewer.assignments.some((assignment) =>
    assignment.store.status !== 'archived' && assignment.deskRole === 'PHARMACIST' && assignment.canVerifyMedicines)
  const verified = reviewer?.pharmacistVerification && !reviewer.pharmacistVerification.suspended &&
    reviewer.pharmacistVerification.verifiedAt <= new Date() && reviewer.pharmacistVerification.registrationExpiresAt > new Date()
  if (!assigned || !verified) {
    throw new HttpError(403, 'A verified assigned pharmacist must record the clinical decision')
  }
  return prisma.$transaction(async (tx) => {
    const review = await tx.medicineEquivalenceReview.findUnique({ where: { id: input.reviewId } })
    if (!review) throw new HttpError(404, 'Review not found')
    const renewal = review.status === 'approved' && input.decision === 'approved' &&
      (!review.validUntil || review.validUntil.getTime() <= Date.now())
    if (!renewal && !canTransitionEquivalence(review.status, input.decision)) throw new HttpError(409, 'Invalid review transition')
    if (input.decision === 'approved') {
      const maxValidUntil = new Date()
      maxValidUntil.setUTCMonth(maxValidUntil.getUTCMonth() + 12)
      if (!input.validUntil) input.validUntil = maxValidUntil
      if (!Number.isFinite(input.validUntil.getTime()) || input.validUntil.getTime() <= Date.now()) {
        throw new HttpError(400, 'An explicit future review expiry is required')
      }
      if (input.validUntil.getTime() > maxValidUntil.getTime() + 60_000) {
        throw new HttpError(400, 'Alternative approval validity cannot exceed 12 months')
      }
      const policy = input.policyId && await tx.medicineEquivalencePolicy.findUnique({ where: { id: input.policyId } })
      if (!policy || !policy.enabled || !policy.reference.trim()) {
        throw new HttpError(409, 'An enabled clinical policy is required')
      }
      const forms = await tx.medicineFormulationRecord.findMany({
        where: { id: { in: [review.sourceFormulationId, review.alternativeFormulationId] } },
        include: { medicine: true },
      })
      if (forms.length !== 2) throw new HttpError(409, 'Review formulations are missing')
      const source = forms.find((form) => form.id === review.sourceFormulationId)
      const alternative = forms.find((form) => form.id === review.alternativeFormulationId)
      if (!source || !alternative || !matchesConservativeClinicalFormulation({ source, alternative })) {
        throw new HttpError(409, 'Recorded ingredients, strength, form, route, and release profile do not match')
      }
      for (const form of forms) {
        const latest = await tx.medicineFormulationRecord.findFirst({
          where: { medicineId: form.medicineId }, orderBy: { version: 'desc' },
        })
        if (latest?.id !== form.id || !matchesMedicineIdentity(form.identitySnapshot, form.medicine)) {
          throw new HttpError(409, 'Medicine formulation has changed')
        }
      }
    }
    const updated = await tx.medicineEquivalenceReview.updateMany({
      where: { id: review.id, status: review.status },
      data: { status: input.decision, ...(input.decision === 'approved' ? { policyId: input.policyId, validUntil: input.validUntil } : {}) },
    })
    if (updated.count !== 1) throw new HttpError(409, 'Review changed during decision')
    await tx.medicineEquivalenceEvent.create({ data: {
      reviewId: review.id, reviewerId: input.reviewerId, decision: input.decision, reason: input.reason.trim(),
    } })
    return tx.medicineEquivalenceReview.findUniqueOrThrow({ where: { id: review.id } })
  }, { isolationLevel: 'Serializable' })
}

/** Returns only current, explicitly approved reviews under an enabled policy. */
export async function listCurrentMedicineApprovals(medicineId: string) {
  const reviews = await prisma.medicineEquivalenceReview.findMany({
    where: { status: 'approved', validUntil: { gt: new Date() }, policy: { enabled: true }, sourceFormulation: { medicineId } },
    include: {
      sourceFormulation: { include: { medicine: true } },
      alternativeFormulation: { include: { medicine: true } },
      policy: true,
      events: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1,
        include: { reviewer: { select: { id: true, role: true, deskRole: true,
          assignments: { select: { deskRole: true, canVerifyMedicines: true, store: { select: { status: true } } } },
          pharmacistVerification: { select: { suspended: true, registrationExpiresAt: true, verifiedAt: true } } } } } },
    },
  })
  const current = []
  for (const review of reviews) {
    const decision = review.events[0]
    if (!hasRecordedPharmacistDecision({ policyReference: review.policy?.reference, decision: decision?.decision,
      reviewer: decision?.reviewer })) continue
    const forms = [review.sourceFormulation, review.alternativeFormulation]
    const latest = await prisma.medicineFormulationRecord.findMany({
      where: { medicineId: { in: forms.map((form) => form.medicineId) } },
      orderBy: { version: 'desc' },
      distinct: ['medicineId'],
    })
    const source = forms.find((form) => form.id === review.sourceFormulationId)
    const alternative = forms.find((form) => form.id === review.alternativeFormulationId)
    if (source && alternative && matchesConservativeClinicalFormulation({ source, alternative }) &&
      forms.every((form) => latest.some((item) => item.id === form.id) &&
        matchesMedicineIdentity(form.identitySnapshot, form.medicine))) current.push(review)
  }
  return current
}
