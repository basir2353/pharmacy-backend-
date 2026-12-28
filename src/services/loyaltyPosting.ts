import type { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { approvedLoyaltyRules, awardMinor, minorDecimal, minorUnits, purchaseBasis, type LoyaltyRules } from './loyaltyPolicy.js'
import { reconcileReferralOrder, refreshLoyaltyMembership } from './loyaltyReferrals.js'
import { reconcileRedemptionRefund } from './loyaltyRedemption.js'
import { eligibleMerchandiseRefundTotal } from './loyaltyRefunds.js'

const kindForBucket = { points: 'earn', cashback: 'cashback', promotional_credit: 'promotional_credit' } as const
type Tx = Prisma.TransactionClient
type Bucket = LoyaltyRules['purchaseAwards'][number]['bucket']

async function serial<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await prisma.$transaction(work, { isolationLevel: 'Serializable' }) }
    catch (error) {
      const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
      if (attempt >= 2 || (code !== 'P2034' && code !== 'P2002')) throw error
    }
  }
}

/** Reconcile one order using only the approved, versioned policy. No rate is supplied by code. */
export async function reconcileLoyaltyOrder(orderId: string) {
  if (process.env.HERA_LOYALTY_POSTING_ENABLED !== '1') return { state: 'disabled' as const }
  return serial(async (tx) => {
    const order = await tx.order.findUnique({ where: { id: orderId } })
    if (!order) return { state: 'missing' as const }
    const previous = await tx.loyaltyLedgerEntry.findMany({ where: { orderId, account: { customerId: order.customerId }, kind: { in: ['earn', 'cashback', 'promotional_credit', 'refund_reversal'] } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })
    const originalPolicy = previous.find((entry) => entry.policyId)?.policyId
    const policies = originalPolicy ? await tx.loyaltyPolicy.findMany({ where: { id: originalPolicy } }) :
      await tx.loyaltyPolicy.findMany({ where: { enabled: true } })
    if (policies.length !== 1) return { state: 'no_policy' as const }
    const policy = policies[0]
    // A disabled policy stops new awards. Existing awards still use their approved rules for reversals.
    const rules = approvedLoyaltyRules(originalPolicy ? { ...policy, enabled: true } : policy)
    if (!rules || order.createdAt < new Date(rules.effectiveFrom)) return { state: 'no_policy' as const }
    const settings = await tx.setting.findUnique({ where: { id: 'default' }, select: { currency: true } })
    if (!originalPolicy && settings?.currency !== rules.currency) return { state: 'currency_mismatch' as const }
    const refundedEligibleMerchandise = await eligibleMerchandiseRefundTotal(tx, orderId, order.paymentStatus)
    const basis = purchaseBasis({ status: order.status, paymentStatus: order.paymentStatus,
      subtotal: minorUnits(order.productSubtotal.toFixed(2)), discount: minorUnits(order.discount.toFixed(2)),
      total: minorUnits(order.total.toFixed(2)), refunded: minorUnits(order.refundAmount.toFixed(2)), refundedEligibleMerchandise })
    if (basis === null) return { state: 'not_final' as const }
    const account = await tx.loyaltyAccount.upsert({ where: { customerId: order.customerId },
      create: { customerId: order.customerId }, update: {} })
    await tx.$queryRaw`SELECT id FROM "LoyaltyAccount" WHERE id = ${account.id} FOR UPDATE`
    let postings = 0
    for (const rule of rules.purchaseAwards) {
      const rows = previous.filter((entry) => entry.bucket === rule.bucket)
      const posted = rows.reduce((sum, entry) => sum + minorUnits(entry.amount.toFixed(2)), 0n)
      const target = awardMinor(basis, rule)
      const delta = target - posted
      if (!delta) continue
      if (delta > 0n && (!policy.enabled || rows.length > 0)) continue
      if (delta > 0n) {
        const expiresAt = rule.expiryDays === null ? null : new Date(Date.now() + rule.expiryDays * 86_400_000)
        await tx.loyaltyLedgerEntry.create({ data: { accountId: account.id, orderId, policyId: policy.id,
          sourceKey: `order:${orderId}:${rule.bucket}:award`, kind: kindForBucket[rule.bucket], bucket: rule.bucket,
          unit: rule.bucket === 'points' ? 'points' : 'currency', currency: rule.bucket === 'points' ? null : rules.currency,
          amount: minorDecimal(delta), expiresAt } })
        postings++
      } else {
        const credit = rows.find((entry) => entry.kind === kindForBucket[rule.bucket])
        if (!credit) continue
        const linked = await tx.loyaltyLedgerEntry.findMany({ where: { reversesEntryId: credit.id } })
        const expired = linked.filter((entry) => entry.kind === 'expiration' || entry.kind === 'adjustment')
          .reduce((sum, entry) => sum - minorUnits(entry.amount.toFixed(2)), 0n)
        const reversed = linked.filter((entry) => entry.kind === 'refund_reversal').reduce((sum, entry) => sum - minorUnits(entry.amount.toFixed(2)), 0n)
        const amount = -delta
        // Restore the expired portion before reversing the award, keeping the balance unchanged.
        const restore = expired < amount ? expired : amount
        if (restore > 0n) await tx.loyaltyLedgerEntry.create({ data: { accountId: account.id, orderId, policyId: policy.id,
          sourceKey: `order:${orderId}:${rule.bucket}:expiry-restore:${reversed + amount}`, kind: 'adjustment', bucket: rule.bucket,
          unit: credit.unit, currency: credit.currency, amount: minorDecimal(restore), reversesEntryId: credit.id } })
        await tx.loyaltyLedgerEntry.create({ data: { accountId: account.id, orderId, policyId: policy.id,
          sourceKey: `order:${orderId}:${rule.bucket}:refund:${reversed + amount}`, kind: 'refund_reversal', bucket: rule.bucket,
          unit: credit.unit, currency: credit.currency, amount: minorDecimal(-amount), reversesEntryId: credit.id } })
        postings++
      }
    }
    return { state: 'reconciled' as const, postings, customerId: order.customerId }
  }).then(async (result) => {
    if (result.state === 'reconciled') await refreshLoyaltyMembership(result.customerId)
    return result.state === 'reconciled' ? { state: result.state, postings: result.postings } : result
  })
}

export async function expireLoyaltyCredit(creditId: string, bucket: Bucket) {
  if (process.env.HERA_LOYALTY_POSTING_ENABLED !== '1') return
  await serial(async (tx) => {
    const credit = await tx.loyaltyLedgerEntry.findUnique({ where: { id: creditId }, include: { policy: true, reversals: true } })
    if (!credit || credit.bucket !== bucket || !credit.expiresAt || credit.expiresAt > new Date() || !credit.policy) return
    const rules = approvedLoyaltyRules({ ...credit.policy, enabled: true })
    if (!rules || (credit.kind !== kindForBucket[bucket] && credit.kind !== 'referral')) return
    const remaining = minorUnits(credit.amount.toFixed(2)) + credit.reversals.reduce((sum, row) => sum + minorUnits(row.amount.toFixed(2)), 0n)
    if (remaining <= 0n || credit.reversals.some((row) => row.kind === 'expiration')) return
    await tx.loyaltyLedgerEntry.create({ data: { accountId: credit.accountId, policyId: credit.policyId,
      orderId: credit.orderId, sourceKey: `expire:${credit.id}`, kind: 'expiration', bucket: credit.bucket,
      unit: credit.unit, currency: credit.currency, amount: minorDecimal(-remaining), reversesEntryId: credit.id } })
  })
}

/** Expire points after configured inactivity. Cashback and promotional credits keep their own expiry. */
export async function expireInactivePoints(accountId: string, inactivityExpiryMonths: number, now = new Date()) {
  if (process.env.HERA_LOYALTY_POSTING_ENABLED !== '1') return
  if (!Number.isInteger(inactivityExpiryMonths) || inactivityExpiryMonths < 1) return
  await serial(async (tx) => {
    const last = await tx.loyaltyLedgerEntry.findFirst({ where: { accountId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] })
    if (!last) return
    const cutoff = new Date(now)
    cutoff.setUTCMonth(cutoff.getUTCMonth() - inactivityExpiryMonths)
    if (last.createdAt > cutoff) return
    const credits = await tx.loyaltyLedgerEntry.findMany({ where: { accountId, bucket: 'points',
      kind: { in: ['earn', 'referral'] } }, include: { reversals: true, policy: true } })
    for (const credit of credits) {
      if (!credit.policy) continue
      const remaining = minorUnits(credit.amount.toFixed(2)) + credit.reversals.reduce((sum, row) => sum + minorUnits(row.amount.toFixed(2)), 0n)
      if (remaining <= 0n || credit.reversals.some((row) => row.kind === 'expiration')) continue
      await tx.loyaltyLedgerEntry.create({ data: { accountId, policyId: credit.policyId, orderId: credit.orderId,
        sourceKey: `inactivity:${credit.id}`, kind: 'expiration', bucket: 'points', unit: credit.unit, currency: credit.currency,
        amount: minorDecimal(-remaining), reversesEntryId: credit.id } })
    }
  })
}

/** Opt-in worker. It never creates or enables a policy. */
export function startLoyaltyPostingWorker() {
  if (process.env.HERA_LOYALTY_POSTING_ENABLED !== '1') return
  let running = false
  const run = async () => {
    if (running) return
    running = true
    try {
      const policies = await prisma.loyaltyPolicy.findMany({ where: { enabled: true } })
      const active = policies.length === 1 ? approvedLoyaltyRules(policies[0]) : null
      let cursor: string | undefined
      do {
        const rows = await prisma.order.findMany({ where: { OR: [
          ...(active ? [{ createdAt: { gte: new Date(active.effectiveFrom) }, status: { in: ['delivered', 'collected'] }, paymentStatus: { in: ['paid', 'partially_refunded'] } }] as Prisma.OrderWhereInput[] : []),
          { loyaltyEntries: { some: { kind: { in: ['earn', 'cashback', 'promotional_credit', 'referral', 'redemption'] } } } },
        ] }, select: { id: true }, orderBy: { id: 'asc' }, take: 100, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) })
        for (const row of rows) {
          await reconcileLoyaltyOrder(row.id); await reconcileReferralOrder(row.id)
          await serial((tx) => reconcileRedemptionRefund(tx, row.id))
        }
        cursor = rows.length === 100 ? rows[rows.length - 1].id : undefined
      } while (cursor)
      let creditCursor: string | undefined
      do {
        const expired = await prisma.loyaltyLedgerEntry.findMany({ where: { expiresAt: { lte: new Date() },
          kind: { in: ['earn', 'cashback', 'promotional_credit', 'referral'] }, reversals: { none: { kind: 'expiration' } } },
          select: { id: true, bucket: true }, orderBy: { id: 'asc' }, take: 100,
          ...(creditCursor ? { cursor: { id: creditCursor }, skip: 1 } : {}) })
        for (const row of expired) await expireLoyaltyCredit(row.id, row.bucket)
        creditCursor = expired.length === 100 ? expired[expired.length - 1].id : undefined
      } while (creditCursor)
      if (active) {
        let accountCursor: string | undefined
        do {
          const accounts = await prisma.loyaltyAccount.findMany({ select: { id: true, customerId: true }, orderBy: { id: 'asc' }, take: 100,
            ...(accountCursor ? { cursor: { id: accountCursor }, skip: 1 } : {}) })
          for (const account of accounts) {
            if (active.inactivityExpiryMonths) await expireInactivePoints(account.id, active.inactivityExpiryMonths)
            await refreshLoyaltyMembership(account.customerId)
          }
          accountCursor = accounts.length === 100 ? accounts[accounts.length - 1].id : undefined
        } while (accountCursor)
      }
    } catch { console.error('Loyalty posting worker could not complete; reconciliation will retry') }
    finally { running = false }
  }
  void run()
  setInterval(() => void run(), 300_000).unref()
}
