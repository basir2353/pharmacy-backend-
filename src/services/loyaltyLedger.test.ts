import assert from 'node:assert/strict'
import test from 'node:test'
import { decodeLedgerPosition, encodeLedgerPosition, ledgerBefore, mapLoyaltyEntry } from './loyaltyLedger.js'

test('ledger cursor preserves the date and tie-breaker', () => {
  const position = { createdAt: new Date('2026-01-01T10:00:00.000Z'), id: 'entry-2' }
  assert.deepEqual(decodeLedgerPosition(encodeLedgerPosition(position)), position)
  assert.deepEqual(ledgerBefore(position), { OR: [
    { createdAt: { lt: position.createdAt } }, { createdAt: position.createdAt, id: { lt: 'entry-2' } },
  ] })
  assert.throws(() => decodeLedgerPosition('not-a-cursor'), /Invalid ledger cursor/)
})

test('ledger response keeps currency, reversal and order references', () => {
  const createdAt = new Date('2026-01-01T10:00:00.000Z')
  assert.deepEqual(mapLoyaltyEntry({
    id: 'entry', kind: 'refund_reversal', bucket: 'cashback', unit: 'currency', currency: 'PKR',
    amount: { toFixed: () => '-12.50' }, order: { number: 'RX-1' }, reversesEntryId: 'original',
    expiresAt: null, createdAt,
  }), {
    id: 'entry', kind: 'refund_reversal', bucket: 'cashback', unit: 'currency', currency: 'PKR',
    amount: '-12.50', orderNumber: 'RX-1', reversesEntryId: 'original', expiresAt: null,
    createdAt: createdAt.toISOString(),
  })
})
