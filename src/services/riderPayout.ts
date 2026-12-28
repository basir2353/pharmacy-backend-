import { prisma } from '../lib/prisma.js'
import { money } from './money.js'
import {
  calculateDeliveryEarning,
  getRiderLedgerSummary,
  getRiderPayoutConfig,
  postRiderDeliveryEarningForOrder,
} from './riderEarnings.js'

export type RiderPayMode = 'percent_delivery_fee' | 'flat_per_delivery'
export type RiderLedgerKind = 'earning' | 'bonus' | 'deduction'
export type RiderLedgerStatus = 'pending' | 'approved' | 'payable' | 'paid' | 'reversed'

function signedAmount(kind: RiderLedgerKind, amount: number) {
  if (kind === 'deduction') return -Math.abs(amount)
  return Math.abs(amount)
}

/** Ensure payout settings exist. Current schema stores the rule on Setting.riderPayoutConfig. */
export async function ensureDefaultPayRule() {
  return getRiderPayoutConfig()
}

export async function resolvePayRule(_riderId: string, _storeId: string | null) {
  const config = await getRiderPayoutConfig()
  if (!config.configured) throw new Error('No rider pay rule configured')
  if (config.fixedPerDelivery > 0 && config.percentOfDeliveryFee === 0) {
    return { mode: 'flat_per_delivery' as const, value: config.fixedPerDelivery }
  }
  return { mode: 'percent_delivery_fee' as const, value: config.percentOfDeliveryFee }
}

export function computeEarningAmount(mode: RiderPayMode, value: number, deliveryFee: number): number {
  if (mode === 'flat_per_delivery') {
    return calculateDeliveryEarning(deliveryFee, {
      enabled: true,
      fixedPerDelivery: value,
      percentOfDeliveryFee: 0,
    })
  }
  return calculateDeliveryEarning(deliveryFee, {
    enabled: true,
    fixedPerDelivery: 0,
    percentOfDeliveryFee: value,
  })
}

/** Accrue a pending earning row for a delivered order (idempotent). */
export async function accrueEarningForDelivery(input: {
  riderId: string
  storeId: string | null
  orderId: string
  orderNumber: string
  deliveryFee: number
  occurredAt?: Date
}) {
  void input.riderId
  void input.storeId
  void input.orderNumber
  void input.deliveryFee
  void input.occurredAt
  return postRiderDeliveryEarningForOrder(input.orderId)
}

/** Backfill missing earning rows for already-delivered trips. */
export async function syncMissingEarnings(riderId: string) {
  const orders = await prisma.order.findMany({
    where: {
      riderId,
      status: 'delivered',
      deliveryType: { not: 'pickup' },
    },
    select: { id: true },
    take: 500,
    orderBy: { deliveredAt: 'desc' },
  })
  for (const order of orders) {
    await postRiderDeliveryEarningForOrder(order.id)
  }
}

export async function summarizeRiderLedger(riderId: string, from: Date | null, to: Date | null) {
  await syncMissingEarnings(riderId)
  const summary = await getRiderLedgerSummary(riderId, { from, to })
  const config = await getRiderPayoutConfig()
  return {
    payoutRulesConfigured: config.configured,
    bonusesSupported: true,
    deductionsSupported: true,
    netEarnings: summary.netEarnings,
    pendingPayout: summary.pendingPayout,
    paidAmount: summary.paid,
    bonuses: 0,
    deductions: 0,
    missingRequirements: [] as string[],
    orderStatusByOrderId: new Map<string, RiderLedgerStatus>(),
    entries: [] as Array<{
      id: string
      kind: RiderLedgerKind
      status: RiderLedgerStatus
      amount: number
      signedAmount: number
      orderNumber: string | null
      note: string
      occurredAt: string
      paidAt: string | null
    }>,
  }
}

/** Admin/store settlement: mark pending ledger rows paid (optionally scoped). */
export async function markRiderLedgerPaid(input: {
  riderId: string
  entryIds?: string[]
  throughDate?: Date
}) {
  const now = new Date()
  const result = await prisma.riderEarningLedger.updateMany({
    where: {
      riderId: input.riderId,
      status: { in: ['pending', 'approved', 'payable'] },
      ...(input.entryIds?.length ? { id: { in: input.entryIds } } : {}),
      ...(input.throughDate ? { createdAt: { lte: input.throughDate } } : {}),
    },
    data: { status: 'paid', paidAt: now },
  })
  return { updated: result.count, paidAt: now.toISOString() }
}

export { money, signedAmount }
