import { createApp } from '../app.js'
import { prisma } from '../lib/prisma.js'
import { getOnboardingApplication } from '../services/onboardingApplications.js'

// Launched only by the disposable integration test, without background workers.
const id = process.env.HERA_ONBOARDING_TEST_APPLICATION_ID
if (!id || !process.send) throw new Error('This probe requires the integration test harness')
const snapshot = await getOnboardingApplication(id)
const server = createApp().listen(0, '127.0.0.1', () => {
  const address = server.address()
  if (address && typeof address !== 'string') process.send?.({
    port: address.port, application: snapshot.application, documents: snapshot.documents.length, events: snapshot.events.length,
  })
})
process.on('message', (message) => {
  if (message === 'stop') server.close(() => { void prisma.$disconnect().finally(() => process.exit(0)) })
})
