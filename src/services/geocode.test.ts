import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  __resetGeocodeCachesForTests,
  GeocoderUnavailableError,
  geocodeStructuredAddress,
  reverseGeocode,
  searchPlaces,
} from './geocode.js'

const SAMPLE_ITEM = {
  display_name: 'Shahrah-e-Faisal, Karachi, Sindh, Pakistan',
  lat: '24.8607',
  lon: '67.0011',
  address: {
    road: 'Shahrah-e-Faisal',
    suburb: 'Clifton',
    city: 'Karachi',
    state: 'Sindh',
    country: 'Pakistan',
    postcode: '75600',
  },
}

const ADDRESS_PARTS = {
  street: 'House 1, Shahrah-e-Faisal',
  subCity: 'Clifton',
  city: 'Karachi',
  state: 'Sindh',
  country: 'Pakistan',
  line: 'House 1, Shahrah-e-Faisal, Clifton, Karachi',
}

function jsonResponse(payload: unknown) {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

describe('geocodeStructuredAddress', () => {
  it('caches a resolved address and returns defensive copies', async (t) => {
    __resetGeocodeCachesForTests()
    let calls = 0
    t.mock.method(globalThis, 'fetch', async () => {
      calls += 1
      return jsonResponse([SAMPLE_ITEM])
    })

    const first = await geocodeStructuredAddress(ADDRESS_PARTS)
    assert.ok(first)
    assert.equal(first.city, 'Karachi')
    assert.equal(first.latitude, 24.8607)
    first.city = 'Mutated'

    const second = await geocodeStructuredAddress(ADDRESS_PARTS)
    assert.ok(second)
    assert.equal(second.city, 'Karachi')
    assert.equal(calls, 1)
  })

  it('keeps the ordered query fallback and caches the first successful match', async (t) => {
    __resetGeocodeCachesForTests()
    const queries: string[] = []
    t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
      queries.push(new URL(String(input)).searchParams.get('q') ?? '')
      if (queries.length === 1) return jsonResponse([])
      return jsonResponse([SAMPLE_ITEM])
    })

    const first = await geocodeStructuredAddress(ADDRESS_PARTS)
    assert.ok(first)
    assert.equal(queries.length, 2)
    assert.match(queries[0] ?? '', /House 1, Shahrah-e-Faisal/)
    assert.match(queries[1] ?? '', /Clifton, Karachi/)
    assert.equal(await geocodeStructuredAddress(ADDRESS_PARTS).then((value) => value?.city), 'Karachi')
    assert.equal(queries.length, 2)
  })

  it('deduplicates concurrent structured geocode requests while in flight', async (t) => {
    __resetGeocodeCachesForTests()
    let calls = 0
    let resolveFetch: ((response: Response) => void) | undefined
    t.mock.method(globalThis, 'fetch', () => {
      calls += 1
      return new Promise<Response>((resolve) => {
        resolveFetch = resolve
      })
    })

    const pending = Promise.all([
      geocodeStructuredAddress(ADDRESS_PARTS),
      geocodeStructuredAddress(ADDRESS_PARTS),
    ])
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(calls, 1)
    assert.ok(resolveFetch)
    resolveFetch(jsonResponse([SAMPLE_ITEM]))
    const [first, second] = await pending
    assert.equal(first?.longitude, 67.0011)
    assert.equal(second?.longitude, 67.0011)
  })
})

describe('searchPlaces and reverseGeocode caching', () => {
  it('caches place search results and returns copies', async (t) => {
    __resetGeocodeCachesForTests()
    let calls = 0
    t.mock.method(globalThis, 'fetch', async () => {
      calls += 1
      return jsonResponse([SAMPLE_ITEM])
    })

    const first = await searchPlaces('Clifton Karachi', 2)
    assert.equal(first.length, 1)
    assert.equal(first[0]?.city, 'Karachi')
    first[0]!.city = 'Changed'

    const second = await searchPlaces('Clifton Karachi', 2)
    assert.equal(second[0]?.city, 'Karachi')
    assert.equal(calls, 1)
  })

  it('caches reverse geocode results', async (t) => {
    __resetGeocodeCachesForTests()
    let calls = 0
    t.mock.method(globalThis, 'fetch', async () => {
      calls += 1
      return jsonResponse(SAMPLE_ITEM)
    })

    const first = await reverseGeocode(24.8607, 67.0011)
    const second = await reverseGeocode(24.8607, 67.0011)
    assert.equal(first?.displayName, SAMPLE_ITEM.display_name)
    assert.equal(second?.displayName, SAMPLE_ITEM.display_name)
    assert.equal(calls, 1)
  })

  it('returns an empty list for a genuine upstream no-match response', async (t) => {
    __resetGeocodeCachesForTests()
    t.mock.method(globalThis, 'fetch', async () => jsonResponse([]))

    assert.deepEqual(await searchPlaces('Nowhere Area Karachi', 2), [])
  })

  it('throws a typed error for search HTTP failures and does not cache the failure', async (t) => {
    __resetGeocodeCachesForTests()
    let calls = 0
    t.mock.method(globalThis, 'fetch', async () => {
      calls += 1
      if (calls === 1) return new Response('upstream down', { status: 503 })
      return jsonResponse([SAMPLE_ITEM])
    })

    await assert.rejects(
      () => searchPlaces('Clifton Karachi', 2),
      (error: unknown) => {
        assert.ok(error instanceof GeocoderUnavailableError)
        assert.equal(error.reason, 'http')
        return true
      },
    )
    const retry = await searchPlaces('Clifton Karachi', 2)
    assert.equal(retry.length, 1)
    assert.equal(calls, 2)
  })

  it('classifies search timeouts and network failures as geocoder failures', async (t) => {
    __resetGeocodeCachesForTests()
    let calls = 0
    t.mock.method(globalThis, 'fetch', async () => {
      calls += 1
      if (calls === 1) {
        const timeout = new Error('The operation was aborted due to timeout')
        timeout.name = 'TimeoutError'
        throw timeout
      }
      throw new Error('fetch failed')
    })

    await assert.rejects(
      () => searchPlaces('Clifton Karachi', 2),
      (error: unknown) => error instanceof GeocoderUnavailableError && error.reason === 'timeout',
    )
    await assert.rejects(
      () => searchPlaces('Clifton Karachi', 2),
      (error: unknown) => error instanceof GeocoderUnavailableError && error.reason === 'network',
    )
  })

  it('returns null for a genuine reverse no-match response', async (t) => {
    __resetGeocodeCachesForTests()
    t.mock.method(globalThis, 'fetch', async () => jsonResponse({ error: 'Unable to geocode' }))

    assert.equal(await reverseGeocode(24.8607, 67.0011), null)
  })

  it('throws a typed error for reverse geocode failures', async (t) => {
    __resetGeocodeCachesForTests()
    let calls = 0
    t.mock.method(globalThis, 'fetch', async () => {
      calls += 1
      if (calls === 1) return new Response('bad gateway', { status: 502 })
      return new Response('not-json', { status: 200 })
    })

    await assert.rejects(
      () => reverseGeocode(24.8607, 67.0011),
      (error: unknown) => error instanceof GeocoderUnavailableError && error.reason === 'http',
    )
    await assert.rejects(
      () => reverseGeocode(24.8607, 67.0011),
      (error: unknown) =>
        error instanceof GeocoderUnavailableError && error.reason === 'invalid_response',
    )
  })
})

describe('geocodeStructuredAddress upstream failures', () => {
  it('throws instead of returning null when all fallback queries fail upstream', async (t) => {
    __resetGeocodeCachesForTests()
    t.mock.method(globalThis, 'fetch', async () => new Response('down', { status: 503 }))

    await assert.rejects(
      () => geocodeStructuredAddress(ADDRESS_PARTS),
      (error: unknown) => error instanceof GeocoderUnavailableError && error.reason === 'http',
    )
  })

  it('still tries the next fallback query after one upstream failure', async (t) => {
    __resetGeocodeCachesForTests()
    let calls = 0
    t.mock.method(globalThis, 'fetch', async () => {
      calls += 1
      if (calls === 1) return new Response('down', { status: 503 })
      return jsonResponse([SAMPLE_ITEM])
    })

    const place = await geocodeStructuredAddress(ADDRESS_PARTS)
    assert.equal(place?.city, 'Karachi')
    assert.equal(calls, 2)
  })
})
