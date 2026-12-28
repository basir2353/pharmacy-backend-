import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import { createApp } from '../app.js'
import { signToken, type AuthUser } from '../lib/auth.js'
import { prisma } from '../lib/prisma.js'
import { changeCustomerAppointment, listCustomerAppointments, listPharmacistAppointments, publishConsultationSlot } from '../services/consultationSchedule.js'
import { recordEquivalenceDecision, listCurrentMedicineApprovals } from '../services/medicineEquivalence.js'
import { reconcileLoyaltyOrder } from '../services/loyaltyPosting.js'
import { claimReferral, getReferralCode, reconcileReferralOrder } from '../services/loyaltyReferrals.js'

const fixturePrefix = `module-foundations-${Date.now()}-${Math.random().toString(16).slice(2)}`
const userIds: string[] = []
const storeIds: string[] = []
const assignmentIds: string[] = []
const medicineIds: string[] = []
const formulationIds: string[] = []
const equivalencePolicyIds: string[] = []
const reviewIds: string[] = []
const schedulePolicyIds: string[] = []
const slotIds: string[] = []
const appointmentIds: string[] = []
const loyaltyPolicyIds: string[] = []
const loyaltyAccountIds: string[] = []
const orderIds: string[] = []

let appServer: ReturnType<typeof createServer> | undefined
let baseUrl = ''
let previousPostingFlag: string | undefined
let settingCreatedByTest = false
let customerA: { id: string; email: string; name: string }
let customerB: { id: string; email: string; name: string }
let customerWithHistory: { id: string; email: string; name: string }
let pharmacistA: { id: string; email: string; name: string }
let pharmacistB: { id: string; email: string; name: string }
let managerA: { id: string; email: string; name: string }
let superAdmin: { id: string; email: string; name: string }
let storeA: { id: string; name: string }
let storeB: { id: string; name: string }
let settingCurrency = ''

function tokenFor(user: { id: string; email: string; name: string }, role: 'CUSTOMER' | 'STAFF' | 'ADMIN') {
  return `Bearer ${signToken({ id: user.id, email: user.email, name: user.name, role, storeId: null })}`
}

async function api(method: string, path: string, input: { user?: { id: string; email: string; name: string }; role?: 'CUSTOMER' | 'STAFF' | 'ADMIN'; body?: unknown } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(input.user && input.role ? { Authorization: tokenFor(input.user, input.role) } : {}),
    },
    body: input.body === undefined ? undefined : JSON.stringify(input.body),
  })
  const raw = await response.text()
  let body: unknown = null
  try { body = raw ? JSON.parse(raw) : null } catch { body = raw }
  return { status: response.status, body }
}

function authUser(user: { id: string; email: string; name: string }): AuthUser {
  return { ...user, role: 'STAFF', storeId: null }
}

async function createUser(label: string, role: 'CUSTOMER' | 'STAFF' | 'ADMIN', deskRole?: 'PHARMACIST' | 'STORE_MANAGER') {
  const user = await prisma.user.create({ data: {
    email: `${fixturePrefix}-${label}@example.invalid`, name: `${fixturePrefix} ${label}`,
    role, ...(deskRole ? { deskRole } : {}), passwordHash: 'integration-test-only-not-a-login-secret',
  }, select: { id: true, email: true, name: true } })
  userIds.push(user.id)
  return user
}

async function createOrder(input: { customerId: string; storeId: string; label: string; status?: 'delivered'; paymentStatus?: 'paid' | 'refunded' }) {
  const order = await prisma.order.create({ data: {
    number: `${fixturePrefix}-${input.label}`,
    customerId: input.customerId,
    storeId: input.storeId,
    status: input.status ?? 'delivered',
    paymentStatus: input.paymentStatus ?? 'paid',
    deliveryType: 'delivery',
    paymentLabel: 'integration-test-only',
    addressLine: 'Test address',
    productSubtotal: '100.00',
    deliveryCharge: '0.00',
    serviceCharge: '0.00',
    bfpCharge: '0.00',
    discount: '0.00',
    total: '100.00',
    refundAmount: input.paymentStatus === 'refunded' ? '100.00' : '0.00',
  } })
  orderIds.push(order.id)
  return order
}

test.before(async () => {
  const connection = process.env.DATABASE_URL
  assert.ok(connection, 'DATABASE_URL must be set to the authorized disposable database')
  const url = new URL(connection)
  assert.equal(url.hostname, '127.0.0.1', 'integration tests must use the local disposable port-forward')
  assert.equal(url.port, '5439', 'integration tests must never target the shared Hera database')
  assert.equal(url.pathname, '/hera_migration_validation', 'integration tests must use the disposable validation database')
  assert.equal(url.searchParams.get('schema'), 'public')

  await prisma.$connect()
  const identity = await prisma.$queryRaw<Array<{ databaseName: string }>>`SELECT current_database() AS "databaseName"`
  assert.equal(identity[0]?.databaseName, 'hera_migration_validation', 'connected database identity did not match the authorized target')
  const activeLoyaltyPolicies = await prisma.loyaltyPolicy.count({ where: { enabled: true } })
  assert.equal(activeLoyaltyPolicies, 0, 'refusing to compete with an existing enabled loyalty policy in the disposable database')
  let setting = await prisma.setting.findUnique({ where: { id: 'default' }, select: { currency: true } })
  if (!setting) {
    setting = await prisma.setting.create({ data: { id: 'default', currency: 'PKR' }, select: { currency: true } })
    settingCreatedByTest = true
  }
  assert.ok(setting.currency, 'the isolated DB must have a configured currency before policy-backed ledger checks')
  settingCurrency = setting.currency

  previousPostingFlag = process.env.HERA_LOYALTY_POSTING_ENABLED
  process.env.HERA_LOYALTY_POSTING_ENABLED = '1'

  customerA = await createUser('customer-a', 'CUSTOMER')
  customerB = await createUser('customer-b', 'CUSTOMER')
  customerWithHistory = await createUser('customer-with-history', 'CUSTOMER')
  pharmacistA = await createUser('pharmacist-a', 'STAFF', 'PHARMACIST')
  pharmacistB = await createUser('pharmacist-b', 'STAFF', 'PHARMACIST')
  managerA = await createUser('manager-a', 'STAFF', 'STORE_MANAGER')
  superAdmin = await createUser('super-admin', 'ADMIN')

  storeA = await prisma.store.create({ data: { code: `${fixturePrefix}-store-a`, name: `${fixturePrefix} Store A`, address: 'Test A', openUntil: '23:59' }, select: { id: true, name: true } })
  storeB = await prisma.store.create({ data: { code: `${fixturePrefix}-store-b`, name: `${fixturePrefix} Store B`, address: 'Test B', openUntil: '23:59' }, select: { id: true, name: true } })
  storeIds.push(storeA.id, storeB.id)
  for (const [userId, storeId, deskRole, canVerifyMedicines] of [
    [pharmacistA.id, storeA.id, 'PHARMACIST', true],
    [pharmacistB.id, storeB.id, 'PHARMACIST', true],
    [managerA.id, storeA.id, 'STORE_MANAGER', true],
  ] as const) {
    const assignment = await prisma.storeAssignment.create({ data: { userId, storeId, deskRole, canVerifyMedicines } })
    assignmentIds.push(assignment.id)
  }
  for (const pharmacist of [pharmacistA, pharmacistB]) {
    await prisma.pharmacistVerification.create({ data: {
      userId: pharmacist.id, registrationNumber: `${fixturePrefix}-${pharmacist.id.slice(-6)}`,
      issuingCouncil: 'E2E test council', registrationExpiresAt: new Date(Date.now() + 365 * 86_400_000),
      verifiedAt: new Date(), verifiedById: superAdmin.id,
    } })
  }

  const schedulePolicy = await prisma.consultationSchedulePolicy.create({ data: {
    version: `${fixturePrefix}-schedule-policy`, enabled: true, approvalReference: `${fixturePrefix}-test-only-policy-fixture`,
    approvedAt: new Date(Date.now() - 120_000), cancellationLeadMinutes: 0, rescheduleLeadMinutes: 0,
    slotDurationMinutes: 30, consultationFee: '0.00', feeCurrency: settingCurrency, timeZone: 'UTC',
    operatingHours: Array.from({ length: 7 }, (_value, weekday) => ({ weekday, startLocal: '00:00', endLocal: '23:59' })),
  } })
  schedulePolicyIds.push(schedulePolicy.id)

  const currency = await prisma.loyaltyPolicy.create({ data: {
    version: `${fixturePrefix}-loyalty-policy`, enabled: true,
    approvalReference: `${fixturePrefix}-test-only-policy-fixture`, approvedAt: new Date(Date.now() - 120_000),
    rules: {
      version: 1,
      currency: settingCurrency,
      effectiveFrom: new Date(Date.now() - 60_000).toISOString(),
      purchaseBasis: 'net_merchandise_proportional_refund',
      refundShortfall: 'negative_balance_until_recovered',
      purchaseAwards: [{ bucket: 'points', numerator: 1, denominator: 10, expiryDays: null }],
      referral: { qualification: 'first_paid_completed_order', bucket: 'points', amountMinor: 2500, expiryDays: null, reverseOnFullRefund: true },
      redemption: [],
      inactivityExpiryMonths: 12,
      fundingSource: 'hera',
      fundingAllocationApproved: true,
      eligibleSpendDefinitionApproved: true,
      membership: { defaultTier: 'Silver', goldThresholdPending: false, platinumThresholdPending: false, qualifyingPeriodDays: 365,
        goldEligibleSpendMinor: 2_500_000, platinumEligibleSpendMinor: 7_500_000 },
    },
  } })
  loyaltyPolicyIds.push(currency.id)
})

test.after(async () => {
  try {
    if (appointmentIds.length) await prisma.consultationAppointmentEvent.deleteMany({ where: { appointmentId: { in: appointmentIds } } })
    if (appointmentIds.length) await prisma.consultationAppointment.deleteMany({ where: { id: { in: appointmentIds } } })
    if (slotIds.length) await prisma.consultationSlot.deleteMany({ where: { id: { in: slotIds } } })
    if (schedulePolicyIds.length) await prisma.consultationSchedulePolicy.deleteMany({ where: { id: { in: schedulePolicyIds } } })

    const userAccounts = userIds.length ? await prisma.loyaltyAccount.findMany({ where: { customerId: { in: userIds } }, select: { id: true } }) : []
    const accountIds = [...new Set([...loyaltyAccountIds, ...userAccounts.map((account) => account.id)])]
    if (accountIds.length) {
      await prisma.loyaltyLedgerEntry.deleteMany({ where: { accountId: { in: accountIds } } })
      await prisma.loyaltyReferral.deleteMany({ where: { OR: [{ referrerId: { in: accountIds } }, { referredId: { in: accountIds } }] } })
      await prisma.loyaltyMembership.deleteMany({ where: { accountId: { in: accountIds } } })
      await prisma.loyaltyAccount.deleteMany({ where: { id: { in: accountIds } } })
    }
    if (orderIds.length) await prisma.order.deleteMany({ where: { id: { in: orderIds } } })
    if (loyaltyPolicyIds.length) await prisma.loyaltyPolicy.deleteMany({ where: { id: { in: loyaltyPolicyIds } } })

    if (reviewIds.length) await prisma.medicineEquivalenceEvent.deleteMany({ where: { reviewId: { in: reviewIds } } })
    if (reviewIds.length) await prisma.medicineEquivalenceReview.deleteMany({ where: { id: { in: reviewIds } } })
    if (formulationIds.length) await prisma.medicineFormulationRecord.deleteMany({ where: { id: { in: formulationIds } } })
    if (equivalencePolicyIds.length) await prisma.medicineEquivalencePolicy.deleteMany({ where: { id: { in: equivalencePolicyIds } } })
    if (medicineIds.length) await prisma.medicine.deleteMany({ where: { id: { in: medicineIds } } })
    if (assignmentIds.length) await prisma.storeAssignment.deleteMany({ where: { id: { in: assignmentIds } } })
    if (userIds.length) await prisma.pharmacistVerification.deleteMany({ where: { userId: { in: userIds } } })
    if (storeIds.length) await prisma.store.deleteMany({ where: { id: { in: storeIds } } })
    if (userIds.length) await prisma.user.deleteMany({ where: { id: { in: userIds } } })
    if (settingCreatedByTest) await prisma.setting.deleteMany({ where: { id: 'default', currency: settingCurrency } })
  } finally {
    if (previousPostingFlag == null) delete process.env.HERA_LOYALTY_POSTING_ENABLED
    else process.env.HERA_LOYALTY_POSTING_ENABLED = previousPostingFlag
    if (appServer) await new Promise<void>((resolve) => appServer!.close(() => resolve()))
    await prisma.$disconnect().catch(() => undefined)
  }
})

test('pharmacist equivalence review persists only an authorized, formulation-current approval', async () => {
  const policy = await prisma.medicineEquivalencePolicy.create({ data: {
    version: `${fixturePrefix}-clinical-policy`, reference: `${fixturePrefix}-test-only-policy-fixture`, enabled: true,
  } })
  equivalencePolicyIds.push(policy.id)
  const source = await prisma.medicine.create({ data: {
    canonicalName: `${fixturePrefix} medicine source`, genericName: 'ingredient-a', brand: 'Brand A', strength: '10 mg', dosageForm: 'tablet',
  } })
  const alternative = await prisma.medicine.create({ data: {
    canonicalName: `${fixturePrefix} medicine alternative`, genericName: 'ingredient-a', brand: 'Brand B', strength: '10 mg', dosageForm: 'tablet',
  } })
  medicineIds.push(source.id, alternative.id)
  appServer = createServer(createApp())
  await new Promise<void>((resolve) => appServer!.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${(appServer.address() as AddressInfo).port}`

  const createForm = async (medicineId: string) => api('POST', '/admin/clinical/formulations', {
    user: pharmacistA, role: 'STAFF', body: { medicineId, activeIngredients: ['ingredient-a'], route: 'oral',
      releaseCharacteristics: 'immediate release', evidenceReference: `${fixturePrefix}-formulation-evidence` },
  })
  const sourceResponse = await createForm(source.id)
  const alternativeResponse = await createForm(alternative.id)
  assert.equal(sourceResponse.status, 201)
  assert.equal(alternativeResponse.status, 201)
  const sourceForm = (sourceResponse.body as { id: string }).id
  const alternativeForm = (alternativeResponse.body as { id: string }).id
  formulationIds.push(sourceForm, alternativeForm)

  const reviewResponse = await api('POST', '/admin/clinical/reviews', { user: pharmacistA, role: 'STAFF',
    body: { sourceFormulationId: sourceForm, alternativeFormulationId: alternativeForm, evidenceReference: `${fixturePrefix}-review-evidence` } })
  assert.equal(reviewResponse.status, 201)
  const reviewId = (reviewResponse.body as { id: string }).id
  reviewIds.push(reviewId)

  const validUntil = new Date(Date.now() + 86_400_000).toISOString()
  const managerDecision = await api('POST', `/admin/clinical/reviews/${reviewId}/decision`, { user: managerA, role: 'STAFF',
    body: { decision: 'approved', reason: 'Test decision must require pharmacist role', policyId: policy.id, validUntil } })
  assert.equal(managerDecision.status, 403, 'a store manager must not record a clinical approval')
  const adminDecision = await api('POST', `/admin/clinical/reviews/${reviewId}/decision`, { user: superAdmin, role: 'ADMIN',
    body: { decision: 'approved', reason: 'Super Admin must not impersonate pharmacist approval', policyId: policy.id, validUntil } })
  assert.equal(adminDecision.status, 403, 'Super Admin must not record the pharmacist approval decision')

  await assert.rejects(recordEquivalenceDecision({ reviewId, reviewerId: `${fixturePrefix}-missing-user`, decision: 'approved',
    reason: 'Intentional FK failure verifies transaction rollback', policyId: policy.id, validUntil: new Date(validUntil) }))
  assert.equal((await prisma.medicineEquivalenceReview.findUniqueOrThrow({ where: { id: reviewId } })).status, 'pending',
    'failed audit event insert must roll back the review status update')

  const approved = await api('POST', `/admin/clinical/reviews/${reviewId}/decision`, { user: pharmacistA, role: 'STAFF',
    body: { decision: 'approved', reason: 'Test-only pharmacist approval fixture', policyId: policy.id, validUntil } })
  assert.equal(approved.status, 200)
  assert.equal((approved.body as { status: string }).status, 'approved')
  const persisted = await prisma.medicineEquivalenceReview.findUniqueOrThrow({ where: { id: reviewId }, include: { events: true } })
  assert.equal(persisted.events.length, 1)
  assert.equal(persisted.events[0].reviewerId, pharmacistA.id)
  assert.equal((await listCurrentMedicineApprovals(source.id)).some((item) => item.id === reviewId), true)

  await prisma.medicine.update({ where: { id: alternative.id }, data: { strength: '20 mg' } })
  assert.equal((await listCurrentMedicineApprovals(source.id)).some((item) => item.id === reviewId), false,
    'an approval tied to a stale strength snapshot must no longer be exposed')
})

test('loyalty order earning is persisted once and reversed on a full refund', async () => {
  const order = await createOrder({ customerId: customerA.id, storeId: storeA.id, label: 'loyalty-order' })
  assert.deepEqual(await reconcileLoyaltyOrder(order.id), { state: 'reconciled', postings: 1 })
  assert.deepEqual(await reconcileLoyaltyOrder(order.id), { state: 'reconciled', postings: 0 })
  const account = await prisma.loyaltyAccount.findUniqueOrThrow({ where: { customerId: customerA.id } })
  loyaltyAccountIds.push(account.id)
  const award = await prisma.loyaltyLedgerEntry.findUniqueOrThrow({ where: { sourceKey: `order:${order.id}:points:award` } })
  assert.equal(award.accountId, account.id)
  assert.equal(award.kind, 'earn')
  assert.equal(award.amount.toFixed(2), '10.00')
  assert.equal(await prisma.loyaltyLedgerEntry.count({ where: { orderId: order.id, kind: 'earn' } }), 1)

  await prisma.order.update({ where: { id: order.id }, data: { paymentStatus: 'refunded', refundAmount: '100.00' } })
  assert.deepEqual(await reconcileLoyaltyOrder(order.id), { state: 'reconciled', postings: 1 })
  assert.deepEqual(await reconcileLoyaltyOrder(order.id), { state: 'reconciled', postings: 0 })
  const reversal = await prisma.loyaltyLedgerEntry.findFirstOrThrow({ where: { orderId: order.id, kind: 'refund_reversal' } })
  assert.equal(reversal.reversesEntryId, award.id)
  assert.equal(reversal.amount.toFixed(2), '-10.00')
})

test('referrals enforce first-order eligibility, reject self/second claims, and reverse a refund exactly once', async () => {
  const referrerB = await createUser('referrer-b', 'CUSTOMER')
  const referred = await createUser('referred', 'CUSTOMER')
  const ineligible = customerWithHistory
  const referrerCode = await getReferralCode(customerA.id)
  const otherCode = await getReferralCode(referrerB.id)
  const referrerAccount = await prisma.loyaltyAccount.findUniqueOrThrow({ where: { customerId: customerA.id } })
  const otherReferrerAccount = await prisma.loyaltyAccount.findUniqueOrThrow({ where: { customerId: referrerB.id } })
  loyaltyAccountIds.push(referrerAccount.id, otherReferrerAccount.id)

  await assert.rejects(claimReferral(customerA.id, referrerCode.code), (error: unknown) =>
    typeof error === 'object' && error !== null && 'status' in error && error.status === 400)
  const claim = await claimReferral(referred.id, referrerCode.code)
  const repeatedSameClaim = await claimReferral(referred.id, referrerCode.code)
  assert.equal(repeatedSameClaim.id, claim.id, 'retries of the same referral claim should be idempotent')
  await assert.rejects(claimReferral(referred.id, otherCode.code), (error: unknown) =>
    typeof error === 'object' && error !== null && 'status' in error && error.status === 409)

  await createOrder({ customerId: ineligible.id, storeId: storeA.id, label: 'referral-ineligible-history' })
  await assert.rejects(claimReferral(ineligible.id, referrerCode.code), (error: unknown) =>
    typeof error === 'object' && error !== null && 'status' in error && error.status === 409)

  const qualifyingOrder = await createOrder({ customerId: referred.id, storeId: storeA.id, label: 'referral-qualifying-order' })
  await reconcileReferralOrder(qualifyingOrder.id)
  await reconcileReferralOrder(qualifyingOrder.id)
  const referralAward = await prisma.loyaltyLedgerEntry.findUniqueOrThrow({ where: { sourceKey: `referral:${claim.id}:award` } })
  assert.equal(referralAward.accountId, referrerAccount.id)
  assert.equal(referralAward.amount.toFixed(2), '25.00')
  assert.equal(await prisma.loyaltyLedgerEntry.count({ where: { sourceKey: `referral:${claim.id}:award` } }), 1)
  assert.equal((await prisma.loyaltyReferral.findUniqueOrThrow({ where: { id: claim.id } })).status, 'credited')

  await prisma.order.update({ where: { id: qualifyingOrder.id }, data: { paymentStatus: 'refunded', refundAmount: '100.00' } })
  await reconcileReferralOrder(qualifyingOrder.id)
  await reconcileReferralOrder(qualifyingOrder.id)
  const referralReversal = await prisma.loyaltyLedgerEntry.findUniqueOrThrow({ where: { sourceKey: `referral:${claim.id}:refund` } })
  assert.equal(referralReversal.reversesEntryId, referralAward.id)
  assert.equal(referralReversal.amount.toFixed(2), '-25.00')
  assert.equal(await prisma.loyaltyLedgerEntry.count({ where: { sourceKey: `referral:${claim.id}:refund` } }), 1)
})

test('item-level sales-return accounting persists immutable merchandise snapshots and rolls back atomically', async () => {
  let rolledBackOrderId = ''
  let rolledBackReturnId = ''
  await assert.rejects(prisma.$transaction(async (tx) => {
    const order = await tx.order.create({ data: {
      number: `${fixturePrefix}-return-accounting-rollback`, customerId: customerA.id, storeId: storeA.id,
      status: 'delivered', paymentStatus: 'paid', deliveryType: 'delivery', paymentLabel: 'isolated-test-only',
      addressLine: 'Test address', productSubtotal: '25.00', deliveryCharge: '7.00', serviceCharge: '2.00',
      bfpCharge: '1.00', discount: '2.50', total: '32.50', refundAmount: '0.00',
    } })
    rolledBackOrderId = order.id
    const firstItem = await tx.orderItem.create({ data: { orderId: order.id, name: 'Test medicine A', sku: `${fixturePrefix}-A`,
      unitPrice: '10.00', quantity: 2, lineTotal: '20.00', allocatedOrderDiscount: '2.00', eligibleMerchandise: '18.00' } })
    const secondItem = await tx.orderItem.create({ data: { orderId: order.id, name: 'Test medicine B', sku: `${fixturePrefix}-B`,
      unitPrice: '5.00', quantity: 1, lineTotal: '5.00', allocatedOrderDiscount: '0.50', eligibleMerchandise: '4.50' } })
    const salesReturn = await tx.salesReturn.create({ data: {
      returnNumber: `${fixturePrefix}-return-accounting`, orderId: order.id, orderNumber: order.number,
      storeId: storeA.id, customerId: customerA.id, processedById: managerA.id, reason: 'isolated accounting fixture',
      refundAmount: '15.00', idempotencyKey: `${fixturePrefix}-return-request`, requestHash: 'a'.repeat(64),
      allocatedOrderDiscount: '1.50', eligibleMerchandiseAmount: '13.50', shippingRefundAmount: '0.00',
      otherFeesRefundAmount: '0.00', restocked: false, items: [
        { orderItemId: firstItem.id, productId: null, quantity: 1, lineTotal: 10, allocatedOrderDiscount: 1, eligibleMerchandise: 9 },
        { orderItemId: secondItem.id, productId: null, quantity: 1, lineTotal: 5, allocatedOrderDiscount: 0.5, eligibleMerchandise: 4.5 },
      ],
      lines: { create: [
        { orderItemId: firstItem.id, quantity: 1, grossMerchandise: '10.00', allocatedOrderDiscount: '1.00', eligibleMerchandise: '9.00' },
        { orderItemId: secondItem.id, quantity: 1, grossMerchandise: '5.00', allocatedOrderDiscount: '0.50', eligibleMerchandise: '4.50' },
      ] },
    }, include: { lines: true } })
    rolledBackReturnId = salesReturn.id
    assert.equal(salesReturn.lines.length, 2)
    assert.equal(salesReturn.eligibleMerchandiseAmount?.toFixed(2), '13.50')
    assert.equal(salesReturn.shippingRefundAmount.toFixed(2), '0.00')
    throw new Error('intentional isolated transaction rollback')
  }), /intentional isolated transaction rollback/)
  assert.equal(await prisma.salesReturn.findUnique({ where: { id: rolledBackReturnId } }), null)
  assert.equal(await prisma.order.findUnique({ where: { id: rolledBackOrderId } }), null)
})

test('consultation booking, reschedule, cancel and store/customer isolation persist atomically', async () => {
  const policyId = schedulePolicyIds[0]
  const tomorrow = new Date()
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1)
  tomorrow.setUTCHours(12, 0, 0, 0)
  const base = tomorrow.getTime()
  const makeSlot = (pharmacist: { id: string; email: string; name: string }, storeId: string, offsetMinutes: number) =>
    publishConsultationSlot(authUser(pharmacist), { storeId, policyId,
      startsAt: new Date(base + offsetMinutes * 60_000), endsAt: new Date(base + (offsetMinutes + 30) * 60_000) })
  const firstSlot = await makeSlot(pharmacistA, storeA.id, 0)
  const secondSlot = await makeSlot(pharmacistA, storeA.id, 60)
  const contestedSlot = await makeSlot(pharmacistA, storeA.id, 120)
  const foreignStoreSlot = await makeSlot(pharmacistB, storeB.id, 0)
  slotIds.push(firstSlot.id, secondSlot.id, contestedSlot.id, foreignStoreSlot.id)

  const listedSlots = await api('GET', `/consultations/slots?storeId=${encodeURIComponent(storeA.id)}`, { user: customerA, role: 'CUSTOMER' })
  assert.equal(listedSlots.status, 200)
  assert.equal((listedSlots.body as { slots: { id: string }[] }).slots.some((slot) => slot.id === firstSlot.id), true)

  const booking = await api('POST', '/consultations/appointments', { user: customerA, role: 'CUSTOMER',
    body: { slotId: firstSlot.id, requestKey: `${fixturePrefix}-book-once` } })
  assert.equal(booking.status, 201)
  const appointmentId = (booking.body as { appointment: { id: string } }).appointment.id
  appointmentIds.push(appointmentId)
  const retry = await api('POST', '/consultations/appointments', { user: customerA, role: 'CUSTOMER',
    body: { slotId: firstSlot.id, requestKey: `${fixturePrefix}-book-once` } })
  assert.equal(retry.status, 201)
  assert.equal((retry.body as { appointment: { id: string } }).appointment.id, appointmentId)

  const wrongOwner = await api('POST', `/consultations/appointments/${appointmentId}/change`, { user: customerB, role: 'CUSTOMER',
    body: { action: 'cancel', requestKey: `${fixturePrefix}-wrong-owner` } })
  assert.equal(wrongOwner.status, 409)
  assert.equal((await prisma.consultationAppointment.findUniqueOrThrow({ where: { id: appointmentId } })).status, 'booked')
  assert.equal((await listCustomerAppointments(customerB.id)).some((item) => item.id === appointmentId), false)
  assert.equal((await listCustomerAppointments(customerA.id)).some((item) => item.id === appointmentId), true)

  assert.equal((await listPharmacistAppointments(authUser(pharmacistA), storeA.id)).some((item) => item.id === appointmentId), true)
  assert.equal((await listPharmacistAppointments(authUser(pharmacistB), storeB.id)).some((item) => item.id === appointmentId), false)
  await assert.rejects(listPharmacistAppointments(authUser(pharmacistA), storeB.id), (error: unknown) =>
    typeof error === 'object' && error !== null && 'status' in error && error.status === 403)

  const moved = await api('POST', `/consultations/appointments/${appointmentId}/change`, { user: customerA, role: 'CUSTOMER',
    body: { action: 'reschedule', slotId: secondSlot.id, requestKey: `${fixturePrefix}-reschedule` } })
  assert.equal(moved.status, 200)
  assert.equal((moved.body as { appointment: { slotId: string } }).appointment.slotId, secondSlot.id)
  assert.equal((await prisma.consultationSlot.findUniqueOrThrow({ where: { id: firstSlot.id } })).status, 'open')
  assert.equal((await prisma.consultationSlot.findUniqueOrThrow({ where: { id: secondSlot.id } })).status, 'booked')

  const cancelled = await api('POST', `/consultations/appointments/${appointmentId}/change`, { user: customerA, role: 'CUSTOMER',
    body: { action: 'cancel', requestKey: `${fixturePrefix}-cancel` } })
  assert.equal(cancelled.status, 200)
  assert.equal((cancelled.body as { appointment: { status: string } }).appointment.status, 'cancelled')
  assert.equal((await prisma.consultationSlot.findUniqueOrThrow({ where: { id: secondSlot.id } })).status, 'open')

  const attempts = await Promise.all([
    changeCustomerAppointment({ customerId: customerA.id, action: 'book', slotId: contestedSlot.id, requestKey: `${fixturePrefix}-race-a` }),
    changeCustomerAppointment({ customerId: customerB.id, action: 'book', slotId: contestedSlot.id, requestKey: `${fixturePrefix}-race-b` }),
  ].map(async (promise) => {
    try {
      const appointment = await promise
      appointmentIds.push(appointment.id)
      return { ok: true as const }
    } catch (error) { return { ok: false as const, error } }
  }))
  assert.equal(attempts.filter((result) => result.ok).length, 1, 'exactly one customer may claim a slot')
  assert.equal(attempts.filter((result) => !result.ok).length, 1)
  assert.equal((await prisma.consultationSlot.findUniqueOrThrow({ where: { id: contestedSlot.id } })).status, 'booked')
  assert.equal(await prisma.consultationAppointment.count({ where: { slotId: contestedSlot.id, status: 'booked' } }), 1,
    'concurrent claims must leave one appointment, with no partial slot/appointment state')
  assert.equal((await prisma.consultationSlot.findUniqueOrThrow({ where: { id: foreignStoreSlot.id } })).status, 'open')
})
