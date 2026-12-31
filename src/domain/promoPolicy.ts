export type PromoStatus = 'live' | 'scheduled' | 'expired' | 'paused' | 'used_up'

export type PromoFailureCode =
  | 'PROMO_INVALID'
  | 'PROMO_NOT_STARTED'
  | 'PROMO_EXPIRED'
  | 'PROMO_STORE'
  | 'PROMO_LIMIT'
  | 'PROMO_CUSTOMER_LIMIT'

export type PromoRestrictionFailure = {
  status: 400
  code: PromoFailureCode
  message: string
}

export type PromoPolicyRecord = {
  active: boolean
  startsAt: Date | null
  endsAt: Date | null
  maxUses: number | null
  perCustomerLimit: number | null
  storeIds: unknown
}

/** Empty `storeIds` means the promo is valid at every store (existing policy). */
export function promoStoreIds(promo: { storeIds: unknown }): string[] {
  return Array.isArray(promo.storeIds) ? promo.storeIds.map(String) : []
}

export function promoStatus(
  promo: Pick<PromoPolicyRecord, 'active' | 'startsAt' | 'endsAt' | 'maxUses'>,
  used: number,
  now = new Date(),
): PromoStatus {
  if (!promo.active) return 'paused'
  if (promo.endsAt && now > promo.endsAt) return 'expired'
  if (promo.startsAt && now < promo.startsAt) return 'scheduled'
  if (promo.maxUses != null && used >= promo.maxUses) return 'used_up'
  return 'live'
}

/**
 * Applies the documented promo policy in priority order:
 * active flag, schedule, store targeting, global usage limit, per-customer limit.
 * Store targeting is only checked when a store is supplied; per-customer limits
 * are only checked when a customer is supplied (e.g. public validation).
 */
export function checkPromoRestrictions(
  promo: PromoPolicyRecord,
  input: {
    storeId?: string
    used?: number
    customerId?: string
    customerUsed?: number
    now?: Date
  } = {},
): PromoRestrictionFailure | null {
  const now = input.now ?? new Date()
  if (!promo.active) {
    return { status: 400, code: 'PROMO_INVALID', message: 'Promo code is not valid' }
  }
  if (promo.startsAt && now < promo.startsAt) {
    return { status: 400, code: 'PROMO_NOT_STARTED', message: 'This promo has not started yet' }
  }
  if (promo.endsAt && now > promo.endsAt) {
    return { status: 400, code: 'PROMO_EXPIRED', message: 'This promo has expired' }
  }
  const stores = promoStoreIds(promo)
  if (stores.length && input.storeId !== undefined && !stores.includes(input.storeId)) {
    return {
      status: 400,
      code: 'PROMO_STORE',
      message: 'This promo is not available at this store',
    }
  }
  if (promo.maxUses != null && (input.used ?? 0) >= promo.maxUses) {
    return { status: 400, code: 'PROMO_LIMIT', message: 'This promo has reached its usage limit' }
  }
  if (
    promo.perCustomerLimit != null &&
    input.customerId &&
    (input.customerUsed ?? 0) >= promo.perCustomerLimit
  ) {
    return {
      status: 400,
      code: 'PROMO_CUSTOMER_LIMIT',
      message: 'You have already used this promo the maximum number of times',
    }
  }
  return null
}

const MINOR_FACTOR = 100

function toMinorUnits(value: number): number {
  return Number.isFinite(value) ? Math.round(value * MINOR_FACTOR) : 0
}

function toNonNegativeMinorUnits(value: number): number {
  return Math.max(0, toMinorUnits(value))
}

function fromMinorUnits(value: number): number {
  return value / MINOR_FACTOR
}

function compareStoreId(left: string, right: string): number {
  if (left < right) return -1
  if (left > right) return 1
  return 0
}

/** Subtract a fixed discount from an order total using integer minor units. */
export function applyFixedDiscount(total: number, discount: number): number {
  const totalMinor = toNonNegativeMinorUnits(total)
  const discountMinor = toNonNegativeMinorUnits(discount)
  return fromMinorUnits(Math.max(0, totalMinor - discountMinor))
}

export type PromoAllocationStore = {
  storeId: string
  /** Pharmacy product subtotal before delivery/service/BFP charges. */
  subtotal: number
}

export type PromoDiscountAllocation = {
  storeId: string
  eligible: boolean
  subtotalMinor: number
  discountMinor: number
  discount: number
}

export type FixedPromoAllocationResult = {
  eligibleStoreIds: string[]
  eligibleSubtotalMinor: number
  appliedDiscountMinor: number
  appliedDiscount: number
  allocations: PromoDiscountAllocation[]
}

/**
 * Allocates one fixed promo discount across a checkout group's eligible
 * pharmacy product subtotals. Arithmetic is done in integer minor units using
 * the largest-remainder method; equal remainders are broken by storeId so the
 * result is deterministic regardless of cart/store iteration order.
 *
 * The applied group discount is capped at the eligible subtotal, so neither
 * the group total nor any individual store allocation can exceed the
 * advertised promo amount or that store's eligible subtotal.
 */
export function allocateFixedPromoDiscount(input: {
  discount: number
  storeIds?: unknown
  stores: PromoAllocationStore[]
}): FixedPromoAllocationResult {
  const advertisedMinor = toNonNegativeMinorUnits(input.discount)
  const restrictedStores = promoStoreIds({ storeIds: input.storeIds })
  const rows = input.stores.map((store) => {
    const subtotalMinor = toNonNegativeMinorUnits(store.subtotal)
    const eligible = restrictedStores.length === 0 || restrictedStores.includes(store.storeId)
    return {
      storeId: store.storeId,
      eligible,
      subtotalMinor,
      discountMinor: 0,
      remainder: 0n,
    }
  })

  let eligibleSubtotalMinor = 0
  for (const row of rows) {
    if (row.eligible) eligibleSubtotalMinor += row.subtotalMinor
  }
  const eligibleStoreIds = rows.filter((row) => row.eligible).map((row) => row.storeId)
  const appliedDiscountMinor = Math.min(advertisedMinor, eligibleSubtotalMinor)

  if (appliedDiscountMinor > 0 && eligibleSubtotalMinor > 0) {
    const totalWeight = BigInt(eligibleSubtotalMinor)
    const applied = BigInt(appliedDiscountMinor)
    let floorSum = 0

    for (const row of rows) {
      if (!row.eligible || row.subtotalMinor <= 0) continue
      const numerator = BigInt(row.subtotalMinor) * applied
      const floor = Number(numerator / totalWeight)
      row.discountMinor = floor
      row.remainder = numerator % totalWeight
      floorSum += floor
    }

    const ranked = rows
      .filter((row) => row.eligible && row.subtotalMinor > 0)
      .sort((left, right) => {
        if (left.remainder > right.remainder) return -1
        if (left.remainder < right.remainder) return 1
        return compareStoreId(left.storeId, right.storeId)
      })

    let leftoverMinor = appliedDiscountMinor - floorSum
    for (const row of ranked) {
      if (leftoverMinor <= 0) break
      row.discountMinor += 1
      leftoverMinor -= 1
    }
  }

  return {
    eligibleStoreIds,
    eligibleSubtotalMinor,
    appliedDiscountMinor,
    appliedDiscount: fromMinorUnits(appliedDiscountMinor),
    allocations: rows.map((row) => ({
      storeId: row.storeId,
      eligible: row.eligible,
      subtotalMinor: row.subtotalMinor,
      discountMinor: row.discountMinor,
      discount: fromMinorUnits(row.discountMinor),
    })),
  }
}

export type PromoRedemptionPlan =
  | { kind: 'none' }
  | { kind: 'order'; storeId: string; discountMinor: number }
  | { kind: 'group'; discountMinor: number; storeIds: string[] }

/**
 * Determines how one group-level promo use is represented by redemption rows.
 * A single discounted order (single-store checkout or a store-targeted split
 * with one eligible pharmacy) maps to exactly one order redemption. If the
 * discount is allocated across multiple orders, the schema has no group-level
 * redemption anchor: the group redemption is reported as a single `group`
 * target so callers can stop before creating one fake or duplicate row per
 * order.
 */
export function planPromoRedemption(
  allocation: FixedPromoAllocationResult,
): PromoRedemptionPlan {
  const discounted = allocation.allocations.filter((row) => row.discountMinor > 0)
  if (allocation.appliedDiscountMinor <= 0 || discounted.length === 0) {
    return { kind: 'none' }
  }
  if (discounted.length === 1) {
    return {
      kind: 'order',
      storeId: discounted[0]!.storeId,
      discountMinor: discounted[0]!.discountMinor,
    }
  }
  return {
    kind: 'group',
    discountMinor: allocation.appliedDiscountMinor,
    storeIds: discounted.map((row) => row.storeId),
  }
}

/**
 * True when a split-cart discount spans multiple orders (so one group-level
 * redemption would be required) and the promo carries usage limits that cannot
 * be safely counted without persisting that group redemption. Callers fail
 * closed in this case instead of double-counting per order or bypassing limits.
 */
export function promoGroupRedemptionBlocked(
  promo: Pick<PromoPolicyRecord, 'maxUses' | 'perCustomerLimit'>,
  allocation: FixedPromoAllocationResult,
): boolean {
  if (promo.maxUses == null && promo.perCustomerLimit == null) return false
  return planPromoRedemption(allocation).kind === 'group'
}
