import {
  createConcurrencyLimiter,
  createInFlightDeduplicator,
  createTtlCache,
} from './asyncUtils.js'

export interface GeocodedPlace {
  displayName: string
  street: string
  subCity: string
  city: string
  state: string
  country: string
  postalCode: string
  latitude: number
  longitude: number
}

interface NominatimAddress {
  house_number?: string
  road?: string
  pedestrian?: string
  building?: string
  suburb?: string
  neighbourhood?: string
  quarter?: string
  borough?: string
  city_district?: string
  district?: string
  town?: string
  city?: string
  village?: string
  municipality?: string
  county?: string
  state_district?: string
  state?: string
  region?: string
  country?: string
  postcode?: string
}

interface NominatimItem {
  display_name?: string
  lat?: string
  lon?: string
  address?: NominatimAddress
}

export type GeocoderFailureReason = 'http' | 'network' | 'timeout' | 'invalid_response'

/** Raised when the upstream geocoder could not answer; distinct from a genuine no-match. */
export class GeocoderUnavailableError extends Error {
  readonly code = 'GEOCODER_UNAVAILABLE'

  constructor(readonly reason: GeocoderFailureReason) {
    super(`Geocoder unavailable: ${reason}`)
    this.name = 'GeocoderUnavailableError'
  }
}

const NOMINATIM_BASE = (process.env.GEOCODER_BASE_URL || 'https://nominatim.openstreetmap.org').replace(/\/+$/, '')
const HEADERS = {
  Accept: 'application/json',
  'Accept-Language': 'en',
  'User-Agent': 'HeraPharmacyApp/1.0 (delivery-geocoder)',
}

const GEOCODER_REQUEST_TIMEOUT_MS = 7000
const GEOCODER_STRUCTURED_BUDGET_MS = 8000
const GEOCODER_MAX_CONCURRENT = 2
const GEOCODER_CACHE_TTL_MS = 24 * 60 * 60 * 1000
const GEOCODER_CACHE_MAX_ENTRIES = 500

const searchCache = createTtlCache<GeocodedPlace[]>({
  maxEntries: GEOCODER_CACHE_MAX_ENTRIES,
  ttlMs: GEOCODER_CACHE_TTL_MS,
})
const reverseCache = createTtlCache<GeocodedPlace>({
  maxEntries: GEOCODER_CACHE_MAX_ENTRIES,
  ttlMs: GEOCODER_CACHE_TTL_MS,
})
const structuredCache = createTtlCache<GeocodedPlace>({
  maxEntries: GEOCODER_CACHE_MAX_ENTRIES,
  ttlMs: GEOCODER_CACHE_TTL_MS,
})
const searchInFlight = createInFlightDeduplicator<GeocodedPlace[]>()
const reverseInFlight = createInFlightDeduplicator<GeocodedPlace | null>()
const structuredInFlight = createInFlightDeduplicator<GeocodedPlace | null>()
const nominatimLimiter = createConcurrencyLimiter(GEOCODER_MAX_CONCURRENT)

export function __resetGeocodeCachesForTests() {
  searchCache.clear()
  reverseCache.clear()
  structuredCache.clear()
  searchInFlight.clear()
  reverseInFlight.clear()
  structuredInFlight.clear()
}

function clonePlace(place: GeocodedPlace): GeocodedPlace {
  return { ...place }
}

function clonePlaces(places: GeocodedPlace[]): GeocodedPlace[] {
  return places.map(clonePlace)
}

function nominatimUrl(pathAndQuery: string) {
  const joiner = pathAndQuery.includes('?') ? '&' : '?'
  return `${NOMINATIM_BASE}${pathAndQuery}${joiner}accept-language=en`
}

function fetchNominatim(url: string, timeoutMs: number) {
  return nominatimLimiter(() =>
    fetch(url, {
      signal: AbortSignal.timeout(Math.max(1, timeoutMs)),
      headers: HEADERS,
    }),
  )
}

function fetchFailureReason(error: unknown): GeocoderFailureReason {
  if (error instanceof Error) {
    const name = error.name.toLowerCase()
    const message = error.message.toLowerCase()
    if (
      name === 'timeouterror' ||
      name === 'aborterror' ||
      message.includes('timeout') ||
      message.includes('timed out') ||
      message.includes('aborted')
    ) {
      return 'timeout'
    }
  }
  return 'network'
}

async function fetchNominatimResponse(url: string, timeoutMs: number): Promise<Response> {
  let response: Response
  try {
    response = await fetchNominatim(url, timeoutMs)
  } catch (error) {
    throw new GeocoderUnavailableError(fetchFailureReason(error))
  }
  if (!response.ok) {
    throw new GeocoderUnavailableError('http')
  }
  return response
}

async function readNominatimJson(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    throw new GeocoderUnavailableError('invalid_response')
  }
}

function mapNominatim(item: NominatimItem): GeocodedPlace | null {
  const lat = Number(item.lat)
  const lng = Number(item.lon)
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null

  const addr = item.address ?? {}
  const streetParts = [addr.house_number, addr.road || addr.pedestrian || addr.building].filter(Boolean)
  const street = streetParts.join(' ').trim()
  const subCity = (
    addr.suburb ||
    addr.neighbourhood ||
    addr.quarter ||
    addr.borough ||
    addr.city_district ||
    addr.district ||
    ''
  ).trim()
  // Prefer real city/town; for Pakistan Nominatim often puts the city in county / state_district.
  const city = (
    addr.city ||
    addr.town ||
    addr.village ||
    addr.municipality ||
    addr.county ||
    addr.state_district ||
    ''
  ).trim()
  const state = (addr.state || addr.region || '').trim()
  const country = (addr.country || '').trim()
  const postalCode = (addr.postcode || '').trim()

  const fallbackLine = [street, subCity, city, state, postalCode, country].filter(Boolean).join(', ')
  return {
    displayName: item.display_name || fallbackLine,
    street,
    subCity,
    city,
    state,
    country,
    postalCode,
    latitude: Math.round(lat * 1_000_000) / 1_000_000,
    longitude: Math.round(lng * 1_000_000) / 1_000_000,
  }
}

export function formatAddressLine(parts: {
  street?: string
  subCity?: string
  city?: string
  state?: string
  postalCode?: string
  country?: string
  fallback?: string
}) {
  const composed = [
    parts.street?.trim(),
    parts.subCity?.trim(),
    parts.city?.trim(),
    parts.state?.trim(),
    parts.postalCode?.trim(),
    parts.country?.trim(),
  ]
    .filter(Boolean)
    .join(', ')
  return composed || (parts.fallback?.trim() ?? '')
}

export async function searchPlaces(
  query: string,
  limit = 6,
  options?: { countryCodes?: string; timeoutMs?: number },
): Promise<GeocodedPlace[]> {
  const q = query.trim()
  if (q.length < 2) return []

  const requestedCountry = options?.countryCodes?.trim().toLowerCase()
  if (requestedCountry && requestedCountry !== 'pk') return []

  const effectiveLimit = Math.min(limit, 10)
  const timeoutMs = Math.max(
    1,
    Math.min(options?.timeoutMs ?? GEOCODER_REQUEST_TIMEOUT_MS, GEOCODER_REQUEST_TIMEOUT_MS),
  )
  const cacheKey = `${q.toLowerCase()}|${effectiveLimit}|pk`
  const cached = searchCache.get(cacheKey)
  if (cached) return clonePlaces(cached)

  return searchInFlight.run(`${cacheKey}|${timeoutMs}`, async () => {
    const country = '&countrycodes=pk'
    const url = nominatimUrl(
      `/search?format=jsonv2&addressdetails=1&limit=${effectiveLimit}&q=${encodeURIComponent(q)}${country}`,
    )
    const response = await fetchNominatimResponse(url, timeoutMs)
    const payload = await readNominatimJson(response)
    if (!Array.isArray(payload)) {
      throw new GeocoderUnavailableError('invalid_response')
    }
    const items = payload as NominatimItem[]
    const results = items
      .map((item) => (item && typeof item === 'object' ? mapNominatim(item) : null))
      .filter((place): place is GeocodedPlace => Boolean(place))
    if (items.length > 0 && results.length === 0) {
      throw new GeocoderUnavailableError('invalid_response')
    }
    if (results.length > 0) searchCache.set(cacheKey, results)
    return clonePlaces(results)
  })
}

export async function reverseGeocode(lat: number, lng: number): Promise<GeocodedPlace | null> {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
  const cacheKey = `${lat},${lng}`
  const cached = reverseCache.get(cacheKey)
  if (cached) return clonePlace(cached)

  return reverseInFlight.run(cacheKey, async () => {
    const url = nominatimUrl(
      `/reverse?format=jsonv2&addressdetails=1&lat=${encodeURIComponent(String(lat))}&lon=${encodeURIComponent(String(lng))}`,
    )
    const response = await fetchNominatimResponse(url, GEOCODER_REQUEST_TIMEOUT_MS)
    const payload = await readNominatimJson(response)
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new GeocoderUnavailableError('invalid_response')
    }
    const item = payload as NominatimItem & { error?: unknown }
    if (item.error) return null
    const place = mapNominatim(item)
    if (!place) {
      throw new GeocoderUnavailableError('invalid_response')
    }
    reverseCache.set(cacheKey, place)
    return clonePlace(place)
  })
}

function resolveCountryCodes(country?: string): 'pk' | null {
  const value = String(country ?? '').trim().toLowerCase()
  if (!value) return 'pk'
  if (['pk', 'pak', 'pakistan'].includes(value) || value.includes('pakistan')) return 'pk'
  return null
}

function normalizeKeyPart(value?: string) {
  return String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
}

export async function geocodeStructuredAddress(parts: {
  street?: string
  subCity?: string
  city?: string
  state?: string
  postalCode?: string
  country?: string
  line?: string
}): Promise<GeocodedPlace | null> {
  const countryCodes = resolveCountryCodes(parts.country)
  if (!countryCodes) return null

  const cacheKey = [
    parts.street,
    parts.subCity,
    parts.city,
    parts.state,
    parts.postalCode,
    parts.country,
    parts.line,
  ]
    .map(normalizeKeyPart)
    .join('|')
  const cached = structuredCache.get(cacheKey)
  if (cached) return clonePlace(cached)

  const biasedLine =
    countryCodes === 'pk' && parts.line && !/pakistan|karachi|lahore|islamabad/i.test(parts.line)
      ? `${parts.line}, Pakistan`
      : parts.line?.trim() ?? ''
  const queries = [
    formatAddressLine({ ...parts, country: parts.country || (countryCodes === 'pk' ? 'Pakistan' : parts.country) }),
    [parts.subCity, parts.city, parts.state, parts.country || (countryCodes === 'pk' ? 'Pakistan' : '')]
      .filter(Boolean)
      .join(', '),
    [parts.city, parts.country || (countryCodes === 'pk' ? 'Pakistan' : '')].filter(Boolean).join(', '),
    biasedLine,
  ].filter((q, idx, arr) => q.length >= 2 && arr.indexOf(q) === idx)

  return structuredInFlight.run(cacheKey, async () => {
    const deadline = Date.now() + GEOCODER_STRUCTURED_BUDGET_MS
    let upstreamFailure: GeocoderUnavailableError | null = null
    for (const query of queries) {
      const remainingMs = deadline - Date.now()
      if (remainingMs <= 0) {
        upstreamFailure ??= new GeocoderUnavailableError('timeout')
        break
      }
      let results: GeocodedPlace[]
      try {
        results = await searchPlaces(query, 1, {
          countryCodes,
          timeoutMs: Math.min(GEOCODER_REQUEST_TIMEOUT_MS, remainingMs),
        })
      } catch (error) {
        if (error instanceof GeocoderUnavailableError) {
          upstreamFailure = error
          continue
        }
        throw error
      }
      if (results.length > 0) {
        const place = clonePlace(results[0]!)
        structuredCache.set(cacheKey, place)
        return clonePlace(place)
      }
    }
    if (upstreamFailure) throw upstreamFailure
    return null
  })
}
