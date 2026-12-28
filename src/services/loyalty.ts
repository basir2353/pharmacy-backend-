import { prisma } from '../lib/prisma.js'
import { approvedLoyaltyRules, minorDecimal } from './loyaltyPolicy.js'
import { qualifyingEligibleSpendMinor } from './loyaltyReferrals.js'
import { availableLoyaltyBalances, decodeLedgerPosition, encodeLedgerPosition, ledgerBefore, mapLoyaltyEntry } from './loyaltyLedger.js'

export type LoyaltyMembershipHistoryInput = {
  kind: string
  occurredAt: Date
  policy: { version: string }
  fromTier: { name: string } | null
  toTier: { name: string } | null
}

export function mapLoyaltyMembershipHistory(event: LoyaltyMembershipHistoryInput) {
  return { kind: event.kind, occurredAt: event.occurredAt.toISOString(), policyVersion: event.policy.version,
    fromTier: event.fromTier?.name ?? null, toTier: event.toTier?.name ?? null }
}

/** Read recorded activity only. No account, award or redemption is created here. */
export async function getCustomerLoyalty(customerId: string, before?: string) {
  const position = before ? decodeLedgerPosition(before) : null
  const account = await prisma.loyaltyAccount.findUnique({
    where: { customerId },
    include: {
      membership: { include: { tier: { include: { policy: true } } } },
      membershipEvents: { orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }], take: 50,
        include: { policy: { select: { version: true } }, fromTier: { select: { name: true } }, toTier: { select: { name: true } } } },
    },
  })
  const policiesForProgram = await prisma.loyaltyPolicy.findMany({ where: { enabled: true } })
  const programPolicy = policiesForProgram.length === 1 ? policiesForProgram[0] : null
  const programRules = programPolicy ? approvedLoyaltyRules(programPolicy) : null
  const program = programRules ? {
    policyVersion: programPolicy!.version,
    currency: programRules.currency,
    pointsPerHundred: programRules.purchaseAwards.find((rule) => rule.bucket === 'points') ?? null,
    cashback: programRules.purchaseAwards.find((rule) => rule.bucket === 'cashback') ?? null,
    redemptionCapBps: programRules.redemption[0]?.maxOrderPercentBps ?? null,
    inactivityExpiryMonths: programRules.inactivityExpiryMonths ?? null,
    fundingSource: programRules.fundingSource ?? null,
    stacking: programRules.allowPromotionStacking === true,
    membership: programRules.membership ?? null,
  } : null
  if (!account) return { account: null, capabilities: { policyVersion: program?.policyVersion ?? null, earning: false, redemption: false, referral: false,
    cashback: false, promotionalCredits: false, membershipTiers: false }, program, qualifyingSpend: null, balances: [], membership: null, membershipHistory: [], referrals: [], entries: [], nextCursor: null }

  const [balances, rows, referrals] = await Promise.all([
    prisma.loyaltyLedgerEntry.groupBy({
      by: ['bucket', 'unit', 'currency'], where: { accountId: account.id }, _sum: { amount: true },
    }),
    prisma.loyaltyLedgerEntry.findMany({
      where: { accountId: account.id, ...(position ? ledgerBefore(position) : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 101,
      include: { order: { select: { number: true } } },
    }),
    prisma.loyaltyReferral.findMany({
      where: { referrerId: account.id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, status: true, createdAt: true },
    }),
  ])
  const credits = await prisma.loyaltyLedgerEntry.findMany({ where: { accountId: account.id,
    kind: { in: ['earn', 'cashback', 'promotional_credit', 'referral'] } },
    select: { bucket: true, unit: true, currency: true, amount: true, expiresAt: true,
      reversals: { select: { amount: true } } } })
  const available = availableLoyaltyBalances(credits.map((row) => ({ ...row, amount: row.amount.toFixed(2),
    reversals: row.reversals.map((reversal) => ({ amount: reversal.amount.toFixed(2) })) })))
  const policies = await prisma.loyaltyPolicy.findMany({ where: { enabled: true } })
  const policy = policies.length === 1 ? policies[0] : null
  const rules = policy ? approvedLoyaltyRules(policy) : null
  const postingEnabled = process.env.HERA_LOYALTY_POSTING_ENABLED === '1'
  const page = rows.slice(0, 100)
  const membership = account.membership
  return {
    account: { id: account.id },
    // Ledger totals are not a redeemable balance. Expiration and redemption require policy.
    balances: balances.map((row) => ({ bucket: row.bucket, unit: row.unit, currency: row.currency,
      amount: row._sum.amount?.toFixed(2) ?? '0.00',
      available: available.find((current) => current.bucket === row.bucket && current.unit === row.unit && current.currency === row.currency)?.amount ?? '0.00' })),
    capabilities: {
      policyVersion: rules ? policy!.version : null,
      earning: Boolean(rules && postingEnabled && rules.purchaseAwards.length),
      redemption: Boolean(rules && postingEnabled && process.env.HERA_LOYALTY_REDEMPTION_ENABLED === '1' && rules.redemption.length),
      referral: Boolean(rules?.referral && postingEnabled),
      cashback: Boolean(postingEnabled && rules?.purchaseAwards.some((rule) => rule.bucket === 'cashback')),
      promotionalCredits: Boolean(postingEnabled && rules?.purchaseAwards.some((rule) => rule.bucket === 'promotional_credit')),
      membershipTiers: Boolean(rules && postingEnabled),
    },
    program,
    qualifyingSpend: rules?.membership?.qualifyingPeriodDays
      ? { periodDays: rules.membership.qualifyingPeriodDays, eligibleSpend: minorDecimal((await qualifyingEligibleSpendMinor(customerId, rules.membership.qualifyingPeriodDays)) ?? 0n) }
      : null,
    membership: membership ? {
      tier: membership.tier.name, policyVersion: membership.tier.policy.version,
      enrolledAt: membership.enrolledAt, endedAt: membership.endedAt,
    } : null,
    membershipHistory: account.membershipEvents.map(mapLoyaltyMembershipHistory),
    referrals,
    entries: page.map(mapLoyaltyEntry),
    nextCursor: rows.length > 100 && page.length ? encodeLedgerPosition(page[page.length - 1]) : null,
  }
}
