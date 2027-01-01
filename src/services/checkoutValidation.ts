import type { ZodError, ZodIssue } from 'zod'

const FIELD_LABELS: Record<string, string> = {
  recipientName: 'recipient name',
  recipientPhone: 'recipient phone',
  phone: 'phone number',
  houseNo: 'house / flat number',
  street: 'street',
  area: 'area',
  city: 'city',
  state: 'state / province',
  country: 'country',
  label: 'address label',
  landmark: 'landmark',
  deliveryInstructions: 'delivery instructions',
  address: 'delivery address',
  addressId: 'delivery address',
  addressLine: 'delivery address',
  pickupContact: 'pickup contact',
  deliveryType: 'delivery method',
  paymentLabel: 'payment method',
  paymentStatus: 'payment status',
  idempotencyKey: 'checkout request key',
  promoCode: 'promo code',
  prescriptionNumber: 'prescription number',
  items: 'cart items',
  productId: 'product',
  quantity: 'quantity',
  lat: 'map pin',
  lng: 'map pin',
  latitude: 'map pin',
  longitude: 'map pin',
}

function fieldLabel(issue: ZodIssue): string {
  const key = issue.path?.length ? String(issue.path[issue.path.length - 1]) : ''
  if (!key) return ''
  return (
    FIELD_LABELS[key] ??
    key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase()
  )
}

function isMissingMessage(issue: ZodIssue, message: string): boolean {
  return (
    issue.code === 'invalid_type' &&
    (/^required$/i.test(message) || /received (undefined|null)/i.test(message))
  )
}

/**
 * Convert the first Zod issue from a checkout parse into an actionable message.
 * Bare "Required" / "String must contain..." errors always name the field.
 */
export function formatCheckoutValidationError(error: ZodError): string {
  const issue = error.issues[0]
  if (!issue) return 'Check the order details'
  const field = fieldLabel(issue)
  const message = issue.message || 'Check the order details'

  if (isMissingMessage(issue, message)) {
    return field ? `Complete the ${field} field` : 'Complete the required order details'
  }

  if (issue.code === 'too_small') {
    const minimum =
      'minimum' in issue && typeof issue.minimum === 'number' ? issue.minimum : null
    if (!field) return message
    return minimum != null && minimum > 1
      ? `Complete the ${field} field (at least ${minimum} characters)`
      : `Complete the ${field} field`
  }

  if (issue.code === 'too_big') {
    if (!field) return message
    const maximum =
      'maximum' in issue && typeof issue.maximum === 'number' ? issue.maximum : null
    if (maximum == null) return `Check the ${field} field`
    return 'type' in issue && issue.type === 'string'
      ? `Shorten the ${field} field (maximum ${maximum} characters)`
      : `The ${field} field must be at most ${maximum}`
  }

  if (
    issue.code === 'invalid_type' ||
    /^required$/i.test(message) ||
    /^invalid input\b/i.test(message)
  ) {
    return field ? `Check the ${field} field` : 'Check the order details'
  }

  return message
}
