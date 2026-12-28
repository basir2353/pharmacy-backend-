import { Router } from 'express'
import { z } from 'zod'
import { HttpError } from '../lib/http.js'
import { requireAuth, requireRole } from '../middleware/auth.js'
import { listCustomerClarifications, requestPrescriptionClarification } from '../services/consultationRecords.js'
import {
  PHARMACIST_MESSAGE_MAX,
  getCustomerThreadForCustomer,
  listCustomerConversationHistory,
  getCustomerConversationPage,
  listCustomerMessages,
  sendCustomerMessage,
} from '../services/pharmacistChat.js'

const sendSchema = z.object({
  text: z
    .string({ required_error: 'Type a message first' })
    .trim()
    .min(1, 'Type a message first')
    .max(PHARMACIST_MESSAGE_MAX, `Keep messages under ${PHARMACIST_MESSAGE_MAX} characters`),
  storeId: z.string().trim().min(1).optional(),
})

function optionalStoreId(value: unknown) {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed : undefined
}

export const pharmacistChatRouter = Router()
pharmacistChatRouter.use(requireAuth, requireRole('CUSTOMER'))

pharmacistChatRouter.get('/mine/clarifications', async (req, res, next) => {
  try {
    const before = typeof req.query.before === 'string' ? req.query.before : undefined
    res.json(await listCustomerClarifications(req.user!.id, before))
  } catch (error) { next(error) }
})

pharmacistChatRouter.post('/mine/clarifications', async (req, res, next) => {
  try {
    const body = z.object({ prescriptionNumber: z.string().trim().min(1).max(100),
      question: z.string().trim().min(1).max(900), messageId: z.string().regex(/^clarification-[a-zA-Z0-9-]{8,100}$/) }).parse(req.body)
    res.status(201).json(await requestPrescriptionClarification({ customerId: req.user!.id, ...body }))
  } catch (error) { next(error instanceof z.ZodError ? new HttpError(400, 'Check the clarification details') : error) }
})

pharmacistChatRouter.get('/mine/threads', async (req, res, next) => {
  try {
    res.json({ threads: await listCustomerConversationHistory(req.user!.id) })
  } catch (error) {
    next(error)
  }
})

pharmacistChatRouter.get('/mine/threads/:id', async (req, res, next) => {
  try {
    const before = typeof req.query.before === 'string' ? req.query.before : undefined
    res.json(await getCustomerConversationPage(req.user!.id, String(req.params.id), before))
  } catch (error) {
    next(error)
  }
})

/** Full thread + messages for the signed-in customer (optional ?storeId= for pharmacy chat). */
pharmacistChatRouter.get('/mine', async (req, res, next) => {
  try {
    const storeId = optionalStoreId(req.query.storeId)
    const payload = await getCustomerThreadForCustomer(req.user!.id, storeId)
    res.json(payload)
  } catch (error) {
    next(error)
  }
})

/** Latest messages (optional ?storeId=&after=ISO for polling). */
pharmacistChatRouter.get('/mine/messages', async (req, res, next) => {
  try {
    const after = typeof req.query.after === 'string' ? req.query.after : undefined
    const before = typeof req.query.before === 'string' ? req.query.before : undefined
    const afterCursor = typeof req.query.afterCursor === 'string' ? req.query.afterCursor : undefined
    const storeId = optionalStoreId(req.query.storeId)
    const limit = req.query.limit != null ? Number(req.query.limit) : undefined
    const payload = await listCustomerMessages({
      customerId: req.user!.id,
      storeId,
      after,
      before,
      afterCursor,
      limit: Number.isFinite(limit) ? limit : undefined,
    })
    res.json(payload)
  } catch (error) {
    next(error)
  }
})

pharmacistChatRouter.post('/mine/messages', async (req, res, next) => {
  try {
    const body = sendSchema.parse(req.body)
    const message = await sendCustomerMessage({
      customerId: req.user!.id,
      text: body.text,
      storeId: body.storeId,
    })
    res.status(201).json({ message })
  } catch (error) {
    next(error instanceof z.ZodError ? new HttpError(400, error.issues[0]?.message || 'Check the message') : error)
  }
})
