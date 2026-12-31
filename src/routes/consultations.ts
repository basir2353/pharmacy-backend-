import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { z } from 'zod'
import { HttpError } from '../lib/http.js'
import { prisma } from '../lib/prisma.js'
import { requireAuth, requireRole } from '../middleware/auth.js'
import { accessibleStoreIds, assertStoreAccess, assertSuperAdmin } from '../services/permissions.js'

const FREE_MONTHLY_VIDEO_MINUTES = 10_000

function isAgoraConfigured() {
  return Boolean((process.env.AGORA_APP_ID ?? '').trim() && (process.env.AGORA_APP_CERTIFICATE ?? '').trim())
}

function currentYearMonth() {
  const now = new Date()
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`
}

export const consultationsRouter = Router()
consultationsRouter.use(requireAuth, requireRole('ADMIN', 'STAFF'))

consultationsRouter.get('/capabilities', (_req, res) => {
  res.json({
    video: isAgoraConfigured(),
    recording: false,
  })
})

consultationsRouter.get('/pharmacist/schedule', async (req, res, next) => {
  try {
    const storeId = typeof req.query.storeId === 'string' ? req.query.storeId.trim() : ''
    if (!storeId) throw new HttpError(400, 'Choose a pharmacy first')
    await assertStoreAccess(req.user!, storeId)

    const [policies, slots, appointments] = await Promise.all([
      prisma.$queryRaw<Array<{ id: string; version: string; enabled: boolean; timeZone: string | null }>>`
        SELECT id, version, enabled, "timeZone"
        FROM "ConsultationSchedulePolicy"
        WHERE enabled = true
        ORDER BY version ASC
      `,
      prisma.$queryRaw<
        Array<{ id: string; startsAt: Date; endsAt: Date; status: string; policyId: string; timeZone: string | null }>
      >`
        SELECT s.id, s."startsAt", s."endsAt", s.status::text AS status, s."policyId", p."timeZone"
        FROM "ConsultationSlot" s
        INNER JOIN "ConsultationSchedulePolicy" p ON p.id = s."policyId"
        WHERE s."storeId" = ${storeId}
        ORDER BY s."startsAt" DESC
        LIMIT 100
      `,
      prisma.$queryRaw<
        Array<{
          id: string
          status: string
          customerName: string
          slotId: string
          startsAt: Date
          endsAt: Date
          slotStatus: string
          policyId: string
          timeZone: string | null
        }>
      >`
        SELECT
          a.id,
          a.status::text AS status,
          u.name AS "customerName",
          s.id AS "slotId",
          s."startsAt",
          s."endsAt",
          s.status::text AS "slotStatus",
          s."policyId",
          p."timeZone"
        FROM "ConsultationAppointment" a
        INNER JOIN "ConsultationSlot" s ON s.id = a."slotId"
        INNER JOIN "ConsultationSchedulePolicy" p ON p.id = s."policyId"
        INNER JOIN "User" u ON u.id = a."customerId"
        WHERE s."storeId" = ${storeId}
        ORDER BY s."startsAt" DESC
        LIMIT 100
      `,
    ])

    res.json({
      policies,
      slots: slots.map((s) => ({
        id: s.id,
        startsAt: s.startsAt.toISOString(),
        endsAt: s.endsAt.toISOString(),
        status: s.status,
        policyId: s.policyId,
        policy: { timeZone: s.timeZone },
      })),
      appointments: appointments.map((a) => ({
        id: a.id,
        status: a.status,
        customer: { name: a.customerName },
        slot: {
          id: a.slotId,
          startsAt: a.startsAt.toISOString(),
          endsAt: a.endsAt.toISOString(),
          status: a.slotStatus,
          policyId: a.policyId,
          policy: { timeZone: a.timeZone },
        },
      })),
    })
  } catch (error) {
    next(error)
  }
})

const publishSlotSchema = z.object({
  storeId: z.string().trim().min(1),
  policyId: z.string().trim().min(1),
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime(),
})

consultationsRouter.post('/pharmacist/slots', async (req, res, next) => {
  try {
    const body = publishSlotSchema.parse(req.body)
    await assertStoreAccess(req.user!, body.storeId)

    const startsAt = new Date(body.startsAt)
    const endsAt = new Date(body.endsAt)
    if (endsAt <= startsAt) throw new HttpError(400, 'End time must be after start time')

    const policies = await prisma.$queryRaw<Array<{ id: string; enabled: boolean }>>`
      SELECT id, enabled FROM "ConsultationSchedulePolicy" WHERE id = ${body.policyId} LIMIT 1
    `
    if (!policies.length || !policies[0].enabled) {
      throw new HttpError(400, 'Selected consultation policy is not enabled')
    }

    const id = randomUUID()
    await prisma.$executeRaw`
      INSERT INTO "ConsultationSlot" (id, "pharmacistId", "storeId", "policyId", "startsAt", "endsAt", status)
      VALUES (${id}, ${req.user!.id}, ${body.storeId}, ${body.policyId}, ${startsAt}, ${endsAt}, 'open'::"ConsultationSlotStatus")
    `
    res.status(201).json({ id })
  } catch (error) {
    next(error instanceof z.ZodError ? new HttpError(400, error.issues[0]?.message || 'Invalid slot') : error)
  }
})

consultationsRouter.post('/pharmacist/slots/:id/withdraw', async (req, res, next) => {
  try {
    const id = String(req.params.id || '').trim()
    const rows = await prisma.$queryRaw<Array<{ id: string; storeId: string; status: string }>>`
      SELECT id, "storeId", status::text AS status FROM "ConsultationSlot" WHERE id = ${id} LIMIT 1
    `
    if (!rows.length) throw new HttpError(404, 'Slot not found')
    await assertStoreAccess(req.user!, rows[0].storeId)
    if (rows[0].status !== 'open') throw new HttpError(409, 'Only open slots can be withdrawn')

    await prisma.$executeRaw`
      UPDATE "ConsultationSlot" SET status = 'withdrawn'::"ConsultationSlotStatus" WHERE id = ${id}
    `
    res.json({ ok: true })
  } catch (error) {
    next(error)
  }
})

consultationsRouter.post('/pharmacist/appointments/:id/complete', async (req, res, next) => {
  try {
    const id = String(req.params.id || '').trim()
    const rows = await prisma.$queryRaw<Array<{ id: string; storeId: string; status: string }>>`
      SELECT a.id, s."storeId", a.status::text AS status
      FROM "ConsultationAppointment" a
      INNER JOIN "ConsultationSlot" s ON s.id = a."slotId"
      WHERE a.id = ${id}
      LIMIT 1
    `
    if (!rows.length) throw new HttpError(404, 'Appointment not found')
    await assertStoreAccess(req.user!, rows[0].storeId)
    if (rows[0].status !== 'booked') throw new HttpError(409, 'Only booked appointments can be completed')

    await prisma.$executeRaw`
      UPDATE "ConsultationAppointment"
      SET status = 'completed'::"ConsultationAppointmentStatus", "updatedAt" = NOW()
      WHERE id = ${id}
    `
    res.json({ ok: true })
  } catch (error) {
    next(error)
  }
})

consultationsRouter.get('/video-calls/incoming', async (req, res, next) => {
  try {
    const storeIds = await accessibleStoreIds(req.user!)
    if (storeIds !== null && storeIds.length === 0) {
      res.json({ calls: [] })
      return
    }

    const calls = storeIds === null
      ? await prisma.$queryRaw<Array<{ appointmentId: string; channelName: string; startedAt: Date }>>`
          SELECT c."appointmentId", c."channelName", c."startedAt"
          FROM "ConsultationVideoCall" c
          WHERE c.status = 'ringing'::"ConsultationVideoCallStatus"
          ORDER BY c."startedAt" DESC
        `
      : await prisma.$queryRaw<Array<{ appointmentId: string; channelName: string; startedAt: Date }>>`
          SELECT c."appointmentId", c."channelName", c."startedAt"
          FROM "ConsultationVideoCall" c
          INNER JOIN "ConsultationAppointment" a ON a.id = c."appointmentId"
          INNER JOIN "ConsultationSlot" s ON s.id = a."slotId"
          WHERE c.status = 'ringing'::"ConsultationVideoCallStatus"
            AND s."storeId" = ANY(${storeIds}::text[])
          ORDER BY c."startedAt" DESC
        `

    res.json({
      calls: calls.map((c) => ({
        appointmentId: c.appointmentId,
        channelName: c.channelName,
        startedAt: c.startedAt.toISOString(),
      })),
    })
  } catch (error) {
    next(error)
  }
})

consultationsRouter.get('/appointments/:id/video-call', async (req, res, next) => {
  try {
    const appointmentId = String(req.params.id || '').trim()
    const rows = await prisma.$queryRaw<
      Array<{ id: string; status: string; channelName: string; storeId: string }>
    >`
      SELECT c.id, c.status::text AS status, c."channelName", s."storeId"
      FROM "ConsultationVideoCall" c
      INNER JOIN "ConsultationAppointment" a ON a.id = c."appointmentId"
      INNER JOIN "ConsultationSlot" s ON s.id = a."slotId"
      WHERE c."appointmentId" = ${appointmentId}
      LIMIT 1
    `
    if (!rows.length) {
      res.json({ call: null })
      return
    }
    await assertStoreAccess(req.user!, rows[0].storeId)
    res.json({
      call: {
        id: rows[0].id,
        status: rows[0].status,
        channelName: rows[0].channelName,
      },
    })
  } catch (error) {
    next(error)
  }
})

consultationsRouter.post('/appointments/:id/video-session', async (_req, _res, next) => {
  if (!isAgoraConfigured()) {
    next(new HttpError(503, 'Video consultations are unavailable until HERA supplies Agora credentials'))
    return
  }
  next(new HttpError(503, 'Agora token signing is not yet configured in this environment'))
})

consultationsRouter.post('/appointments/:id/video-call/heartbeat', async (req, res, next) => {
  try {
    const appointmentId = String(req.params.id || '').trim()
    await prisma.$executeRaw`
      UPDATE "ConsultationVideoCall"
      SET "pharmacistLastSeenAt" = NOW(), "updatedAt" = NOW()
      WHERE "appointmentId" = ${appointmentId}
    `
    res.json({ ok: true })
  } catch (error) {
    next(error)
  }
})

consultationsRouter.post('/appointments/:id/video-call/reject', async (req, res, next) => {
  try {
    const appointmentId = String(req.params.id || '').trim()
    await prisma.$executeRaw`
      UPDATE "ConsultationVideoCall"
      SET status = 'rejected'::"ConsultationVideoCallStatus", "endedAt" = NOW(), "endedById" = ${req.user!.id}, "updatedAt" = NOW()
      WHERE "appointmentId" = ${appointmentId}
    `
    res.json({ ok: true })
  } catch (error) {
    next(error)
  }
})

consultationsRouter.post('/appointments/:id/video-call/end', async (req, res, next) => {
  try {
    const appointmentId = String(req.params.id || '').trim()
    await prisma.$executeRaw`
      UPDATE "ConsultationVideoCall"
      SET status = 'ended'::"ConsultationVideoCallStatus", "endedAt" = NOW(), "endedById" = ${req.user!.id}, "updatedAt" = NOW()
      WHERE "appointmentId" = ${appointmentId}
    `
    res.json({ ok: true })
  } catch (error) {
    next(error)
  }
})

export const adminConsultationsRouter = Router()
adminConsultationsRouter.use(requireAuth, requireRole('ADMIN'))

adminConsultationsRouter.get('/policies', async (req, res, next) => {
  try {
    assertSuperAdmin(req.user!)
    const policies = await prisma.$queryRaw<
      Array<{
        id: string
        version: string
        enabled: boolean
        approvalReference: string | null
        cancellationLeadMinutes: number | null
        rescheduleLeadMinutes: number | null
        approvedAt: Date | null
        slotDurationMinutes: number | null
        consultationFee: string | null
        feeCurrency: string | null
        timeZone: string | null
        operatingHours: unknown
      }>
    >`
      SELECT
        id,
        version,
        enabled,
        "approvalReference",
        "cancellationLeadMinutes",
        "rescheduleLeadMinutes",
        "approvedAt",
        "slotDurationMinutes",
        "consultationFee"::text AS "consultationFee",
        "feeCurrency",
        "timeZone",
        "operatingHours"
      FROM "ConsultationSchedulePolicy"
      ORDER BY version DESC
    `
    res.json({
      policies: policies.map((p) => ({
        ...p,
        approvedAt: p.approvedAt ? p.approvedAt.toISOString() : null,
      })),
    })
  } catch (error) {
    next(error)
  }
})

const draftPolicySchema = z.object({
  version: z.string().trim().min(1).max(80),
  cancellationLeadMinutes: z.number().int().min(0).max(10080).default(60),
  rescheduleLeadMinutes: z.number().int().min(0).max(10080).default(60),
  noShowAfterMinutes: z.number().int().min(1).max(120).default(10),
  noShowLimitCount: z.number().int().min(1).max(20).default(3),
  noShowWindowDays: z.number().int().min(1).max(365).default(30),
  bookingPauseDays: z.number().int().min(1).max(365).default(14),
  minNoticeMinutes: z.number().int().min(0).max(10080).default(30),
  bookingHorizonDays: z.number().int().min(1).max(90).default(7),
  responseTargetMinutes: z.number().int().min(1).max(1440).default(15),
  consultationRetentionYears: z.number().int().min(1).max(20).default(5),
  ordinaryChatRetentionMonths: z.number().int().min(1).max(120).default(24),
  slotDurationMinutes: z.number().int().min(1).nullable().optional(),
  consultationFee: z.union([z.string(), z.number()]).nullable().optional(),
  feeCurrency: z.string().regex(/^[A-Z]{3}$/).nullable().optional(),
  timeZone: z.string().trim().min(1).nullable().optional(),
  operatingHours: z.unknown().nullable().optional(),
})

adminConsultationsRouter.post('/policies', async (req, res, next) => {
  try {
    assertSuperAdmin(req.user!)
    const body = draftPolicySchema.parse(req.body)
    const id = randomUUID()
    const feeStr = body.consultationFee != null && String(body.consultationFee).trim() !== ''
      ? String(body.consultationFee).trim()
      : null
    const currency = feeStr ? (body.feeCurrency ?? 'PKR') : null
    const hoursJson = body.operatingHours != null ? JSON.stringify(body.operatingHours) : null

    await prisma.$executeRaw`
      INSERT INTO "ConsultationSchedulePolicy" (
        id, version, enabled, "cancellationLeadMinutes", "rescheduleLeadMinutes",
        "noShowAfterMinutes", "noShowLimitCount", "noShowWindowDays", "bookingPauseDays",
        "minNoticeMinutes", "bookingHorizonDays", "responseTargetMinutes",
        "consultationRetentionYears", "ordinaryChatRetentionMonths",
        "slotDurationMinutes", "consultationFee", "feeCurrency", "timeZone", "operatingHours"
      ) VALUES (
        ${id}, ${body.version}, false, ${body.cancellationLeadMinutes}, ${body.rescheduleLeadMinutes},
        ${body.noShowAfterMinutes}, ${body.noShowLimitCount}, ${body.noShowWindowDays}, ${body.bookingPauseDays},
        ${body.minNoticeMinutes}, ${body.bookingHorizonDays}, ${body.responseTargetMinutes},
        ${body.consultationRetentionYears}, ${body.ordinaryChatRetentionMonths},
        ${body.slotDurationMinutes ?? null}, ${feeStr}::numeric, ${currency}, ${body.timeZone ?? null}, ${hoursJson}::jsonb
      )
    `
    res.status(201).json({ id })
  } catch (error) {
    next(error instanceof z.ZodError ? new HttpError(400, error.issues[0]?.message || 'Invalid policy draft') : error)
  }
})

adminConsultationsRouter.post('/policies/:id/approve', async (req, res, next) => {
  try {
    assertSuperAdmin(req.user!)
    const id = String(req.params.id || '').trim()
    const { approvalReference } = z.object({ approvalReference: z.string().trim().min(1).max(200) }).parse(req.body)
    const updated = await prisma.$executeRaw`
      UPDATE "ConsultationSchedulePolicy"
      SET enabled = true, "approvalReference" = ${approvalReference}, "approvedAt" = NOW()
      WHERE id = ${id}
    `
    if (!updated) throw new HttpError(404, 'Schedule policy not found')
    res.json({ ok: true })
  } catch (error) {
    next(error instanceof z.ZodError ? new HttpError(400, error.issues[0]?.message || 'Invalid approval reference') : error)
  }
})

adminConsultationsRouter.get('/video-status', async (req, res, next) => {
  try {
    assertSuperAdmin(req.user!)
    const yearMonth = currentYearMonth()
    const rows = await prisma.$queryRaw<
      Array<{ yearMonth: string; standardMinutes: number; alertedAt: Date | null; blockedAt: Date | null }>
    >`
      SELECT "yearMonth", "standardMinutes", "alertedAt", "blockedAt"
      FROM "ConsultationVideoUsageMonth"
      WHERE "yearMonth" = ${yearMonth}
      LIMIT 1
    `
    const standardMinutes = rows[0]?.standardMinutes ?? 0
    const remainingStandardMinutes = Math.max(0, FREE_MONTHLY_VIDEO_MINUTES - standardMinutes)
    res.json({
      providerConfigured: isAgoraConfigured(),
      paidUsageEnabled: false,
      yearMonth,
      standardMinutes,
      freeStandardMinutes: FREE_MONTHLY_VIDEO_MINUTES,
      remainingStandardMinutes,
      alert: Boolean(rows[0]?.alertedAt) || standardMinutes >= FREE_MONTHLY_VIDEO_MINUTES * 0.8,
      blocked: Boolean(rows[0]?.blockedAt) || remainingStandardMinutes === 0,
    })
  } catch (error) {
    next(error)
  }
})
