import { HttpError } from '../lib/http.js'

export type ChatPosition = { createdAt: Date; id: string }

/** Positions include the ID so messages created in the same millisecond stay ordered. */
export function encodeChatCursor(position: ChatPosition): string {
  return Buffer.from(JSON.stringify([position.createdAt.toISOString(), position.id])).toString('base64url')
}

export function decodeChatCursor(cursor: string): ChatPosition {
  try {
    if (cursor.length > 1024) throw new Error('Cursor too long')
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
    if (!Array.isArray(value) || value.length !== 2 || typeof value[0] !== 'string' ||
      typeof value[1] !== 'string' || !value[1] || value[1].length > 200) throw new Error('Invalid position')
    const createdAt = new Date(value[0])
    if (!Number.isFinite(createdAt.getTime()) || createdAt.toISOString() !== value[0]) throw new Error('Invalid date')
    return { createdAt, id: value[1] }
  } catch {
    throw new HttpError(400, 'Invalid message cursor')
  }
}

export function chatPositionFilter(position: ChatPosition, direction: 'before' | 'after') {
  return direction === 'before'
    ? { OR: [{ createdAt: { lt: position.createdAt } }, { createdAt: position.createdAt, id: { lt: position.id } }] }
    : { OR: [{ createdAt: { gt: position.createdAt } }, { createdAt: position.createdAt, id: { gt: position.id } }] }
}

export type ChatPageQuery = {
  position: ChatPosition | null
  afterDate: Date | null
  direction: 'asc' | 'desc'
  take: number
}

export async function loadChatPage<T extends ChatPosition>(
  fetchMessages: (query: ChatPageQuery) => Promise<T[]>,
  input: { before?: string; afterCursor?: string; after?: string; limit: number },
) {
  if ([input.before, input.afterCursor, input.after].filter(Boolean).length > 1) {
    throw new HttpError(400, 'Use only one message cursor')
  }
  const position = input.before || input.afterCursor
    ? decodeChatCursor((input.before || input.afterCursor)!) : null
  const afterDate = input.after ? new Date(input.after) : null
  if (afterDate && !Number.isFinite(afterDate.getTime())) throw new HttpError(400, 'Invalid after timestamp')
  const forward = Boolean(input.afterCursor || afterDate)
  const limit = Number.isFinite(input.limit) ? Math.min(Math.max(Math.trunc(input.limit), 1), 200) : 100
  const messages = await fetchMessages({ position, afterDate, direction: forward ? 'asc' : 'desc', take: limit + 1 })
  const hasMore = messages.length > limit
  const page = messages.slice(0, limit)
  if (!forward) page.reverse()
  return {
    messages: page,
    hasMore,
    nextCursor: !forward && hasMore && page.length ? encodeChatCursor(page[0]) : null,
    newerCursor: page.length ? encodeChatCursor(page[page.length - 1]) : input.afterCursor || null,
  }
}
