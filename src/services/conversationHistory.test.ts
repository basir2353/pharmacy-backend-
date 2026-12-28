import assert from 'node:assert/strict'
import test from 'node:test'
import { summarizeConversations } from './conversationHistory.js'

test('history contains real messages ordered by latest activity with stable ties', () => {
  const date = new Date('2026-01-02T10:00:00Z')
  const message = { text: 'Question', from: 'patient', createdAt: date }
  const result = summarizeConversations([
    { id: 'empty', storeId: null, store: null, messages: [] },
    { id: 'a', storeId: 's', store: { id: 's', name: 'Pharmacy', address: 'Road', openUntil: '18:00' }, messages: [message] },
    { id: 'b', storeId: null, store: null, messages: [{ ...message, from: 'staff' }] },
    { id: 'c', storeId: null, store: null, messages: [{ ...message, createdAt: new Date('2026-01-01T10:00:00Z') }] },
  ])
  assert.deepEqual(result.map((thread) => thread.id), ['b', 'a', 'c'])
  assert.equal(result[0].lastMessage.from, 'staff')
  assert.equal(result[1].store?.name, 'Pharmacy')
})
