import { z } from 'zod'

const localTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
const operatingWindow = z.object({
  weekday: z.number().int().min(0).max(6),
  startLocal: localTime,
  endLocal: localTime,
}).strict().refine((window) => window.startLocal < window.endLocal, 'Operating window must end after it starts')

export const consultationPolicyConfigurationSchema = z.object({
  slotDurationMinutes: z.number().int().positive().max(2_147_483_647).nullable(),
  feeAmount: z.string().regex(/^\d{1,10}(\.\d{1,2})?$/).nullable(),
  feeCurrency: z.string().regex(/^[A-Z]{3}$/).nullable(),
  timeZone: z.string().trim().min(1).max(100).nullable(),
  operatingHours: z.array(operatingWindow).max(100).nullable(),
}).strict().superRefine((config, ctx) => {
  if ((config.feeAmount === null) !== (config.feeCurrency === null)) {
    ctx.addIssue({ code: 'custom', path: ['feeCurrency'], message: 'Fee amount and currency must be supplied together' })
  }
  if ((config.timeZone === null) !== (config.operatingHours === null)) {
    ctx.addIssue({ code: 'custom', path: ['operatingHours'], message: 'Time zone and operating hours must be supplied together' })
  }
  if (config.timeZone) {
    try { new Intl.DateTimeFormat('en', { timeZone: config.timeZone }).format(new Date(0)) }
    catch { ctx.addIssue({ code: 'custom', path: ['timeZone'], message: 'Use a supported IANA time zone' }) }
  }
  const byDay = new Map<number, Array<{ startLocal: string; endLocal: string }>>()
  for (const window of config.operatingHours ?? []) byDay.set(window.weekday, [...(byDay.get(window.weekday) ?? []), window])
  for (const windows of byDay.values()) {
    windows.sort((a, b) => a.startLocal.localeCompare(b.startLocal))
    for (let index = 1; index < windows.length; index++) {
      if (windows[index].startLocal < windows[index - 1].endLocal) {
        ctx.addIssue({ code: 'custom', path: ['operatingHours'], message: 'Operating windows cannot overlap' })
        break
      }
    }
  }
})

export type ConsultationPolicyConfiguration = z.infer<typeof consultationPolicyConfigurationSchema>
type CompleteConsultationPolicyConfiguration = {
  slotDurationMinutes: number
  feeAmount: string
  feeCurrency: string
  timeZone: string
  operatingHours: NonNullable<ConsultationPolicyConfiguration['operatingHours']>
}

function completeConfiguration(input: unknown): CompleteConsultationPolicyConfiguration | null {
  const parsed = consultationPolicyConfigurationSchema.safeParse(input)
  if (!parsed.success) return null
  const config = parsed.data
  if (config.slotDurationMinutes === null || config.feeAmount === null || config.feeCurrency === null ||
    config.timeZone === null || config.operatingHours === null) return null
  return { slotDurationMinutes: config.slotDurationMinutes, feeAmount: config.feeAmount,
    feeCurrency: config.feeCurrency, timeZone: config.timeZone, operatingHours: config.operatingHours }
}

export function isCompleteConsultationPolicyConfiguration(input: unknown): input is ConsultationPolicyConfiguration {
  return completeConfiguration(input) !== null
}

export function slotMatchesConsultationPolicy(input: {
  startsAt: Date; endsAt: Date; configuration: unknown
}) {
  const config = completeConfiguration(input.configuration)
  if (!config) return false
  if (input.endsAt.getTime() - input.startsAt.getTime() !== config.slotDurationMinutes * 60_000) return false
  if (!Number.isFinite(input.startsAt.getTime()) || !Number.isFinite(input.endsAt.getTime())) return false
  if (input.startsAt.getUTCSeconds() !== 0 || input.startsAt.getUTCMilliseconds() !== 0 ||
    input.endsAt.getUTCSeconds() !== 0 || input.endsAt.getUTCMilliseconds() !== 0) return false
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: config.timeZone, weekday: 'short', hour: '2-digit',
    minute: '2-digit', hourCycle: 'h23' }).formatToParts(input.startsAt)
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  const weekday = weekdays.indexOf(values.weekday)
  const startLocal = `${values.hour}:${values.minute}`
  const endParts = new Intl.DateTimeFormat('en-US', { timeZone: config.timeZone, weekday: 'short', hour: '2-digit',
    minute: '2-digit', hourCycle: 'h23' }).formatToParts(input.endsAt)
  const endValues = Object.fromEntries(endParts.map((part) => [part.type, part.value]))
  const endLocal = `${endValues.hour}:${endValues.minute}`
  return weekday >= 0 && endValues.weekday === values.weekday && config.operatingHours.some((window) =>
    window.weekday === weekday && window.startLocal <= startLocal && window.endLocal >= endLocal)
}
