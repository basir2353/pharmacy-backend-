export type TtlCache<T> = {
  get(key: string): T | undefined
  set(key: string, value: T, ttlMs?: number): void
  delete(key: string): void
  clear(): void
  readonly size: number
}

type CacheEntry<T> = {
  value: T
  expiresAt: number
}

export function createTtlCache<T>(options: {
  maxEntries: number
  ttlMs: number
  now?: () => number
}): TtlCache<T> {
  if (!Number.isFinite(options.maxEntries) || options.maxEntries < 1) {
    throw new RangeError('maxEntries must be a positive number')
  }
  if (!Number.isFinite(options.ttlMs) || options.ttlMs < 0) {
    throw new RangeError('ttlMs must be a non-negative number')
  }
  const maxEntries = Math.floor(options.maxEntries)
  const now = options.now ?? Date.now
  const entries = new Map<string, CacheEntry<T>>()

  function evictExpired(at: number) {
    for (const [key, entry] of entries) {
      if (entry.expiresAt <= at) entries.delete(key)
    }
  }

  return {
    get(key) {
      const entry = entries.get(key)
      if (!entry) return undefined
      if (entry.expiresAt <= now()) {
        entries.delete(key)
        return undefined
      }
      // Refresh recency for LRU eviction.
      entries.delete(key)
      entries.set(key, entry)
      return entry.value
    },
    set(key, value, ttlMs = options.ttlMs) {
      const at = now()
      if (entries.has(key)) {
        entries.delete(key)
      } else if (entries.size >= maxEntries) {
        evictExpired(at)
        while (entries.size >= maxEntries) {
          const oldestKey = entries.keys().next().value as string | undefined
          if (oldestKey === undefined) break
          entries.delete(oldestKey)
        }
      }
      entries.set(key, { value, expiresAt: at + Math.max(0, ttlMs) })
    },
    delete(key) {
      entries.delete(key)
    },
    clear() {
      entries.clear()
    },
    get size() {
      return entries.size
    },
  }
}

export type InFlightDeduplicator<T> = {
  run(key: string, task: () => Promise<T>): Promise<T>
  clear(): void
  readonly size: number
}

export function createInFlightDeduplicator<T>(): InFlightDeduplicator<T> {
  const inFlight = new Map<string, Promise<T>>()

  return {
    run(key, task) {
      const existing = inFlight.get(key)
      if (existing) return existing
      const tracked = Promise.resolve()
        .then(task)
        .then(
          (value) => {
            if (inFlight.get(key) === tracked) inFlight.delete(key)
            return value
          },
          (error) => {
            if (inFlight.get(key) === tracked) inFlight.delete(key)
            throw error
          },
        )
      inFlight.set(key, tracked)
      return tracked
    },
    clear() {
      inFlight.clear()
    },
    get size() {
      return inFlight.size
    },
  }
}

export function createConcurrencyLimiter(maxConcurrent: number) {
  if (!Number.isFinite(maxConcurrent) || maxConcurrent < 1) {
    throw new RangeError('maxConcurrent must be a positive number')
  }
  const limit = Math.max(1, Math.floor(maxConcurrent))
  let active = 0
  const queue: Array<() => void> = []

  return async function run<T>(task: () => Promise<T>): Promise<T> {
    if (active < limit) {
      active += 1
    } else {
      await new Promise<void>((resolve) => queue.push(resolve))
      // The finished task transferred its active slot to this waiter.
    }
    try {
      return await task()
    } finally {
      const next = queue.shift()
      if (next) next()
      else active -= 1
    }
  }
}

export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (!Number.isFinite(limit) || limit < 1) {
    throw new RangeError('limit must be a positive number')
  }
  if (items.length === 0) return []
  const results = new Array<R>(items.length)
  let nextIndex = 0
  let stopped = false
  const workerCount = Math.min(Math.floor(limit), items.length)

  const workers = Array.from({ length: workerCount }, async () => {
    while (!stopped) {
      const index = nextIndex
      nextIndex += 1
      if (index >= items.length) return
      try {
        results[index] = await mapper(items[index]!, index)
      } catch (error) {
        stopped = true
        throw error
      }
    }
  })

  await Promise.all(workers)
  return results
}
