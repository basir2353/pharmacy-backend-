import test from 'node:test'
import assert from 'node:assert/strict'
import { approvedLaunchLoyaltyRules, approvedLoyaltyRules, allocateLoyaltyCredits, awardMinor, companySuppliedLoyaltyDefaults, loyaltyPolicyActivationIssues, loyaltyPolicyRules, minorUnits, purchaseBasis, redemptionRefundTarget, referralAwardPlan } from './loyaltyPolicy.js'

const approved = {
  version: 1 as const,
  currency: 'PKR',
  effectiveFrom: '2026-01-01T00:00:00.000Z',
  purchaseBasis: 'net_merchandise_proportional_refund' as const,
  refundShortfall: 'negative_balance_until_recovered' as const,
  purchaseAwards: [{ bucket: 'points' as const, numerator: 1, denominator: 10, expiryDays: null }],
  referral: null,
  redemption: [{ bucket: 'points' as const, currencyMinorNumerator: 1, unitMinorDenominator: 1,
    maxOrderPercentBps: 1000, allocation: 'earliest_expiry_first' as const,
    refundMode: 'proportional_order_total' as const, checkoutMode: 'cod_single_store' as const }],
  inactivityExpiryMonths: 12,
  fundingSource: 'hera' as const,
  fundingAllocationApproved: true,
  eligibleSpendDefinitionApproved: true,
  membership: { defaultTier: 'Silver' as const, goldThresholdPending: false, platinumThresholdPending: false, qualifyingPeriodDays: 365,
    goldEligibleSpendMinor: 2_500_000, platinumEligibleSpendMinor: 7_500_000 },
}

test('loyalty rules are inert until an approved, effective policy exists', () => {
  const now = new Date('2026-02-01T00:00:00.000Z')
  assert.equal(approvedLoyaltyRules({ enabled: false, approvalReference: 'rule-1', approvedAt: new Date('2026-01-01'), rules: approved }, now), null)
  assert.equal(approvedLoyaltyRules({ enabled: true, approvalReference: null, approvedAt: new Date('2026-01-01'), rules: approved }, now), null)
  assert.equal(approvedLoyaltyRules({ enabled: true, approvalReference: 'rule-1', approvedAt: new Date('2026-03-01'), rules: approved }, now), null)
  assert.deepEqual(approvedLoyaltyRules({ enabled: true, approvalReference: 'rule-1', approvedAt: new Date('2026-01-01'), rules: approved }, now), approved)
})

test('purchase awards wait for completed, settled fulfillment; collection means customer pickup completion', () => {
  const base = { status: 'delivered', paymentStatus: 'paid', subtotal: 10000n, discount: 1000n, total: 12000n, refunded: 0n }
  assert.equal(purchaseBasis({ ...base, status: 'out_for_delivery' }), null)
  assert.equal(purchaseBasis({ ...base, paymentStatus: 'unpaid' }), null)
  assert.equal(purchaseBasis(base), 9000n)
  assert.equal(purchaseBasis({ ...base, status: 'collected' }), 9000n)
  assert.equal(awardMinor(6750n, { numerator: 1, denominator: 10 }), 675n)
  assert.equal(purchaseBasis({ ...base, status: 'cancelled' }), 0n)
})

test('partial purchase refund requires an eligible net-merchandise amount and ignores shipping/tax cash refund', () => {
  const base = { status: 'delivered', paymentStatus: 'partially_refunded', subtotal: 10000n, discount: 1000n,
    total: 12000n, refunded: 2500n }
  assert.equal(purchaseBasis(base), null, 'whole-order refund total is insufficient evidence')
  assert.equal(purchaseBasis({ ...base, refundedEligibleMerchandise: 1000n }), 8000n)
  assert.equal(purchaseBasis({ ...base, refundedEligibleMerchandise: 9001n }), null)
  assert.equal(purchaseBasis({ ...base, refundedEligibleMerchandise: -1n }), null)
})

test('redemption refunds restore fully on full refund and require item-level basis on partial refund', () => {
  assert.equal(redemptionRefundTarget({ redeemedMinor: 1000n, status: 'delivered', paymentStatus: 'paid' }), 0n)
  assert.equal(redemptionRefundTarget({ redeemedMinor: 1000n, status: 'delivered', paymentStatus: 'partially_refunded' }), null)
  assert.equal(redemptionRefundTarget({ redeemedMinor: 1000n, status: 'delivered', paymentStatus: 'partially_refunded',
    originalEligibleMerchandise: 9000n, refundedEligibleMerchandise: 1800n }), 200n)
  assert.equal(redemptionRefundTarget({ redeemedMinor: 1000n, status: 'cancelled', paymentStatus: 'refunded' }), 1000n)
})

test('integer award conversion rounds down to the stored minor unit', () => {
  assert.equal(awardMinor(999n, { numerator: 1, denominator: 100 }), 9n)
})

test('referral awards require an explicit invitee rule and retain separate recipient amounts', () => {
  const referral = { qualification: 'first_paid_completed_order' as const, bucket: 'points' as const,
    amountMinor: 100, expiryDays: null, reverseOnFullRefund: true as const }
  assert.deepEqual(referralAwardPlan(referral), [{ recipient: 'referrer', bucket: 'points', amountMinor: 100, expiryDays: null }])
  const withInvitee = { ...referral, invitee: { bucket: 'cashback' as const, amountMinor: 250, expiryDays: 30 } }
  assert.equal(loyaltyPolicyRules.safeParse({ ...approved, referral: withInvitee }).success, true)
  assert.deepEqual(referralAwardPlan(withInvitee)[1], { recipient: 'invitee', bucket: 'cashback', amountMinor: 250, expiryDays: 30 })
  assert.equal(loyaltyPolicyRules.safeParse({ ...approved, referral: { ...withInvitee, invitee: { ...withInvitee.invitee, amountMinor: 0 } } }).success, false)
})

test('company-supplied loyalty defaults stay configurable and leave unconfirmed tiers pending', () => {
  const defaults = companySuppliedLoyaltyDefaults('2026-12-28T00:00:00.000Z')
  assert.equal(loyaltyPolicyRules.safeParse(defaults).success, true)
  assert.deepEqual(defaults.purchaseAwards.find((rule) => rule.bucket === 'points'), { bucket: 'points', numerator: 1, denominator: 100, expiryDays: null })
  assert.deepEqual(defaults.purchaseAwards.find((rule) => rule.bucket === 'cashback'), { bucket: 'cashback', numerator: 1, denominator: 100, expiryDays: null })
  assert.equal(defaults.referral?.amountMinor, 10_000)
  assert.equal(defaults.referral?.invitee?.amountMinor, 10_000)
  assert.equal(defaults.redemption[0]?.maxOrderPercentBps, 2000)
  assert.equal(defaults.inactivityExpiryMonths, 12)
  assert.equal(defaults.fundingSource, 'pending')
  assert.equal(defaults.allowPromotionStacking, false)
  assert.equal(defaults.membership?.defaultTier, 'Silver')
  assert.equal(defaults.membership?.goldThresholdPending, true)
  assert.equal(defaults.membership?.platinumThresholdPending, true)
  assert.equal(defaults.membership?.qualifyingPeriodDays, null)
  assert.equal(defaults.eligibleSpendDefinitionApproved, false)
  assert.equal(defaults.fundingAllocationApproved, false)
  assert.ok(loyaltyPolicyActivationIssues(defaults).length > 0)
})

test('incomplete loyalty policies cannot be treated as approved or ready for activation', () => {
  const now = new Date('2026-02-01T00:00:00.000Z')
  const pending = companySuppliedLoyaltyDefaults('2026-01-01T00:00:00.000Z')
  assert.equal(approvedLoyaltyRules({ enabled: true, approvalReference: 'rule-1', approvedAt: new Date('2026-01-01'), rules: pending }, now), null)
  assert.deepEqual(loyaltyPolicyActivationIssues(pending), [
    'Gold threshold is still pending',
    'Platinum threshold is still pending',
    'Membership qualifying period is required',
    'Gold eligible-spend threshold is required',
    'Platinum eligible-spend threshold is required',
    'Final eligible-spend definition is still pending',
    'Funding source is still pending',
    'Funding allocation is still pending',
  ])
  assert.equal(loyaltyPolicyActivationIssues(approved).length, 0)
})

test('approved launch loyalty rules include management thresholds and HERA funding', () => {
  const rules = approvedLaunchLoyaltyRules('2026-12-28T00:00:00.000Z')
  assert.equal(loyaltyPolicyRules.safeParse(rules).success, true)
  assert.equal(loyaltyPolicyActivationIssues(rules).length, 0)
  assert.equal(rules.membership?.goldEligibleSpendMinor, 2_500_000)
  assert.equal(rules.membership?.platinumEligibleSpendMinor, 7_500_000)
  assert.equal(rules.membership?.qualifyingPeriodDays, 365)
  assert.equal(rules.fundingSource, 'hera')
})

test('minor units avoid floating point and allocation consumes earliest-expiring eligible credits', () => {
  assert.equal(minorUnits('12.34'), 1234n)
  assert.equal(minorUnits('-0.25'), -25n)
  const now = new Date('2026-02-01T00:00:00.000Z')
  const allocations = allocateLoyaltyCredits([
    { id: 'later', remaining: 500n, expiresAt: new Date('2026-05-01'), createdAt: now },
    { id: 'expired', remaining: 800n, expiresAt: new Date('2026-01-01'), createdAt: now },
    { id: 'soon', remaining: 300n, expiresAt: new Date('2026-03-01'), createdAt: now },
  ], 600n, now)
  assert.deepEqual(allocations, [{ creditId: 'soon', amount: 300n }, { creditId: 'later', amount: 300n }])
  assert.throws(() => allocateLoyaltyCredits([{ id: 'only', remaining: 1n, expiresAt: null, createdAt: now }], 2n, now), /Insufficient/)
})
