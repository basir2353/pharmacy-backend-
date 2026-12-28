import { Router } from 'express'
import { z } from 'zod'
import { requireAuth, requireRole } from '../middleware/auth.js'
import { HttpError } from '../lib/http.js'
import { prisma } from '../lib/prisma.js'
import { assertAuthorizedAlternativePharmacist, assertCanVerifyMedicines, assertSuperAdmin } from '../services/permissions.js'
import { recordMedicineFormulation, requestMedicineEquivalence, recordEquivalenceDecision } from '../services/medicineEquivalence.js'
import { recordPharmacistVerification } from '../services/pharmacistVerification.js'

export const clinicalReviewsRouter = Router()
clinicalReviewsRouter.use(requireAuth, requireRole('ADMIN', 'STAFF'))

clinicalReviewsRouter.get('/medicines', async (_req, res, next) => {
  try {
    const medicines = await prisma.medicine.findMany({ select: { id: true, canonicalName: true, genericName: true, brand: true, manufacturer: true, strength: true, dosageForm: true },
      orderBy: [{ canonicalName: 'asc' }, { id: 'asc' }] })
    res.json({ medicines })
  } catch (error) { next(error) }
})

clinicalReviewsRouter.get('/formulations', async (_req, res, next) => {
  try {
    const formulations = await prisma.medicineFormulationRecord.findMany({ include: { medicine: { select: {
      id: true, canonicalName: true, genericName: true, brand: true, manufacturer: true, strength: true, dosageForm: true,
    } } }, orderBy: [{ medicineId: 'asc' }, { version: 'desc' }] })
    res.json({ formulations })
  } catch (error) { next(error) }
})

clinicalReviewsRouter.get('/pharmacist-verifications', async (req, res, next) => {
  try {
    assertSuperAdmin(req.user!)
    const rows = await prisma.pharmacistVerification.findMany({
      include: { user: { select: { id: true, name: true, email: true } } },
      orderBy: [{ verifiedAt: 'desc' }, { id: 'desc' }],
    })
    res.json({ verifications: rows })
  } catch (error) { next(error) }
})

clinicalReviewsRouter.post('/pharmacist-verifications', async (req, res, next) => {
  try {
    assertSuperAdmin(req.user!)
    const body = z.object({
      userId: z.string().min(1),
      registrationNumber: z.string().trim().min(1).max(80),
      issuingCouncil: z.string().trim().min(1).max(120),
      registrationExpiresAt: z.string().datetime(),
    }).strict().parse(req.body)
    const verification = await recordPharmacistVerification({
      actorId: req.user!.id, userId: body.userId, registrationNumber: body.registrationNumber,
      issuingCouncil: body.issuingCouncil, registrationExpiresAt: new Date(body.registrationExpiresAt),
    })
    await prisma.auditLog.create({ data: { actorId: req.user!.id, action: 'clinical.pharmacist.verify',
      detail: `Recorded pharmacist verification for ${verification.userId}` } })
    res.status(201).json({ verification })
  } catch (error) { next(error instanceof z.ZodError ? new HttpError(400, 'Check the pharmacist verification details') : error) }
})

clinicalReviewsRouter.get('/policies', async (req, res, next) => {
  try {
    assertSuperAdmin(req.user!)
    res.json({ policies: await prisma.medicineEquivalencePolicy.findMany({ orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }) })
  } catch (error) { next(error) }
})

clinicalReviewsRouter.post('/policies', async (req, res, next) => {
  try {
    assertSuperAdmin(req.user!)
    const body = z.object({ version: z.string().trim().min(1).max(80), reference: z.string().trim().min(1).max(500) }).strict().parse(req.body)
    const policy = await prisma.medicineEquivalencePolicy.create({ data: { ...body, enabled: false } })
    await prisma.auditLog.create({ data: { actorId: req.user!.id, action: 'clinical.policy.draft',
      detail: `Created disabled clinical policy ${policy.version}` } })
    res.status(201).json({ policy, state: 'draft_disabled' })
  } catch (error) { next(error instanceof z.ZodError ? new HttpError(400, 'Check the clinical policy details') : error) }
})

clinicalReviewsRouter.post('/policies/:id/enable', async (req, res, next) => {
  try {
    assertSuperAdmin(req.user!)
    if (process.env.HERA_CLINICAL_POLICY_APPROVAL_ENABLED !== '1') {
      throw new HttpError(409, 'Clinical policy activation is disabled in this environment')
    }
    const body = z.object({ reference: z.string().trim().min(1).max(500) }).strict().parse(req.body)
    const policy = await prisma.medicineEquivalencePolicy.findUnique({ where: { id: req.params.id } })
    if (!policy) throw new HttpError(404, 'Clinical policy not found')
    if (!policy.version.trim() || !policy.reference.trim()) {
      throw new HttpError(409, 'An incomplete clinical policy cannot be activated')
    }
    if (policy.enabled) throw new HttpError(409, 'This clinical policy is already enabled')
    if (policy.reference !== body.reference) throw new HttpError(409, 'The approval reference does not match this policy')
    const enabled = await prisma.$transaction(async (tx) => {
      const updated = await tx.medicineEquivalencePolicy.update({ where: { id: policy.id }, data: { enabled: true } })
      await tx.auditLog.create({ data: { actorId: req.user!.id, action: 'clinical.policy.enable',
        detail: `Enabled clinical policy ${policy.version} with approved reference` } })
      return updated
    })
    res.json({ policy: enabled, state: 'enabled_by_explicit_approval' })
  } catch (error) { next(error instanceof z.ZodError ? new HttpError(400, 'Check the clinical policy approval reference') : error) }
})

clinicalReviewsRouter.get('/reviews', async (_req, res, next) => {
  try {
    const [reviews, policies] = await Promise.all([
      prisma.medicineEquivalenceReview.findMany({ take: 100, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        include: { sourceFormulation: { include: { medicine: true } }, alternativeFormulation: { include: { medicine: true } },
          events: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] } } }),
      prisma.medicineEquivalencePolicy.findMany({ where: { enabled: true }, select: { id: true, version: true, reference: true } }),
    ])
    res.json({ reviews, policies: policies.filter((policy) => policy.reference.trim()) })
  } catch (error) { next(error) }
})

clinicalReviewsRouter.post('/formulations', async (req, res, next) => {
  try {
    await assertCanVerifyMedicines(req.user!.id, req.user!.role)
    const body = z.object({ medicineId: z.string().min(1), activeIngredients: z.array(z.string().min(1)).min(1),
      route: z.string().min(1), releaseCharacteristics: z.string().min(1), evidenceReference: z.string().min(1) }).parse(req.body)
    res.status(201).json(await recordMedicineFormulation(body))
  } catch (error) { next(error instanceof z.ZodError ? new HttpError(400, 'Check formulation details') : error) }
})

clinicalReviewsRouter.post('/reviews', async (req, res, next) => {
  try {
    await assertCanVerifyMedicines(req.user!.id, req.user!.role)
    const body = z.object({ sourceFormulationId: z.string().min(1), alternativeFormulationId: z.string().min(1),
      evidenceReference: z.string().min(1) }).parse(req.body)
    res.status(201).json(await requestMedicineEquivalence(body))
  } catch (error) { next(error instanceof z.ZodError ? new HttpError(400, 'Check review details') : error) }
})

clinicalReviewsRouter.post('/reviews/:id/decision', async (req, res, next) => {
  try {
    const body = z.object({ decision: z.enum(['approved', 'rejected', 'revoked']), reason: z.string().trim().min(1).max(2000),
      policyId: z.string().min(1).optional(), validUntil: z.string().datetime().optional() }).parse(req.body)
    await assertAuthorizedAlternativePharmacist(req.user!.id, req.user!.role)
    res.json(await recordEquivalenceDecision({ reviewId: req.params.id, reviewerId: req.user!.id,
      decision: body.decision, reason: body.reason, policyId: body.policyId,
      validUntil: body.validUntil ? new Date(body.validUntil) : undefined }))
  } catch (error) { next(error instanceof z.ZodError ? new HttpError(400, 'Check the review decision') : error) }
})
