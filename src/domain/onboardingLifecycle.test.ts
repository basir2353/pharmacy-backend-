import assert from 'node:assert/strict'
import test from 'node:test'
import { onboardingDocumentRevision, planOnboardingTransition } from './onboardingLifecycle.js'

const submission = { from: 'draft' as const, to: 'submitted' as const, revision: 0,
  reason: ' Submit for review ', requiredCategories: ['registration'], submittedCategories: ['registration'] }

test('submissions retain a revision and require configured document categories', () => {
  assert.deepEqual(planOnboardingTransition(submission), { revision: 1, reason: 'Submit for review' })
  assert.throws(() => planOnboardingTransition({ ...submission, requiredCategories: [] }), /not been configured/)
  assert.throws(() => planOnboardingTransition({ ...submission, submittedCategories: [] }), /Missing document/)
})

test('review and correction transitions retain earlier revisions and require reasons', () => {
  assert.deepEqual(planOnboardingTransition({ ...submission, from: 'submitted', to: 'corrections_requested', revision: 2 }),
    { revision: 2, reason: 'Submit for review' })
  assert.equal(planOnboardingTransition({ ...submission, from: 'rejected', revision: 2 }).revision, 3)
  assert.throws(() => planOnboardingTransition({ ...submission, from: 'submitted', to: 'approved', reason: ' ' }), /reason/)
  assert.throws(() => planOnboardingTransition({ ...submission, to: 'approved' }), /transition/)
})

test('submitted and approved documents are immutable until a new revision is opened', () => {
  assert.equal(onboardingDocumentRevision('draft', 0), 1)
  assert.equal(onboardingDocumentRevision('corrections_requested', 2), 3)
  assert.throws(() => onboardingDocumentRevision('submitted', 2), /cannot be changed/)
  assert.throws(() => onboardingDocumentRevision('approved', 2), /cannot be changed/)
})
