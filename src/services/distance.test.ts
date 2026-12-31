import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  __resetDistanceCachesForTests,
  getDeliveryDistanceKm,
  haversineDistanceKm,
} from './distance.js'

const ROUTE_A = { fromLat: 24.8607, fromLng: 67.0011, toLat: 24.8918, toLng: 67.0281 }

function osrmResponse(meters: number) {
  return new Response(JSON.stringify({ code: 'Ok', routes: [{ distance: meters }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

describe('getDeliveryDistanceKm', () => {
  it('returns the OSRM distance and reuses cached results for the same route', async (t) => {
    __resetDistanceCachesForTests()
    let calls = 0
    t.mock.method(globalThis, 'fetch', async () => {
      calls += 1
      return osrmResponse(1234)
    })

    assert.equal(await getDeliveryDistanceKm(ROUTE_A), 1.23)
    assert.equal(await getDeliveryDistanceKm(ROUTE_A), 1.23)
    assert.equal(calls, 1)
  })

  it('deduplicates concurrent identical route requests', async (t) => {
    __resetDistanceCachesForTests()
    let calls = 0
    let resolveFetch: ((response: Response) => void) | undefined
    t.mock.method(globalThis, 'fetch', () => {
      calls += 1
      return new Promise<Response>((resolve) => {
        resolveFetch = resolve
      })
    })

    const pending = Promise.all([
      getDeliveryDistanceKm(ROUTE_A),
      getDeliveryDistanceKm(ROUTE_A),
      getDeliveryDistanceKm(ROUTE_A),
    ])
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(calls, 1)
    assert.ok(resolveFetch)
    resolveFetch(osrmResponse(2500))
    assert.deepEqual(await pending, [2.5, 2.5, 2.5])
  })

  it('falls back to road-adjusted Haversine on failure without caching the estimate', async (t) => {
    __resetDistanceCachesForTests()
    let calls = 0
    let fail = true
    t.mock.method(globalThis, 'fetch', async () => {
      calls += 1
      if (fail) throw new Error('routing unavailable')
      return osrmResponse(2300)
    })

    const fallback = await getDeliveryDistanceKm(ROUTE_A)
    assert.equal(fallback, haversineDistanceKm(ROUTE_A))
    assert.equal(calls, 1)

    fail = false
    assert.equal(await getDeliveryDistanceKm(ROUTE_A), 2.3)
    assert.equal(calls, 2)
  })

  it('does not call external routing for identical coordinates', async (t) => {
    __resetDistanceCachesForTests()
    let calls = 0
    t.mock.method(globalThis, 'fetch', async () => {
      calls += 1
      return osrmResponse(1000)
    })

    assert.equal(
      await getDeliveryDistanceKm({ fromLat: 24.86, fromLng: 67.0, toLat: 24.86001, toLng: 67.00001 }),
      0.1,
    )
    assert.equal(calls, 0)
  })

  it('bounds concurrent OSRM requests', async (t) => {
    __resetDistanceCachesForTests()
    let active = 0
    let maxActive = 0
    let calls = 0
    t.mock.method(globalThis, 'fetch', async () => {
      calls += 1
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => setTimeout(resolve, 15))
      active -= 1
      return osrmResponse(1000)
    })

    const routes = Array.from({ length: 7 }, (_, index) => ({
      fromLat: 24.86 + index * 0.001,
      fromLng: 67.0 + index * 0.001,
      toLat: 24.9,
      toLng: 67.05,
    }))
    const distances = await Promise.all(routes.map((route) => getDeliveryDistanceKm(route)))
    assert.deepEqual(distances, Array.from({ length: 7 }, () => 1))
    assert.equal(calls, 7)
    assert.ok(maxActive <= 4)
    assert.ok(maxActive > 1)
  })
})
