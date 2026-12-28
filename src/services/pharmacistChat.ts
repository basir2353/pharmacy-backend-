import type { AuthUser } from '../lib/auth.js'
import { HttpError } from '../lib/http.js'
import { prisma } from '../lib/prisma.js'
import { notifyCustomer } from './notifications.js'
import { accessibleStoreIds, assertStoreAccess } from './permissions.js'
import { chatPositionFilter, loadChatPage } from './chatPagination.js'
import { summarizeConversations } from './conversationHistory.js'

export const PHARMACIST_MESSAGE_MAX = 1000

export type ChatParty = 'patient' | 'staff'

function formatAt(date = new Date()) {
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

function isUniqueConflict(error: unknown) {
  return (
    typeof error === 'object' &&
    error != null &&
    'code' in error &&
    (error as { code?: string }).code === 'P2002'
  )
}

export function mapChatMessage(message: {
  id: string
  from: string
  text: string
  at: string
  createdAt: Date
}) {
  const from: ChatParty = message.from === 'staff' ? 'staff' : 'patient'
  return {
    id: message.id,
    from,
    text: message.text,
    at: message.at || formatAt(message.createdAt),
    createdAt: message.createdAt.toISOString(),
  }
}

function mapStoreSummary(store: {
  id: string
  name: string
  address: string
  openUntil: string
  pharmacist: string
} | null) {
  if (!store) return null
  return {
    id: store.id,
    name: store.name,
    address: store.address,
    openUntil: store.openUntil,
    pharmacist: store.pharmacist || undefined,
  }
}

export async function assertStoreEligibleForMessaging(storeId: string) {
  const store = await prisma.store.findUnique({ where: { id: storeId } })
  if (!store) throw new HttpError(404, 'Pharmacy not found')
  if (store.status === 'archived' || store.status === 'draft') {
    throw new HttpError(400, 'This pharmacy is not available for messaging')
  }
  return store
}

/**
 * Legacy MOB-06 global consultation thread (storeId = null).
 * One per customer — enforced by partial unique index + race-safe create.
 */
export async function getOrCreateCustomerThread(customerId: string) {
  const existing = await prisma.messageThread.findFirst({
    where: { customerId, storeId: null },
    include: { store: true },
    orderBy: { id: 'asc' },
  })
  if (existing) return existing
  try {
    return await prisma.messageThread.create({
      data: {
        customerId,
        storeId: null,
        online: true,
        unread: 0,
      },
      include: { store: true },
    })
  } catch (error) {
    if (!isUniqueConflict(error)) throw error
    const again = await prisma.messageThread.findFirst({
      where: { customerId, storeId: null },
      include: { store: true },
      orderBy: { id: 'asc' },
    })
    if (again) return again
    throw error
  }
}

/**
 * Pharmacy-specific thread for MOB-09. Separate conversation per store.
 */
export async function getOrCreateStoreThread(customerId: string, storeId: string) {
  await assertStoreEligibleForMessaging(storeId)
  const existing = await prisma.messageThread.findUnique({
    where: { customerId_storeId: { customerId, storeId } },
    include: { store: true },
  })
  if (existing) return existing
  try {
    return await prisma.messageThread.create({
      data: {
        customerId,
        storeId,
        online: true,
        unread: 0,
      },
      include: { store: true },
    })
  } catch (error) {
    if (!isUniqueConflict(error)) throw error
    const again = await prisma.messageThread.findUnique({
      where: { customerId_storeId: { customerId, storeId } },
      include: { store: true },
    })
    if (again) return again
    throw error
  }
}

export async function resolveCustomerThread(customerId: string, storeId?: string | null) {
  if (storeId) return getOrCreateStoreThread(customerId, storeId)
  return getOrCreateCustomerThread(customerId)
}

function mapThreadPayload(thread: {
  id: string
  customerId: string
  storeId: string | null
  online: boolean
  unread: number
  store: {
    id: string
    name: string
    address: string
    openUntil: string
    pharmacist: string
  } | null
}) {
  return {
    id: thread.id,
    customerId: thread.customerId,
    storeId: thread.storeId,
    online: thread.online,
    unread: thread.unread,
    store: mapStoreSummary(thread.store),
  }
}

async function readChatPage(threadId: string, input: {
  before?: string
  afterCursor?: string
  after?: string
  limit: number
}) {
  const page = await loadChatPage(({ position, afterDate, direction, take }) => prisma.message.findMany({
    where: {
      threadId,
      ...(position ? chatPositionFilter(position, direction === 'asc' ? 'after' : 'before') : {}),
      ...(afterDate ? { createdAt: { gt: afterDate } } : {}),
    },
    orderBy: [{ createdAt: direction }, { id: direction }],
    take,
  }), input)
  return { ...page, messages: page.messages.map(mapChatMessage) }
}

export async function getCustomerThreadForCustomer(customerId: string, storeId?: string | null) {
  const thread = await resolveCustomerThread(customerId, storeId)
  const page = await readChatPage(thread.id, { limit: 200 })
  return {
    thread: mapThreadPayload(thread),
    ...page,
  }
}

export async function listCustomerConversationHistory(customerId: string) {
  const threads = await prisma.messageThread.findMany({
    where: { customerId, messages: { some: {} } },
    include: {
      store: { select: { id: true, name: true, address: true, openUntil: true, pharmacist: true } },
      messages: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1 },
    },
  })
  const responseRows = await prisma.message.findMany({
    where: { threadId: { in: threads.map((thread) => thread.id) } },
    select: { threadId: true, from: true, createdAt: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  })
  return summarizeConversations(threads.map((thread) => ({
    ...thread, store: mapStoreSummary(thread.store),
    responseMessages: responseRows.filter((row) => row.threadId === thread.id),
  })))
}

/** Read a saved conversation even when its pharmacy no longer accepts messages. */
export async function getCustomerConversationPage(customerId: string, threadId: string, before?: string) {
  const thread = await prisma.messageThread.findFirst({
    where: { id: threadId, customerId },
    include: { store: true },
  })
  if (!thread) throw new HttpError(404, 'Conversation not found')
  const page = await readChatPage(thread.id, { before, limit: 100 })
  return { thread: mapThreadPayload(thread), ...page }
}

export async function listCustomerMessages(input: {
  customerId: string
  storeId?: string | null
  after?: string
  before?: string
  afterCursor?: string
  limit?: number
}) {
  const thread = await resolveCustomerThread(input.customerId, input.storeId)
  const take = Math.min(Math.max(Math.trunc(input.limit ?? 100), 1), 200)
  const page = await readChatPage(thread.id, {
    before: input.before,
    afterCursor: input.afterCursor,
    after: input.after,
    limit: take,
  })

  if (!input.after && !input.afterCursor && !input.before && thread.unread > 0) {
    await prisma.messageThread.update({
      where: { id: thread.id },
      data: { unread: 0 },
    })
  }

  return {
    threadId: thread.id,
    storeId: thread.storeId,
    store: mapStoreSummary(thread.store),
    ...page,
  }
}

export async function sendCustomerMessage(input: {
  customerId: string
  text: string
  storeId?: string | null
}) {
  const text = input.text.trim()
  if (!text) throw new HttpError(400, 'Type a message first')
  if (text.length > PHARMACIST_MESSAGE_MAX) {
    throw new HttpError(400, `Keep messages under ${PHARMACIST_MESSAGE_MAX} characters`)
  }

  const thread = await resolveCustomerThread(input.customerId, input.storeId)
  const created = await prisma.message.create({
    data: {
      threadId: thread.id,
      from: 'patient',
      text,
      at: formatAt(),
    },
  })

  await prisma.messageThread.update({
    where: { id: thread.id },
    data: {
      online: true,
      unread: { increment: 1 },
    },
  })

  return mapChatMessage(created)
}

export async function assertStaffCanAccessThread(user: AuthUser, threadId: string) {
  const thread = await prisma.messageThread.findUnique({
    where: { id: threadId },
    include: { store: true },
  })
  if (!thread) throw new HttpError(404, 'Conversation not found')

  // Legacy global consultation: any authenticated staff/admin may participate (MOB-06).
  if (!thread.storeId) {
    if (user.role !== 'ADMIN' && user.role !== 'STAFF') {
      throw new HttpError(403, 'You cannot access this conversation')
    }
    return thread
  }

  const access = await assertStoreAccess(user, thread.storeId, { roles: ['PHARMACIST'] })
  if (user.role !== 'STAFF' || access.deskRole !== 'PHARMACIST') {
    throw new HttpError(403, 'A verified pharmacist is required for this consultation')
  }
  return thread
}

export async function sendStaffMessage(input: {
  threadId: string
  text: string
  staffName?: string
  actor?: AuthUser
}) {
  const text = input.text.trim()
  if (!text) throw new HttpError(400, 'Type a message first')
  if (text.length > PHARMACIST_MESSAGE_MAX) {
    throw new HttpError(400, `Keep messages under ${PHARMACIST_MESSAGE_MAX} characters`)
  }

  const thread = input.actor
    ? await assertStaffCanAccessThread(input.actor, input.threadId)
    : await prisma.messageThread.findUnique({ where: { id: input.threadId } })
  if (!thread) throw new HttpError(404, 'Conversation not found')

  const created = await prisma.message.create({
    data: {
      threadId: thread.id,
      from: 'staff',
      text,
      at: formatAt(),
    },
  })

  await prisma.messageThread.update({
    where: { id: thread.id },
    data: { unread: 0, online: true },
  })

  await notifyCustomer({
    customerId: thread.customerId,
    type: 'pharmacist_message',
    title: 'Pharmacist reply',
    body: 'Your pharmacist sent a new message. Open the conversation to read it.',
    data: {
      kind: 'pharmacist_message',
      threadId: thread.id,
      ...(thread.storeId ? { storeId: thread.storeId } : {}),
    },
  })

  return mapChatMessage(created)
}

export async function assertCustomerOwnsThread(customerId: string, threadId: string) {
  const thread = await prisma.messageThread.findUnique({ where: { id: threadId } })
  if (!thread || thread.customerId !== customerId) {
    throw new HttpError(404, 'Conversation not found')
  }
  return thread
}

/** Prisma where clause for staff inbox: assigned stores + legacy global threads. */
export async function staffThreadWhere(actor: AuthUser) {
  const allowed = await accessibleStoreIds(actor)
  if (allowed == null) return {}
  if (!allowed.length) {
    return { storeId: null }
  }
  return {
    OR: [{ storeId: { in: allowed } }, { storeId: null }],
  }
}
