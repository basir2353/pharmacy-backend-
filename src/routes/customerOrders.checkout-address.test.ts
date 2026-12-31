import assert from 'node:assert/strict'
import test from 'node:test'
import { ZodError } from 'zod'
import { HttpError } from '../lib/http.js'
import { pickupContactSchema } from '../services/deliveryAddress.js'
import { parseCheckoutDeliveryAddress } from './customerOrders.js'

const validDeliveryAddress = {
  label: 'Home',
  recipientName: 'Ayesha Khan',
  phone: '+923001234567',
  houseNo: '12',
  street: 'Main Boulevard',
  area: 'Clifton',
  city: 'Karachi',
  state: 'Sindh',
  country: 'Pakistan',
  lat: 24.8607,
  lng: 67.0011,
  isDefault: true,
}

test('accepts a valid delivery address with state and country', () => {
  const address = parseCheckoutDeliveryAddress(validDeliveryAddress)

  assert.equal(address.recipientName, 'Ayesha Khan')
  assert.equal(address.state, 'Sindh')
  assert.equal(address.country, 'Pakistan')
  assert.equal(address.line, '12, Main Boulevard, Clifton, Karachi')
})

test('rejects missing state and country with field-specific validation errors', () => {
  assert.throws(
    () =>
      parseCheckoutDeliveryAddress({
        ...validDeliveryAddress,
        state: undefined,
        country: undefined,
      }),
    (error: unknown) => {
      assert.ok(error instanceof ZodError)
      assert.deepEqual(
        error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
        [
          { path: 'state', message: 'Required' },
          { path: 'country', message: 'Required' },
        ],
      )
      return true
    },
  )
})

test('keeps mismatched typed city and GPS pin; eligibility uses GPS distance only', () => {
  const address = parseCheckoutDeliveryAddress({
    ...validDeliveryAddress,
    lat: 33.6844,
    lng: 73.0479,
  })

  assert.equal(address.city, 'Karachi')
  assert.equal(address.lat, 33.6844)
  assert.equal(address.lng, 73.0479)
})

test('still rejects coordinates outside Pakistan', () => {
  assert.throws(
    () =>
      parseCheckoutDeliveryAddress({
        ...validDeliveryAddress,
        lat: 40.7128,
        lng: -74.006,
      }),
    (error: unknown) => {
      assert.ok(error instanceof HttpError)
      assert.equal(error.status, 400)
      assert.match(error.message, /Pakistan/i)
      return true
    },
  )
})

test('still rejects missing state/country and invalid Foreign country', () => {
  assert.throws(
    () =>
      parseCheckoutDeliveryAddress({
        ...validDeliveryAddress,
        country: 'United States',
      }),
    ZodError,
  )
})

test('keeps pickup contact validation independent of delivery address fields', () => {
  const contact = pickupContactSchema.parse({
    recipientName: 'Pickup Customer',
    phone: '+923001234567',
  })

  assert.deepEqual(contact, {
    recipientName: 'Pickup Customer',
    phone: '+923001234567',
  })
  assert.throws(
    () => pickupContactSchema.parse({ recipientName: 'A', phone: '+923001234567' }),
    ZodError,
  )
})
