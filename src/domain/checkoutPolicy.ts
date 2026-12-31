import { HttpError } from '../lib/http.js'

/** Convert an amount to integer minor units (paisa/cents) for exact comparisons. */
export function moneyToMinorUnits(value: number): number {
  return Number.isFinite(value) ? Math.round(value * 100) : Number.NaN
}

export function amountsMatchInMinorUnits(left: number, right: number): boolean {
  const a = moneyToMinorUnits(left)
  const b = moneyToMinorUnits(right)
  return Number.isFinite(a) && Number.isFinite(b) && a === b
}

function formatAmount(value: number): string {
  return Number.isFinite(value) ? value.toFixed(2) : String(value)
}

/** Server-authoritative check: a captured payment must equal the order total to the cent. */
export function assertPaymentAmountMatches(paidAmount: number, orderTotal: number): void {
  if (amountsMatchInMinorUnits(paidAmount, orderTotal)) return
  throw new HttpError(
    409,
    `Payment amount ${formatAmount(paidAmount)} does not match order total ${formatAmount(orderTotal)}`,
    'PAYMENT_AMOUNT_MISMATCH',
  )
}

export const IDEMPOTENCY_KEY_CONFLICT = 'IDEMPOTENCY_KEY_CONFLICT'

export type OwnedIdempotencyRecord = { customerId: string }

/** Rejects reusing another customer's idempotency key without revealing its payload. */
export function assertIdempotencyOwner(
  existing: OwnedIdempotencyRecord,
  customerId: string,
  subject: 'payment' | 'checkout',
): void {
  if (existing.customerId === customerId) return
  throw new HttpError(
    409,
    `This ${subject} reference is not available. Start a new ${subject} attempt.`,
    IDEMPOTENCY_KEY_CONFLICT,
  )
}

export function assertCheckoutReplayOwner(
  existing: OwnedIdempotencyRecord,
  customerId: string,
): void {
  assertIdempotencyOwner(existing, customerId, 'checkout')
}

export type SimulatedPaymentReplay = {
  customerId: string
  amount: number
  method: string
}

/**
 * A payment simulation key is scoped to one customer and one payment intent.
 * Same customer + same amount/method is a legitimate retry; anything else conflicts.
 */
export function assertPaymentSimulationReplayAllowed(
  existing: SimulatedPaymentReplay,
  request: { customerId: string; amount: number; method: string },
): void {
  assertIdempotencyOwner(existing, request.customerId, 'payment')
  if (
    existing.method !== request.method ||
    !amountsMatchInMinorUnits(existing.amount, request.amount)
  ) {
    throw new HttpError(
      409,
      'This payment reference was already used with different payment details. Start a new payment attempt.',
      IDEMPOTENCY_KEY_CONFLICT,
    )
  }
}

export function isUniqueConstraintViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  )
}

export type CheckoutRiderContact = {
  riderName: string | null
  riderPhone: string | null
}

/** Checkout responses must reflect the rider actually stored on each order. */
export function checkoutRiderContact(
  order: { rider?: { name?: string | null; phone?: string | null } | null } | null | undefined,
): CheckoutRiderContact {
  return {
    riderName: order?.rider?.name ?? null,
    riderPhone: order?.rider?.phone ?? null,
  }
}
