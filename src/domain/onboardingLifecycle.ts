export const onboardingStatuses = ['draft', 'submitted', 'corrections_requested', 'rejected', 'approved', 'suspended'] as const
export type OnboardingStatus = typeof onboardingStatuses[number]

const transitions: Record<OnboardingStatus, readonly OnboardingStatus[]> = {
  draft: ['submitted'],
  submitted: ['corrections_requested', 'rejected', 'approved'],
  corrections_requested: ['submitted'],
  rejected: ['submitted'],
  approved: ['suspended'],
  suspended: ['submitted'],
}

export function planOnboardingTransition(input: {
  from: OnboardingStatus; to: OnboardingStatus; revision: number; reason: string
  requiredCategories: readonly string[]; submittedCategories: readonly string[]
}): { revision: number; reason: string } {
  const reason = input.reason.trim()
  if (!reason || reason.length > 1000) throw new Error('A reason of up to 1000 characters is required')
  if (!Number.isSafeInteger(input.revision) || input.revision < 0 || input.revision >= 2_147_483_647) {
    throw new Error('Invalid application revision')
  }
  if (!transitions[input.from]?.includes(input.to)) throw new Error('Invalid application transition')
  if (input.to === 'submitted') {
    const required = input.requiredCategories.map((value) => value.trim()).filter(Boolean)
    if (!required.length) throw new Error('Required document categories have not been configured')
    const supplied = new Set(input.submittedCategories.map((value) => value.trim()))
    const missing = required.filter((category) => !supplied.has(category))
    if (missing.length) throw new Error(`Missing document categories: ${missing.join(', ')}`)
  }
  return { revision: input.revision + (input.to === 'submitted' ? 1 : 0), reason }
}

export function onboardingDocumentRevision(status: OnboardingStatus, revision: number): number {
  if (!['draft', 'corrections_requested', 'rejected', 'suspended'].includes(status) ||
    !Number.isSafeInteger(revision) || revision < 0 || revision >= 2_147_483_647) {
    throw new Error('Documents cannot be changed in this application state')
  }
  return revision + 1
}
