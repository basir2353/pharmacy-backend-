import { isPakistanCoordinate } from './pakistanLocation.js'

type PharmacyPublicationDetails = {
  name?: string | null
  address?: string | null
  city?: string | null
  country?: string | null
  phone?: string | null
  mapLat?: number | null
  mapLng?: number | null
}

/** Business details required to publish a new pharmacy in the Customer catalog. */
export function missingPharmacyPublicationDetails(store: PharmacyPublicationDetails): string[] {
  const missing: string[] = []
  if (!store.name?.trim()) missing.push('store name')
  if ((store.address?.trim().length ?? 0) < 5) missing.push('full street address')
  if (!store.city?.trim()) missing.push('city')
  const country = store.country?.trim().toLowerCase()
  if (country !== 'pakistan' && country !== 'pk') missing.push('country (Pakistan)')
  if (!store.phone?.trim()) missing.push('contact phone')
  if (!isPakistanCoordinate(store.mapLat, store.mapLng)) missing.push('Pakistan map pin')
  return missing
}
