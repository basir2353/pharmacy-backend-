import { randomBytes } from 'node:crypto'
import { HttpError } from '../lib/http.js'
import { prisma } from '../lib/prisma.js'
import { approvedLoyaltyRules, minorDecimal, minorUnits, purchaseBasis, referralAwardPlan } from './loyaltyPolicy.js'
import { eligibleMerchandiseRefundTotal } from './loyaltyRefunds.js'
import { membershipTransitionKind, qualifyingWindowStart, sumEligibleSpendMinor, tierThresholdMinor } from './loyaltyMembershipRules.js'
import { notifyCustomer } from './notifications.js'

async function activePolicy() {
  const policies = await prisma.loyaltyPolicy.findMany({ where: { enabled: true } })
  if (policies.length !== 1) return null
  const rules = approvedLoyaltyRules(policies[0])
  return rules ? { policy: policies[0], rules } : null
}

export async function getReferralCode(customerId: string) {
  if (process.env.HERA_LOYALTY_POSTING_ENABLED !== '1') throw new HttpError(409, 'Referral rewards are not enabled')
  const active = await activePolicy()
  if (!active?.rules.referral) throw new HttpError(409, 'Referral rewards are not enabled')
  const account = await prisma.loyaltyAccount.upsert({ where: { customerId },
    create: { customerId, referralCode: randomBytes(16).toString('hex') }, update: {} })
  if (account.referralCode) return { code: account.referralCode }
  const updated = await prisma.loyaltyAccount.updateMany({ where: { id: account.id, referralCode: null },
    data: { referralCode: randomBytes(16).toString('hex') } })
  const current = updated.count ? await prisma.loyaltyAccount.findUniqueOrThrow({ where: { id: account.id } }) :
    await prisma.loyaltyAccount.findUniqueOrThrow({ where: { id: account.id } })
  return { code: current.referralCode! }
}

export async function claimReferral(customerId: string, code: string) {
  if (process.env.HERA_LOYALTY_POSTING_ENABLED !== '1') throw new HttpError(409, 'Referral rewards are not enabled')
  const active = await activePolicy()
  if (!active?.rules.referral) throw new HttpError(409, 'Referral rewards are not enabled')
  return prisma.$transaction(async (tx) => {
    const referrer = await tx.loyaltyAccount.findUnique({ where: { referralCode: code } })
    if (!referrer || referrer.customerId === customerId) throw new HttpError(400, 'Referral code is unavailable')
    const account = await tx.loyaltyAccount.upsert({ where: { customerId }, create: { customerId }, update: {} })
    await tx.$queryRaw`SELECT id FROM "LoyaltyAccount" WHERE id = ${account.id} FOR UPDATE`
    const prior = await tx.loyaltyReferral.findFirst({ where: { referredId: account.id } })
    if (prior) {
      if (prior.referrerId === referrer.id) return prior
      throw new HttpError(409, 'A referral has already been recorded')
    }
    const completed = await tx.order.count({ where: { customerId, status: { in: ['delivered', 'collected'] },
      paymentStatus: { in: ['paid', 'partially_refunded'] } } })
    if (completed) throw new HttpError(409, 'A first completed order is required for referral enrollment')
    return tx.loyaltyReferral.create({ data: { referrerId: referrer.id, referredId: account.id, policyId: active.policy.id } })
  }, { isolationLevel: 'Serializable' })
}

export async function reconcileReferralOrder(orderId: string) {
  if (process.env.HERA_LOYALTY_POSTING_ENABLED !== '1') return
  await prisma.$transaction(async (tx) => {
    const order = await tx.order.findUnique({ where: { id: orderId } })
    if (!order) return
    const account = await tx.loyaltyAccount.findUnique({ where: { customerId: order.customerId } })
    if (!account) return
    const referral = await tx.loyaltyReferral.findFirst({ where: { referredId: account.id }, include: { policy: true } })
    if (!referral?.policy) return
    const rules = approvedLoyaltyRules({ ...referral.policy, enabled: true })
    if (!rules?.referral) return
    const credits = await tx.loyaltyLedgerEntry.findMany({ where: { sourceKey: { in: [
      `referral:${referral.id}:award`, `referral:${referral.id}:invitee-award`,
    ] } } })
    if (credits.length) {
      if (credits.some((credit) => credit.orderId !== orderId) ||
        !['cancelled', 'returned_to_pharmacy'].includes(order.status) && order.paymentStatus !== 'refunded') return
      for (const credit of credits) {
        const suffix = credit.sourceKey.endsWith(':invitee-award') ? 'invitee-' : ''
        const reversal = await tx.loyaltyLedgerEntry.findUnique({ where: { sourceKey: `referral:${referral.id}:${suffix}refund` } })
        if (reversal) continue
        const expired = await tx.loyaltyLedgerEntry.findUnique({ where: { sourceKey: `expire:${credit.id}` } })
        if (expired) await tx.loyaltyLedgerEntry.create({ data: { accountId: credit.accountId, policyId: credit.policyId,
          orderId, sourceKey: `referral:${referral.id}:${suffix}expiry-restore`, kind: 'adjustment', bucket: credit.bucket,
          unit: credit.unit, currency: credit.currency, amount: minorDecimal(-minorUnits(expired.amount.toFixed(2))), reversesEntryId: credit.id } })
        await tx.loyaltyLedgerEntry.create({ data: { accountId: credit.accountId, policyId: credit.policyId, orderId,
          sourceKey: `referral:${referral.id}:${suffix}refund`, kind: 'refund_reversal', bucket: credit.bucket, unit: credit.unit,
          currency: credit.currency, amount: minorDecimal(-minorUnits(credit.amount.toFixed(2))), reversesEntryId: credit.id } })
      }
      await tx.loyaltyReferral.update({ where: { id: referral.id }, data: { status: 'rejected' } })
      return
    }
    if (!referral.policy.enabled || referral.status !== 'pending' || order.createdAt < new Date(rules.effectiveFrom)) return
    const refundedEligibleMerchandise = await eligibleMerchandiseRefundTotal(tx, orderId, order.paymentStatus)
    const basis = purchaseBasis({ status: order.status, paymentStatus: order.paymentStatus, subtotal: minorUnits(order.productSubtotal.toFixed(2)),
      discount: minorUnits(order.discount.toFixed(2)), total: minorUnits(order.total.toFixed(2)), refunded: minorUnits(order.refundAmount.toFixed(2)), refundedEligibleMerchandise })
    if (basis === null || basis <= 0n) return
    const first = await tx.order.findFirst({ where: { customerId: order.customerId, status: { in: ['delivered', 'collected'] },
      paymentStatus: { in: ['paid', 'partially_refunded'] } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })
    if (first?.id !== orderId) return
    const settings = await tx.setting.findUnique({ where: { id: 'default' }, select: { currency: true } })
    if (settings?.currency !== rules.currency) return
    for (const award of referralAwardPlan(rules.referral)) {
      await tx.loyaltyLedgerEntry.create({ data: { accountId: award.recipient === 'referrer' ? referral.referrerId : referral.referredId,
        policyId: referral.policyId, orderId, sourceKey: `referral:${referral.id}:${award.recipient === 'referrer' ? 'award' : 'invitee-award'}`,
        kind: 'referral', bucket: award.bucket, unit: award.bucket === 'points' ? 'points' : 'currency',
        currency: award.bucket === 'points' ? null : rules.currency, amount: minorDecimal(BigInt(award.amountMinor)),
        expiresAt: award.expiryDays === null ? null : new Date(Date.now() + award.expiryDays * 86_400_000) } })
    }
    await tx.loyaltyReferral.update({ where: { id: referral.id }, data: { status: 'credited' } })
  }, { isolationLevel: 'Serializable' })
}

export async function qualifyingEligibleSpendMinor(customerId: string, qualifyingPeriodDays: number, now = new Date()) {
  const orders = await prisma.order.findMany({
    where: { customerId, createdAt: { gte: qualifyingWindowStart(now, qualifyingPeriodDays) },
      status: { in: ['delivered', 'collected'] }, paymentStatus: { in: ['paid', 'partially_refunded'] } },
  })
  const bases: Array<bigint | null> = []
  for (const order of orders) {
    const refundedEligibleMerchandise = await prisma.$transaction((tx) => eligibleMerchandiseRefundTotal(tx, order.id, order.paymentStatus))
    bases.push(purchaseBasis({ status: order.status, paymentStatus: order.paymentStatus,
      subtotal: minorUnits(order.productSubtotal.toFixed(2)), discount: minorUnits(order.discount.toFixed(2)),
      total: minorUnits(order.total.toFixed(2)), refunded: minorUnits(order.refundAmount.toFixed(2)), refundedEligibleMerchandise }))
  }
  return sumEligibleSpendMinor(bases) ?? 0n
}

export async function refreshLoyaltyMembership(customerId: string) {
  const active = await activePolicy()
  if (!active || process.env.HERA_LOYALTY_POSTING_ENABLED !== '1') return
  const qualifyingPeriodDays = active.rules.membership?.qualifyingPeriodDays
  if (!qualifyingPeriodDays) return
  const total = await qualifyingEligibleSpendMinor(customerId, qualifyingPeriodDays)
  const notice = await prisma.$transaction(async (tx) => {
    const account = await tx.loyaltyAccount.findUnique({ where: { customerId } })
    if (!account) return null
    await tx.$queryRaw`SELECT id FROM "LoyaltyAccount" WHERE id = ${account.id} FOR UPDATE`
    const [tiers, current] = await Promise.all([
      tx.loyaltyTier.findMany({ where: { policyId: active.policy.id } }),
      tx.loyaltyMembership.findUnique({ where: { accountId: account.id }, include: { tier: true } }),
    ])
    const membership = active.rules.membership
    const eligible = tiers.flatMap((tier) => {
      const threshold = tierThresholdMinor(tier.eligibility)
      if (threshold == null || BigInt(threshold) > total) return []
      const name = tier.name.trim().toLowerCase()
      if (membership?.goldThresholdPending && name === 'gold') return []
      if (membership?.platinumThresholdPending && name === 'platinum') return []
      return [{ tier, threshold }]
    }).sort((a, b) => b.threshold - a.threshold || a.tier.id.localeCompare(b.tier.id))
    if (eligible.length > 1 && eligible[0].threshold === eligible[1].threshold) return null
    const nextTierId = eligible[0]?.tier.id ?? null
    const transition = membershipTransitionKind(current ? { tierId: current.tierId, ended: current.endedAt != null } : null, nextTierId)
    if (transition === 'none') return null
    let membershipId = current?.id
    const now = new Date()
    if (transition === 'enrolled' && nextTierId) {
      const created = await tx.loyaltyMembership.create({ data: { accountId: account.id, tierId: nextTierId } })
      membershipId = created.id
    } else if (transition === 'ended' && current) {
      await tx.loyaltyMembership.update({ where: { id: current.id }, data: { endedAt: now } })
    } else if ((transition === 'tier_changed' || transition === 'reactivated') && current && nextTierId) {
      await tx.loyaltyMembership.update({ where: { id: current.id }, data: { tierId: nextTierId, endedAt: null } })
    }
    if (!membershipId) return null
    await tx.loyaltyMembershipEvent.create({ data: {
      accountId: account.id,
      membershipId,
      policyId: active.policy.id,
      fromTierId: current?.tierId ?? null,
      toTierId: nextTierId,
      kind: transition,
      occurredAt: now,
    } })
    const nextTier = nextTierId ? tiers.find((tier) => tier.id === nextTierId) : null
    return { transition, fromTier: current?.tier.name ?? null, toTier: nextTier?.name ?? null }
  }, { isolationLevel: 'Serializable' })
  if (!notice) return
  const title = notice.transition === 'enrolled' ? 'Membership started'
    : notice.transition === 'ended' ? 'Membership ended'
    : notice.toTier && notice.fromTier && notice.toTier !== notice.fromTier ? `Membership updated to ${notice.toTier}`
    : 'Membership updated'
  await notifyCustomer({
    customerId, type: 'account', title,
    body: notice.toTier
      ? `Your HERA membership is now ${notice.toTier}. Tier changes follow rolling eligible spend.`
      : 'Your HERA membership tier was updated after a change in eligible spend.',
    data: { kind: notice.transition, dedupeKey: `membership:${customerId}:${notice.transition}:${notice.toTier ?? 'ended'}` },
  })
}
