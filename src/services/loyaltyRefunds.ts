import type { Prisma } from '@prisma/client'
import { minorUnits } from './loyaltyPolicy.js'
import { eligibleMerchandiseRefundBasis } from './orderRefundAccounting.js'

/** Null means historical/legacy refund data cannot be safely classified. */
export async function eligibleMerchandiseRefundTotal(
  tx: Prisma.TransactionClient,
  orderId: string,
  paymentStatus: string,
): Promise<bigint | null> {
  const rows = await tx.salesReturn.findMany({ where: { orderId }, select: { eligibleMerchandiseAmount: true } })
  return eligibleMerchandiseRefundBasis(rows.map((row) => ({ eligibleMerchandiseMinor: row.eligibleMerchandiseAmount == null
    ? null : minorUnits(row.eligibleMerchandiseAmount.toFixed(2)) })), paymentStatus)
}
