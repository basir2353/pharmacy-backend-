type RefillLine = { productId: string; quantity: number }

/** Check total quantities, including repeated lines in historical snapshots. */
export function hasRequiredRefillItems(required: RefillLine[], ordered: RefillLine[]) {
  if (!required.length) return false
  const remaining = new Map<string, number>()
  for (const line of ordered) {
    if (!line.productId || !Number.isSafeInteger(line.quantity) || line.quantity < 1) continue
    remaining.set(line.productId, (remaining.get(line.productId) ?? 0) + line.quantity)
  }
  for (const line of required) {
    if (!line || !line.productId || !Number.isSafeInteger(line.quantity) || line.quantity < 1) return false
    const available = remaining.get(line.productId) ?? 0
    if (available < line.quantity) return false
    remaining.set(line.productId, available - line.quantity)
  }
  return true
}

export function isSameCompletedRefill(refill: { status: string; orderNumber: string }, orderNumber?: string) {
  return refill.status === 'ordered' && Boolean(orderNumber) && refill.orderNumber === orderNumber
}
