import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { z } from 'zod'
import { HttpError } from '../lib/http.js'
import { prisma } from '../lib/prisma.js'
import { requireAuth, requireRole } from '../middleware/auth.js'
import { assertStoreAccess, assertSuperAdmin } from '../services/permissions.js'

export const adminClarificationsRouter = Router()
adminClarificationsRouter.use(requireAuth, requireRole('ADMIN', 'STAFF'))

adminClarificationsRouter.get('/messages/:threadId/clarifications', async (req, res, next) => {
  try {
    const threadId = String(req.params.threadId || '').trim()
    const thread = await prisma.messageThread.findUnique({
      where: { id: threadId },
      select: { id: true, storeId: true },
    })
    if (!thread) throw new HttpError(404, 'Conversation not found')
    if (thread.storeId) {
      await assertStoreAccess(req.user!, thread.storeId)
    }

    const rows = await prisma.$queryRaw<
      Array<{
        id: string
        prescriptionNumber: string
        question: string
        response: string | null
        answeredAt: Date | null
      }>
    >`
      SELECT
        pc.id,
        p.number AS "prescriptionNumber",
        pc.question,
        pc.response,
        pc."answeredAt"
      FROM "PrescriptionClarification" pc
      INNER JOIN "ConsultationRecord" cr ON cr.id = pc."consultationId"
      INNER JOIN "Prescription" p ON p.id = pc."prescriptionId"
      WHERE cr."threadId" = ${threadId}
      ORDER BY pc."createdAt" DESC
    `

    res.json({
      clarifications: rows.map((row) => ({
        id: row.id,
        prescriptionNumber: row.prescriptionNumber,
        question: row.question,
        response: row.response,
        answeredAt: row.answeredAt ? row.answeredAt.toISOString() : null,
      })),
    })
  } catch (error) {
    next(error)
  }
})

const answerSchema = z.object({
  response: z.string().trim().min(1, 'Enter a response').max(1000),
})

adminClarificationsRouter.post('/clarifications/:id/answer', async (req, res, next) => {
  try {
    const id = String(req.params.id || '').trim()
    const body = answerSchema.parse(req.body)

    const existing = await prisma.$queryRaw<
      Array<{ id: string; storeId: string | null; answeredAt: Date | null }>
    >`
      SELECT pc.id, mt."storeId", pc."answeredAt"
      FROM "PrescriptionClarification" pc
      INNER JOIN "ConsultationRecord" cr ON cr.id = pc."consultationId"
      INNER JOIN "MessageThread" mt ON mt.id = cr."threadId"
      WHERE pc.id = ${id}
      LIMIT 1
    `
    if (!existing.length) throw new HttpError(404, 'Clarification not found')
    if (existing[0].storeId) {
      await assertStoreAccess(req.user!, existing[0].storeId)
    }
    if (existing[0].answeredAt) {
      throw new HttpError(409, 'This clarification has already been answered')
    }

    await prisma.$executeRaw`
      UPDATE "PrescriptionClarification"
      SET response = ${body.response}, "answeredAt" = NOW()
      WHERE id = ${id}
    `
    res.json({ ok: true })
  } catch (error) {
    next(error instanceof z.ZodError ? new HttpError(400, error.issues[0]?.message || 'Invalid response') : error)
  }
})

export const adminClinicalRouter = Router()
adminClinicalRouter.use(requireAuth, requireRole('ADMIN', 'STAFF'))

adminClinicalRouter.get('/medicines', async (_req, res, next) => {
  try {
    const medicines = await prisma.medicine.findMany({
      select: {
        id: true,
        canonicalName: true,
        genericName: true,
        brand: true,
        manufacturer: true,
        strength: true,
        dosageForm: true,
      },
      orderBy: [{ canonicalName: 'asc' }, { brand: 'asc' }],
    })
    res.json({ medicines })
  } catch (error) {
    next(error)
  }
})

adminClinicalRouter.get('/formulations', async (_req, res, next) => {
  try {
    const rows = await prisma.$queryRaw<
      Array<{
        id: string
        version: number
        medicineId: string
        canonicalName: string
        genericName: string
        brand: string
        manufacturer: string
        strength: string
        dosageForm: string
      }>
    >`
      SELECT
        f.id,
        f.version,
        m.id AS "medicineId",
        m."canonicalName",
        m."genericName",
        m.brand,
        m.manufacturer,
        m.strength,
        m."dosageForm"
      FROM "MedicineFormulationRecord" f
      INNER JOIN "Medicine" m ON m.id = f."medicineId"
      ORDER BY m."canonicalName" ASC, f.version DESC
    `
    res.json({
      formulations: rows.map((r) => ({
        id: r.id,
        version: r.version,
        medicine: {
          id: r.medicineId,
          canonicalName: r.canonicalName,
          genericName: r.genericName,
          brand: r.brand,
          manufacturer: r.manufacturer,
          strength: r.strength,
          dosageForm: r.dosageForm,
        },
      })),
    })
  } catch (error) {
    next(error)
  }
})

const formulationSchema = z.object({
  medicineId: z.string().trim().min(1),
  activeIngredients: z.array(z.string().trim().min(1)).min(1),
  route: z.string().trim().min(1).max(120),
  releaseCharacteristics: z.string().trim().min(1).max(200),
  evidenceReference: z.string().trim().min(1).max(500),
})

adminClinicalRouter.post('/formulations', async (req, res, next) => {
  try {
    const body = formulationSchema.parse(req.body)
    const medicine = await prisma.medicine.findUnique({ where: { id: body.medicineId } })
    if (!medicine) throw new HttpError(404, 'Medicine not found')

    const latest = await prisma.$queryRaw<Array<{ maxVersion: number | null }>>`
      SELECT MAX(version) AS "maxVersion"
      FROM "MedicineFormulationRecord"
      WHERE "medicineId" = ${body.medicineId}
    `
    const nextVersion = (latest[0]?.maxVersion ?? 0) + 1
    const id = randomUUID()
    const snapshot = JSON.stringify({
      canonicalName: medicine.canonicalName,
      genericName: medicine.genericName,
      brand: medicine.brand,
      manufacturer: medicine.manufacturer,
      strength: medicine.strength,
      dosageForm: medicine.dosageForm,
    })
    const ingredientsJson = JSON.stringify(body.activeIngredients)

    await prisma.$executeRaw`
      INSERT INTO "MedicineFormulationRecord"
        (id, "medicineId", version, "identitySnapshot", "activeIngredients", route, "releaseCharacteristics", "evidenceReference", "createdAt")
      VALUES
        (${id}, ${body.medicineId}, ${nextVersion}, ${snapshot}::jsonb, ${ingredientsJson}::jsonb, ${body.route}, ${body.releaseCharacteristics}, ${body.evidenceReference}, NOW())
    `
    res.status(201).json({ id, version: nextVersion })
  } catch (error) {
    next(error instanceof z.ZodError ? new HttpError(400, error.issues[0]?.message || 'Invalid formulation') : error)
  }
})

adminClinicalRouter.get('/reviews', async (_req, res, next) => {
  try {
    const [reviewRows, eventRows, policies] = await Promise.all([
      prisma.$queryRaw<
        Array<{
          id: string
          status: string
          validUntil: Date | null
          sourceId: string
          sourceVersion: number
          sourceMedId: string
          sourceCanonical: string
          sourceGeneric: string
          sourceBrand: string
          sourceManufacturer: string
          sourceStrength: string
          sourceDosage: string
          altId: string
          altVersion: number
          altMedId: string
          altCanonical: string
          altGeneric: string
          altBrand: string
          altManufacturer: string
          altStrength: string
          altDosage: string
        }>
      >`
        SELECT
          r.id,
          r.status::text AS status,
          r."validUntil",
          sf.id AS "sourceId", sf.version AS "sourceVersion",
          sm.id AS "sourceMedId", sm."canonicalName" AS "sourceCanonical", sm."genericName" AS "sourceGeneric",
          sm.brand AS "sourceBrand", sm.manufacturer AS "sourceManufacturer", sm.strength AS "sourceStrength", sm."dosageForm" AS "sourceDosage",
          af.id AS "altId", af.version AS "altVersion",
          am.id AS "altMedId", am."canonicalName" AS "altCanonical", am."genericName" AS "altGeneric",
          am.brand AS "altBrand", am.manufacturer AS "altManufacturer", am.strength AS "altStrength", am."dosageForm" AS "altDosage"
        FROM "MedicineEquivalenceReview" r
        INNER JOIN "MedicineFormulationRecord" sf ON sf.id = r."sourceFormulationId"
        INNER JOIN "Medicine" sm ON sm.id = sf."medicineId"
        INNER JOIN "MedicineFormulationRecord" af ON af.id = r."alternativeFormulationId"
        INNER JOIN "Medicine" am ON am.id = af."medicineId"
        ORDER BY r."createdAt" DESC
      `,
      prisma.$queryRaw<
        Array<{ id: string; reviewId: string; decision: string; reason: string; createdAt: Date; reviewerId: string }>
      >`
        SELECT id, "reviewId", decision::text AS decision, reason, "createdAt", "reviewerId"
        FROM "MedicineEquivalenceEvent"
        ORDER BY "createdAt" DESC
      `,
      prisma.$queryRaw<Array<{ id: string; version: string; reference: string; enabled: boolean }>>`
        SELECT id, version, reference, enabled
        FROM "MedicineEquivalencePolicy"
        WHERE enabled = true
        ORDER BY "createdAt" DESC
      `,
    ])

    const eventsByReview = new Map<string, Array<{ id: string; decision: string; reason: string; createdAt: string; reviewerId: string }>>()
    for (const ev of eventRows) {
      const list = eventsByReview.get(ev.reviewId) ?? []
      list.push({
        id: ev.id,
        decision: ev.decision,
        reason: ev.reason,
        createdAt: ev.createdAt.toISOString(),
        reviewerId: ev.reviewerId,
      })
      eventsByReview.set(ev.reviewId, list)
    }

    res.json({
      policies,
      reviews: reviewRows.map((r) => ({
        id: r.id,
        status: r.status,
        validUntil: r.validUntil ? r.validUntil.toISOString() : null,
        sourceFormulation: {
          id: r.sourceId,
          version: r.sourceVersion,
          medicine: {
            id: r.sourceMedId,
            canonicalName: r.sourceCanonical,
            genericName: r.sourceGeneric,
            brand: r.sourceBrand,
            manufacturer: r.sourceManufacturer,
            strength: r.sourceStrength,
            dosageForm: r.sourceDosage,
          },
        },
        alternativeFormulation: {
          id: r.altId,
          version: r.altVersion,
          medicine: {
            id: r.altMedId,
            canonicalName: r.altCanonical,
            genericName: r.altGeneric,
            brand: r.altBrand,
            manufacturer: r.altManufacturer,
            strength: r.altStrength,
            dosageForm: r.altDosage,
          },
        },
        events: eventsByReview.get(r.id) ?? [],
      })),
    })
  } catch (error) {
    next(error)
  }
})

const reviewSchema = z.object({
  sourceFormulationId: z.string().trim().min(1),
  alternativeFormulationId: z.string().trim().min(1),
  evidenceReference: z.string().trim().min(1).max(500),
})

adminClinicalRouter.post('/reviews', async (req, res, next) => {
  try {
    const body = reviewSchema.parse(req.body)
    if (body.sourceFormulationId === body.alternativeFormulationId) {
      throw new HttpError(400, 'Source and alternative formulations must be different')
    }
    const existingPair = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "MedicineEquivalenceReview"
      WHERE "sourceFormulationId" = ${body.sourceFormulationId}
        AND "alternativeFormulationId" = ${body.alternativeFormulationId}
      LIMIT 1
    `
    if (existingPair.length) {
      throw new HttpError(409, 'A clinical review for this formulation pair already exists')
    }

    const id = randomUUID()
    await prisma.$executeRaw`
      INSERT INTO "MedicineEquivalenceReview"
        (id, "sourceFormulationId", "alternativeFormulationId", status, "evidenceReference", "createdAt", "updatedAt")
      VALUES
        (${id}, ${body.sourceFormulationId}, ${body.alternativeFormulationId}, 'pending'::"MedicineEquivalenceStatus", ${body.evidenceReference}, NOW(), NOW())
    `
    res.status(201).json({ id })
  } catch (error) {
    next(error instanceof z.ZodError ? new HttpError(400, error.issues[0]?.message || 'Invalid review request') : error)
  }
})

const decisionSchema = z.object({
  decision: z.enum(['approved', 'rejected', 'revoked']),
  reason: z.string().trim().min(1, 'Decision reason is required').max(1000),
  policyId: z.string().trim().min(1).optional(),
  validUntil: z.string().datetime().optional(),
})

adminClinicalRouter.post('/reviews/:id/decision', async (req, res, next) => {
  try {
    const actor = await prisma.user.findUnique({
      where: { id: req.user!.id },
      select: { deskRole: true, assignments: { select: { deskRole: true } } },
    })
    const isPharmacist =
      actor?.deskRole === 'PHARMACIST' ||
      Boolean(actor?.assignments.some((a) => a.deskRole === 'PHARMACIST'))
    if (!isPharmacist) {
      throw new HttpError(403, 'Only a verified pharmacist can record clinical equivalence decisions')
    }
    const verification = await prisma.$queryRaw<Array<{ id: string; suspended: boolean; registrationExpiresAt: Date }>>`
      SELECT id, suspended, "registrationExpiresAt"
      FROM "PharmacistVerification"
      WHERE "userId" = ${req.user!.id}
      LIMIT 1
    `
    if (!verification.length || verification[0].suspended || verification[0].registrationExpiresAt <= new Date()) {
      throw new HttpError(403, 'Active pharmacist registration verification is required')
    }

    const id = String(req.params.id || '').trim()
    const body = decisionSchema.parse(req.body)

    if (body.decision === 'approved') {
      if (!body.policyId || !body.validUntil) {
        throw new HttpError(400, 'Approval requires an enabled policy and validUntil date')
      }
      const policy = await prisma.$queryRaw<Array<{ id: string; enabled: boolean }>>`
        SELECT id, enabled FROM "MedicineEquivalencePolicy" WHERE id = ${body.policyId} LIMIT 1
      `
      if (!policy.length || !policy[0].enabled) {
        throw new HttpError(400, 'Selected clinical policy is not enabled')
      }
    }

    const validUntilDate = body.decision === 'approved' && body.validUntil ? new Date(body.validUntil) : null
    const updated = await prisma.$executeRaw`
      UPDATE "MedicineEquivalenceReview"
      SET
        status = ${body.decision}::"MedicineEquivalenceStatus",
        "policyId" = ${body.decision === 'approved' ? body.policyId! : null},
        "validUntil" = ${validUntilDate},
        "updatedAt" = NOW()
      WHERE id = ${id}
    `
    if (!updated) throw new HttpError(404, 'Clinical review not found')

    await prisma.$executeRaw`
      INSERT INTO "MedicineEquivalenceEvent" (id, "reviewId", "reviewerId", decision, reason, "createdAt")
      VALUES (${randomUUID()}, ${id}, ${req.user!.id}, ${body.decision}::"MedicineEquivalenceStatus", ${body.reason}, NOW())
    `
    res.json({ ok: true })
  } catch (error) {
    next(error instanceof z.ZodError ? new HttpError(400, error.issues[0]?.message || 'Invalid decision') : error)
  }
})

adminClinicalRouter.get('/policies', async (req, res, next) => {
  try {
    assertSuperAdmin(req.user!)
    const policies = await prisma.$queryRaw<Array<{ id: string; version: string; reference: string; enabled: boolean }>>`
      SELECT id, version, reference, enabled
      FROM "MedicineEquivalencePolicy"
      ORDER BY "createdAt" DESC
    `
    res.json({ policies })
  } catch (error) {
    next(error)
  }
})

const createPolicySchema = z.object({
  version: z.string().trim().min(1).max(80),
  reference: z.string().trim().min(1).max(500),
})

adminClinicalRouter.post('/policies', async (req, res, next) => {
  try {
    assertSuperAdmin(req.user!)
    const body = createPolicySchema.parse(req.body)
    const id = randomUUID()
    await prisma.$executeRaw`
      INSERT INTO "MedicineEquivalencePolicy" (id, version, reference, enabled, "createdAt")
      VALUES (${id}, ${body.version}, ${body.reference}, false, NOW())
    `
    res.status(201).json({ id })
  } catch (error) {
    next(error instanceof z.ZodError ? new HttpError(400, error.issues[0]?.message || 'Invalid policy') : error)
  }
})

adminClinicalRouter.post('/policies/:id/enable', async (req, res, next) => {
  try {
    assertSuperAdmin(req.user!)
    const id = String(req.params.id || '').trim()
    const { reference } = z.object({ reference: z.string().trim().min(1).max(500) }).parse(req.body)
    const rows = await prisma.$queryRaw<Array<{ id: string; reference: string }>>`
      SELECT id, reference FROM "MedicineEquivalencePolicy" WHERE id = ${id} LIMIT 1
    `
    if (!rows.length) throw new HttpError(404, 'Policy not found')
    if (rows[0].reference !== reference) {
      throw new HttpError(400, 'Approval reference does not match the recorded policy reference')
    }
    await prisma.$executeRaw`UPDATE "MedicineEquivalencePolicy" SET enabled = true WHERE id = ${id}`
    res.json({ ok: true })
  } catch (error) {
    next(error instanceof z.ZodError ? new HttpError(400, error.issues[0]?.message || 'Invalid reference') : error)
  }
})

adminClinicalRouter.get('/pharmacist-verifications', async (req, res, next) => {
  try {
    assertSuperAdmin(req.user!)
    const rows = await prisma.$queryRaw<
      Array<{
        id: string
        registrationNumber: string
        issuingCouncil: string
        registrationExpiresAt: Date
        suspended: boolean
        userName: string
        userEmail: string
      }>
    >`
      SELECT
        pv.id,
        pv."registrationNumber",
        pv."issuingCouncil",
        pv."registrationExpiresAt",
        pv.suspended,
        u.name AS "userName",
        u.email AS "userEmail"
      FROM "PharmacistVerification" pv
      INNER JOIN "User" u ON u.id = pv."userId"
      ORDER BY pv."createdAt" DESC
    `
    res.json({
      verifications: rows.map((r) => ({
        id: r.id,
        registrationNumber: r.registrationNumber,
        issuingCouncil: r.issuingCouncil,
        registrationExpiresAt: r.registrationExpiresAt.toISOString(),
        suspended: r.suspended,
        user: { name: r.userName, email: r.userEmail },
      })),
    })
  } catch (error) {
    next(error)
  }
})

const verificationSchema = z.object({
  userId: z.string().trim().min(1),
  registrationNumber: z.string().trim().min(1).max(80),
  issuingCouncil: z.string().trim().min(1).max(120),
  registrationExpiresAt: z.string().datetime(),
})

adminClinicalRouter.post('/pharmacist-verifications', async (req, res, next) => {
  try {
    assertSuperAdmin(req.user!)
    const body = verificationSchema.parse(req.body)
    const user = await prisma.user.findUnique({ where: { id: body.userId }, select: { id: true } })
    if (!user) throw new HttpError(404, 'Pharmacist user not found')

    const expiresAt = new Date(body.registrationExpiresAt)
    const id = randomUUID()
    await prisma.$executeRaw`
      INSERT INTO "PharmacistVerification"
        (id, "userId", "registrationNumber", "issuingCouncil", "registrationExpiresAt", "verifiedAt", "verifiedById", suspended, "createdAt", "updatedAt")
      VALUES
        (${id}, ${body.userId}, ${body.registrationNumber}, ${body.issuingCouncil}, ${expiresAt}, NOW(), ${req.user!.id}, false, NOW(), NOW())
      ON CONFLICT ("userId") DO UPDATE SET
        "registrationNumber" = EXCLUDED."registrationNumber",
        "issuingCouncil" = EXCLUDED."issuingCouncil",
        "registrationExpiresAt" = EXCLUDED."registrationExpiresAt",
        "verifiedAt" = NOW(),
        "verifiedById" = EXCLUDED."verifiedById",
        suspended = false,
        "updatedAt" = NOW()
    `
    res.status(201).json({ ok: true })
  } catch (error) {
    next(error instanceof z.ZodError ? new HttpError(400, error.issues[0]?.message || 'Invalid verification') : error)
  }
})
