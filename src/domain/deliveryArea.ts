import { env } from '../env.js'

/**
 * Single default/maximum platform delivery radius in kilometres. Eligibility
 * uses only the Admin-configured platform radius and actual GPS distance.
 */
export const DELIVERY_RADIUS_KM = 1825
export const DEFAULT_MAX_DELIVERY_DISTANCE_KM = DELIVERY_RADIUS_KM
/** Production defaults to on; set ENFORCE_OUT_OF_CITY=false to disable. Non-prod needs true/1. */
export const ENFORCE_OUT_OF_CITY_BLOCK = env.enforceOutOfCity

export function isValidDeliveryRadiusKm(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= DELIVERY_RADIUS_KM
  )
}

/** Stored legacy/missing/invalid radius values normalize to the 1825 km default. */
export function normalizeDeliveryRadiusKm(value: unknown): number {
  return isValidDeliveryRadiusKm(value) ? value : DELIVERY_RADIUS_KM
}

/**
 * Legacy per-store radius display helper, kept only for Admin payload
 * compatibility. Delivery eligibility never reads per-store radii.
 */
export function resolveEffectiveMaxDeliveryKm(configured?: number | null): number {
  if (
    configured == null ||
    typeof configured !== 'number' ||
    !Number.isFinite(configured) ||
    configured <= 0
  ) {
    return DEFAULT_MAX_DELIVERY_DISTANCE_KM
  }
  return Math.min(configured, DELIVERY_RADIUS_KM)
}

export function normalizePlaceName(value?: string | null): string {
  return String(value ?? '')
    .toLowerCase()
    .replace(/\./g, ' ')
    .replace(/\bcity of\b/g, ' ')
    .replace(/\bcity\b/g, ' ')
    .replace(/\bmetropolitan\b/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function normalizeCountryName(value?: string | null): string {
  const normalized = normalizePlaceName(value)
  return normalized === 'pk' ? 'pakistan' : normalized
}

export function extractCityFromAddress(address?: string | null): string {
  const parts = String(address ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
  if (parts.length >= 2) {
    return parts[1].replace(/\d+/g, '').trim()
  }
  return ''
}

export function resolveStoreCity(store: { city?: string | null; address?: string | null }): string {
  const explicit = String(store.city ?? '').trim()
  if (explicit) return explicit
  return extractCityFromAddress(store.address)
}

/**
 * Platform delivery eligibility: Pakistan-only, GPS-distance-only, using the
 * configured platform radius. Legacy city lists, city text, metro and
 * per-store radii are intentionally ignored. Missing/invalid distance fails
 * closed; a distance exactly equal to the configured radius stays eligible.
 */
export function validateDeliveryCity(input: {
  storeName: string
  storeCity?: string | null
  storeAddress?: string | null
  storeCountry?: string | null
  /** Platform-wide radius resolved from Setting.mobileConfig per request. */
  deliveryRadiusKm?: number | null
  customerCountry?: string | null
  distanceKm?: number | null
}): { allowed: boolean; reason?: string; storeCity: string; maxDistanceKm: number } {
  const storeCity = resolveStoreCity({ city: input.storeCity, address: input.storeAddress })
  const maxDistanceKm = normalizeDeliveryRadiusKm(input.deliveryRadiusKm)

  const normStoreCountry = normalizeCountryName(input.storeCountry)
  const normCustomerCountry = normalizeCountryName(input.customerCountry)
  if (
    (normStoreCountry && normStoreCountry !== 'pakistan') ||
    (normCustomerCountry && normCustomerCountry !== 'pakistan')
  ) {
    return {
      allowed: false,
      storeCity,
      maxDistanceKm,
      reason: 'Delivery is only available within Pakistan.',
    }
  }

  const distanceKm = input.distanceKm
  if (
    typeof distanceKm !== 'number' ||
    !Number.isFinite(distanceKm) ||
    distanceKm < 0
  ) {
    return {
      allowed: false,
      storeCity,
      maxDistanceKm,
      reason: `Outside delivery area: we could not verify the distance to ${input.storeName} because map coordinates are missing or invalid for the pharmacy or delivery address.`,
    }
  }

  if (distanceKm > maxDistanceKm) {
    return {
      allowed: false,
      storeCity,
      maxDistanceKm,
      reason: `Sorry, this address is ${distanceKm.toFixed(1)} km away, outside ${input.storeName}'s ${maxDistanceKm} km delivery area.`,
    }
  }

  return { allowed: true, storeCity, maxDistanceKm }
}
