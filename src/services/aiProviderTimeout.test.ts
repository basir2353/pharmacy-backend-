import assert from 'node:assert/strict'
import test from 'node:test'
import { createOpenAiProvider } from './aiAssistant.js'

test('OpenAI provider returns text and includes an abort signal', async () => {
  const fetcher: typeof fetch = async (_url, options) => {
    assert.ok(options?.signal)
    const body = JSON.parse(String(options.body)) as { messages: unknown[] }
    assert.equal(body.messages.length, 3)
    return new Response(JSON.stringify({ choices: [{ message: { content: ' Reply ' } }] }))
  }
  const provider = createOpenAiProvider('test-key', { fetcher })
  assert.equal(await provider.complete({ system: 'system', user: 'question',
    history: [{ role: 'assistant', text: 'previous' }] }), 'Reply')
})

test('OpenAI provider propagates HTTP status and rejects empty responses', async () => {
  const failed: typeof fetch = async () => new Response('', { status: 429 })
  await assert.rejects(createOpenAiProvider('test-key', { fetcher: failed }).complete({ system: '', user: '' }),
    (error: unknown) => error instanceof Error && 'status' in error && error.status === 429)
  const empty: typeof fetch = async () => new Response(JSON.stringify({ choices: [] }))
  await assert.rejects(createOpenAiProvider('test-key', { fetcher: empty }).complete({ system: '', user: '' }), /empty/)
})

test('OpenAI provider aborts a stalled request', async () => {
  const stalled: typeof fetch = async (_url, options) => new Promise((_resolve, reject) => {
    const keepAlive = setTimeout(() => reject(new Error('test timeout')), 1000)
    options?.signal?.addEventListener('abort', () => {
      clearTimeout(keepAlive)
      reject(options.signal?.reason)
    }, { once: true })
  })
  await assert.rejects(createOpenAiProvider('test-key', { fetcher: stalled, timeoutMs: 20 })
    .complete({ system: '', user: '' }), (error: unknown) => error instanceof Error && error.name === 'TimeoutError')
})
