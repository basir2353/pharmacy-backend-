import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { onboardingDocumentRevision, planOnboardingTransition, type OnboardingStatus } from '../domain/onboardingLifecycle.js'
import { isPakistanCoordinate } from '../domain/pakistanLocation.js'
import { pharmacyOnboardingPresentation } from '../domain/pharmacyOnboardingPresentation.js'

type Application = { id: string; storeId: string | null; pharmacistId: string | null; status: OnboardingStatus; revision: number }
type Document = { id: string; revision: number; category: string; storageReference: string; mediaType: string; byteSize: number }
type Event = { id: string; actorId: string; revision: number; fromStatus: OnboardingStatus; toStatus: OnboardingStatus; reason: string; createdAt: Date }

export async function listPharmacyOnboardingApplications(input: { status?: OnboardingStatus; offset?: number; limit?: number } = {}) {
  const offset = input.offset ?? 0
  const limit = input.limit ?? 25
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new Error('Invalid application page')
  }
  return prisma.$queryRaw<Array<{ id: string; storeId: string; name: string; city: string | null;
    status: OnboardingStatus; revision: number; createdAt: Date }>>`
    SELECT a.id, a."storeId", s.name, s.city, a.status::text AS status, a.revision, a."createdAt"
    FROM "OnboardingApplication" a JOIN "Store" s ON s.id = a."storeId"
    WHERE (${input.status ?? null}::text IS NULL OR a.status::text = ${input.status ?? null}::text)
    ORDER BY a."createdAt" DESC, a.id DESC LIMIT ${limit} OFFSET ${offset}
  `
}

export async function getPharmacyOnboardingReview(id: string) {
  const snapshot = await getOnboardingApplication(id)
  if (!snapshot.application.storeId) throw new Error('This application is not for a pharmacy')
  const store = await prisma.store.findUniqueOrThrow({ where: { id: snapshot.application.storeId },
    select: { id: true, name: true, address: true, city: true, country: true, phone: true, mapLat: true, mapLng: true, status: true } })
  return { ...snapshot, store }
}

export async function getPharmacyOnboardingPresentation(id: string, requiredCategories: readonly string[]) {
  return pharmacyOnboardingPresentation(await getPharmacyOnboardingReview(id), requiredCategories)
}

async function lockedApplication(tx: Prisma.TransactionClient, id: string): Promise<Application> {
  const rows = await tx.$queryRaw<Application[]>`
    SELECT id, "storeId", "pharmacistId", status::text AS status, revision
    FROM "OnboardingApplication" WHERE id = ${id} FOR UPDATE
  `
  if (!rows[0]) throw new Error('Application not found')
  return rows[0]
}

// Internal persistence operations. No HTTP routes or operational activation are enabled here.
export async function createOnboardingDraft(subject: { storeId: string } | { pharmacistId: string }): Promise<Application> {
  const storeId = 'storeId' in subject ? subject.storeId : null
  const pharmacistId = 'pharmacistId' in subject ? subject.pharmacistId : null
  if ((storeId == null) === (pharmacistId == null) || !(storeId || pharmacistId)) throw new Error('Choose one application subject')
  const id = randomUUID()
  await prisma.$executeRaw`
    INSERT INTO "OnboardingApplication" (id, "storeId", "pharmacistId", status, revision, "updatedAt")
    VALUES (${id}, ${storeId}, ${pharmacistId}, 'draft', 0, CURRENT_TIMESTAMP)
  `
  return { id, storeId, pharmacistId, status: 'draft', revision: 0 }
}

/** Return the existing application on a repeated draft creation request. */
export async function getOrCreatePharmacyOnboardingApplication(storeId: string): Promise<Application> {
  if (!storeId.trim()) throw new Error('A pharmacy is required')
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`
      INSERT INTO "OnboardingApplication" (id, "storeId", status, revision, "updatedAt")
      VALUES (${randomUUID()}, ${storeId}, 'draft', 0, CURRENT_TIMESTAMP)
      ON CONFLICT ("storeId") DO NOTHING
    `
    const rows = await tx.$queryRaw<Application[]>`
      SELECT id, "storeId", "pharmacistId", status::text AS status, revision
      FROM "OnboardingApplication" WHERE "storeId" = ${storeId}
    `
    if (!rows[0]) throw new Error('Application could not be created')
    return rows[0]
  })
}

export async function getOnboardingApplication(id: string): Promise<{
  application: Application; documents: Document[]; events: Event[]
}> {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Application[]>`
      SELECT id, "storeId", "pharmacistId", status::text AS status, revision FROM "OnboardingApplication" WHERE id = ${id}
    `
    if (!rows[0]) throw new Error('Application not found')
    const documents = await tx.$queryRaw<Document[]>`
      SELECT id, revision, category, "storageReference", "mediaType", "byteSize" FROM "OnboardingDocument"
      WHERE "applicationId" = ${id} ORDER BY revision, category
    `
    const events = await tx.$queryRaw<Event[]>`
      SELECT id, "actorId", revision, "fromStatus"::text AS "fromStatus", "toStatus"::text AS "toStatus", reason, "createdAt"
      FROM "OnboardingEvent" WHERE "applicationId" = ${id} ORDER BY "createdAt", id
    `
    return { application: rows[0], documents, events }
  }, { isolationLevel: 'RepeatableRead' })
}

export async function updatePharmacyOnboardingDraft(applicationId: string, input: {
  name?: string; address?: string; city?: string; country?: string; phone?: string
  mapLat?: number | null; mapLng?: number | null
}) {
  return prisma.$transaction(async (tx) => {
    const application = await lockedApplication(tx, applicationId)
    if (!application.storeId || !['draft', 'corrections_requested', 'rejected'].includes(application.status)) {
      throw new Error('This pharmacy application cannot be edited')
    }
    const store = await tx.store.findUniqueOrThrow({ where: { id: application.storeId } })
    if (store.status !== 'draft') throw new Error('Only draft pharmacy profiles can be edited')
    const lat = input.mapLat === undefined ? store.mapLat : input.mapLat
    const lng = input.mapLng === undefined ? store.mapLng : input.mapLng
    if ((lat == null) !== (lng == null) || (lat != null && lng != null && !isPakistanCoordinate(lat, lng))) {
      throw new Error('Provide a complete Pakistan map pin or clear both coordinates')
    }
    const changed = await tx.store.updateMany({ where: { id: store.id, status: 'draft' }, data: {
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(input.address !== undefined ? { address: input.address.trim() } : {}),
      ...(input.city !== undefined ? { city: input.city.trim() } : {}),
      ...(input.country !== undefined ? { country: input.country.trim() } : {}),
      ...(input.phone !== undefined ? { phone: input.phone.trim() } : {}),
      ...(input.mapLat !== undefined ? { mapLat: input.mapLat } : {}),
      ...(input.mapLng !== undefined ? { mapLng: input.mapLng } : {}),
    } })
    if (changed.count !== 1) throw new Error('The draft pharmacy profile changed')
    return tx.store.findUniqueOrThrow({ where: { id: store.id } })
  })
}

export async function recordOnboardingDocument(input: {
  applicationId: string; category: string; storageReference: string; mediaType: string; byteSize: number
}): Promise<void> {
  const category = input.category.trim()
  const reference = input.storageReference.trim()
  const mediaType = input.mediaType.trim()
  if (!category || !reference || !mediaType || !Number.isSafeInteger(input.byteSize) || input.byteSize <= 0 || input.byteSize > 2_147_483_647) {
    throw new Error('Complete document metadata is required')
  }
  await prisma.$transaction(async (tx) => {
    const application = await lockedApplication(tx, input.applicationId)
    const revision = onboardingDocumentRevision(application.status, application.revision)
    await tx.$executeRaw`
      INSERT INTO "OnboardingDocument" (id, "applicationId", revision, category, "storageReference", "mediaType", "byteSize")
      VALUES (${randomUUID()}, ${application.id}, ${revision}, ${category}, ${reference}, ${mediaType}, ${input.byteSize})
      ON CONFLICT ("applicationId", revision, category) DO UPDATE SET
        "storageReference" = EXCLUDED."storageReference", "mediaType" = EXCLUDED."mediaType", "byteSize" = EXCLUDED."byteSize"
    `
  })
}

export async function transitionOnboardingApplication(input: {
  applicationId: string; actorId: string; to: OnboardingStatus; reason: string; requiredCategories: readonly string[]
}): Promise<Application> {
  if (!input.actorId.trim()) throw new Error('A review or submission actor is required')
  return prisma.$transaction(async (tx) => {
    const application = await lockedApplication(tx, input.applicationId)
    const documents = input.to === 'submitted' ? await tx.$queryRaw<Document[]>`
      SELECT id, revision, category, "storageReference", "mediaType", "byteSize" FROM "OnboardingDocument"
      WHERE "applicationId" = ${application.id} AND revision = ${application.revision + 1}
    ` : []
    const plan = planOnboardingTransition({ from: application.status, to: input.to, revision: application.revision,
      reason: input.reason, requiredCategories: input.requiredCategories, submittedCategories: documents.map((doc) => doc.category) })
    await tx.$executeRaw`
      UPDATE "OnboardingApplication" SET status = ${input.to}::"OnboardingStatus", revision = ${plan.revision}, "updatedAt" = CURRENT_TIMESTAMP
      WHERE id = ${application.id}
    `
    await tx.$executeRaw`
      INSERT INTO "OnboardingEvent" (id, "applicationId", "actorId", revision, "fromStatus", "toStatus", reason)
      VALUES (${randomUUID()}, ${application.id}, ${input.actorId}, ${plan.revision}, ${application.status}::"OnboardingStatus", ${input.to}::"OnboardingStatus", ${plan.reason})
    `
    return { ...application, status: input.to, revision: plan.revision }
  })
}
