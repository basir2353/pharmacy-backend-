export const CONSULTATION_RESPONSE_TARGET_MINUTES = 15

export type ConsultationResponseMetric = {
  firstCustomerMessageAt: string | null
  firstPharmacistResponseAt: string | null
  responseMinutes: number | null
  metTarget: boolean | null
  targetMinutes: number
}

/** Measure the first pharmacist reply after the first customer message. */
export function measureConsultationResponse(
  messages: Array<{ from: string; createdAt: Date }>,
  targetMinutes = CONSULTATION_RESPONSE_TARGET_MINUTES,
): ConsultationResponseMetric {
  const ordered = [...messages].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
  const firstCustomer = ordered.find((message) => message.from === 'patient')
  const firstStaff = firstCustomer
    ? ordered.find((message) => message.from === 'staff' && message.createdAt.getTime() >= firstCustomer.createdAt.getTime())
    : undefined
  if (!firstCustomer) {
    return { firstCustomerMessageAt: null, firstPharmacistResponseAt: null, responseMinutes: null, metTarget: null, targetMinutes }
  }
  if (!firstStaff) {
    return { firstCustomerMessageAt: firstCustomer.createdAt.toISOString(), firstPharmacistResponseAt: null,
      responseMinutes: null, metTarget: null, targetMinutes }
  }
  const responseMinutes = Math.max(0, Math.round((firstStaff.createdAt.getTime() - firstCustomer.createdAt.getTime()) / 60_000))
  return {
    firstCustomerMessageAt: firstCustomer.createdAt.toISOString(),
    firstPharmacistResponseAt: firstStaff.createdAt.toISOString(),
    responseMinutes,
    metTarget: responseMinutes <= targetMinutes,
    targetMinutes,
  }
}
