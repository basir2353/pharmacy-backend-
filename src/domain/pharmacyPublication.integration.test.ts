import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { PrismaClient } from '@prisma/client'
import { missingPharmacyPublicationDetails } from './pharmacyPublication.js'

test('a disposable pharmacy draft can be completed and rolled back', async () => {
  const target = new URL(process.env.DATABASE_URL ?? '')
  assert.equal(target.hostname, '127.0.0.1')
  assert.equal(target.port, '5439')
  assert.equal(target.pathname, '/hera_migration_validation')
  assert.equal(target.searchParams.get('schema'), 'public')

  const prisma = new PrismaClient()
  const code = `T${randomUUID().replace(/-/g, '').slice(0, 11)}`
  const rollback = new Error('rollback disposable pharmacy fixture')
  try {
    const identity = await prisma.$queryRaw<Array<{ db: string; system_id: string }>>`
      SELECT current_database() AS db, system_identifier::text AS system_id FROM pg_control_system()
    `
    assert.equal(identity[0]?.db, 'hera_migration_validation')
    assert.equal(identity[0]?.system_id, '7722806784984043560')

    await assert.rejects(prisma.$transaction(async (tx) => {
      const draft = await tx.store.create({ data: {
        code, name: 'Disposable test pharmacy', address: '12 Test Street',
        city: 'Karachi', country: 'Pakistan', phone: '+92 21 1234567',
        openUntil: '9:00 PM', status: 'draft', isOpen: false, acceptingOrders: false,
      } })
      assert.deepEqual(missingPharmacyPublicationDetails(draft), ['Pakistan map pin'])
      const completed = await tx.store.update({ where: { id: draft.id }, data: { mapLat: 24.86, mapLng: 67.01 } })
      assert.deepEqual(missingPharmacyPublicationDetails(completed), [])
      const published = await tx.store.update({ where: { id: draft.id }, data: { status: 'active' } })
      assert.equal(published.status, 'active')
      throw rollback
    }), (error: unknown) => error === rollback)
    assert.equal(await prisma.store.count({ where: { code } }), 0)
  } finally {
    await prisma.$disconnect()
  }
})
