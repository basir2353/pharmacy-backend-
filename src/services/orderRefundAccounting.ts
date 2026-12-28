export type DiscountLineInput = { key: string; grossMinor: bigint }
export type DiscountLineAllocation = { key: string; grossMinor: bigint; allocatedDiscountMinor: bigint; eligibleMerchandiseMinor: bigint }

/** Allocate an already-authorized order discount in cents using largest remainder. */
export function allocateOrderDiscount(lines: DiscountLineInput[], discountMinor: bigint): DiscountLineAllocation[] {
  if (discountMinor < 0n || lines.some((line) => line.grossMinor < 0n)) throw new Error('Invalid merchandise discount inputs')
  if (new Set(lines.map((line) => line.key)).size !== lines.length) throw new Error('Duplicate order line key')
  const totalGross = lines.reduce((sum, line) => sum + line.grossMinor, 0n)
  if (discountMinor > totalGross || (discountMinor > 0n && totalGross === 0n)) throw new Error('Order discount exceeds merchandise')
  if (!lines.length) return []
  if (totalGross === 0n) return lines.map((line) => ({ ...line, allocatedDiscountMinor: 0n, eligibleMerchandiseMinor: 0n }))

  const shares = lines.map((line, index) => {
    const numerator = line.grossMinor * discountMinor
    return { ...line, index, allocatedDiscountMinor: numerator / totalGross, remainder: numerator % totalGross }
  })
  let remainder = discountMinor - shares.reduce((sum, line) => sum + line.allocatedDiscountMinor, 0n)
  const order = [...shares].sort((a, b) => a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1)
  for (let i = 0; remainder > 0n; i++, remainder--) order[i]!.allocatedDiscountMinor++
  return shares.map((line) => ({ key: line.key, grossMinor: line.grossMinor,
    allocatedDiscountMinor: line.allocatedDiscountMinor, eligibleMerchandiseMinor: line.grossMinor - line.allocatedDiscountMinor }))
}

export type ReturnedLineAccounting = {
  grossMerchandiseMinor: bigint
  allocatedDiscountMinor: bigint
  eligibleMerchandiseMinor: bigint
  cumulativeReturnedQuantity: number
}

/**
 * Compute this return's share from immutable line snapshots and cumulative quantity.
 * Shipping, tax and fees are intentionally not inputs to this calculation.
 */
export function accountReturnedOrderLine(input: {
  totalQuantity: number
  unitPriceMinor: bigint
  allocatedOrderDiscountMinor: bigint
  previouslyReturnedQuantity: number
  returnQuantity: number
}): ReturnedLineAccounting {
  const { totalQuantity, unitPriceMinor, allocatedOrderDiscountMinor, previouslyReturnedQuantity, returnQuantity } = input
  if (!Number.isSafeInteger(totalQuantity) || totalQuantity <= 0 || !Number.isSafeInteger(previouslyReturnedQuantity) ||
      !Number.isSafeInteger(returnQuantity) || previouslyReturnedQuantity < 0 || returnQuantity <= 0 ||
      previouslyReturnedQuantity + returnQuantity > totalQuantity || unitPriceMinor < 0n || allocatedOrderDiscountMinor < 0n ||
      allocatedOrderDiscountMinor > unitPriceMinor * BigInt(totalQuantity)) throw new Error('Invalid returned order line quantities or snapshots')
  const priorDiscount = allocatedOrderDiscountMinor * BigInt(previouslyReturnedQuantity) / BigInt(totalQuantity)
  const cumulativeReturnedQuantity = previouslyReturnedQuantity + returnQuantity
  const nextDiscount = allocatedOrderDiscountMinor * BigInt(cumulativeReturnedQuantity) / BigInt(totalQuantity)
  const allocatedDiscountMinor = nextDiscount - priorDiscount
  const grossMerchandiseMinor = unitPriceMinor * BigInt(returnQuantity)
  return { grossMerchandiseMinor, allocatedDiscountMinor,
    eligibleMerchandiseMinor: grossMerchandiseMinor - allocatedDiscountMinor, cumulativeReturnedQuantity }
}

export function cumulativeEligibleMerchandiseRefund(lines: Array<{ eligibleMerchandiseMinor: bigint }>): bigint {
  return lines.reduce((sum, line) => sum + line.eligibleMerchandiseMinor, 0n)
}

export function eligibleMerchandiseRefundBasis(
  returns: Array<{ eligibleMerchandiseMinor: bigint | null; shippingRefundMinor?: bigint; taxRefundMinor?: bigint; otherFeeRefundMinor?: bigint }>,
  paymentStatus: string,
): bigint | null {
  if (returns.some((row) => row.eligibleMerchandiseMinor === null)) return null
  if (paymentStatus === 'partially_refunded' && returns.length === 0) return null
  return returns.reduce((sum, row) => sum + (row.eligibleMerchandiseMinor ?? 0n), 0n)
}

export type ReturnOrderLine = { id: string; productId: string | null; quantity: number }
export type RequestedReturnLine = { productId: string; orderItemId?: string; quantity: number }
export type PriorReturnedLine = { productId?: string; orderItemId?: string; quantity: number }
export type ResolvedReturnLine = { orderItemId: string; productId: string; quantity: number; previouslyReturnedQuantity: number }
export class SalesReturnAccountingError extends Error {
  constructor(message: string, readonly status: 400 | 409) { super(message); this.name = 'SalesReturnAccountingError' }
}

/** Re-run only transactions Prisma reports as serialization/unique conflicts. */
export async function retrySerializableTransaction<T>(run: () => Promise<T>, maxAttempts = 3): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try { return await run() }
    catch (error) {
      const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
      if (attempt >= maxAttempts || (code !== 'P2034' && code !== 'P2002')) throw error
    }
  }
}

/** Resolve both new line-addressed requests and legacy product-addressed requests without guessing history. */
export function resolveSalesReturnLines(
  orderLines: ReturnOrderLine[],
  requested: RequestedReturnLine[],
  prior: PriorReturnedLine[],
): ResolvedReturnLine[] {
  const linesByProduct = new Map<string, ReturnOrderLine[]>()
  const linesById = new Map(orderLines.map((line) => [line.id, line]))
  for (const line of orderLines) if (line.productId) linesByProduct.set(line.productId, [...(linesByProduct.get(line.productId) ?? []), line])
  const returned = new Map<string, number>()
  const ambiguousHistoryProducts = new Set<string>()
  for (const item of prior) {
    if (!Number.isSafeInteger(item.quantity) || item.quantity <= 0) continue
    const exact = item.orderItemId ? linesById.get(item.orderItemId) : undefined
    const candidates = item.productId ? linesByProduct.get(item.productId) ?? [] : []
    const target = exact && (!item.productId || exact.productId === item.productId)
      ? exact : !item.orderItemId && candidates.length === 1 ? candidates[0] : undefined
    if (target) returned.set(target.id, (returned.get(target.id) ?? 0) + item.quantity)
    else if (item.productId) ambiguousHistoryProducts.add(item.productId)
  }

  const aggregate = new Map<string, RequestedReturnLine>()
  for (const item of requested) {
    const key = item.orderItemId ? `line:${item.orderItemId}` : `product:${item.productId}`
    const existing = aggregate.get(key)
    aggregate.set(key, { productId: item.productId, ...(item.orderItemId ? { orderItemId: item.orderItemId } : {}), quantity: (existing?.quantity ?? 0) + item.quantity })
  }
  return [...aggregate.values()].map((item) => {
    const candidates = item.orderItemId
      ? [linesById.get(item.orderItemId)].filter((line): line is ReturnOrderLine => Boolean(line && line.productId === item.productId))
      : linesByProduct.get(item.productId) ?? []
    if (!candidates.length) throw new SalesReturnAccountingError('Returned item does not match an item in this order', 400)
    if (candidates.length !== 1) throw new SalesReturnAccountingError('Returned product has ambiguous order lines; an explicit order line reference is required', 409)
    const line = candidates[0]!
    if (ambiguousHistoryProducts.has(item.productId)) throw new SalesReturnAccountingError('Previous return has no safe order-line mapping; manual review is required', 409)
    const previouslyReturnedQuantity = returned.get(line.id) ?? 0
    if (item.quantity > line.quantity - previouslyReturnedQuantity) {
      throw new SalesReturnAccountingError(`Only ${Math.max(0, line.quantity - previouslyReturnedQuantity)} unit(s) remain returnable`, 409)
    }
    return { orderItemId: line.id, productId: item.productId, quantity: item.quantity, previouslyReturnedQuantity }
  })
}
import { createHash } from 'node:crypto'


export function salesReturnRequestHash(input: {
  orderId: string
  actorId: string
  reason: string
  restock: boolean
  items: Array<{ productId: string; orderItemId?: string; quantity: number }>
}): string {
  const canonical = JSON.stringify({
    orderId: input.orderId,
    actorId: input.actorId,
    reason: input.reason.trim(),
    restock: input.restock,
    items: [...input.items].sort((a, b) => (a.orderItemId ?? '').localeCompare(b.orderItemId ?? '') ||
      a.productId.localeCompare(b.productId) || a.quantity - b.quantity),
  })
  return createHash('sha256').update(canonical).digest('hex')
}

export function isSameSalesReturnRequest(storedHash: string | null, incomingHash: string): boolean {
  return storedHash !== null && storedHash === incomingHash
}
