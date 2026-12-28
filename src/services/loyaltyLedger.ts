import { HttpError } from '../lib/http.js'
import { minorDecimal, minorUnits } from './loyaltyPolicy.js'

export type LedgerPosition = { createdAt: Date; id: string }

export function encodeLedgerPosition(position: LedgerPosition) {
  return Buffer.from(JSON.stringify([position.createdAt.toISOString(), position.id])).toString('base64url')
}

export function decodeLedgerPosition(cursor: string): LedgerPosition {
  try {
    if (cursor.length > 1024) throw new Error()
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
    if (!Array.isArray(value) || value.length !== 2 || typeof value[0] !== 'string' ||
      typeof value[1] !== 'string' || !value[1] || value[1].length > 200) throw new Error()
    const createdAt = new Date(value[0])
    if (!Number.isFinite(createdAt.getTime()) || createdAt.toISOString() !== value[0]) throw new Error()
    return { createdAt, id: value[1] }
  } catch {
    throw new HttpError(400, 'Invalid ledger cursor')
  }
}

export function ledgerBefore(position: LedgerPosition) {
  return { OR: [
    { createdAt: { lt: position.createdAt } },
    { createdAt: position.createdAt, id: { lt: position.id } },
  ] }
}

export function availableLoyaltyBalances(rows: Array<{
  bucket: string; unit: string; currency: string | null; amount: string; expiresAt: Date | null;
  reversals: Array<{ amount: string }>
}>, now = new Date()) {
  const totals = new Map<string, { bucket: string; unit: string; currency: string | null; amount: bigint }>()
  for (const row of rows) {
    if (row.expiresAt && row.expiresAt <= now) continue
    const key = `${row.bucket}\u0000${row.unit}\u0000${row.currency ?? ''}`
    const current = totals.get(key) ?? { bucket: row.bucket, unit: row.unit, currency: row.currency, amount: 0n }
    current.amount += minorUnits(row.amount) + row.reversals.reduce((sum, reversal) => sum + minorUnits(reversal.amount), 0n)
    totals.set(key, current)
  }
  return [...totals.values()].map((row) => ({ bucket: row.bucket, unit: row.unit, currency: row.currency,
    amount: minorDecimal(row.amount) }))
}

export function mapLoyaltyEntry(row: {
  id: string; kind: string; bucket: string; unit: string; currency: string | null
  amount: { toFixed: (digits: number) => string }; order: { number: string } | null
  reversesEntryId: string | null; expiresAt: Date | null; createdAt: Date
}) {
  return {
    id: row.id, kind: row.kind, bucket: row.bucket, unit: row.unit, currency: row.currency,
    amount: row.amount.toFixed(2), orderNumber: row.order?.number ?? null,
    reversesEntryId: row.reversesEntryId, expiresAt: row.expiresAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  }
}
