import { validateDeliveryCity } from '../domain/deliveryArea.js'
import { isPakistanCoordinate } from '../domain/pakistanLocation.js'
import { prisma } from '../lib/prisma.js'
import { mapWithConcurrency } from './asyncUtils.js'
import { getDeliveryDistanceKm } from './distance.js'
import { formatAddressLine } from './geocode.js'
import { getDeliveryRadiusKm } from './mobileConfig.js'

export type AvailableStoreContext = {
  customerId?: string
  addressId?: string
  latitude?: number | null
  longitude?: number | null
  city?: string | null
  country?: string | null
  line?: string | null
}

type DeliveryCandidateStore = {
  id: string
  name: string
  address: string
  city: string | null
  country: string | null
  mapLat: number | null
  mapLng: number | null
}

const MISSING_COORDS_REASON =
  'Outside delivery area: confirm a map pin for your delivery address.'

/**
 * Pure delivery-range decision used by catalog browse listing.
 * Out-of-range stores stay visible with available=false so "open" status
 * (Admin isOpen / orderEligible) is not confused with delivery reachability.
 */
export function decideStoreDeliveryAvailability(input: {
  storeName: string
  storeCity?: string | null
  storeAddress?: string | null
  storeCountry?: string | null
  deliveryRadiusKm?: number | null
  customerCountry?: string | null
  distanceKm: number | null
}): { available: boolean; maxDistanceKm: number; reason?: string } {
  const area = validateDeliveryCity({
    storeName: input.storeName,
    storeCity: input.storeCity,
    storeAddress: input.storeAddress,
    storeCountry: input.storeCountry,
    deliveryRadiusKm: input.deliveryRadiusKm,
    customerCountry: input.customerCountry,
    distanceKm: input.distanceKm,
  })

  return {
    available: area.allowed,
    maxDistanceKm: area.maxDistanceKm,
    reason: area.allowed ? undefined : area.reason || 'Outside delivery area',
  }
}

async function resolveCustomerLocation(input: AvailableStoreContext) {
  if (input.addressId && input.customerId) {
    const address = await prisma.customerAddress.findFirst({
      where: { id: input.addressId, customerId: input.customerId },
    })
    if (address) {
      return {
        latitude: address.latitude,
        longitude: address.longitude,
        city: address.city || null,
        country: address.country || null,
        line: formatAddressLine({
          street: address.street,
          subCity: address.subCity,
          city: address.city,
          state: address.state,
          postalCode: address.postalCode,
          country: address.country,
          fallback: address.line,
        }),
      }
    }
    // A specific selected address id that cannot be resolved must fail closed,
    // never silently fall back to another saved address or device coords.
    return {
      latitude: null,
      longitude: null,
      city: null,
      country: null,
      line: null,
    }
  }

  if (
    !input.addressId &&
    input.customerId &&
    (input.latitude == null || input.longitude == null)
  ) {
    const fallback = await prisma.customerAddress.findFirst({
      where: { customerId: input.customerId },
      orderBy: [{ isDefault: 'desc' }, { id: 'asc' }],
    })
    if (fallback) {
      return {
        latitude: fallback.latitude,
        longitude: fallback.longitude,
        city: fallback.city || null,
        country: fallback.country || null,
        line: formatAddressLine({
          street: fallback.street,
          subCity: fallback.subCity,
          city: fallback.city,
          state: fallback.state,
          postalCode: fallback.postalCode,
          country: fallback.country,
          fallback: fallback.line,
        }),
      }
    }
  }

  return {
    latitude: input.latitude ?? null,
    longitude: input.longitude ?? null,
    city: input.city ?? null,
    country: input.country ?? null,
    line: input.line ?? null,
  }
}

export async function filterStoresAvailableToCustomer<T extends DeliveryCandidateStore>(
  stores: T[],
  input: AvailableStoreContext,
): Promise<
  Array<
    T & {
      deliveryDistanceKm: number | null
      available: boolean
      reason: string | null
    }
  >
> {
  const deliveryRadiusKm = await getDeliveryRadiusKm()
  const location = await resolveCustomerLocation(input)
  const hasValidCustomerCoords = isPakistanCoordinate(
    location.latitude,
    location.longitude,
  )

  // Without a verifiable delivery location every store stays browsable but
  // fails closed for delivery eligibility.
  if (!hasValidCustomerCoords) {
    return stores
      .map((store) => ({
        ...store,
        deliveryDistanceKm: null,
        available: false,
        reason: MISSING_COORDS_REASON,
      }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  const results = await mapWithConcurrency(stores, 4, async (store) => {
    let distanceKm: number | null = null
    const hasValidStoreCoords = isPakistanCoordinate(store.mapLat, store.mapLng)

    if (hasValidStoreCoords) {
      try {
        distanceKm = await getDeliveryDistanceKm({
          fromLat: store.mapLat!,
          fromLng: store.mapLng!,
          toLat: location.latitude!,
          toLng: location.longitude!,
        })
      } catch {
        distanceKm = null
      }
    }

    const decision = decideStoreDeliveryAvailability({
      storeName: store.name,
      storeCity: store.city,
      storeAddress: store.address,
      storeCountry: store.country,
      deliveryRadiusKm,
      customerCountry: location.country,
      distanceKm,
    })

    return {
      ...store,
      deliveryDistanceKm: distanceKm,
      available: decision.available,
      reason: decision.available ? null : decision.reason || 'Outside delivery area',
    }
  })

  return results.sort((a, b) => {
    // Deliverable stores first, then nearest, then name.
    if (a.available !== b.available) return a.available ? -1 : 1
    const da = a.deliveryDistanceKm ?? Number.POSITIVE_INFINITY
    const db = b.deliveryDistanceKm ?? Number.POSITIVE_INFINITY
    if (da !== db) return da - db
    return a.name.localeCompare(b.name)
  })
}
