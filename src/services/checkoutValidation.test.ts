import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ZodError } from 'zod'
import { formatCheckoutValidationError } from './checkoutValidation.js'
import {
  deliveryAddressSchema,
  parseCheckoutDeliveryAddress,
  pickupContactSchema,
} from './deliveryAddress.js'

const completeAddress = {
  label: 'Home',
  recipientName: 'Ayesha Khan',
  phone: '+923001234567',
  houseNo: '12',
  street: 'Main Blvd',
  area: 'Clifton',
  city: 'Karachi',
  state: 'Sindh',
  country: 'Pakistan',
  landmark: 'Near Park',
  deliveryInstructions: 'Call on arrival',
  lat: 24.8138,
  lng: 67.0224,
  latitude: 24.8138,
  longitude: 67.0224,
  isDefault: true,
}

function validationMessage(run: () => unknown): string {
  try {
    run()
  } catch (error) {
    assert.ok(error instanceof ZodError, 'expected a ZodError')
    return formatCheckoutValidationError(error)
  }
  assert.fail('expected validation to fail')
}

describe('checkout delivery address reconstruction', () => {
  it('preserves client state and country through delivery address validation', () => {
    const address = parseCheckoutDeliveryAddress(completeAddress, {
      recipientName: 'Ayesha Khan',
      recipientPhone: '+923001234567',
      addressLine: '12 Main Blvd, Clifton, Karachi',
    })
    assert.equal(address.state, 'Sindh')
    assert.equal(address.country, 'Pakistan')
    assert.equal(address.phone, '03001234567')
    assert.equal(address.line, '12, Main Blvd, Clifton, Karachi (Near Park)')
    assert.equal(address.lat, 24.8138)
    assert.equal(address.lng, 67.0224)
  })

  it('accepts a complete saved client address instead of rejecting Required', () => {
    const saved = {
      id: 'addr-1',
      label: 'Home',
      line: 'House 12, Main Blvd, Clifton, Karachi',
      recipientName: 'Ayesha Khan',
      phone: '03001234567',
      houseNo: '12',
      street: 'Main Blvd',
      area: 'Clifton',
      city: 'Karachi',
      state: 'Sindh',
      country: 'Pakistan',
      latitude: 24.8138,
      longitude: 67.0224,
      lat: 24.8138,
      lng: 67.0224,
    }
    const address = parseCheckoutDeliveryAddress(
      { ...saved, recipientName: saved.recipientName, phone: saved.phone },
      { recipientName: 'Ayesha Khan', recipientPhone: '03001234567', addressLine: saved.line },
    )
    assert.equal(address.state, 'Sindh')
    assert.equal(address.country, 'Pakistan')
  })

  it('reports a missing state/country as a field-specific error', () => {
    const missingState = validationMessage(() =>
      parseCheckoutDeliveryAddress({ ...completeAddress, state: undefined }),
    )
    assert.equal(missingState, 'Complete the state / province field')

    const missingCountry = validationMessage(() =>
      parseCheckoutDeliveryAddress({ ...completeAddress, country: undefined }),
    )
    assert.equal(missingCountry, 'Complete the country field')
  })

  it('does not invent state/country when the address payload is empty', () => {
    assert.equal(
      validationMessage(() => parseCheckoutDeliveryAddress({}, { recipientName: 'Ayesha', recipientPhone: '03001234567' })),
      'Complete the state / province field',
    )
  })

  it('keeps schema validation for invalid state/country values', () => {
    assert.equal(
      validationMessage(() =>
        parseCheckoutDeliveryAddress({ ...completeAddress, state: 'California' }),
      ),
      'Select a valid Pakistani province or region',
    )
    assert.equal(
      validationMessage(() =>
        parseCheckoutDeliveryAddress({ ...completeAddress, country: 'India' }),
      ),
      'Delivery addresses must be within Pakistan',
    )
  })

  it('reports short fields with their name and minimum length', () => {
    assert.equal(
      validationMessage(() =>
        deliveryAddressSchema.parse({ ...completeAddress, street: 'A' }),
      ),
      'Complete the street field (at least 2 characters)',
    )
    assert.equal(
      validationMessage(() =>
        deliveryAddressSchema.parse({ ...completeAddress, state: 42 }),
      ),
      'Check the state / province field',
    )
    assert.equal(
      validationMessage(() =>
        deliveryAddressSchema.parse({ ...completeAddress, street: 'x'.repeat(121) }),
      ),
      'Shorten the street field (maximum 120 characters)',
    )
  })
})

describe('checkout pickup contact validation', () => {
  it('names the missing pickup contact field', () => {
    assert.equal(
      validationMessage(() => pickupContactSchema.parse({})),
      'Complete the recipient name field',
    )
    assert.equal(
      validationMessage(() => pickupContactSchema.parse({ recipientName: 'Ayesha Khan' })),
      'Complete the phone number field',
    )
  })

  it('keeps short-field and format messages actionable', () => {
    assert.equal(
      validationMessage(() =>
        pickupContactSchema.parse({ recipientName: 'Ayesha Khan', phone: '123' }),
      ),
      'Complete the phone number field (at least 8 characters)',
    )
  })
})
