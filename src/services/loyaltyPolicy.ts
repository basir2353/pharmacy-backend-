import { z } from 'zod'
import { prisma } from '../lib/prisma.js'

const bucket = z.enum(['points', 'cashback', 'promotional_credit'])
const positive = z.number().int().positive().max(1_000_000_000)
const expiryDays = z.number().int().min(1).max(36500).nullable()
const award = z.object({ bucket, numerator: positive, denominator: positive, expiryDays }).strict()
export const loyaltyPolicyRules = z.object({
  version: z.literal(1), currency: z.string().regex(/^[A-Z]{3}$/), effectiveFrom: z.string().datetime(),
  purchaseBasis: z.literal('net_merchandise_proportional_refund'),
  refundShortfall: z.literal('negative_balance_until_recovered'),
  purchaseAwards: z.array(award).max(3),
  referral: z.object({ qualification: z.literal('first_paid_completed_order'), bucket,
    amountMinor: positive, expiryDays, reverseOnFullRefund: z.literal(true),
    invitee: z.object({ bucket, amountMinor: positive, expiryDays }).strict().optional(),
  }).strict().nullable(),
  redemption: z.array(z.object({ bucket, currencyMinorNumerator: positive, unitMinorDenominator: positive,
    maxOrderPercentBps: z.number().int().min(1).max(10000), allocation: z.literal('earliest_expiry_first'),
    refundMode: z.literal('proportional_order_total'), checkoutMode: z.literal('cod_single_store') }).strict()).max(3),
  inactivityExpiryMonths: z.number().int().min(1).max(120).nullable().optional(),
  fundingSource: z.enum(['hera', 'pharmacy', 'partner', 'pending']).optional(),
  fundingAllocationApproved: z.boolean().optional(),
  eligibleSpendDefinitionApproved: z.boolean().optional(),
  allowPromotionStacking: z.boolean().optional(),
  membership: z.object({
    defaultTier: z.literal('Silver'),
    goldThresholdPending: z.boolean(),
    platinumThresholdPending: z.boolean(),
    qualifyingPeriodDays: z.number().int().positive().max(36500).nullable(),
    goldEligibleSpendMinor: z.number().int().positive().max(1_000_000_000).nullable().optional(),
    platinumEligibleSpendMinor: z.number().int().positive().max(1_000_000_000).nullable().optional(),
  }).strict().optional(),
}).strict().superRefine((rules, ctx) => {
  for (const list of [rules.purchaseAwards, rules.redemption]) {
    if (new Set(list.map((item) => item.bucket)).size !== list.length) ctx.addIssue({ code: 'custom', message: 'Duplicate loyalty bucket' })
  }
})
export type LoyaltyRules = z.infer<typeof loyaltyPolicyRules>

const loyaltyLaunchRates = {
  version: 1 as const, currency: 'PKR',
  purchaseBasis: 'net_merchandise_proportional_refund' as const,
  refundShortfall: 'negative_balance_until_recovered' as const,
  purchaseAwards: [
    { bucket: 'points' as const, numerator: 1, denominator: 100, expiryDays: null },
    { bucket: 'cashback' as const, numerator: 1, denominator: 100, expiryDays: null },
  ],
  referral: { qualification: 'first_paid_completed_order' as const, bucket: 'points' as const, amountMinor: 10_000, expiryDays: null,
    reverseOnFullRefund: true as const, invitee: { bucket: 'points' as const, amountMinor: 10_000, expiryDays: null } },
  redemption: [{ bucket: 'points' as const, currencyMinorNumerator: 1, unitMinorDenominator: 1, maxOrderPercentBps: 2000,
    allocation: 'earliest_expiry_first' as const, refundMode: 'proportional_order_total' as const, checkoutMode: 'cod_single_store' as const }],
  inactivityExpiryMonths: 12,
  allowPromotionStacking: false,
}

/** Incomplete drafts remain available for historical review. Activation uses the approved launch set. */
export function companySuppliedLoyaltyDefaults(effectiveFrom: string): LoyaltyRules {
  return {
    ...loyaltyLaunchRates, effectiveFrom,
    fundingSource: 'pending',
    fundingAllocationApproved: false,
    eligibleSpendDefinitionApproved: false,
    membership: { defaultTier: 'Silver', goldThresholdPending: true, platinumThresholdPending: true, qualifyingPeriodDays: null,
      goldEligibleSpendMinor: null, platinumEligibleSpendMinor: null },
  }
}

/** Management-approved launch rules. These values are configuration, not a live enabled policy by themselves. */
export function approvedLaunchLoyaltyRules(effectiveFrom: string): LoyaltyRules {
  return {
    ...loyaltyLaunchRates, effectiveFrom,
    fundingSource: 'hera',
    fundingAllocationApproved: true,
    eligibleSpendDefinitionApproved: true,
    membership: { defaultTier: 'Silver', goldThresholdPending: false, platinumThresholdPending: false, qualifyingPeriodDays: 365,
      goldEligibleSpendMinor: 2_500_000, platinumEligibleSpendMinor: 7_500_000 },
  }
}

/** Incomplete company rules must stay drafts. Activation and posting both use this gate. */
export function loyaltyPolicyActivationIssues(rules: LoyaltyRules): string[] {
  const issues: string[] = []
  if (!rules.membership) issues.push('Membership rules are required')
  if (rules.membership?.goldThresholdPending !== false) issues.push('Gold threshold is still pending')
  if (rules.membership?.platinumThresholdPending !== false) issues.push('Platinum threshold is still pending')
  if (!rules.membership?.qualifyingPeriodDays) issues.push('Membership qualifying period is required')
  if (!rules.membership?.goldEligibleSpendMinor) issues.push('Gold eligible-spend threshold is required')
  if (!rules.membership?.platinumEligibleSpendMinor) issues.push('Platinum eligible-spend threshold is required')
  if (rules.membership?.goldEligibleSpendMinor && rules.membership?.platinumEligibleSpendMinor &&
    rules.membership.platinumEligibleSpendMinor <= rules.membership.goldEligibleSpendMinor) {
    issues.push('Platinum threshold must be higher than Gold')
  }
  if (rules.eligibleSpendDefinitionApproved !== true) issues.push('Final eligible-spend definition is still pending')
  if (!rules.fundingSource || rules.fundingSource === 'pending') issues.push('Funding source is still pending')
  if (rules.fundingAllocationApproved !== true) issues.push('Funding allocation is still pending')
  if (!rules.inactivityExpiryMonths) issues.push('Points inactivity expiry is required')
  return issues
}

export function loyaltyPolicyReadyForActivation(rules: LoyaltyRules) {
  return loyaltyPolicyActivationIssues(rules).length === 0
}

/** No invitee award exists unless an approved policy explicitly specifies one. */
export function referralAwardPlan(rule: NonNullable<LoyaltyRules['referral']>) {
  const awards = [{ recipient: 'referrer' as const, bucket: rule.bucket, amountMinor: rule.amountMinor, expiryDays: rule.expiryDays }]
  return rule.invitee ? [...awards, { recipient: 'invitee' as const, ...rule.invitee }] : awards
}

export async function activeLoyaltyAllowsPromotionStacking() {
  const policies = await prisma.loyaltyPolicy.findMany({ where: { enabled: true } })
  if (policies.length !== 1) return false
  return approvedLoyaltyRules(policies[0])?.allowPromotionStacking === true
}

export function approvedLoyaltyRules(policy: { enabled: boolean; approvalReference: string | null; approvedAt: Date | null; rules: unknown }, now = new Date()) {
  if (!policy.enabled || !policy.approvalReference?.trim() || !policy.approvedAt ||
    !Number.isFinite(policy.approvedAt.getTime()) || policy.approvedAt > now) return null
  const parsed = loyaltyPolicyRules.safeParse(policy.rules)
  if (!parsed.success || new Date(parsed.data.effectiveFrom) < policy.approvedAt || new Date(parsed.data.effectiveFrom) > now) return null
  if (!loyaltyPolicyReadyForActivation(parsed.data)) return null
  return parsed.data
}

export function minorUnits(value: string): bigint {
  if (!/^-?\d+(\.\d{1,2})?$/.test(value)) throw new Error('Invalid decimal amount')
  const negative = value.startsWith('-')
  const [whole, fraction = ''] = (negative ? value.slice(1) : value).split('.')
  const amount = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'))
  return negative ? -amount : amount
}

export function minorDecimal(value: bigint) {
  const sign = value < 0n ? '-' : ''; const amount = value < 0n ? -value : value
  return `${sign}${amount / 100n}.${String(amount % 100n).padStart(2, '0')}`
}

export function purchaseBasis(input: {
  status: string
  paymentStatus: string
  subtotal: bigint
  discount: bigint
  total: bigint
  refunded: bigint
  /** Net eligible merchandise refunded, excluding shipping/tax/fees and after discount allocation. */
  refundedEligibleMerchandise?: bigint | null
}) {
  if (['cancelled', 'returned_to_pharmacy'].includes(input.status) || input.paymentStatus === 'refunded') return 0n
  if (!['delivered', 'collected'].includes(input.status) || !['paid', 'partially_refunded'].includes(input.paymentStatus)) return null
  const net = input.subtotal > input.discount ? input.subtotal - input.discount : 0n
  if (input.paymentStatus === 'partially_refunded' && input.refundedEligibleMerchandise === undefined) return null
  if (input.refundedEligibleMerchandise === null) return null
  const refundedMerchandise = input.refundedEligibleMerchandise ?? 0n
  if (refundedMerchandise < 0n || refundedMerchandise > net) return null
  // Order.refundAmount is a cash total and can include tax/shipping. Do not use it
  // as a proxy for returned merchandise; this value comes only from item-level returns.
  return net - refundedMerchandise
}

/** Return null when item-level refund data is unavailable; never prorate by whole-order cash refund. */
export function redemptionRefundTarget(input: {
  redeemedMinor: bigint
  status: string
  paymentStatus: string
  originalEligibleMerchandise?: bigint
  refundedEligibleMerchandise?: bigint | null
}): bigint | null {
  if (input.redeemedMinor < 0n) return null
  if (['cancelled', 'returned_to_pharmacy'].includes(input.status) || input.paymentStatus === 'refunded') return input.redeemedMinor
  if (input.paymentStatus !== 'partially_refunded' && input.refundedEligibleMerchandise === undefined) return 0n
  const original = input.originalEligibleMerchandise
  const refunded = input.refundedEligibleMerchandise
  if (original === undefined || refunded == null || original <= 0n || refunded < 0n || refunded > original) return null
  return input.redeemedMinor * refunded / original
}

export function awardMinor(basis: bigint, rule: { numerator: number; denominator: number }) {
  return basis > 0n ? basis * BigInt(rule.numerator) / BigInt(rule.denominator) : 0n
}

export function allocateLoyaltyCredits(credits: Array<{ id: string; remaining: bigint; expiresAt: Date | null; createdAt: Date }>, requested: bigint, now = new Date()) {
  if (requested <= 0n) throw new Error('Redemption must be positive')
  const sorted = credits.filter((c) => c.remaining > 0n && (!c.expiresAt || c.expiresAt > now)).sort((a, b) =>
    (a.expiresAt?.getTime() ?? Infinity) - (b.expiresAt?.getTime() ?? Infinity) || a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
  let left = requested
  const allocations: Array<{ creditId: string; amount: bigint }> = []
  for (const credit of sorted) {
    if (!left) break
    const amount = credit.remaining < left ? credit.remaining : left
    allocations.push({ creditId: credit.id, amount }); left -= amount
  }
  if (left) throw new Error('Insufficient available balance')
  return allocations
}
