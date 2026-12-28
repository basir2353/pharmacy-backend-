import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hasRecordedPharmacistDecision, matchesConservativeClinicalFormulation, matchesReviewedListing } from './medicineEquivalenceRules.js'
import { COMPANY_ALTERNATIVE_WARNING } from './alternativeWarning.js'
import { clarificationMessage, matchingClarification } from './consultationRules.js'
import { availableLoyaltyBalances, decodeLedgerPosition, encodeLedgerPosition, ledgerBefore } from './loyaltyLedger.js'

test('reviewed listings require the linked identity and matching variant details', () => {
  const medicine = { id: 'm', strength: '10 mg', brand: 'Brand', genericName: 'Ingredient' }
  const product = { medicineId: 'm', strength: ' 10 MG ', brand: 'brand', genericName: 'Ingredient' }
  assert.equal(matchesReviewedListing(product, medicine), true)
  assert.equal(matchesReviewedListing({ ...product, medicineId: 'other' }, medicine), false)
  assert.equal(matchesReviewedListing({ ...product, strength: '20 mg' }, medicine), false)
  assert.equal(matchesReviewedListing({ ...product, brand: 'Other' }, medicine), false)
})

test('clarification references and retry content must match', () => {
  const rows = [{ id: 'c', prescriptionId: 'rx', question: 'Question' }]
  assert.equal(clarificationMessage('RX-1', ' Question '), 'Prescription RX-1: Question')
  assert.equal(clarificationMessage('RX-1', ' '), null)
  assert.equal(clarificationMessage('RX-1', 'x'.repeat(1000)), null)
  assert.equal(matchingClarification(rows, 'rx', ' Question ')?.id, 'c')
  assert.equal(matchingClarification(rows, 'other', 'Question'), undefined)
  assert.equal(matchingClarification(rows, 'rx', 'Changed'), undefined)
})

test('clinical listings require a recorded pharmacist decision and policy reference', () => {
  const reviewer = { role: 'STAFF', deskRole: 'PHARMACIST', assignments: [
    { deskRole: 'PHARMACIST', canVerifyMedicines: true, store: { status: 'active' } },
  ], pharmacistVerification: { suspended: false, verifiedAt: new Date('2026-01-01'), registrationExpiresAt: new Date('2027-01-01') } }
  const decision = { policyReference: 'approved-policy', decision: 'approved', reviewer }
  assert.equal(hasRecordedPharmacistDecision(decision), true)
  assert.equal(hasRecordedPharmacistDecision({ ...decision, reviewer: { ...reviewer, pharmacistVerification: null } }), false)
  assert.equal(hasRecordedPharmacistDecision({ ...decision, policyReference: '' }), false)
  assert.equal(hasRecordedPharmacistDecision({ ...decision, decision: 'revoked' }), false)
  assert.equal(hasRecordedPharmacistDecision({ ...decision, reviewer: { ...reviewer, assignments: [] } }), false)
  assert.equal(hasRecordedPharmacistDecision({ ...decision, reviewer: { ...reviewer,
    assignments: [{ deskRole: 'PHARMACIST', canVerifyMedicines: true, store: { status: 'archived' } }] } }), false)
  assert.equal(hasRecordedPharmacistDecision({ ...decision, reviewer: { ...reviewer,
    assignments: [{ deskRole: 'PHARMACIST', canVerifyMedicines: false, store: { status: 'active' } }] } }), false)
  assert.equal(hasRecordedPharmacistDecision({ ...decision, reviewer: { role: 'ADMIN', deskRole: 'PHARMACIST',
    assignments: [{ deskRole: 'PHARMACIST', canVerifyMedicines: true, store: { status: 'active' } }] } }), false)
})

test('equivalence safety gate requires matching clinical formulation, not similar names', () => {
  const source = { activeIngredients: ['Ingredient A 10 mg', 'Ingredient B 2 mg'], route: 'oral',
    releaseCharacteristics: 'immediate release', medicine: { strength: '10 mg + 2 mg', dosageForm: 'tablet' } }
  const alternative = { ...source, activeIngredients: ['ingredient b 2 mg', 'ingredient a 10 mg'] }
  assert.equal(matchesConservativeClinicalFormulation({ source, alternative }), true)
  assert.equal(matchesConservativeClinicalFormulation({ source, alternative: { ...alternative, activeIngredients: ['Ingredient A 10 mg'] } }), false)
  assert.equal(matchesConservativeClinicalFormulation({ source, alternative: { ...alternative,
    medicine: { ...alternative.medicine, strength: '20 mg + 4 mg' } } }), false)
  assert.equal(matchesConservativeClinicalFormulation({ source, alternative: { ...alternative,
    medicine: { ...alternative.medicine, dosageForm: 'capsule' } } }), false)
  assert.equal(matchesConservativeClinicalFormulation({ source, alternative: { ...alternative, route: 'topical' } }), false)
  assert.equal(matchesConservativeClinicalFormulation({ source, alternative: { ...alternative,
    releaseCharacteristics: 'extended release' } }), false)
  assert.equal(matchesConservativeClinicalFormulation({ source: { ...source, activeIngredients: [] }, alternative }), false)
})

test('company-approved alternative warning is the required customer text', () => {
  assert.equal(COMPANY_ALTERNATIVE_WARNING,
    'Alternative medicines may have different brand names. Please consult an authorized pharmacist before selecting or purchasing an alternative. Do not change your prescribed medicine without professional approval.')
})

test('ledger cursor preserves timestamp and tie-break ID', () => {
  const position = { createdAt: new Date('2026-01-01T00:00:00Z'), id: 'entry-b' }
  assert.deepEqual(decodeLedgerPosition(encodeLedgerPosition(position)), position)
  assert.deepEqual(ledgerBefore(position).OR[1], { createdAt: position.createdAt, id: { lt: 'entry-b' } })
  assert.throws(() => decodeLedgerPosition('invalid'))
})

test('available loyalty balance subtracts redemptions and respects expiry without losing refund reversals', () => {
  const now = new Date('2026-01-01T00:00:00Z')
  const balances = availableLoyaltyBalances([
    { bucket: 'points', unit: 'points', currency: null, amount: '100.00', expiresAt: null,
      reversals: [{ amount: '-25.00' }, { amount: '5.00' }] },
    { bucket: 'cashback', unit: 'currency', currency: 'PKR', amount: '50.00', expiresAt: new Date('2025-12-31'),
      reversals: [{ amount: '-10.00' }] },
  ], now)
  assert.deepEqual(balances, [{ bucket: 'points', unit: 'points', currency: null, amount: '80.00' }])
})
