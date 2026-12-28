import { prisma } from '../lib/prisma.js'
import { HttpError } from '../lib/http.js'
import { getOrCreateStoreThread, mapChatMessage } from './pharmacistChat.js'
import type { AuthUser } from '../lib/auth.js'
import { assertStoreAccess } from './permissions.js'
import { notifyCustomer } from './notifications.js'
import { clarificationMessage, matchingClarification } from './consultationRules.js'

/** Start a prescription-linked conversation in the prescription's pharmacy. */
export async function requestPrescriptionClarification(input: {
  customerId: string; prescriptionNumber: string; question: string; messageId: string
}) {
  const question = input.question.trim()
  if (!question || question.length > 900) throw new HttpError(400, 'Enter a question of up to 900 characters')
  const prescription = await prisma.prescription.findFirst({
    where: { number: input.prescriptionNumber, customerId: input.customerId },
  })
  if (!prescription) throw new HttpError(404, 'Prescription not found')
  const text = clarificationMessage(prescription.number, question)
  if (!text) throw new HttpError(400, 'The prescription question is too long')
  const thread = await getOrCreateStoreThread(input.customerId, prescription.storeId)
  return prisma.$transaction(async (tx) => {
    // Updating the thread serializes concurrent requests for the same episode.
    await tx.messageThread.update({ where: { id: thread.id }, data: { online: true } })
    const prior = await tx.message.findUnique({ where: { id: input.messageId }, include: { clarifications: true } })
    if (prior) {
      const linked = matchingClarification(prior.clarifications, prescription.id, question)
      if (prior.threadId !== thread.id || !linked) throw new HttpError(409, 'Request reference already used')
      return { message: mapChatMessage(prior), clarificationId: linked.id }
    }
    let consultation = await tx.consultationRecord.findFirst({ where: { threadId: thread.id, closedAt: null }, orderBy: { openedAt: 'desc' } })
    if (!consultation) consultation = await tx.consultationRecord.create({ data: { threadId: thread.id } })
    const message = await tx.message.create({ data: {
      id: input.messageId, threadId: thread.id, from: 'patient', at: '',
      text,
    } })
    const clarification = await tx.prescriptionClarification.create({ data: {
      consultationId: consultation.id, prescriptionId: prescription.id, messageId: message.id, question,
    } })
    await tx.messageThread.update({ where: { id: thread.id }, data: { unread: { increment: 1 } } })
    return { message: mapChatMessage(message), clarificationId: clarification.id }
  })
}

export async function listCustomerClarifications(customerId: string, before?: string) {
  const position = before ? await prisma.prescriptionClarification.findFirst({
    where: { id: before, consultation: { thread: { customerId } } }, select: { id: true, createdAt: true },
  }) : null
  if (before && !position) throw new HttpError(400, 'Invalid clarification cursor')
  const rows = await prisma.prescriptionClarification.findMany({
    where: { consultation: { thread: { customerId } }, ...(position ? { OR: [
      { createdAt: { lt: position.createdAt } }, { createdAt: position.createdAt, id: { lt: position.id } },
    ] } : {}) },
    include: { prescription: { select: { number: true } }, consultation: { select: { threadId: true, closedAt: true } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 101,
  })
  const page = rows.slice(0, 100)
  return { clarifications: page.map((row) => ({ id: row.id, prescriptionNumber: row.prescription.number,
    question: row.question, response: row.response, createdAt: row.createdAt.toISOString(),
    answeredAt: row.answeredAt?.toISOString() ?? null, threadId: row.consultation.threadId })),
    nextCursor: rows.length > 100 ? page[page.length - 1].id : null }
}

export async function listPharmacistClarifications(actor: AuthUser, threadId: string) {
  const thread = await prisma.messageThread.findUnique({ where: { id: threadId } })
  if (!thread?.storeId) throw new HttpError(404, 'Pharmacy conversation not found')
  const access = await assertStoreAccess(actor, thread.storeId, { roles: ['PHARMACIST'] })
  if (access.deskRole !== 'PHARMACIST') throw new HttpError(403, 'Pharmacist access is required')
  const rows = await prisma.prescriptionClarification.findMany({ where: { consultation: { threadId } },
    include: { prescription: { select: { number: true } } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 100 })
  return rows.map((row) => ({ id: row.id, prescriptionNumber: row.prescription.number, question: row.question,
    response: row.response, createdAt: row.createdAt.toISOString(), answeredAt: row.answeredAt?.toISOString() ?? null }))
}

/** Record the pharmacist's response alongside the message in the existing thread. */
export async function answerPrescriptionClarification(actor: AuthUser, id: string, response: string) {
  const text = response.trim()
  if (!text || text.length > 1000) throw new HttpError(400, 'Enter a response of up to 1000 characters')
  const item = await prisma.prescriptionClarification.findUnique({ where: { id },
    include: { consultation: { include: { thread: true } }, prescription: true } })
  if (!item || !item.consultation.thread.storeId) throw new HttpError(404, 'Clarification not found')
  const thread = item.consultation.thread
  const messageText = clarificationMessage(item.prescription.number, text)
  if (!messageText) throw new HttpError(400, 'The response is too long')
  const access = await assertStoreAccess(actor, thread.storeId!, { roles: ['PHARMACIST'] })
  if (access.deskRole !== 'PHARMACIST') throw new HttpError(403, 'Pharmacist access is required')
  const result = await prisma.$transaction(async (tx) => {
    const updated = await tx.prescriptionClarification.updateMany({ where: { id, answeredAt: null },
      data: { response: text, answeredAt: new Date() } })
    if (updated.count !== 1) throw new HttpError(409, 'Clarification already answered')
    const message = await tx.message.create({ data: { threadId: thread.id, from: 'staff', at: '',
      text: messageText } })
    await tx.messageThread.update({ where: { id: thread.id }, data: { unread: 0, online: true } })
    return mapChatMessage(message)
  })
  await notifyCustomer({ customerId: thread.customerId, type: 'pharmacist_message', title: 'Pharmacist reply',
    body: 'Your pharmacist responded to a prescription question.',
    data: { kind: 'pharmacist_message', threadId: thread.id, storeId: thread.storeId! } }).catch(() => undefined)
  return { message: result }
}

/** Internal records for existing chat episodes. No scheduling or video session is created. */
export async function openConsultationRecord(threadId: string, pharmacistId?: string) {
  const thread = await prisma.messageThread.findUnique({ where: { id: threadId } })
  if (!thread) throw new HttpError(404, 'Conversation not found')
  return prisma.consultationRecord.create({ data: { threadId, pharmacistId } })
}

export async function closeConsultationRecord(id: string) {
  const updated = await prisma.consultationRecord.updateMany({ where: { id, closedAt: null }, data: { closedAt: new Date() } })
  if (updated.count !== 1) throw new HttpError(409, 'Consultation is missing or already closed')
  return prisma.consultationRecord.findUniqueOrThrow({ where: { id } })
}

export async function recordPrescriptionClarification(input: {
  consultationId: string
  prescriptionId: string
  messageId?: string
  question: string
}) {
  const question = input.question.trim()
  if (!question || question.length > 1000) throw new HttpError(400, 'Enter a question of up to 1000 characters')
  return prisma.$transaction(async (tx) => {
    const consultation = await tx.consultationRecord.findUnique({
      where: { id: input.consultationId }, include: { thread: true },
    })
    if (!consultation || consultation.closedAt) throw new HttpError(409, 'Consultation is not open')
    const prescription = await tx.prescription.findUnique({ where: { id: input.prescriptionId } })
    if (!prescription) throw new HttpError(404, 'Prescription not found')
    if (prescription.customerId !== consultation.thread.customerId ||
      (consultation.thread.storeId && prescription.storeId !== consultation.thread.storeId)) {
      throw new HttpError(400, 'Prescription does not match the consultation')
    }
    if (input.messageId) {
      const message = await tx.message.findUnique({ where: { id: input.messageId } })
      if (!message || message.threadId !== consultation.threadId) throw new HttpError(400, 'Message belongs to a different conversation')
    }
    return tx.prescriptionClarification.create({ data: {
      consultationId: input.consultationId, prescriptionId: input.prescriptionId,
      messageId: input.messageId, question,
    } })
  }, { isolationLevel: 'Serializable' })
}

export async function recordClarificationResponse(id: string, response: string) {
  const text = response.trim()
  if (!text || text.length > 4000) throw new HttpError(400, 'Enter a response of up to 4000 characters')
  const updated = await prisma.prescriptionClarification.updateMany({
    where: { id, answeredAt: null }, data: { response: text, answeredAt: new Date() },
  })
  if (updated.count !== 1) throw new HttpError(409, 'Clarification is missing or already answered')
  return prisma.prescriptionClarification.findUniqueOrThrow({ where: { id } })
}
