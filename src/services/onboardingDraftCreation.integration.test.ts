import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { prisma } from '../lib/prisma.js'
import { getOrCreatePharmacyOnboardingApplication } from './onboardingApplications.js'

test('concurrent draft creation returns one application for an existing pharmacy', async () => {
  const target = new URL(process.env.DATABASE_URL ?? '')
  assert.equal(target.hostname, '127.0.0.1')
  assert.equal(target.port, '5439')
  assert.equal(target.pathname, '/hera_migration_validation')
  assert.equal(target.searchParams.get('schema'), 'public')
  try {
    const identity = await prisma.$queryRaw<Array<{ db: string; system_id: string }>>`
      SELECT current_database() AS db, system_identifier::text AS system_id FROM pg_control_system()
    `
    assert.equal(identity[0]?.db, 'hera_migration_validation')
    assert.equal(identity[0]?.system_id, '7722806784984043560')
    const marker = randomUUID()
    const store = await prisma.store.create({ data: {
      code: `T${marker.replace(/-/g, '').slice(0, 11)}`.toUpperCase(), name: 'Disposable draft creation test',
      address: 'Test address', openUntil: '9:00 PM', status: 'draft', isOpen: false, acceptingOrders: false,
    } })
    const applications = await Promise.all(Array.from({ length: 6 }, () => getOrCreatePharmacyOnboardingApplication(store.id)))
    assert.equal(new Set(applications.map((application) => application.id)).size, 1)
    assert.ok(applications.every((application) => application.status === 'draft' && application.revision === 0))
    const count = await prisma.$queryRaw<Array<{ count: bigint }>>`
      SELECT count(*) FROM "OnboardingApplication" WHERE "storeId" = ${store.id}
    `
    assert.equal(count[0]?.count, 1n)
    console.log(`Retained disposable draft fixture ${marker}`)
  } finally { await prisma.$disconnect() }
})
