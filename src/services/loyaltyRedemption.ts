import type { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { HttpError } from '../lib/http.js'
import { allocateLoyaltyCredits, approvedLoyaltyRules, minorDecimal, minorUnits, redemptionRefundTarget, type LoyaltyRules } from './loyaltyPolicy.js'
import { eligibleMerchandiseRefundTotal } from './loyaltyRefunds.js'

export type RedemptionRequest = { bucket: LoyaltyRules['purchaseAwards'][number]['bucket']; amountMinor: number }

export async function quoteLoyaltyRedemption(customerId: string, request: RedemptionRequest, merchandise: bigint,
  db: Prisma.TransactionClient = prisma) {
  if (process.env.HERA_LOYALTY_POSTING_ENABLED !== '1' || process.env.HERA_LOYALTY_REDEMPTION_ENABLED !== '1') {
    throw new HttpError(409, 'Loyalty redemption is disabled')
  }
  if (!Number.isSafeInteger(request.amountMinor) || request.amountMinor <= 0) throw new HttpError(400, 'Invalid redemption amount')
  const policies = await db.loyaltyPolicy.findMany({ where: { enabled: true } })
  const rules = policies.length === 1 ? approvedLoyaltyRules(policies[0]) : null
  const rule = rules?.redemption.find((row) => row.bucket === request.bucket)
  const settings = await db.setting.findUnique({ where: { id: 'default' }, select: { currency: true } })
  if (!rules || !rule || settings?.currency !== rules.currency) throw new HttpError(409, 'No approved redemption rule is available')
  const numerator = BigInt(request.amountMinor) * BigInt(rule.currencyMinorNumerator)
  const denominator = BigInt(rule.unitMinorDenominator)
  if (numerator % denominator !== 0n) throw new HttpError(400, 'Redemption must convert to an exact currency amount')
  const discount = numerator / denominator
  if (discount <= 0n || discount > merchandise * BigInt(rule.maxOrderPercentBps) / 10000n) throw new HttpError(400, 'Redemption exceeds the approved limit')
  const account = await db.loyaltyAccount.findUnique({ where: { customerId } })
  if (!account) throw new HttpError(409, 'No loyalty balance is available')
  const credits = await db.loyaltyLedgerEntry.findMany({ where: { accountId: account.id, bucket: request.bucket,
    unit: request.bucket === 'points' ? 'points' : 'currency', currency: request.bucket === 'points' ? null : rules.currency,
    kind: { in: ['earn', 'cashback', 'promotional_credit', 'referral'] } }, include: { reversals: true } })
  const lots = credits.map((credit) => ({ id: credit.id, expiresAt: credit.expiresAt, createdAt: credit.createdAt,
    remaining: minorUnits(credit.amount.toFixed(2)) + credit.reversals.reduce((sum, row) => sum + minorUnits(row.amount.toFixed(2)), 0n) }))
  const debt = lots.reduce((sum, lot) => sum + (lot.remaining < 0n ? -lot.remaining : 0n), 0n)
  const spendable = lots.reduce((sum, lot) => sum + (lot.remaining > 0n && (!lot.expiresAt || lot.expiresAt > new Date()) ? lot.remaining : 0n), 0n)
  if (spendable - debt < BigInt(request.amountMinor)) throw new HttpError(409, 'Insufficient available loyalty balance')
  let allocations: ReturnType<typeof allocateLoyaltyCredits>
  try { allocations = allocateLoyaltyCredits(lots, BigInt(request.amountMinor)) }
  catch { throw new HttpError(409, 'Insufficient available loyalty balance') }
  return { accountId: account.id, policyId: policies[0].id, currency: rules.currency, discount, allocations }
}

/** Call inside the same transaction that creates the order and records its discount. */
export async function postLoyaltyRedemption(tx: Prisma.TransactionClient, input: {
  customerId: string; orderId: string; request: RedemptionRequest; merchandise: bigint; expectedDiscount: bigint
}) {
  const account = await tx.loyaltyAccount.findUnique({ where: { customerId: input.customerId } })
  if (!account) throw new HttpError(409, 'Loyalty account is unavailable')
  await tx.$queryRaw`SELECT id FROM "LoyaltyAccount" WHERE id = ${account.id} FOR UPDATE`
  const quote = await quoteLoyaltyRedemption(input.customerId, input.request, input.merchandise, tx)
  if (quote.discount !== input.expectedDiscount) throw new HttpError(409, 'Loyalty quote changed')
  for (const allocation of quote.allocations) {
    await tx.loyaltyLedgerEntry.create({ data: { accountId: account.id, orderId: input.orderId, policyId: quote.policyId,
      sourceKey: `redeem:${input.orderId}:${allocation.creditId}`, kind: 'redemption', bucket: input.request.bucket,
      unit: input.request.bucket === 'points' ? 'points' : 'currency', currency: input.request.bucket === 'points' ? null : quote.currency,
      amount: minorDecimal(-allocation.amount), reversesEntryId: allocation.creditId } })
  }
}

export async function reconcileRedemptionRefund(tx: Prisma.TransactionClient, orderId: string) {
  const order = await tx.order.findUnique({ where: { id: orderId } })
  if (!order) return
  const debits = await tx.loyaltyLedgerEntry.findMany({ where: { orderId, kind: 'redemption' } })
  for (const debit of debits) {
    if (!debit.reversesEntryId) continue
    const credit = await tx.loyaltyLedgerEntry.findUnique({ where: { id: debit.reversesEntryId } })
    if (!credit) continue
    const amount = -minorUnits(debit.amount.toFixed(2))
    // Order currently stores only a whole-cash refund total. Partial restoration
    // must wait for item-derived eligible merchandise values; shipping/tax must
    // never increase the restored loyalty amount.
    const refundedEligibleMerchandise = await eligibleMerchandiseRefundTotal(tx, orderId, order.paymentStatus)
    const originalEligibleMerchandise = minorUnits(order.productSubtotal.toFixed(2)) - minorUnits(order.discount.toFixed(2))
    const target = redemptionRefundTarget({ redeemedMinor: amount, status: order.status, paymentStatus: order.paymentStatus,
      originalEligibleMerchandise, refundedEligibleMerchandise })
    if (target === null) continue
    const prior = await tx.loyaltyLedgerEntry.findMany({ where: { sourceKey: { startsWith: `redeem-refund:${debit.id}:restore:` } } })
    const restored = prior.reduce((sum, row) => sum + minorUnits(row.amount.toFixed(2)), 0n)
    if (target <= restored) continue
    const delta = target - restored
    await tx.loyaltyLedgerEntry.create({ data: { accountId: debit.accountId, policyId: debit.policyId, orderId,
      sourceKey: `redeem-refund:${debit.id}:restore:${target}`, kind: 'adjustment', bucket: debit.bucket,
      unit: debit.unit, currency: debit.currency, amount: minorDecimal(delta), reversesEntryId: credit.id } })
    if (credit.expiresAt && credit.expiresAt <= new Date()) {
      await tx.loyaltyLedgerEntry.create({ data: { accountId: debit.accountId, policyId: debit.policyId, orderId,
        sourceKey: `redeem-refund:${debit.id}:expire:${target}`, kind: 'expiration', bucket: debit.bucket,
        unit: debit.unit, currency: debit.currency, amount: minorDecimal(-delta), reversesEntryId: credit.id } })
    }
  }
}
