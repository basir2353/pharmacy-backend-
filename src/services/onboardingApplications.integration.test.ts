import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { prisma } from '../lib/prisma.js'
import { createOnboardingDraft, getOnboardingApplication, recordOnboardingDocument,
  transitionOnboardingApplication, updatePharmacyOnboardingDraft } from './onboardingApplications.js'

async function restartProbe(applicationId: string) {
  const child = fork(fileURLToPath(new URL('../testSupport/onboardingRestartProbe.ts', import.meta.url)), [], {
    execArgv: ['--import', 'tsx'], env: { ...process.env, HERA_ONBOARDING_TEST_APPLICATION_ID: applicationId },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  })
  try {
    const [message] = await Promise.race([
      once(child, 'message'),
      once(child, 'exit').then(([code]) => { throw new Error(`API probe exited early (${code})`) }),
      new Promise<never>((_resolve, reject) => { const timer = setTimeout(() => reject(new Error('API probe timed out')), 30_000); timer.unref() }),
    ])
    const result = message as { port: number; application: { id: string; status: string }; documents: number; events: number }
    const health = await fetch(`http://127.0.0.1:${result.port}/health`)
    assert.equal(health.status, 200)
    return result
  } finally {
    if (child.connected) child.send('stop')
    if (child.exitCode == null && child.signalCode == null) await once(child, 'exit')
  }
}

test('onboarding drafts, revisions and decisions persist across API process restarts', { timeout: 90_000 }, async () => {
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
    const migration = await prisma.$queryRaw<Array<{ count: bigint }>>`
      SELECT count(*) FROM _prisma_migrations WHERE migration_name = '20261228120000_onboarding_applications'
      AND finished_at IS NOT NULL AND rolled_back_at IS NULL
    `
    assert.equal(migration[0]?.count, 1n)

    // Deliberately retained, clearly marked fixtures for the restart check. No real documents or verification records.
    const marker = randomUUID()
    const actor = await prisma.user.create({ data: { email: `onboarding-${marker}@example.invalid`,
      name: 'Disposable onboarding reviewer', passwordHash: 'test-only-no-login', role: 'ADMIN' } })
    const store = await prisma.store.create({ data: { code: `T${marker.replace(/-/g, '').slice(0, 11)}`.toUpperCase(),
      name: 'Disposable onboarding pharmacy', address: 'Test address', openUntil: '9:00 PM', status: 'draft',
      isOpen: false, acceptingOrders: false } })
    const application = await createOnboardingDraft({ storeId: store.id })
    const updated = await updatePharmacyOnboardingDraft(application.id, { city: 'Karachi', country: 'Pakistan', phone: '+92 21 1234567' })
    assert.equal(updated.city, 'Karachi')
    const transition = (to: 'submitted' | 'corrections_requested' | 'rejected' | 'approved' | 'suspended') =>
      transitionOnboardingApplication({ applicationId: application.id, actorId: actor.id, to,
        reason: `Disposable test ${to}`, requiredCategories: ['registration'] })
    const document = (revision: number) => recordOnboardingDocument({ applicationId: application.id, category: 'registration',
      storageReference: `test-only:${marker}:${revision}`, mediaType: 'application/pdf', byteSize: 100 })
    await document(1)
    assert.equal((await transition('submitted')).revision, 1)
    assert.equal((await transition('approved')).status, 'approved')
    await assert.rejects(transition('approved'), /Invalid application transition/)
    // Start a second, independently persisted application to exercise the correction/rejection path.
    const secondStore = await prisma.store.create({ data: { code: `U${marker.replace(/-/g, '').slice(0, 11)}`.toUpperCase(),
      name: 'Disposable correction pharmacy', address: 'Test address', openUntil: '9:00 PM', status: 'draft',
      isOpen: false, acceptingOrders: false } })
    const second = await createOnboardingDraft({ storeId: secondStore.id })
    const secondTransition = (to: 'submitted' | 'corrections_requested' | 'rejected' | 'approved' | 'suspended') =>
      transitionOnboardingApplication({ applicationId: second.id, actorId: actor.id, to,
        reason: `Disposable test ${to}`, requiredCategories: ['registration'] })
    for (const decision of ['corrections_requested', 'rejected', 'approved'] as const) {
      await recordOnboardingDocument({ applicationId: second.id, category: 'registration', storageReference: `test-only:${marker}:${decision}`,
        mediaType: 'application/pdf', byteSize: 100 })
      await secondTransition('submitted')
      await secondTransition(decision)
    }
    await secondTransition('suspended')
    const snapshot = await getOnboardingApplication(second.id)
    assert.equal(snapshot.application.status, 'suspended')
    assert.equal(snapshot.application.revision, 3)
    assert.equal(snapshot.documents.length, 3)
    assert.equal(snapshot.events.length, 7)
    for (let restart = 0; restart < 2; restart++) {
      const observed = await restartProbe(second.id)
      assert.equal(observed.application.id, second.id)
      assert.equal(observed.application.status, 'suspended')
      assert.equal(observed.documents, 3)
      assert.equal(observed.events, 7)
    }
    console.log(`Retained disposable onboarding fixture marker ${marker}`)
  } finally { await prisma.$disconnect() }
})
