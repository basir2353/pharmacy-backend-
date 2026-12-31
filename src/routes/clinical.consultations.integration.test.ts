import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createApp } from '../app.js'
import { signToken } from '../lib/auth.js'
import { prisma } from '../lib/prisma.js'

let baseUrl = ''
let server: ReturnType<ReturnType<typeof createApp>['listen']>
let adminToken = ''
let staffToken = ''
let customerToken = ''
let sampleStoreId = ''

before(async () => {
  const [admin, staff, customer, store] = await Promise.all([
    prisma.user.findFirst({ where: { role: 'ADMIN', blocked: false }, select: { id: true, email: true, role: true, name: true, storeId: true } }),
    prisma.user.findFirst({ where: { role: 'STAFF', blocked: false }, select: { id: true, email: true, role: true, name: true, storeId: true } }),
    prisma.user.findFirst({ where: { role: 'CUSTOMER', blocked: false }, select: { id: true, email: true, role: true, name: true, storeId: true } }),
    prisma.store.findFirst({ where: { status: 'active' }, select: { id: true } }),
  ])
  if (!admin || !staff || !customer || !store) {
    throw new Error('Missing seeded users or active store for integration test')
  }
  adminToken = signToken(admin)
  staffToken = signToken(staff)
  customerToken = signToken(customer)
  sampleStoreId = staff.storeId ?? store.id

  const app = createApp()
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve())
  })
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind test server')
  baseUrl = `http://127.0.0.1:${addr.port}`
})

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
  await prisma.$disconnect()
})

async function api(path: string, token?: string, init?: RequestInit) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await fetch(`${baseUrl}${path}`, { ...init, headers: { ...headers, ...(init?.headers as Record<string, string> | undefined) } })
  const body = (await res.json().catch(() => ({}))) as Record<string, any>
  return { status: res.status, body }
}

test('clinical and consultation endpoints reject unauthenticated and customer requests', async () => {
  assert.equal((await api('/admin/clinical/medicines')).status, 401)
  assert.equal((await api('/consultations/capabilities')).status, 401)
  assert.equal((await api('/admin/clinical/medicines', customerToken)).status, 403)
  assert.equal((await api('/consultations/capabilities', customerToken)).status, 403)
  assert.equal((await api('/admin/consultations/policies', staffToken)).status, 403)
  assert.equal((await api('/admin/clinical/policies', staffToken)).status, 403)
})

test('Super Admin clinical endpoints return live catalog, formulations, reviews, policies, verifications', async () => {
  const meds = await api('/admin/clinical/medicines', adminToken)
  assert.equal(meds.status, 200)
  assert.ok(Array.isArray(meds.body.medicines))

  const forms = await api('/admin/clinical/formulations', adminToken)
  assert.equal(forms.status, 200)
  assert.ok(Array.isArray(forms.body.formulations))

  const reviews = await api('/admin/clinical/reviews', adminToken)
  assert.equal(reviews.status, 200)
  assert.ok(Array.isArray(reviews.body.reviews))
  assert.ok(Array.isArray(reviews.body.policies))

  const policies = await api('/admin/clinical/policies', adminToken)
  assert.equal(policies.status, 200)
  assert.ok(policies.body.policies.length >= 1)

  const verifs = await api('/admin/clinical/pharmacist-verifications', adminToken)
  assert.equal(verifs.status, 200)
  assert.ok(Array.isArray(verifs.body.verifications))
})

test('Consultation schedule, policies, capabilities, video status, and missing Agora guard work', async () => {
  const caps = await api('/consultations/capabilities', adminToken)
  assert.equal(caps.status, 200)
  assert.equal(caps.body.recording, false)
  assert.equal(typeof caps.body.video, 'boolean')

  const sched = await api(`/consultations/pharmacist/schedule?storeId=${encodeURIComponent(sampleStoreId)}`, adminToken)
  assert.equal(sched.status, 200)
  assert.ok(Array.isArray(sched.body.policies))
  assert.ok(Array.isArray(sched.body.slots))
  assert.ok(Array.isArray(sched.body.appointments))

  const incoming = await api('/consultations/video-calls/incoming', adminToken)
  assert.equal(incoming.status, 200)
  assert.ok(Array.isArray(incoming.body.calls))

  const policies = await api('/admin/consultations/policies', adminToken)
  assert.equal(policies.status, 200)
  assert.ok(policies.body.policies.length >= 1)

  const videoStatus = await api('/admin/consultations/video-status', adminToken)
  assert.equal(videoStatus.status, 200)
  assert.equal(videoStatus.body.paidUsageEnabled, false)

  const session = await api('/consultations/appointments/nonexistent/video-session', adminToken, {
    method: 'POST',
    body: JSON.stringify({}),
  })
  assert.equal(session.status, 503)
})

test('Non-pharmacist ADMIN cannot record clinical equivalence decision', async () => {
  const res = await api('/admin/clinical/reviews/nonexistent/decision', adminToken, {
    method: 'POST',
    body: JSON.stringify({ decision: 'rejected', reason: 'test' }),
  })
  assert.equal(res.status, 403)
})

test('Clarifications endpoint returns 200 for existing thread and 404 for unknown thread', async () => {
  const missing = await api('/admin/messages/nonexistent-thread/clarifications', adminToken)
  assert.equal(missing.status, 404)

  const thread = await prisma.messageThread.findFirst({ select: { id: true } })
  if (thread) {
    const res = await api(`/admin/messages/${encodeURIComponent(thread.id)}/clarifications`, adminToken)
    assert.equal(res.status, 200)
    assert.ok(Array.isArray(res.body.clarifications))
  }
})
