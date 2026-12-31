import type { PromoCode } from '@prisma/client'
import { HttpError } from '../lib/http.js'
import { prisma } from '../lib/prisma.js'
import {
  checkPromoRestrictions,
  promoStatus,
  promoStoreIds,
} from '../domain/promoPolicy.js'
import { money } from './money.js'

export type { PromoStatus } from '../domain/promoPolicy.js'
export { promoStatus, promoStoreIds } from '../domain/promoPolicy.js'

export type PromoDb = Pick<typeof prisma, 'promoRedemption'>

/** Number of times a promo was used. Cancelled orders do not count. */
export async function promoUsage(promoId: string, customerId?: string, db: PromoDb = prisma) {
  return db.promoRedemption.count({
    where: {
      promoId,
      ...(customerId ? { customerId } : {}),
      order: { status: { not: 'cancelled' } },
    },
  })
}

export function serializePromo(promo: PromoCode, used: number, now = new Date()) {
  return {
    id: promo.id,
    code: promo.code,
    label: promo.label,
    discount: money(promo.discount),
    active: promo.active,
    startsAt: promo.startsAt?.toISOString() ?? null,
    endsAt: promo.endsAt?.toISOString() ?? null,
    maxUses: promo.maxUses,
    perCustomerLimit: promo.perCustomerLimit,
    storeIds: promoStoreIds(promo),
    used,
    status: promoStatus(promo, used, now),
  }
}

/** Throws a clear error if this promo cannot be used for this order. */
export async function assertPromoUsable(
  promo: PromoCode,
  input: { storeId?: string; customerId?: string; now?: Date; db?: PromoDb },
) {
  const now = input.now ?? new Date()
  const context = {
    storeId: input.storeId,
    customerId: input.customerId,
    now,
  }

  // Check cheap, count-independent restrictions first so invalid promos do not
  // trigger usage queries.
  const preliminary = checkPromoRestrictions(promo, context)
  if (preliminary) {
    throw new HttpError(preliminary.status, preliminary.message, preliminary.code)
  }

  const [used, customerUsed] = await Promise.all([
    promo.maxUses != null ? promoUsage(promo.id, undefined, input.db) : Promise.resolve(0),
    promo.perCustomerLimit != null && input.customerId
      ? promoUsage(promo.id, input.customerId, input.db)
      : Promise.resolve(0),
  ])

  const failure = checkPromoRestrictions(promo, { ...context, used, customerUsed })
  if (failure) {
    throw new HttpError(failure.status, failure.message, failure.code)
  }
}
