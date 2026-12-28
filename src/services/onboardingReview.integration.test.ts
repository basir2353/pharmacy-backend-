import assert from 'node:assert/strict'
import test from 'node:test'
import { prisma } from '../lib/prisma.js'
import { getPharmacyOnboardingReview, listPharmacyOnboardingApplications } from './onboardingApplications.js'

test('review queue and detail return persisted pharmacy applications', async () => {
  const target = new URL(process.env.DATABASE_URL ?? '')
  assert.equal(target.hostname, '127.0.0.1')
  assert.equal(target.port, '5439')
  assert.equal(target.pathname, '/hera_migration_validation')
  try {
    const identity = await prisma.$queryRaw<Array<{ db: string; system_id: string }>>`
      SELECT current_database() AS db, system_identifier::text AS system_id FROM pg_control_system()
    `
    assert.equal(identity[0]?.db, 'hera_migration_validation')
    assert.equal(identity[0]?.system_id, '7722806784984043560')
    const first = await listPharmacyOnboardingApplications({ limit: 1 })
    assert.equal(first.length, 1)
    const detail = await getPharmacyOnboardingReview(first[0].id)
    assert.equal(detail.store.id, first[0].storeId)
    assert.equal(detail.application.status, first[0].status)
    assert.equal(detail.application.revision, first[0].revision)
    const filtered = await listPharmacyOnboardingApplications({ status: first[0].status, limit: 10 })
    assert.ok(filtered.every((row) => row.status === first[0].status))
    await assert.rejects(listPharmacyOnboardingApplications({ limit: 101 }), /Invalid application page/)
  } finally { await prisma.$disconnect() }
})
