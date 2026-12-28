import assert from 'node:assert/strict'
import test from 'node:test'
import { canTransitionEquivalence, hasFormulationDetails, matchesMedicineIdentity, medicineIdentitySnapshot, sameCatalogListingVariant } from './medicineEquivalenceRules.js'

const medicine = {
  id: 'medicine-1', canonicalName: 'Example', genericName: 'Ingredient', brand: 'Brand',
  manufacturer: 'Maker', strength: '10 mg', dosageForm: 'tablet',
}

test('identity snapshot becomes stale when strength or dosage form changes', () => {
  const snapshot = medicineIdentitySnapshot(medicine)
  assert.equal(matchesMedicineIdentity(snapshot, medicine), true)
  assert.equal(matchesMedicineIdentity(snapshot, { ...medicine, strength: '20 mg' }), false)
  assert.equal(matchesMedicineIdentity(snapshot, { ...medicine, dosageForm: 'capsule' }), false)
  assert.equal(matchesMedicineIdentity(null, medicine), false)
})

test('clinical decisions require an explicit valid transition', () => {
  assert.equal(canTransitionEquivalence('pending', 'approved'), true)
  assert.equal(canTransitionEquivalence('pending', 'rejected'), true)
  assert.equal(canTransitionEquivalence('approved', 'revoked'), true)
  assert.equal(canTransitionEquivalence('pending', 'revoked'), false)
  assert.equal(canTransitionEquivalence('rejected', 'approved'), false)
  assert.equal(canTransitionEquivalence('revoked', 'approved'), false)
})

test('incomplete formulation evidence is rejected', () => {
  const details = { activeIngredients: ['Ingredient'], route: 'oral', releaseCharacteristics: 'recorded', evidenceReference: 'reference' }
  assert.equal(hasFormulationDetails(details), true)
  assert.equal(hasFormulationDetails({ ...details, activeIngredients: [] }), false)
  assert.equal(hasFormulationDetails({ ...details, evidenceReference: ' ' }), false)
})

test('pharmacy availability only groups the same recorded catalog variant', () => {
  const base = { medicineId: 'medicine-1', strength: '10 MG', brand: 'Brand', genericName: 'Ingredient', unitLabel: 'pack of 10' }
  assert.equal(sameCatalogListingVariant(base, { ...base, strength: '10 mg' }), true)
  assert.equal(sameCatalogListingVariant(base, { ...base, medicineId: 'medicine-capsule' }), false, 'different formulation identity')
  assert.equal(sameCatalogListingVariant(base, { ...base, strength: '20 mg' }), false)
  assert.equal(sameCatalogListingVariant(base, { ...base, brand: 'Other brand' }), false)
  assert.equal(sameCatalogListingVariant(base, { ...base, unitLabel: 'pack of 20' }), false)
})
