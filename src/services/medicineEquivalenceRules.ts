export type EquivalenceState = 'pending' | 'approved' | 'rejected' | 'revoked'
export type EquivalenceDecision = Exclude<EquivalenceState, 'pending'>

export type MedicineIdentity = {
  id: string
  canonicalName: string
  genericName: string
  brand: string
  manufacturer: string
  strength: string
  dosageForm: string
}

/** Check the catalog link and recorded variant details before displaying a review. */
export function matchesReviewedListing(
  product: { medicineId: string | null; strength: string; brand: string; genericName: string },
  medicine: { id: string; strength: string; brand: string; genericName: string },
) {
  const normalize = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ')
  return product.medicineId === medicine.id && Boolean(normalize(medicine.strength)) &&
    normalize(product.strength) === normalize(medicine.strength) &&
    (!normalize(medicine.brand) || normalize(product.brand) === normalize(medicine.brand)) &&
    (!normalize(medicine.genericName) || normalize(product.genericName) === normalize(medicine.genericName))
}

/** Availability is comparable only for the same recorded catalog variant. */
export function sameCatalogListingVariant(
  base: { medicineId: string | null; strength: string; brand: string; genericName: string; unitLabel: string },
  candidate: { medicineId: string | null; strength: string; brand: string; genericName: string; unitLabel: string },
) {
  const normalize = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ')
  return base.medicineId === candidate.medicineId &&
    normalize(base.strength) === normalize(candidate.strength) &&
    normalize(base.brand) === normalize(candidate.brand) &&
    normalize(base.genericName) === normalize(candidate.genericName) &&
    normalize(base.unitLabel) === normalize(candidate.unitLabel)
}

export function hasRecordedPharmacistDecision(input: {
  policyReference: string | undefined
  decision: string | undefined
  reviewer: { role: string; deskRole: string; canVerifyMedicines?: boolean
    assignments: Array<{ deskRole: string; canVerifyMedicines?: boolean; store: { status: string } }>
    pharmacistVerification?: { suspended: boolean; registrationExpiresAt: Date; verifiedAt: Date } | null } | undefined
}) {
  const reviewer = input.reviewer
  if (!input.policyReference?.trim() || input.decision !== 'approved' || reviewer?.role !== 'STAFF') return false
  const verified = reviewer.pharmacistVerification && !reviewer.pharmacistVerification.suspended &&
    reviewer.pharmacistVerification.verifiedAt <= new Date() && reviewer.pharmacistVerification.registrationExpiresAt > new Date()
  return Boolean(verified) && reviewer.assignments.some((item) => item.store.status !== 'archived' && item.deskRole === 'PHARMACIST' &&
    item.canVerifyMedicines === true)
}

export function medicineIdentitySnapshot(medicine: MedicineIdentity): MedicineIdentity {
  const { id, canonicalName, genericName, brand, manufacturer, strength, dosageForm } = medicine
  return { id, canonicalName, genericName, brand, manufacturer, strength, dosageForm }
}

export function matchesMedicineIdentity(snapshot: unknown, medicine: MedicineIdentity): boolean {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return false
  const saved = snapshot as Record<string, unknown>
  return Object.entries(medicineIdentitySnapshot(medicine)).every(([key, value]) => saved[key] === value)
}

/**
 * Conservative safety gate for a pharmacist review. Names and brands are not
 * evidence of equivalence: the recorded formulation and product identity must
 * match on ingredients, strength, dosage form, route, and release profile.
 * More permissive clinical exceptions require an approved policy and a
 * separately implemented, tested rule; this function deliberately has none.
 */
export function matchesConservativeClinicalFormulation(input: {
  source: {
    activeIngredients: unknown
    route: string
    releaseCharacteristics: string
    medicine: { strength: string; dosageForm: string }
  }
  alternative: {
    activeIngredients: unknown
    route: string
    releaseCharacteristics: string
    medicine: { strength: string; dosageForm: string }
  }
}): boolean {
  const normalize = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ')
  const ingredients = (value: unknown): string[] | null => {
    if (!Array.isArray(value) || value.length === 0 || value.some((item) => typeof item !== 'string' || !item.trim())) return null
    return value.map((item) => normalize(item as string)).sort()
  }
  const sourceIngredients = ingredients(input.source.activeIngredients)
  const alternativeIngredients = ingredients(input.alternative.activeIngredients)
  if (!sourceIngredients || !alternativeIngredients || sourceIngredients.length !== alternativeIngredients.length) return false
  return sourceIngredients.every((item, index) => item === alternativeIngredients[index]) &&
    normalize(input.source.medicine.strength) === normalize(input.alternative.medicine.strength) &&
    normalize(input.source.medicine.dosageForm) === normalize(input.alternative.medicine.dosageForm) &&
    normalize(input.source.route) === normalize(input.alternative.route) &&
    normalize(input.source.releaseCharacteristics) === normalize(input.alternative.releaseCharacteristics)
}

export function canTransitionEquivalence(from: EquivalenceState, to: EquivalenceDecision): boolean {
  return (from === 'pending' && (to === 'approved' || to === 'rejected')) ||
    (from === 'approved' && to === 'revoked')
}

export function hasFormulationDetails(input: {
  activeIngredients: string[]
  route: string
  releaseCharacteristics: string
  evidenceReference: string
}): boolean {
  return input.activeIngredients.length > 0 && input.activeIngredients.every((item) => Boolean(item.trim())) &&
    Boolean(input.route.trim() && input.releaseCharacteristics.trim() && input.evidenceReference.trim())
}
