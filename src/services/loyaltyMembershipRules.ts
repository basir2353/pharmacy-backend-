export type ExistingMembershipState = { tierId: string; ended: boolean }
export type MembershipTransitionKind = 'none' | 'enrolled' | 'reactivated' | 'tier_changed' | 'ended'

export function membershipTransitionKind(current: ExistingMembershipState | null, nextTierId: string | null): MembershipTransitionKind {
  if (!current) return nextTierId ? 'enrolled' : 'none'
  if (current.ended) return nextTierId ? 'reactivated' : 'none'
  if (!nextTierId) return 'ended'
  return current.tierId === nextTierId ? 'none' : 'tier_changed'
}

export function qualifyingWindowStart(now: Date, qualifyingPeriodDays: number) {
  return new Date(now.getTime() - qualifyingPeriodDays * 86_400_000)
}

export function sumEligibleSpendMinor(bases: Array<bigint | null>): bigint {
  return bases.reduce<bigint>((sum, basis) => basis != null && basis > 0n ? sum + basis : sum, 0n)
}

export function tierThresholdMinor(eligibility: unknown): number | null {
  if (!eligibility || typeof eligibility !== 'object' || Array.isArray(eligibility)) return null
  const record = eligibility as Record<string, unknown>
  if (typeof record.minEligibleSpendMinor === 'number' && Number.isInteger(record.minEligibleSpendMinor) && record.minEligibleSpendMinor >= 0) {
    return record.minEligibleSpendMinor
  }
  return null
}
