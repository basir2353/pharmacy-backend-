import assert from 'node:assert/strict'
import test from 'node:test'
import { chatPositionFilter, decodeChatCursor, encodeChatCursor, loadChatPage, type ChatPageQuery } from './chatPagination.js'

const time = new Date('2026-12-24T10:00:00.000Z')
const messages = Array.from({ length: 251 }, (_, i) => ({ id: String(i).padStart(4, '0'), createdAt: time }))

async function fetchPage(query: ChatPageQuery) {
  const compare = (a: typeof messages[number], b: typeof messages[number]) =>
    a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  return messages.filter((message) => {
    if (query.afterDate && message.createdAt <= query.afterDate) return false
    if (!query.position) return true
    const difference = compare(message, query.position)
    return query.direction === 'asc' ? difference > 0 : difference < 0
  }).sort((a, b) => query.direction === 'asc' ? compare(a, b) : compare(b, a)).slice(0, query.take)
}

test('latest page and older pages retain every equal-timestamp message', async () => {
  const first = await loadChatPage(fetchPage, { limit: 100 })
  assert.equal(first.messages[0].id, '0151')
  assert.ok(first.nextCursor)
  const second = await loadChatPage(fetchPage, { limit: 100, before: first.nextCursor })
  assert.ok(second.nextCursor)
  const third = await loadChatPage(fetchPage, { limit: 100, before: second.nextCursor })
  assert.equal(third.nextCursor, null)
  assert.equal(new Set([...first.messages, ...second.messages, ...third.messages].map((m) => m.id)).size, 251)
})

test('forward cursor includes messages sharing the boundary timestamp', async () => {
  const afterCursor = encodeChatCursor(messages[99])
  const page = await loadChatPage(fetchPage, { limit: 100, afterCursor })
  assert.equal(page.messages[0].id, '0100')
  assert.equal(page.messages[99].id, '0199')
  assert.equal(decodeChatCursor(page.newerCursor!).id, '0199')
  assert.deepEqual(chatPositionFilter(messages[99], 'after').OR[1], {
    createdAt: time, id: { gt: '0099' },
  })
})

test('legacy timestamp and invalid cursor behavior remain explicit', async () => {
  const legacy = await loadChatPage(fetchPage, { limit: 20, after: time.toISOString() })
  assert.equal(legacy.messages.length, 0)
  await assert.rejects(loadChatPage(fetchPage, { limit: 20, before: 'invalid' }))
  await assert.rejects(loadChatPage(fetchPage, { limit: 20, before: encodeChatCursor(messages[0]), after: time.toISOString() }))
})

test('a deleted boundary message does not break older or newer pagination', async () => {
  const rows = [0, 1, 2, 3, 4].map((n) => ({ id: String(n), createdAt: time }))
  const fetch = async (query: ChatPageQuery) => {
    const position = query.position
    return rows.filter((row) => !position || (query.direction === 'asc'
      ? row.id > position.id : row.id < position.id))
      .sort((a, b) => query.direction === 'asc' ? a.id.localeCompare(b.id) : b.id.localeCompare(a.id))
      .slice(0, query.take)
  }
  const latest = await loadChatPage(fetch, { limit: 2 })
  assert.ok(latest.nextCursor)
  const boundary = decodeChatCursor(latest.nextCursor)
  assert.equal(boundary.id, '3')
  rows.splice(rows.findIndex((row) => row.id === boundary.id), 1)
  const older = await loadChatPage(fetch, { limit: 2, before: latest.nextCursor })
  assert.deepEqual(older.messages.map((row) => row.id), ['1', '2'])
  const newer = await loadChatPage(fetch, { limit: 2, afterCursor: latest.nextCursor })
  assert.deepEqual(newer.messages.map((row) => row.id), ['4'])
})

test('empty and exact-size pages do not advertise another page', async () => {
  const empty = await loadChatPage(async () => [], { limit: 5 })
  assert.deepEqual(empty, { messages: [], hasMore: false, nextCursor: null, newerCursor: null })
  const exact = await loadChatPage(async () => messages.slice(0, 2).reverse(), { limit: 2 })
  assert.equal(exact.hasMore, false)
  assert.equal(exact.nextCursor, null)
  assert.deepEqual(exact.messages.map((row) => row.id), ['0000', '0001'])
})

test('page size is bounded and forward pages expose the last returned position', async () => {
  const first = await loadChatPage(fetchPage, { limit: 999 })
  assert.equal(first.messages.length, 200)
  assert.equal(first.hasMore, true)
  const forward = await loadChatPage(fetchPage, { limit: 2, afterCursor: encodeChatCursor(messages[0]) })
  assert.equal(forward.hasMore, true)
  assert.equal(forward.nextCursor, null)
  assert.equal(decodeChatCursor(forward.newerCursor!).id, '0002')
  assert.equal((await loadChatPage(fetchPage, { limit: 0 })).messages.length, 1)
})

test('empty forward polls retain the cursor for the next poll', async () => {
  const cursor = encodeChatCursor(messages[messages.length - 1])
  const page = await loadChatPage(fetchPage, { limit: 20, afterCursor: cursor })
  assert.deepEqual(page.messages, [])
  assert.equal(page.newerCursor, cursor)
  assert.equal(page.hasMore, false)
})

test('timestamps take precedence over IDs across page boundaries', async () => {
  const rows = [
    { id: 'z', createdAt: new Date('2026-12-24T09:00:00.000Z') },
    { id: 'a', createdAt: time },
    { id: 'b', createdAt: time },
  ]
  const fetch = async (query: ChatPageQuery) => {
    const compare = (a: typeof rows[number], b: typeof rows[number]) =>
      a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id)
    return rows.filter((row) => !query.position || (query.direction === 'asc'
      ? compare(row, query.position) > 0 : compare(row, query.position) < 0))
      .sort((a, b) => query.direction === 'asc' ? compare(a, b) : compare(b, a)).slice(0, query.take)
  }
  const latest = await loadChatPage(fetch, { limit: 2 })
  assert.ok(latest.nextCursor)
  const older = await loadChatPage(fetch, { limit: 2, before: latest.nextCursor })
  assert.deepEqual(older.messages.map((row) => row.id), ['z'])
})
