import type { ChargeRule, Prisma } from '@prisma/client'
import { calculateCharges, DeliveryRuleConfigurationError, type ChargeRuleInput } from '../domain/charges.js'
import { getStoreOrderEligibility } from '../domain/storeAvailability.js'
import { validateDeliveryCity } from '../domain/deliveryArea.js'
import { isPakistanCoordinate } from '../domain/pakistanLocation.js'
import { isExpired } from '../lib/expiry.js'
import { HttpError } from '../lib/http.js'
import { prisma } from '../lib/prisma.js'
import { notifyCustomer, notifyRiderInbox } from './notifications.js'
import { mapWithConcurrency } from './asyncUtils.js'
import { getDeliveryDistanceKm } from './distance.js'
import { resolveDeliveryDistanceKmForDisplay } from './deliveryDistanceDisplay.js'
import { formatAddressLine as formatCustomerLine } from './deliveryAddress.js'
import { codPayload, isCodPaymentLabel } from './cod.js'
import { dec, money } from './money.js'
import {
  claimPaymentForCheckout,
  releasePaymentClaim,
} from './payments.js'
import { findAssignedRiderForStore } from './riders.js'
import { listAvailableNetworkRiders, lockAvailableRider, riderOrderCapacity } from './networkRiders.js'
import { getDeliveryOtpPublicStatus } from './deliveryOtp.js'
import { formatAppMoney, getActiveCurrencyConfig } from './currency.js'
import { destinationCoordsFromAddressJson } from './pickupVerify.js'
import { getDeliveryRadiusKm } from './mobileConfig.js'
import { assertPromoUsable } from './promos.js'
import {
  allocateFixedPromoDiscount,
  applyFixedDiscount,
  planPromoRedemption,
  promoGroupRedemptionBlocked,
} from '../domain/promoPolicy.js'
import {
  assertCheckoutReplayOwner,
  assertPaymentAmountMatches,
  isUniqueConstraintViolation,
} from '../domain/checkoutPolicy.js'

export type DeliveryType = 'standard' | 'express' | 'pickup'

const ORDER_NUMBER_BASE = 10480

/** Allocate the next RX-* number from the highest existing value (never reuse after deletes). */
export async function allocateNextOrderNumber(
  tx: Prisma.TransactionClient | typeof prisma = prisma,
): Promise<string> {
  // Serialize number allocation until the surrounding order transaction commits.
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(17081201)::text AS locked`
  const rows = await tx.$queryRaw<Array<{ max: number | null }>>`
    SELECT MAX(CAST(SUBSTRING(number FROM 4) AS INTEGER)) AS max
    FROM "Order"
    WHERE number ~ '^RX-[0-9]+$'
  `
  const max = rows[0]?.max
  const next = Math.max(ORDER_NUMBER_BASE, typeof max === 'number' ? max : ORDER_NUMBER_BASE) + 1
  return `RX-${next}`
}

export function toRule(rule: ChargeRule): ChargeRuleInput {
  return {
    kind: rule.kind,
    label: rule.label,
    mode: rule.mode,
    amount: money(rule.amount),
    percentBase: rule.percentBase,
    deliveryType: rule.deliveryType,
    minDistanceKm: rule.minDistanceKm,
    maxDistanceKm: rule.maxDistanceKm,
    perKmRate: rule.perKmRate != null ? money(rule.perKmRate) : null,
    active: rule.active,
  }
}

type DbClient = Prisma.TransactionClient | typeof prisma

export type PromoOverride = {
  promoId: string
  code: string
  discount: number
  /** False when a split-cart group discount cannot be persisted as one redemption. */
  recordRedemption?: boolean
}

/** Serialize promo usage checks for transactions that can record a redemption. */
async function lockPromoUsage(tx: Prisma.TransactionClient, promoId: string) {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${promoId})::bigint)::text AS locked`
}

type VerifiedItem = { name?: string; strength?: string; quantity?: string; sku?: string }

function matchesVerified(productName: string, sku: string, items: VerifiedItem[]) {
  const name = productName.toLowerCase()
  return items.some((item) => {
    if (item.sku && item.sku.toLowerCase() === sku.toLowerCase()) return true
    const itemName = String(item.name ?? '').toLowerCase()
    return itemName && (name.includes(itemName) || itemName.includes(name))
  })
}

export async function quoteOrder(input: {
  storeId: string
  addressId?: string
  deliveryType: DeliveryType
  items: { productId: string; quantity: number }[]
  promoCode?: string
  prescriptionNumber?: string
  customerId?: string
  enforceRx?: boolean
  /** Internal: group checkout already validated the promo and allocated this store's share. */
  promoOverride?: PromoOverride
  /** Optional transaction client so checkout re-quotes see their own writes. */
  db?: Prisma.TransactionClient
}) {
  const db = input.db ?? prisma
  if (!input.items?.length) throw new HttpError(400, 'Cart is empty', 'EMPTY_CART')
  const store = await db.store.findUnique({ where: { id: input.storeId } })
  if (!store) throw new HttpError(404, 'Store not found')
  const storeEligibility = getStoreOrderEligibility(store)
  if (!storeEligibility.eligible) {
    throw new HttpError(
      400,
      storeEligibility.reason ?? 'This store is not accepting app orders right now',
      'STORE_NOT_ACCEPTING_ORDERS',
    )
  }

  const deliveryRadiusKm = await getDeliveryRadiusKm(db)
  let deliveryDistanceKm: number | null = null
  let resolvedAddressLine = ''

  if (input.deliveryType !== 'pickup') {
    if (!input.customerId || !input.addressId) {
      throw new HttpError(400, 'Select a saved delivery address')
    }

    const address = await db.customerAddress.findFirst({
      where: { id: input.addressId, customerId: input.customerId },
    })

    if (!address) {
      throw new HttpError(400, 'Selected delivery address was not found')
    }

    // Show only what the customer entered — do not append geocoded state/country
    // (Nominatim often returns local-script names the user never typed).
    resolvedAddressLine =
      formatCustomerLine({
        houseNo: address.houseNo,
        street: address.street,
        area: address.subCity,
        city: address.city,
        landmark: address.landmark,
        line: address.line,
      }) || address.line

    const toLat = address.latitude
    const toLng = address.longitude

    if (
      toLat == null ||
      toLng == null ||
      !Number.isFinite(toLat) ||
      !Number.isFinite(toLng) ||
      !isPakistanCoordinate(toLat, toLng)
    ) {
      throw new HttpError(
        400,
        'GPS coordinates are missing or invalid. Update your delivery place using Search or Current Location.',
        'ADDRESS_GPS_REQUIRED',
      )
    }

    if (
      store.mapLat == null ||
      store.mapLng == null ||
      !Number.isFinite(store.mapLat) ||
      !Number.isFinite(store.mapLng) ||
      !isPakistanCoordinate(store.mapLat, store.mapLng)
    ) {
      throw new HttpError(
        400,
        'This pharmacy does not have a verified map location yet. Choose another pharmacy.',
        'STORE_COORDINATES_MISSING',
      )
    }

    deliveryDistanceKm = await getDeliveryDistanceKm({
      fromLat: store.mapLat,
      fromLng: store.mapLng,
      toLat,
      toLng,
    })
    if (!Number.isFinite(deliveryDistanceKm) || deliveryDistanceKm < 0) {
      throw new HttpError(
        400,
        'Outside delivery area: delivery distance could not be verified.',
        'OUT_OF_CITY',
      )
    }

    const areaCheck = validateDeliveryCity({
      storeName: store.name,
      storeCity: store.city,
      storeAddress: store.address,
      storeCountry: store.country,
      deliveryRadiusKm,
      customerCountry: address.country,
      distanceKm: deliveryDistanceKm,
    })

    // Eligibility is GPS distance within the platform-wide Admin radius;
    // city text and legacy per-store radius/city lists never gate checkout.
    if (!areaCheck.allowed) {
      throw new HttpError(
        400,
        areaCheck.reason || 'Sorry, delivery is not available for this address.',
        'OUT_OF_CITY',
      )
    }
  }
  const products = await db.product.findMany({
    where: { id: { in: input.items.map((item) => item.productId) } },
  })
  const byId = new Map(products.map((product) => [product.id, product]))
  let productSubtotal = 0
  const lines = input.items.map((item) => {
    const product = byId.get(item.productId)
    if (!product) throw new HttpError(400, 'A product in the cart was removed and cannot be ordered')
    if (product.held || !product.onlineSale || !product.published) {
      throw new HttpError(400, `${product.name} is unavailable`)
    }
    if (product.storeId !== input.storeId) throw new HttpError(400, 'All products in one order must come from the same store')
    if (!Number.isInteger(item.quantity) || item.quantity < 1) throw new HttpError(400, 'Quantity must be at least 1')
    if (isExpired(product.expiry)) throw new HttpError(400, `${product.name} has expired and cannot be sold`, 'EXPIRED')
    if (product.stock <= 0) {
      throw new HttpError(400, `${product.name} is out of stock`, 'OUT_OF_STOCK')
    }
    if (product.stock < item.quantity) {
      throw new HttpError(400, `${product.name} does not have enough stock`, 'OUT_OF_STOCK')
    }
    const unitPrice = money(product.price)
    const lineTotal = Math.round(unitPrice * item.quantity * 100) / 100
    productSubtotal += lineTotal
    return { product, quantity: item.quantity, unitPrice, lineTotal }
  })

  const rxLines = lines.filter((line) => line.product.rxRequired)
  if (input.enforceRx && rxLines.length) {
    if (!input.customerId) throw new HttpError(401, 'Sign in to order prescription medicines')
    const prescription = input.prescriptionNumber
      ? await db.prescription.findFirst({
          where: {
            number: input.prescriptionNumber,
            customerId: input.customerId,
            storeId: input.storeId,
            status: 'approved',
          },
        })
      : await db.prescription.findFirst({
          where: {
            customerId: input.customerId,
            storeId: input.storeId,
            status: 'approved',
          },
          orderBy: { updatedAt: 'desc' },
        })
    if (!prescription) {
      throw new HttpError(400, 'A pharmacist-verified prescription is required before checkout', 'RX_REQUIRED')
    }
    const verified = Array.isArray(prescription.verifiedItems)
      ? (prescription.verifiedItems as VerifiedItem[])
      : []
    const fallbackName = prescription.medicineName
    for (const line of rxLines) {
      const ok =
        matchesVerified(line.product.name, line.product.sku, verified) ||
        (fallbackName && line.product.name.toLowerCase().includes(fallbackName.toLowerCase()))
      if (!ok) {
        throw new HttpError(400, `${line.product.name} needs pharmacist verification before checkout`, 'RX_REQUIRED')
      }
    }
  }

  const rules = await db.chargeRule.findMany({ where: { storeId: input.storeId, active: true } })
  let charges: ReturnType<typeof calculateCharges>
  try {
    charges = calculateCharges(
      productSubtotal,
      input.deliveryType,
      rules.map(toRule),
      deliveryDistanceKm,
      deliveryRadiusKm,
    )
  } catch (error) {
    if (error instanceof DeliveryRuleConfigurationError) {
      throw new HttpError(400, error.message, 'DELIVERY_RULE_NOT_CONFIGURED')
    }
    throw error
  }
  let discount = 0
  let promoLabel = ''
  let appliedPromo: { id: string; code: string; discount: number } | null = null
  if (input.promoOverride) {
    // Group checkout validates and allocates once at group level; guard the
    // store-level discount against its own product subtotal.
    discount = allocateFixedPromoDiscount({
      discount: input.promoOverride.discount,
      stores: [{ storeId: input.storeId, subtotal: productSubtotal }],
    }).appliedDiscount
    promoLabel = input.promoOverride.code
    appliedPromo = {
      id: input.promoOverride.promoId,
      code: input.promoOverride.code,
      discount,
    }
  } else if (input.promoCode?.trim()) {
    const code = input.promoCode.trim().toUpperCase()
    const promo = await db.promoCode.findUnique({ where: { code } })
    if (!promo) throw new HttpError(400, 'Promo code is not valid')
    if (input.db) await lockPromoUsage(input.db, promo.id)
    // Enforce schedule, store targeting, total usage and per-customer limits.
    await assertPromoUsable(promo, {
      storeId: input.storeId,
      customerId: input.customerId,
      db,
    })
    discount = allocateFixedPromoDiscount({
      discount: money(promo.discount),
      storeIds: promo.storeIds,
      stores: [{ storeId: input.storeId, subtotal: productSubtotal }],
    }).appliedDiscount
    promoLabel = promo.code
    appliedPromo = { id: promo.id, code: promo.code, discount }
  }
  const total = applyFixedDiscount(charges.total, discount)
  return {
    lines,
    store,
    deliveryDistanceKm,
    resolvedAddressLine,
    promo: appliedPromo,
    charges: { ...charges, discount, total, promoCode: promoLabel || null },
  }
}

export async function placeOrder(input: {
  customerId: string
  customerEmail?: string
  storeId: string
  addressId?: string
  deliveryType: DeliveryType
  paymentLabel: string
  paymentStatus?: 'paid' | 'unpaid'
  paymentTransactionId?: string
  addressLine: string
  recipientName?: string
  recipientPhone?: string
  addressJson?: Prisma.InputJsonValue
  checkoutGroupId?: string
  items: { productId: string; quantity: number }[]
  promoCode?: string
  /** Internal: pre-validated per-store allocation from the group checkout. */
  promoOverride?: PromoOverride
  prescriptionNumber?: string
  channel?: string
}, options?: { tx: Prisma.TransactionClient; afterCommit: Array<() => Promise<void>>; assignedRider?: Awaited<ReturnType<typeof findAssignedRiderForStore>> }) {
  if (input.deliveryType !== 'pickup' && !input.addressLine.trim()) {
    throw new HttpError(400, 'Add a delivery address')
  }
  let customer = await prisma.user.findUnique({ where: { id: input.customerId } })
  if ((!customer || customer.role !== 'CUSTOMER') && input.customerEmail) {
    customer = await prisma.user.findFirst({
      where: { email: input.customerEmail.toLowerCase(), role: 'CUSTOMER' },
    })
  }
  if (!customer || customer.role !== 'CUSTOMER') {
    throw new HttpError(401, 'Sign in again to place this order')
  }
  input.customerId = customer.id
  // Inside a checkout transaction, re-quote through that client so promo usage
  // written by earlier sub-orders is visible to usage-limit checks.
  const quoted = await quoteOrder({ ...input, enforceRx: true, db: options?.tx })
  const isCardLabel = /debit card|credit card/i.test(input.paymentLabel)
  if (isCardLabel && !input.paymentTransactionId) {
    throw new HttpError(
      400,
      'Complete card payment before placing this order',
      'PAYMENT_REQUIRED',
    )
  }
  const paymentStatus = input.paymentStatus === 'unpaid' ? 'unpaid' : 'paid'

  // Assign an active rider when available; otherwise leave waiting for assignment.
  let assignedRider: Awaited<ReturnType<typeof findAssignedRiderForStore>> = null
    if (input.deliveryType !== 'pickup' && options && 'assignedRider' in options) {
      assignedRider = options.assignedRider ?? null
    } else if (input.deliveryType !== 'pickup') {
    assignedRider = await findAssignedRiderForStore(input.storeId)
  }

  const createOrder = async (tx: Prisma.TransactionClient) => {
    // Single-order checkout: the captured payment must still equal the freshly
    // quoted total when the order is committed. Multi-store checkout performs
    // the equivalent check against the combined group total.
    if (input.paymentTransactionId && !input.checkoutGroupId) {
      const paidTxn = await tx.paymentTransaction.findUnique({
        where: { id: input.paymentTransactionId },
        select: { customerId: true, amount: true, status: true },
      })
      if (!paidTxn || paidTxn.customerId !== input.customerId) {
        throw new HttpError(404, 'Payment not found', 'PAYMENT_NOT_FOUND')
      }
      if (paidTxn.status !== 'succeeded') {
        throw new HttpError(
          409,
          'Payment was not successful. Retry with another card.',
          'PAYMENT_NOT_SUCCESS',
        )
      }
      assertPaymentAmountMatches(money(paidTxn.amount), quoted.charges.total)
    }
    if (assignedRider) assignedRider = await lockAvailableRider(tx, assignedRider.id)
    const number = await allocateNextOrderNumber(tx)
    for (const line of quoted.lines) {
      const updated = await tx.product.updateMany({
        where: { id: line.product.id, stock: { gte: line.quantity } },
        data: { stock: { decrement: line.quantity } },
      })
      if (updated.count !== 1) throw new HttpError(409, `${line.product.name} just sold out`)
    }
    // Never reuse RX numbers after deletes — recycled numbers collide with rider inbox history.
    for (const line of quoted.lines) {
      const existingMove = await tx.stockMovement.findFirst({
        where: { orderNumber: number, productId: line.product.id, reason: 'order_fulfillment' },
      })
      if (existingMove) continue
      // Leave userId null for customer checkout — stock log is system/order driven, not a desk staff edit.
      await tx.stockMovement.create({
        data: {
          productId: line.product.id,
          storeId: input.storeId,
          quantity: -line.quantity,
          reason: 'order_fulfillment',
          orderNumber: number,
          note: 'Order placement',
          userId: null,
        },
      })
      const batches = await tx.inventoryBatch.findMany({
        where: { productId: line.product.id },
        orderBy: { expiry: 'asc' },
      })
      let remaining = line.quantity
      for (const batch of batches) {
        if (remaining <= 0) break
        if (isExpired(batch.expiry) || batch.quantity <= 0) continue
        const take = Math.min(batch.quantity, remaining)
        await tx.inventoryBatch.update({ where: { id: batch.id }, data: { quantity: { decrement: take } } })
        remaining -= take
      }
    }
    const isCod = isCodPaymentLabel(input.paymentLabel)
    const orderTotal = dec(quoted.charges.total)
    const destAtCheckout = destinationCoordsFromAddressJson(input.addressJson)
    const deliveryDistanceKmPersisted =
      destAtCheckout.latitude != null && destAtCheckout.longitude != null
        ? resolveDeliveryDistanceKmForDisplay({
            storedDeliveryDistanceKm: quoted.deliveryDistanceKm,
            addressJson: input.addressJson,
            storeLat: quoted.store.mapLat,
            storeLng: quoted.store.mapLng,
          })
        : quoted.deliveryDistanceKm
    const created = await tx.order.create({
      data: {
        number,
        customerId: input.customerId,
        storeId: input.storeId,
        checkoutGroupId: input.checkoutGroupId,
        paymentTransactionId: input.paymentTransactionId,
        riderId: assignedRider?.id ?? null,
        status: 'placed',
        paymentStatus: isCod ? 'unpaid' : paymentStatus,
        channel: input.channel || 'Mobile app',
        deliveryType: input.deliveryType,
        paymentLabel: input.paymentLabel,
        addressLine:
          input.deliveryType === 'pickup'
            ? quoted.store.address
            : quoted.resolvedAddressLine || input.addressLine,
        recipientName: String(input.recipientName ?? '').trim(),
        recipientPhone: String(input.recipientPhone ?? '').trim(),
        addressJson: input.addressJson,
        deliveryDistanceKm: deliveryDistanceKmPersisted,
        prescriptionNumber: input.prescriptionNumber ?? '',
        codExpectedAmount: isCod ? orderTotal : null,
        productSubtotal: dec(quoted.charges.productSubtotal),
        deliveryCharge: dec(quoted.charges.deliveryCharge),
        serviceCharge: dec(quoted.charges.serviceCharge),
        bfpCharge: dec(quoted.charges.bfpCharge),
        discount: dec(quoted.charges.discount),
        total: orderTotal,
        items: {
          create: quoted.lines.map((line) => ({
            productId: line.product.id,
            name: line.product.name,
            sku: line.product.sku,
            unitPrice: dec(line.unitPrice),
            quantity: line.quantity,
            lineTotal: dec(line.lineTotal),
          })),
        },
        charges: {
          create: quoted.charges.lines.map((line) => ({
            kind: line.kind,
            label: line.label,
            mode: line.mode,
            rate: dec(line.rate),
            percentBase: line.percentBase,
            baseAmount: dec(line.baseAmount),
            amount: dec(line.amount),
          })),
        },
        activities: {
          create: [
            { label: 'Order placed', detail: input.deliveryType, actor: 'Customer' },
            ...(assignedRider
              ? [
                  {
                    label: 'Rider assigned',
                    detail: assignedRider.name,
                    actor: 'System',
                  },
                ]
              : input.deliveryType !== 'pickup'
                ? [
                    {
                      label: 'Waiting for rider assignment',
                      detail: 'A rider will be assigned soon',
                      actor: 'System',
                    },
                  ]
                : []),
          ],
        },
      },
      include: { items: true, charges: true, store: true, rider: true, activities: true, customer: true },
    })

    if (
      quoted.promo &&
      Math.round(quoted.charges.discount * 100) > 0 &&
      input.promoOverride?.recordRedemption !== false
    ) {
      await tx.promoRedemption.create({
        data: {
          promoId: quoted.promo.id,
          orderId: created.id,
          customerId: input.customerId,
          discount: dec(quoted.charges.discount),
        },
      })
    }

    const itemSummary = created.items.map((item) => `${item.name}×${item.quantity}`).join(', ')
    const customerLabel = created.customer?.name || 'Customer'
    await tx.notice.create({
      data: {
        title: 'Customer App order received',
        body: `${created.number} from ${customerLabel} at ${created.store.name}: ${itemSummary}. ${input.deliveryType === 'pickup' ? 'Pickup' : 'Delivery'} · ${input.paymentLabel}.`,
        at: 'Just now',
        page: 'orders',
        storeId: created.storeId,
        kind: 'customer_app_order',
      },
    })

    return created
  }
  const order = options
    ? await createOrder(options.tx)
    : await prisma.$transaction(createOrder, { maxWait: 10000, timeout: 30000 })
  const notify = async () => {
    await notifyCustomer({
      customerId: input.customerId,
      type: 'order',
      title: 'Order placed',
      body: `${order.number} is confirmed at ${order.store.name}.`,
      data: { orderNumber: order.number, status: order.status },
    })

    if (assignedRider) {
      await notifyRiderInbox({
        riderId: assignedRider.id,
        userId: assignedRider.userId,
        type: 'order',
        title: 'New delivery order',
        body: `${order.number} at ${order.store.name} — confirm, pick up the medicine, then deliver to the customer.`,
        data: {
          orderNumber: order.number,
          storeId: order.storeId,
          status: order.status,
          action: 'confirm',
        },
      })
    }
  }
  if (options) options.afterCommit.push(notify)
  else await notify()

  return order
}

export type BuyAgainLine = {
  sku: string
  name: string
  quantity: number
  productId?: string
  storeId?: string
  price?: number
  previousPrice?: number
  stock?: number
  rxRequired?: boolean
  available: boolean
  reason: string | null
}

async function evaluateBuyAgainLine(input: {
  targetStoreId: string
  sku: string
  name: string
  quantity: number
  previousUnitPrice: number
}): Promise<BuyAgainLine> {
  const product = await prisma.product.findFirst({
    where: {
      storeId: input.targetStoreId,
      sku: input.sku,
      held: false,
      onlineSale: true,
      published: true,
    },
  })
  if (!product) {
    return {
      sku: input.sku,
      name: input.name,
      quantity: input.quantity,
      previousPrice: input.previousUnitPrice,
      available: false,
      reason: 'Not available at this store',
    }
  }
  const expired = isExpired(product.expiry)
  const enough = product.stock >= input.quantity
  let reason: string | null = null
  if (expired) reason = 'Expired / restricted'
  else if (product.stock <= 0) reason = 'Out of stock'
  else if (!enough) reason = 'Not enough stock'
  else if (product.rxRequired) reason = null
  return {
    sku: product.sku,
    name: product.name,
    quantity: input.quantity,
    productId: product.id,
    storeId: product.storeId,
    price: money(product.price),
    previousPrice: input.previousUnitPrice,
    stock: product.stock,
    rxRequired: product.rxRequired,
    available: !expired && enough,
    reason,
  }
}

export async function recheckBuyAgain(input: {
  customerId: string
  orderNumber: string
  storeId?: string
  /** When set, only recheck this SKU (individual product buy again). */
  sku?: string
}) {
  const order = await prisma.order.findFirst({
    where: { number: input.orderNumber, customerId: input.customerId },
    include: { items: true, store: true },
  })
  if (!order) throw new HttpError(404, 'Order not found')
  const targetStoreId = input.storeId || order.storeId
  const targetStore =
    targetStoreId === order.storeId
      ? order.store
      : await prisma.store.findUnique({ where: { id: targetStoreId } })
  const items = input.sku
    ? order.items.filter((item) => item.sku === input.sku)
    : order.items
  if (input.sku && items.length === 0) {
    throw new HttpError(404, 'That product was not on this order')
  }
  const lines: BuyAgainLine[] = []
  for (const item of items) {
    lines.push(
      await evaluateBuyAgainLine({
        targetStoreId,
        sku: item.sku,
        name: item.name,
        quantity: item.quantity,
        previousUnitPrice: money(item.unitPrice),
      }),
    )
  }
  return {
    orderNumber: order.number,
    storeId: targetStoreId,
    storeName: targetStore?.name ?? order.store.name,
    lines,
  }
}

export function mapOrderDetail(order: {
  number: string
  status: string
  paymentStatus?: string
  refundAmount?: Prisma.Decimal | number | null
  refundReason?: string | null
  checkoutGroupId?: string | null
  total: Prisma.Decimal
  discount: Prisma.Decimal
  deliveryType: string
  paymentLabel: string
  addressLine: string
  addressJson?: Prisma.JsonValue | null
  recipientName?: string | null
  recipientPhone?: string | null
  deliveryDistanceKm: number | null
  createdAt: Date
  productSubtotal: Prisma.Decimal
  deliveryCharge: Prisma.Decimal
  serviceCharge: Prisma.Decimal
  bfpCharge: Prisma.Decimal
  prescriptionNumber: string
  paymentTransaction?: {
    transactionId: string
    method: string
    status: string
    cardLast4?: string
    cardBrand?: string
    paidAt: Date | null
  } | null
  codExpectedAmount?: Prisma.Decimal | null
  codCollectedAmount?: Prisma.Decimal | null
  codCollectedAt?: Date | null
  codCollectionNote?: string | null
  deliveryOtpVerifiedAt?: Date | null
  deliveryOtpExpiresAt?: Date | null
  deliveryOtpSentAt?: Date | null
  deliveryOtpAttempts?: number | null
  deliveryOtpEmailStatus?: string | null
  deliveryOtpEmailError?: string | null
  deliveryOtpEmailSentAt?: Date | null
  deliveryArrivedAt?: Date | null
  deliveryOtpHash?: string | null
  deliveredAt?: Date | null
  podLat?: number | null
  podLng?: number | null
  podGpsVerified?: boolean | null
  podGpsDistanceM?: number | null
  deliveryFailedAt?: Date | null
  deliveryFailReason?: string | null
  deliveryReturnInitiatedAt?: Date | null
  deliveryReturnNote?: string | null
  deliveryReturnedAt?: Date | null
  deliveryReturnCondition?: string | null
  deliveryRetryCount?: number | null
  lastDeliveryRetryAt?: Date | null
  pickupVerifiedAt?: Date | null
  pickupVerifiedCodeNorm?: string | null
  pickupVerifiedByRiderId?: string | null
  pickupPackageCode?: string | null
  pickupPackageCondition?: string | null
  pickupQuantityVerified?: boolean | null
  pickupRejectedAt?: Date | null
  pickupRejectionReason?: string | null
  pickupRejectedByRiderId?: string | null
  deliveryProofs?: Array<{
    id: string
    kind?: string
    createdAt: Date
    mimeType?: string
    byteSize?: number
    lat?: number | null
    lng?: number | null
    gpsVerified?: boolean
    gpsDistanceM?: number | null
    note?: string
  }>
  items: Array<{
    id?: string
    name: string
    sku: string
    unitPrice: Prisma.Decimal
    quantity: number
    lineTotal: Prisma.Decimal
    productId: string | null
    product?: { imageUrl: string; rackLocation?: string | null; barcode?: string | null } | null
    productReview?: {
      id: string
      rating: number
      comment: string
      photos: unknown
      status: string
      moderationNotes: string
      createdAt: Date
      updatedAt: Date
    } | null
  }>
  charges?: Array<{
    kind: string
    label: string
    amount: Prisma.Decimal
    mode: string
    rate: Prisma.Decimal
    percentBase: string | null
  }>
  store: {
    name: string
    address: string
    openUntil: string
    phone: string
    mapLat?: number | null
    mapLng?: number | null
  }
  rider?: { id: string; name: string; phone: string; vehicle: string } | null
  activities?: Array<{ label: string; detail: string; actor: string; createdAt: Date }>
}) {
  const pickup = order.deliveryType === 'pickup'
  const pickupRank: Record<string, number> = {
    placed: 1,
    preparing: 2,
    ready_for_pickup: 3,
    collected: 4,
    cancelled: 0,
  }
  const deliveryRank: Record<string, number> = {
    placed: 1,
    preparing: 2,
    out_for_delivery: 3,
    delivered: 4,
    delivery_failed: 4,
    cancelled: 0,
  }
  const completed = (pickup ? pickupRank : deliveryRank)[order.status] ?? 1
  const activities = (order.activities ?? [])
    .slice()
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    .map((row) => ({
      label: row.label,
      detail: row.detail,
      actor: row.actor,
      at: row.createdAt.toISOString(),
    }))
  const activityTime = (index: number) => {
    const row = activities[index]
    if (!row) return null
    return new Date(row.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  }
  return {
    id: order.number,
    status: order.status,
    paymentStatus:
      order.paymentStatus ?? (isCodPaymentLabel(order.paymentLabel) ? 'unpaid' : 'paid'),
    refundAmount: order.refundAmount == null ? 0 : money(order.refundAmount),
    refundReason: order.refundReason ?? '',
    checkoutGroupId: order.checkoutGroupId ?? null,
    total: money(order.total),
    discount: money(order.discount),
    deliveryType: order.deliveryType,
    paymentLabel: order.paymentLabel,
    transactionId: order.paymentTransaction?.transactionId ?? null,
    paymentMethod: order.paymentTransaction?.method ?? null,
    cardLast4: order.paymentTransaction?.cardLast4 || null,
    cardBrand: order.paymentTransaction?.cardBrand || null,
    paidAt: order.paymentTransaction?.paidAt?.toISOString() ?? null,
    cod: codPayload(order),
    deliveryVerification: {
      ...getDeliveryOtpPublicStatus(order),
      proofRequired: process.env.DELIVERY_PROOF_REQUIRED === '1',
      proofCount: (order.deliveryProofs ?? []).filter((p) => {
        const k = (p as { kind?: string }).kind || 'photo'
        return k === 'photo' || k === 'signature' || k === 'failed_evidence'
      }).length,
      photoCount: (order.deliveryProofs ?? []).filter((p) => ((p as { kind?: string }).kind || 'photo') === 'photo').length,
      signatureCount: (order.deliveryProofs ?? []).filter((p) => (p as { kind?: string }).kind === 'signature').length,
      signatureRequired: process.env.DELIVERY_SIGNATURE_REQUIRED !== '0',
      gpsRequired: process.env.DELIVERY_GPS_REQUIRED !== '0',
      gpsVerified:
        Boolean(order.podGpsVerified) ||
        (order.deliveryProofs ?? []).some((p) => {
          const k = (p as { kind?: string }).kind || 'photo'
          return Boolean((p as { gpsVerified?: boolean }).gpsVerified) && (k === 'photo' || k === 'signature')
        }),
      podLat: order.podLat ?? null,
      podLng: order.podLng ?? null,
      podGpsDistanceM: order.podGpsDistanceM ?? null,
      deliveryFailedAt: order.deliveryFailedAt?.toISOString() ?? null,
      deliveryFailReason: order.deliveryFailReason || '',
      deliveryReturnInitiatedAt: order.deliveryReturnInitiatedAt?.toISOString() ?? null,
      deliveryReturnNote: order.deliveryReturnNote || '',
      deliveryReturnedAt: order.deliveryReturnedAt?.toISOString() ?? null,
      deliveryReturnCondition: order.deliveryReturnCondition || '',
      deliveryRetryCount: order.deliveryRetryCount ?? 0,
      lastDeliveryRetryAt: order.lastDeliveryRetryAt?.toISOString() ?? null,
      deliveredAt: order.deliveredAt?.toISOString() ?? null,
    },
    deliveryProofs: (order.deliveryProofs ?? []).map((proof) => ({
      id: proof.id,
      kind: (proof as { kind?: string }).kind || 'photo',
      createdAt: proof.createdAt.toISOString(),
      mimeType: proof.mimeType || 'image/jpeg',
      byteSize: proof.byteSize ?? 0,
      lat: (proof as { lat?: number | null }).lat ?? null,
      lng: (proof as { lng?: number | null }).lng ?? null,
      gpsVerified: Boolean((proof as { gpsVerified?: boolean }).gpsVerified),
      gpsDistanceM: (proof as { gpsDistanceM?: number | null }).gpsDistanceM ?? null,
      note: (proof as { note?: string }).note || '',
    })),
    addressLine: order.addressLine,
    recipientName: String(order.recipientName ?? '').trim() || null,
    recipientPhone: String(order.recipientPhone ?? '').trim() || null,
    deliveryDistanceKm: resolveDeliveryDistanceKmForDisplay({
      storedDeliveryDistanceKm: order.deliveryDistanceKm,
      addressJson: order.addressJson,
      storeLat: order.store.mapLat,
      storeLng: order.store.mapLng,
    }),
    storeName: order.store.name,
    storeAddress: order.store.address,
    openUntil: order.store.openUntil,
    storePhone: order.store.phone,
    // Real pharmacy map coords only — never fabricate when unset.
    storeLatitude: order.store.mapLat ?? null,
    storeLongitude: order.store.mapLng ?? null,
    mapLat: order.store.mapLat ?? null,
    mapLng: order.store.mapLng ?? null,
    // Customer destination from addressJson GPS only — never invented.
    ...(() => {
      const dest = destinationCoordsFromAddressJson(order.addressJson)
      return {
        deliveryLatitude: dest.latitude,
        deliveryLongitude: dest.longitude,
      }
    })(),
    pickupVerification: {
      verified: Boolean(order.pickupVerifiedAt) && !order.pickupRejectedAt,
      verifiedAt: order.pickupVerifiedAt?.toISOString() ?? null,
      verifiedByRiderId: order.pickupVerifiedByRiderId ?? null,
      packageCode: order.pickupPackageCode || `PKG-${order.number}`,
      quantityVerified: Boolean(order.pickupQuantityVerified),
      packageCondition: (order.pickupPackageCondition as 'intact' | 'damaged' | '') || null,
      damageProofCount: (order.deliveryProofs ?? []).filter((p) => p.kind === 'pickup_damage').length,
      rejectedAt: order.pickupRejectedAt?.toISOString() ?? null,
      rejectionReason: order.pickupRejectionReason || '',
      rejectedByRiderId: order.pickupRejectedByRiderId ?? null,
    },
    riderName: order.rider?.name ?? null,
    riderPhone: order.rider?.phone ?? null,
    rider: order.rider
      ? {
          id: order.rider.id,
          name: order.rider.name,
          phone: order.rider.phone,
          vehicle: order.rider.vehicle,
        }
      : null,
    waitingForRider: !pickup && !order.rider,
    createdAt: order.createdAt.toISOString(),
    productSubtotal: money(order.productSubtotal),
    deliveryCharge: money(order.deliveryCharge),
    serviceCharge: money(order.serviceCharge),
    bfpCharge: money(order.bfpCharge),
    prescriptionNumber: order.prescriptionNumber || null,
    itemCount: order.items.reduce((sum, item) => sum + item.quantity, 0),
    items: order.items.map((item) => {
      const rack = String(item.product?.rackLocation ?? '').trim()
      const barcode = String(item.product?.barcode ?? '').trim()
      return {
        id: item.id,
        productId: item.productId,
        name: item.name,
        sku: item.sku,
        imageUrl: item.product?.imageUrl ?? '',
        unitPrice: money(item.unitPrice),
        quantity: item.quantity,
        lineTotal: money(item.lineTotal),
        // Only expose real rack text from Product — empty string becomes null (never invent).
        rackLocation: rack || null,
        // Real product barcode for rider pickup scan UX (server still validates).
        barcode: barcode || null,
        productReview: item.productReview
          ? {
              id: item.productReview.id,
              rating: item.productReview.rating,
              comment: item.productReview.comment,
              photos: Array.isArray(item.productReview.photos) ? item.productReview.photos : [],
              status: item.productReview.status,
              moderationNotes: item.productReview.moderationNotes,
              canEdit: item.productReview.status !== 'approved',
              createdAt: item.productReview.createdAt.toISOString(),
              updatedAt: item.productReview.updatedAt.toISOString(),
            }
          : null,
      }
    }),
    charges: (order.charges ?? []).map((charge) => ({
      kind: charge.kind,
      label: charge.label,
      amount: money(charge.amount),
      mode: charge.mode,
      rate: money(charge.rate),
      percentBase: charge.percentBase,
    })),
    activities,
    steps: pickup
      ? [
          {
            id: 'confirmed',
            title: 'Order confirmed',
            completed: completed >= 1,
            timeLabel: activityTime(0) ?? undefined,
          },
          {
            id: 'packed',
            title: 'Preparing for pickup',
            completed: completed >= 2,
            timeLabel: activityTime(1) ?? undefined,
          },
          {
            id: 'ready',
            title: 'Ready for pickup',
            completed: completed >= 3,
            timeLabel: activityTime(2) ?? undefined,
          },
          {
            id: 'collected',
            title: 'Collected',
            completed: completed >= 4,
            timeLabel: activityTime(3) ?? undefined,
          },
        ]
      : [
          {
            id: 'confirmed',
            title: 'Order placed',
            completed: completed >= 1,
            timeLabel: activityTime(0) ?? undefined,
          },
          {
            id: 'packed',
            title: order.rider ? 'Rider assigned' : 'Waiting for rider assignment',
            completed: completed >= 2 || Boolean(order.rider),
            timeLabel: activityTime(1) ?? undefined,
          },
          {
            id: 'on_way',
            title: 'Picked up · On the way',
            completed: completed >= 3,
            timeLabel: activityTime(2) ?? undefined,
          },
          {
            id: 'delivered',
            title: 'Delivered',
            completed: completed >= 4,
            timeLabel: activityTime(3) ?? undefined,
          },
        ],
  }
}

function storeSectionHtml(detail: ReturnType<typeof mapOrderDetail>, currencyCode: string) {
  const fmt = (value: number) => formatAppMoney(value, currencyCode)
  const rows = detail.items
    .map(
      (item) =>
        `<tr><td>${item.name}</td><td>${item.quantity}</td><td>${fmt(item.unitPrice)}</td><td>${fmt(item.lineTotal)}</td></tr>`,
    )
    .join('')
  return `<section style="margin:20px 0;padding-bottom:16px;border-bottom:1px solid #e5e5e5">
  <h2 style="margin:0 0 6px;font-size:18px">${detail.storeName}</h2>
  <p class="muted" style="margin:0 0 8px">${detail.id} · ${detail.storeAddress}</p>
  <table><thead><tr><th>Product</th><th>Qty</th><th>Price</th><th>Total</th></tr></thead><tbody>${rows}</tbody></table>
  <p>Products: ${fmt(detail.productSubtotal)}<br/>Delivery: ${fmt(detail.deliveryCharge)}<br/>Service: ${fmt(detail.serviceCharge)}<br/>BFP: ${fmt(detail.bfpCharge)}<br/>Discount: ${fmt(detail.discount)}<br/><strong>Store total: ${fmt(detail.total)}</strong></p>
  </section>`
}

export async function receiptHtml(
  detail: ReturnType<typeof mapOrderDetail>,
  related: Array<ReturnType<typeof mapOrderDetail>> = [],
) {
  const currency = await getActiveCurrencyConfig()
  const fmt = (value: number) => formatAppMoney(value, currency.code)
  const stores = [detail, ...related.filter((row) => row.id !== detail.id)]
  const combinedTotal = Math.round(stores.reduce((sum, row) => sum + row.total, 0) * 100) / 100
  const splitNote =
    stores.length > 1
      ? `<p class="note"><strong>Multi-store checkout</strong> — ${stores.length} pharmacy orders in this receipt.</p>`
      : ''
  const recipient = [detail.recipientName, detail.recipientPhone].filter(Boolean).join(' · ')
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Receipt ${detail.id}</title>
  <style>
    :root{color-scheme:light}
    body{margin:0;background:#eeede9;color:#131315;font-family:ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
    .sheet{max-width:440px;margin:24px auto;background:#fff;border-radius:24px;padding:28px 24px;box-shadow:0 10px 30px rgba(17,17,17,.08)}
    .brand{display:flex;align-items:center;gap:12px;margin-bottom:18px}
    .mark{width:42px;height:42px;border-radius:14px;background:#171a18;color:#fff;display:flex;align-items:center;justify-content:center;font-weight:800}
    h1{margin:0;font-size:22px} .sub{color:#8a8a8e;font-size:13px;margin-top:2px}
    .meta{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:14px 0}
    .cell{background:#f5f5f3;border-radius:14px;padding:12px}
    .label{font-size:11px;font-weight:700;color:#a0a0a4;text-transform:uppercase}
    .value{font-size:13px;font-weight:600;margin-top:4px;text-transform:capitalize}
    .addr{border:1px solid #e5e5e5;border-radius:14px;padding:12px;margin:12px 0}
    table{width:100%;border-collapse:collapse;margin:12px 0} th,td{padding:8px 0;text-align:left;border-bottom:1px solid #e5e5e5;font-size:13px}
    th{color:#a0a0a4;font-size:11px;text-transform:uppercase}
    .totals p{display:flex;justify-content:space-between;margin:6px 0;font-size:13px}
    .grand{margin-top:16px;background:#171a18;color:#fff;border-radius:16px;padding:16px;display:flex;justify-content:space-between;align-items:center}
    .grand strong{font-size:22px}
    .pill{display:inline-block;background:#e6f7f5;color:#1f9a8c;border-radius:999px;padding:6px 12px;font-size:12px;font-weight:700}
    .muted{color:#8a8a8e}.note{background:#e6f7f5;border-radius:12px;padding:10px 12px}
    .thanks{text-align:center;color:#8a8a8e;margin-top:18px;font-size:13px}
  </style></head>
  <body><div class="sheet">
    <div class="brand"><div class="mark">H</div><div><h1>Hera Pharmacy</h1><div class="sub">Official order receipt</div></div></div>
    <div class="meta">
      <div class="cell"><div class="label">Date</div><div class="value">${new Date(detail.createdAt).toLocaleString()}</div></div>
      <div class="cell"><div class="label">Payment</div><div class="value">${detail.paymentLabel} · ${detail.paymentStatus}${detail.transactionId ? ` · ${detail.transactionId}` : ''}</div></div>
    </div>
    <div class="addr">
      <div class="label">${detail.deliveryType === 'pickup' ? 'Pickup' : 'Deliver to'}</div>
      ${recipient ? `<div class="value">${recipient}</div>` : ''}
      <div class="muted" style="margin-top:4px">${detail.addressLine || 'Store pickup'}</div>
    </div>
    ${splitNote}
    ${stores.map((row) => storeSectionHtml(row, currency.code)).join('')}
    <div class="grand"><span class="muted" style="color:rgba(255,255,255,.75)">Final total</span><strong>${fmt(combinedTotal)}</strong></div>
    <p class="thanks">Thank you for choosing Hera</p>
  </div></body></html>`
}

async function resolveCustomerAddressId(
  customerId: string,
  addressId?: string,
  db: DbClient = prisma,
) {
  if (addressId) {
    const match = await db.customerAddress.findFirst({
      where: { id: addressId, customerId },
      select: { id: true },
    })
    if (match) return match.id
  }
  const fallback = await db.customerAddress.findFirst({
    where: { customerId },
    orderBy: [{ isDefault: 'desc' }, { label: 'asc' }],
    select: { id: true },
  })
  return fallback?.id
}

type CheckoutPlanPromo = {
  promoId: string
  code: string
  discountByStore: Map<string, number>
  /** True only when the whole group discount maps to one real order redemption. */
  recordRedemption: boolean
}

type CheckoutPlanInput = {
  customerId: string
  deliveryType: DeliveryType
  items: { productId: string; quantity: number }[]
  promoCode?: string
  prescriptionNumber?: string
  addressId?: string
  /** Internal: run plan/can-create queries inside the checkout transaction. */
  db?: Prisma.TransactionClient
}

async function buildCheckoutPlan(input: CheckoutPlanInput) {
  const db: DbClient = input.db ?? prisma
  if (!input.items.length) throw new HttpError(400, 'Cart is empty', 'EMPTY_CART')
  const addressId =
    input.deliveryType === 'pickup'
      ? undefined
      : await resolveCustomerAddressId(input.customerId, input.addressId, db)
  if (input.deliveryType !== 'pickup' && !addressId) {
    throw new HttpError(400, 'Select a saved delivery address')
  }
  const products = await db.product.findMany({
    where: { id: { in: input.items.map((item) => item.productId) } },
    include: { store: true },
  })
  const byId = new Map(products.map((product) => [product.id, product]))
  const groups = new Map<string, { productId: string; quantity: number }[]>()
  for (const item of input.items) {
    const product = byId.get(item.productId)
    if (!product) throw new HttpError(400, 'A product in the cart was removed and cannot be ordered')
    const list = groups.get(product.storeId) ?? []
    list.push(item)
    groups.set(product.storeId, list)
  }

  const storeQuotes = await mapWithConcurrency(
    [...groups.entries()],
    3,
    async ([storeId, items]) => {
      try {
        // Promo validation/allocation happens once for the group below.
        const quoted = await quoteOrder({
          storeId,
          addressId,
          deliveryType: input.deliveryType,
          items,
          prescriptionNumber: input.prescriptionNumber,
          customerId: input.customerId,
          enforceRx: false,
          db: input.db,
        })
        return { ok: true as const, quoted }
      } catch (error) {
        return { ok: false as const, error }
      }
    },
  )
  const quotedStores = []
  for (const outcome of storeQuotes) {
    if (!outcome.ok) throw outcome.error
    quotedStores.push(outcome.quoted)
  }

  let planPromo: CheckoutPlanPromo | null = null
  if (input.promoCode?.trim()) {
    const code = input.promoCode.trim().toUpperCase()
    const promoCode = await db.promoCode.findUnique({ where: { code } })
    if (!promoCode) throw new HttpError(400, 'Promo code is not valid')
    if (input.db) await lockPromoUsage(input.db, promoCode.id)
    const allocation = allocateFixedPromoDiscount({
      discount: money(promoCode.discount),
      storeIds: promoCode.storeIds,
      stores: quotedStores.map((quoted) => ({
        storeId: quoted.store.id,
        subtotal: quoted.charges.productSubtotal,
      })),
    })
    if (allocation.eligibleStoreIds.length === 0) {
      // Preserve quoteOrder's restriction ordering (active/schedule before store).
      await assertPromoUsable(promoCode, {
        storeId: quotedStores[0]!.store.id,
        customerId: input.customerId,
        db,
      })
      throw new HttpError(400, 'This promo is not available at this store', 'PROMO_STORE')
    }
    // Schedule and usage limits are enforced once for the whole group.
    await assertPromoUsable(promoCode, {
      customerId: input.customerId,
      db,
    })
    if (promoGroupRedemptionBlocked(promoCode, allocation)) {
      // A usage-limited promo cannot be safely discounted across several
      // orders because one group use cannot be recorded in PromoRedemption
      // (required orderId FK, no checkoutGroupId). Fail closed rather than
      // double-counting per sub-order or silently bypassing the limit.
      throw new HttpError(
        409,
        'This promo cannot be applied to a cart split across multiple pharmacies because its usage limit cannot be recorded. Remove the promo or order from a single pharmacy.',
        'PROMO_SPLIT_REDEMPTION_UNSUPPORTED',
      )
    }
    // For an unlimited promo whose discount spans several orders, apply the
    // allocation but do not fake/duplicate PromoRedemptions; group-level
    // redemption persistence remains blocked on the schema constraint.
    planPromo = {
      promoId: promoCode.id,
      code: promoCode.code,
      discountByStore: new Map(
        allocation.allocations.map((row) => [row.storeId, row.discount]),
      ),
      recordRedemption: planPromoRedemption(allocation).kind === 'order',
    }
  }

  const storePlans = quotedStores.map((quoted) => {
    const discount = planPromo
      ? (planPromo.discountByStore.get(quoted.store.id) ?? 0)
      : 0
    const total = applyFixedDiscount(quoted.charges.total, discount)
    return {
      storeId: quoted.store.id,
      storeName: quoted.store.name,
      storeAddress: quoted.store.address,
      items: quoted.lines.map((line) => ({
        productId: line.product.id,
        name: line.product.name,
        sku: line.product.sku,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        lineTotal: line.lineTotal,
      })),
      ...quoted.charges,
      discount,
      total,
      promoCode: discount > 0 && planPromo ? planPromo.code : null,
      etaMinutes: input.deliveryType === 'express' ? 30 : input.deliveryType === 'pickup' ? 20 : 60,
    }
  })

  const combinedTotalMini = storePlans.reduce(
    (sum, plan) => sum + Math.round(plan.total * 100),
    0,
  )
  const combinedTotal = combinedTotalMini / 100
  return {
    split: storePlans.length > 1,
    stores: storePlans,
    combinedTotal,
    message:
      storePlans.length > 1
        ? 'Your cart ships from more than one pharmacy. Confirm the split to place both orders together.'
        : null,
    promo: planPromo,
  }
}

export async function planCheckoutSplit(input: CheckoutPlanInput) {
  const { split, stores, combinedTotal, message } = await buildCheckoutPlan(input)
  return { split, stores, combinedTotal, message }
}

const checkoutReplayInclude = {
  orders: {
    include: {
      items: true,
      charges: true,
      store: true,
      rider: true,
      paymentTransaction: true,
    },
  },
  paymentTransaction: true,
} satisfies Prisma.CheckoutGroupInclude

type CheckoutReplayGroup = Prisma.CheckoutGroupGetPayload<{
  include: typeof checkoutReplayInclude
}>

function findCheckoutGroupByKey(idempotencyKey: string) {
  return prisma.checkoutGroup.findUnique({
    where: { idempotencyKey },
    include: checkoutReplayInclude,
  })
}

function mapReusedCheckout(group: CheckoutReplayGroup) {
  return {
    checkoutGroupId: group.id,
    orders: group.orders,
    combinedTotal:
      Math.round(group.orders.reduce((sum, order) => sum + money(order.total), 0) * 100) / 100,
    reused: true,
    paymentTransaction: group.paymentTransaction,
  }
}

export async function placeMultiStoreCheckout(input: {
  customerId: string
  customerEmail?: string
  idempotencyKey: string
  deliveryType: DeliveryType
  paymentLabel: string
  paymentStatus?: 'paid' | 'unpaid'
  paymentTransactionId?: string
  recipientName: string
  recipientPhone: string
  addressLine: string
  addressId?: string
  addressJson?: Prisma.InputJsonValue
  items: { productId: string; quantity: number }[]
  promoCode?: string
  prescriptionNumber?: string
  confirmSplit?: boolean
}) {
  const existing = await findCheckoutGroupByKey(input.idempotencyKey)
  if (existing) {
    // Idempotency keys are global in storage, so replay must be owner-scoped.
    assertCheckoutReplayOwner(existing, input.customerId)
    return mapReusedCheckout(existing)
  }

  const replayExisting = async () => {
    const group = await findCheckoutGroupByKey(input.idempotencyKey).catch(() => null)
    if (!group) return null
    assertCheckoutReplayOwner(group, input.customerId)
    return mapReusedCheckout(group)
  }

  const addressId =
    input.deliveryType === 'pickup'
      ? undefined
      : await resolveCustomerAddressId(input.customerId, input.addressId)

  const plan = await planCheckoutSplit({
    customerId: input.customerId,
    deliveryType: input.deliveryType,
    items: input.items,
    promoCode: input.promoCode,
    prescriptionNumber: input.prescriptionNumber,
    addressId,
  })
  if (plan.split && !input.confirmSplit) {
    throw new HttpError(409, plan.message || 'Confirm the multi-store split before placing orders', 'CONFIRM_SPLIT')
  }
  if (input.deliveryType !== 'pickup' && !input.addressLine.trim()) {
    throw new HttpError(400, 'Add a delivery address')
  }
  if (!input.recipientName.trim() || !input.recipientPhone.trim()) {
    throw new HttpError(400, 'Add recipient name and phone number')
  }

  const isCod =
    /cash on delivery|^cod$/i.test(input.paymentLabel) || input.paymentStatus === 'unpaid'
  let paymentLabel = input.paymentLabel
  let paymentStatus: 'paid' | 'unpaid' = isCod ? 'unpaid' : input.paymentStatus === 'unpaid' ? 'unpaid' : 'paid'
  let paymentTransactionId: string | undefined
  let claimedPaymentAmount: number | null = null

  if (input.paymentTransactionId) {
    let claimed: Awaited<ReturnType<typeof claimPaymentForCheckout>>
    try {
      claimed = await claimPaymentForCheckout({
        customerId: input.customerId,
        paymentTransactionId: input.paymentTransactionId,
        expectedAmount: plan.combinedTotal,
        paymentLabel: input.paymentLabel,
      })
    } catch (error) {
      // A parallel retry with the same idempotency key may have committed the
      // checkout and consumed the payment first; replay that group.
      const replay = await replayExisting()
      if (replay) return replay
      throw error
    }
    paymentTransactionId = claimed.txn.id
    claimedPaymentAmount = money(claimed.txn.amount)
    paymentLabel = claimed.paymentLabel
    paymentStatus = 'paid'
  }

  const afterCommit: Array<() => Promise<void>> = []
  let result: { groupId: string; orders: Awaited<ReturnType<typeof placeOrder>>[] }
  try {
    result = await prisma.$transaction(async (tx) => {
      const group = await tx.checkoutGroup.create({
        data: {
          customerId: input.customerId,
          idempotencyKey: input.idempotencyKey,
          deliveryType: input.deliveryType,
          paymentLabel,
          paymentTransactionId,
          recipientName: input.recipientName.trim(),
          recipientPhone: input.recipientPhone.trim(),
          addressLine: input.addressLine,
          addressJson: input.addressJson,
        },
      })
      // Re-quote and re-allocate inside the transaction so the order totals
      // match the authoritative promo validation/usage check under lock.
      const freshPlan = await buildCheckoutPlan({
        customerId: input.customerId,
        deliveryType: input.deliveryType,
        items: input.items,
        promoCode: input.promoCode,
        prescriptionNumber: input.prescriptionNumber,
        addressId,
        db: tx,
      })
      const orders: Awaited<ReturnType<typeof placeOrder>>[] = []
      // Reserve one rider for the whole delivery when capacity permits.
      // If no rider can carry the group, leave every parcel unassigned for dispatch.
      let assignedRider: Awaited<ReturnType<typeof findAssignedRiderForStore>> = null
      if (input.deliveryType !== 'pickup') {
        const preferred = await findAssignedRiderForStore(freshPlan.stores[0]!.storeId)
        const candidates = await listAvailableNetworkRiders()
        const eligible = candidates.filter((r) => r.activeOrderCount + freshPlan.stores.length <= riderOrderCapacity())
        const candidate = eligible.find((r) => r.id === preferred?.id) ?? eligible[0]
        if (candidate) {
          const rider = await lockAvailableRider(tx, candidate.id)
          const active = await tx.order.count({ where: { riderId: candidate.id, deliveryType: { not: 'pickup' },
            status: { in: ['placed', 'preparing', 'ready_for_pickup', 'collected', 'out_for_delivery'] } } })
          if (rider && active + freshPlan.stores.length <= riderOrderCapacity()) assignedRider = rider
        }
      }
      for (const storePlan of freshPlan.stores) {
        const allocatedDiscount = freshPlan.promo
          ? (freshPlan.promo.discountByStore.get(storePlan.storeId) ?? 0)
          : 0
        orders.push(await placeOrder({
          customerId: input.customerId,
          customerEmail: input.customerEmail,
          storeId: storePlan.storeId,
          addressId,
          deliveryType: input.deliveryType,
          paymentLabel,
          paymentStatus,
          paymentTransactionId,
          addressLine: input.addressLine,
          recipientName: input.recipientName,
          recipientPhone: input.recipientPhone,
          addressJson: input.addressJson,
          checkoutGroupId: group.id,
          items: storePlan.items.map((item) => ({ productId: item.productId, quantity: item.quantity })),
          promoOverride:
            freshPlan.promo && Math.round(allocatedDiscount * 100) > 0
              ? {
                  promoId: freshPlan.promo.promoId,
                  code: freshPlan.promo.code,
                  discount: allocatedDiscount,
                  recordRedemption: freshPlan.promo.recordRedemption,
                }
              : undefined,
          prescriptionNumber: input.prescriptionNumber,
        }, { tx, afterCommit, assignedRider }))
      }
      if (paymentTransactionId) {
        if (claimedPaymentAmount != null) {
          const actualCombinedTotal =
            Math.round(orders.reduce((sum, order) => sum + money(order.total), 0) * 100) / 100
          assertPaymentAmountMatches(claimedPaymentAmount, actualCombinedTotal)
        }
        await tx.paymentTransaction.update({
          where: { id: paymentTransactionId }, data: { orderNumber: orders[0]?.number ?? '' },
        })
      }
      return { groupId: group.id, orders }
    }, { maxWait: 10000, timeout: 60000 })
  } catch (error) {
    if (paymentTransactionId) await releasePaymentClaim(paymentTransactionId).catch(() => undefined)
    if (isUniqueConstraintViolation(error)) {
      // Concurrent duplicate checkouts collide on CheckoutGroup.idempotencyKey;
      // return the winner's committed group instead of failing the retry.
      const replay = await replayExisting()
      if (replay) return replay
    }
    throw error
  }

  // A notification failure must not turn a committed checkout into a failed order.
  await Promise.allSettled(afterCommit.map((notify) => notify()))
  const { groupId, orders } = result

  const paymentTransaction = paymentTransactionId
    ? await prisma.paymentTransaction.findUnique({ where: { id: paymentTransactionId } })
    : null

  return {
    checkoutGroupId: groupId,
    orders,
    combinedTotal: Math.round(orders.reduce((sum, order) => sum + money(order.total), 0) * 100) / 100,
    reused: false,
    paymentTransaction,
  }
}

export type Tx = Prisma.TransactionClient

