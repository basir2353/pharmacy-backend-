import type { OnboardingStatus } from './onboardingLifecycle.js'

type ReviewSnapshot = {
  application: { id: string; status: OnboardingStatus; revision: number }
  store: { name: string; address: string; city: string; country: string; phone: string; mapLat: number | null; mapLng: number | null }
  documents: Array<{ id: string; revision: number; category: string; mediaType: string; byteSize: number }>
  events: Array<{ id: string; revision: number; fromStatus: OnboardingStatus; toStatus: OnboardingStatus; reason: string; createdAt: Date }>
}

/** The form and review queue use the same presentation shape. */
export function pharmacyOnboardingPresentation(snapshot: ReviewSnapshot, requiredCategories: readonly string[]) {
  const { application, store } = snapshot
  return {
    application: { id: application.id, status: application.status, revision: application.revision },
    store: { name: store.name, address: store.address, city: store.city, country: store.country, phone: store.phone,
      mapLat: store.mapLat, mapLng: store.mapLng },
    documents: snapshot.documents.map(({ id, revision, category, mediaType, byteSize }) => ({ id, revision, category, mediaType, byteSize })),
    events: snapshot.events.map(({ id, revision, fromStatus, toStatus, reason, createdAt }) => ({
      id, revision, fromStatus, toStatus, reason, createdAt: createdAt.toISOString(),
    })),
    requiredCategories: [...new Set(requiredCategories.map((category) => category.trim()).filter(Boolean))],
  }
}
