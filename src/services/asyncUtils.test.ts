import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  createConcurrencyLimiter,
  createInFlightDeduplicator,
  createTtlCache,
  mapWithConcurrency,
} from './asyncUtils.js'

describe('createTtlCache', () => {
  it('expires entries and bounds size with least-recently-used eviction', () => {
    let now = 1_000
    const cache = createTtlCache<string>({ maxEntries: 2, ttlMs: 100, now: () => now })
    cache.set('a', 'A')
    cache.set('b', 'B')
    assert.equal(cache.get('a'), 'A')
    cache.set('c', 'C')
    assert.equal(cache.get('b'), undefined)
    assert.equal(cache.get('a'), 'A')
    assert.equal(cache.get('c'), 'C')
    assert.equal(cache.size, 2)

    now = 1_101
    assert.equal(cache.get('a'), undefined)
    assert.equal(cache.get('c'), undefined)
    assert.equal(cache.size, 0)
  })
})

describe('createInFlightDeduplicator', () => {
  it('shares one promise for concurrent identical work and clears after settle', async () => {
    const dedupe = createInFlightDeduplicator<number>()
    let calls = 0
    let resolveTask: ((value: number) => void) | undefined
    const task = () =>
      new Promise<number>((resolve) => {
        calls += 1
        resolveTask = resolve
      })

    const first = dedupe.run('same', task)
    const second = dedupe.run('same', task)
    assert.equal(first, second)
    assert.equal(dedupe.size, 1)
    await Promise.resolve()
    assert.equal(calls, 1)
    resolveTask?.(42)
    assert.deepEqual(await Promise.all([first, second]), [42, 42])
    assert.equal(dedupe.size, 0)

    const next = dedupe.run('same', async () => {
      calls += 1
      return 7
    })
    assert.equal(await next, 7)
    assert.equal(calls, 2)
  })
})

describe('createConcurrencyLimiter', () => {
  it('never runs more than the configured number of tasks at once', async () => {
    const limit = createConcurrencyLimiter(2)
    let active = 0
    let maxActive = 0
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        limit(async () => {
          active += 1
          maxActive = Math.max(maxActive, active)
          await new Promise((resolve) => setTimeout(resolve, 5))
          active -= 1
          return index
        }),
      ),
    )
    assert.equal(maxActive, 2)
    assert.deepEqual(results, [0, 1, 2, 3, 4, 5])
  })

  it('releases its slot after a task rejects', async () => {
    const limit = createConcurrencyLimiter(1)
    await assert.rejects(limit(async () => Promise.reject(new Error('boom'))), /boom/)
    assert.equal(await limit(async () => 'ok'), 'ok')
  })
})

describe('mapWithConcurrency', () => {
  it('preserves input order while bounding in-flight work', async () => {
    let active = 0
    let maxActive = 0
    const results = await mapWithConcurrency([3, 1, 2, 4], 2, async (value) => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => setTimeout(resolve, value))
      active -= 1
      return value * 10
    })
    assert.equal(maxActive, 2)
    assert.deepEqual(results, [30, 10, 20, 40])
  })
})
