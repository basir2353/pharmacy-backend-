import { Router } from 'express'
import { z } from 'zod'
import { HttpError } from '../lib/http.js'
import { requireAuth, requireRole } from '../middleware/auth.js'
import { changeCustomerAppointment, completeConsultationAppointment, createConsultationVideoSession, listAvailableConsultationSlots,
  getPharmacistSchedule, joinConsultationAppointment, listCustomerAppointments, listPharmacistAppointments, publishConsultationSlot, withdrawConsultationSlot } from '../services/consultationSchedule.js'
import { endConsultationVideoCall, getConsultationVideoCall, heartbeatConsultationVideoCall, listIncomingVideoCalls,
  rejectConsultationVideoCall } from '../services/consultationVideoCall.js'
import { prisma } from '../lib/prisma.js'
import { approvedSchedulePolicy } from '../services/consultationScheduleRules.js'
import { consultationVideoCapabilities } from '../services/consultationVideo.js'

export const consultationsRouter = Router()
consultationsRouter.use(requireAuth)
const requestKey = z.string().min(8).max(100)
const identifier = z.string().min(1)
function failure(error: unknown) {
  return error instanceof z.ZodError ? new HttpError(400, 'Check the consultation details') : error
}

consultationsRouter.get('/capabilities', async (_req, res, next) => {
  try {
    const policies = await prisma.consultationSchedulePolicy.findMany({ where: { enabled: true }, orderBy: { approvedAt: 'desc' } })
    const policy = policies.find((row) => approvedSchedulePolicy(row)) ?? null
    res.json({
      ...consultationVideoCapabilities(),
      defaultDurationMinutes: policy?.slotDurationMinutes ?? 15,
      initialConsultationFree: policy ? String(policy.consultationFee) === '0' || String(policy.consultationFee) === '0.00' : true,
      consultationFee: policy?.consultationFee == null ? null : String(policy.consultationFee),
      feeCurrency: policy?.feeCurrency ?? null,
      timeZone: policy?.timeZone ?? null,
      operatingHours: policy?.operatingHours ?? null,
      cancellationLeadMinutes: policy?.cancellationLeadMinutes ?? null,
      rescheduleLeadMinutes: policy?.rescheduleLeadMinutes ?? null,
      noShowAfterMinutes: policy?.noShowAfterMinutes ?? null,
      responseTargetMinutes: policy?.responseTargetMinutes ?? 15,
      consultationRetentionYears: policy?.consultationRetentionYears ?? null,
      ordinaryChatRetentionMonths: policy?.ordinaryChatRetentionMonths ?? null,
      schedulingEnabled: Boolean(policy),
    })
  } catch (error) { next(error) }
})
consultationsRouter.post('/appointments/:id/video-session', requireRole('CUSTOMER', 'STAFF'), async (req, res, next) => {
  try {
    res.setHeader('Cache-Control', 'no-store')
    res.json(await createConsultationVideoSession(req.user!, identifier.parse(req.params.id)))
  } catch (error) { next(failure(error)) }
})
consultationsRouter.get('/video-calls/incoming', requireRole('CUSTOMER', 'STAFF'), async (req, res, next) => {
  try { res.json(await listIncomingVideoCalls(req.user!)) } catch (error) { next(failure(error)) }
})
consultationsRouter.get('/appointments/:id/video-call', requireRole('CUSTOMER', 'STAFF'), async (req, res, next) => {
  try { res.json(await getConsultationVideoCall(req.user!, identifier.parse(req.params.id))) } catch (error) { next(failure(error)) }
})
consultationsRouter.post('/appointments/:id/video-call/reject', requireRole('CUSTOMER', 'STAFF'), async (req, res, next) => {
  try { res.json(await rejectConsultationVideoCall(req.user!, identifier.parse(req.params.id))) } catch (error) { next(failure(error)) }
})
consultationsRouter.post('/appointments/:id/video-call/heartbeat', requireRole('CUSTOMER', 'STAFF'), async (req, res, next) => {
  try { res.json(await heartbeatConsultationVideoCall(req.user!, identifier.parse(req.params.id))) } catch (error) { next(failure(error)) }
})
consultationsRouter.post('/appointments/:id/video-call/end', requireRole('CUSTOMER', 'STAFF'), async (req, res, next) => {
  try { res.json(await endConsultationVideoCall(req.user!, identifier.parse(req.params.id))) } catch (error) { next(failure(error)) }
})
consultationsRouter.get('/slots', requireRole('CUSTOMER'), async (req, res, next) => {
  try { res.json({ slots: await listAvailableConsultationSlots(typeof req.query.storeId === 'string' ? req.query.storeId : undefined) }) }
  catch (error) { next(error) }
})
consultationsRouter.get('/appointments', requireRole('CUSTOMER'), async (req, res, next) => {
  try { res.json({ appointments: await listCustomerAppointments(req.user!.id) }) } catch (error) { next(error) }
})
consultationsRouter.post('/appointments', requireRole('CUSTOMER'), async (req, res, next) => {
  try {
    const body = z.object({ slotId: z.string().min(1), requestKey }).parse(req.body)
    res.status(201).json({ appointment: await changeCustomerAppointment({ customerId: req.user!.id, action: 'book', ...body }) })
  } catch (error) { next(failure(error)) }
})
consultationsRouter.post('/appointments/:id/join', requireRole('CUSTOMER'), async (req, res, next) => {
  try { res.json({ appointment: await joinConsultationAppointment(req.user!.id, identifier.parse(req.params.id)) }) }
  catch (error) { next(failure(error)) }
})
consultationsRouter.post('/appointments/:id/change', requireRole('CUSTOMER'), async (req, res, next) => {
  try {
    const body = z.object({ action: z.enum(['cancel', 'reschedule']), slotId: z.string().min(1).optional(), requestKey }).parse(req.body)
    res.json({ appointment: await changeCustomerAppointment({ customerId: req.user!.id, appointmentId: identifier.parse(req.params.id), ...body }) })
  } catch (error) { next(failure(error)) }
})
consultationsRouter.post('/pharmacist/slots', requireRole('STAFF'), async (req, res, next) => {
  try {
    const body = z.object({ storeId: z.string().min(1), policyId: z.string().min(1), startsAt: z.string().datetime(), endsAt: z.string().datetime() }).parse(req.body)
    res.status(201).json({ slot: await publishConsultationSlot(req.user!, { ...body, startsAt: new Date(body.startsAt), endsAt: new Date(body.endsAt) }) })
  } catch (error) { next(failure(error)) }
})
consultationsRouter.post('/pharmacist/slots/:id/withdraw', requireRole('STAFF'), async (req, res, next) => {
  try { res.json({ slot: await withdrawConsultationSlot(req.user!, identifier.parse(req.params.id)) }) } catch (error) { next(failure(error)) }
})
consultationsRouter.get('/pharmacist/appointments', requireRole('STAFF'), async (req, res, next) => {
  try {
    const storeId = z.string().min(1).parse(req.query.storeId)
    res.json({ appointments: await listPharmacistAppointments(req.user!, storeId) })
  } catch (error) { next(failure(error)) }
})
consultationsRouter.get('/pharmacist/schedule', requireRole('STAFF'), async (req, res, next) => {
  try {
    const storeId = z.string().min(1).parse(req.query.storeId)
    res.json(await getPharmacistSchedule(req.user!, storeId))
  } catch (error) { next(failure(error)) }
})
consultationsRouter.post('/pharmacist/appointments/:id/complete', requireRole('STAFF'), async (req, res, next) => {
  try { res.json({ appointment: await completeConsultationAppointment(req.user!, identifier.parse(req.params.id)) }) } catch (error) { next(failure(error)) }
})
