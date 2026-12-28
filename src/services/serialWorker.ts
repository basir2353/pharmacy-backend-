/** Serialize access to a stateful worker and recreate it after failures. */
export function createSerialWorker<T extends { terminate: () => Promise<unknown> }>(create: () => Promise<T>) {
  let worker: T | null = null
  let tail: Promise<void> = Promise.resolve()

  function enqueue<R>(operation: () => Promise<R>): Promise<R> {
    const result = tail.then(operation)
    tail = result.then(() => undefined, () => undefined)
    return result
  }

  async function closeWorker() {
    const current = worker
    worker = null
    if (current) {
      try { await current.terminate() } catch { /* A failed worker may already be closed. */ }
    }
  }

  return {
    run<R>(operation: (current: T) => Promise<R>): Promise<R> {
      return enqueue(async () => {
        if (!worker) worker = await create()
        try { return await operation(worker) }
        catch (error) { await closeWorker(); throw error }
      })
    },
    close: () => enqueue(closeWorker),
  }
}
