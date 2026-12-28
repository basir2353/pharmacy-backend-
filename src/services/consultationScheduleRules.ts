import { isCompleteConsultationPolicyConfiguration, slotMatchesConsultationPolicy } from './consultationPolicyConfig.js'

export type SchedulePolicy = {
  enabled: boolean; approvalReference: string | null; approvedAt: Date | null
  cancellationLeadMinutes: number | null; rescheduleLeadMinutes: number | null
  slotDurationMinutes?: number | null; consultationFee?: { toString(): string } | string | number | null
  feeCurrency?: string | null; timeZone?: string | null; operatingHours?: unknown
}

export function approvedSchedulePolicy(policy: SchedulePolicy, now = new Date()) {
  const configuration = { slotDurationMinutes: policy.slotDurationMinutes ?? null,
    feeAmount: policy.consultationFee == null ? null : String(policy.consultationFee), feeCurrency: policy.feeCurrency ?? null,
    timeZone: policy.timeZone ?? null, operatingHours: policy.operatingHours ?? null }
  return policy.enabled && isCompleteConsultationPolicyConfiguration(configuration) &&
    Boolean(policy.approvalReference?.trim()) && Boolean(policy.approvedAt && policy.approvedAt <= now) &&
    policy.cancellationLeadMinutes != null && Number.isInteger(policy.cancellationLeadMinutes) && policy.cancellationLeadMinutes >= 0 &&
    policy.rescheduleLeadMinutes != null && Number.isInteger(policy.rescheduleLeadMinutes) && policy.rescheduleLeadMinutes >= 0
}

export function validConsultationPolicySlot(input: {
  startsAt: Date; endsAt: Date; policy: SchedulePolicy
}) {
  return approvedSchedulePolicy(input.policy) && slotMatchesConsultationPolicy({ ...input, configuration: {
    slotDurationMinutes: input.policy.slotDurationMinutes ?? null,
    feeAmount: input.policy.consultationFee == null ? null : String(input.policy.consultationFee),
    feeCurrency: input.policy.feeCurrency ?? null, timeZone: input.policy.timeZone ?? null,
    operatingHours: input.policy.operatingHours ?? null,
  } })
}

export function canChangeAppointment(startsAt: Date, leadMinutes: number, now = new Date()) {
  return Number.isFinite(startsAt.getTime()) && Number.isInteger(leadMinutes) && leadMinutes >= 0 &&
    startsAt.getTime() - now.getTime() >= leadMinutes * 60_000 && startsAt > now
}

export function withinConsultationBookingWindow(startsAt: Date, policy: {
  minNoticeMinutes?: number | null; bookingHorizonDays?: number | null
}, now = new Date()) {
  const start = startsAt.getTime()
  const current = now.getTime()
  const notice = policy.minNoticeMinutes ?? 0
  const horizon = policy.bookingHorizonDays
  if (!Number.isFinite(start) || !Number.isFinite(current) || start <= current ||
    !Number.isInteger(notice) || notice < 0 ||
    (horizon != null && (!Number.isInteger(horizon) || horizon < 0))) return false
  const delay = start - current
  return delay >= notice * 60_000 && (horizon == null || delay <= horizon * 86_400_000)
}

export function validSlotRange(startsAt: Date, endsAt: Date, now = new Date()) {
  return Number.isFinite(startsAt.getTime()) && Number.isFinite(endsAt.getTime()) && startsAt > now && endsAt > startsAt
}
