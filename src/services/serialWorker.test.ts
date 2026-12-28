import assert from 'node:assert/strict'
import test from 'node:test'
import { createSerialWorker } from './serialWorker.js'

test('worker operations run in order and close after queued work', async () => {
  const events: string[] = []
  const worker = createSerialWorker(async () => ({ terminate: async () => { events.push('close') } }))
  const first = worker.run(async () => { events.push('start'); await Promise.resolve(); events.push('end'); return 1 })
  const second = worker.run(async () => { events.push('second'); return 2 })
  const closed = worker.close()
  assert.deepEqual(await Promise.all([first, second]), [1, 2])
  await closed
  assert.deepEqual(events, ['start', 'end', 'second', 'close'])
})

test('initialization and recognition failures do not poison subsequent jobs', async () => {
  let starts = 0
  let closes = 0
  const worker = createSerialWorker(async () => {
    if (++starts === 1) throw new Error('initialization failed')
    return { terminate: async () => { closes++ } }
  })
  await assert.rejects(worker.run(async () => 1), /initialization failed/)
  await assert.rejects(worker.run(async () => { throw new Error('recognition failed') }), /recognition failed/)
  assert.equal(closes, 1)
  assert.equal(await worker.run(async () => 'recovered'), 'recovered')
  assert.equal(starts, 3)
  await worker.close()
  assert.equal(closes, 2)
})
