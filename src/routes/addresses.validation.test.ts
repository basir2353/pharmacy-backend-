import assert from 'node:assert/strict'
import test from 'node:test'
import { ZodError } from 'zod'
import { HttpError } from '../lib/http.js'
import { validateCustomerAddress } from './addresses.js'

const validAddress = {
  label: 'Home',
  recipientName: 'Ayesha Khan',
  phone: '+92 300 1234567',
  houseNo: '12',
  street: 'Main Boulevard',
  area: 'Clifton',
  city: 'Karachi',
  state: 'sindh',
  country: 'pk',
  landmark: 'Near park',
  deliveryInstructions: 'Call on arrival',
  latitude: 24.8607,
  longitude: 67.0011,
}

test('accepts a complete address and normalizes delivery fields', () => {
  const address = validateCustomerAddress(validAddress)

  assert.equal(address.recipientName, 'Ayesha Khan')
  assert.equal(address.houseNo, '12')
  assert.equal(address.street, 'Main Boulevard')
  assert.equal(address.area, 'Clifton')
  assert.equal(address.city, 'Karachi')
  assert.equal(address.phone, '03001234567')
  assert.equal(address.state, 'Sindh')
  assert.equal(address.country, 'Pakistan')
  assert.equal(address.deliveryInstructions, 'Call on arrival')
  assert.equal(address.lat, 24.8607)
  assert.equal(address.lng, 67.0011)
  assert.match(address.line, /12, Main Boulevard, Clifton, Karachi/)
})

test('rejects missing state and country with field-specific validation errors', () => {
  assert.throws(
    () =>
      validateCustomerAddress({
        ...validAddress,
        state: '',
        country: '',
      }),
    (error: unknown) => {
      assert.ok(error instanceof ZodError)
      assert.deepEqual(
        [...new Set(error.issues.map((issue) => issue.path.join('.')))],
        ['state', 'country'],
      )
      assert.ok(
        error.issues.some(
          (issue) =>
            issue.path.join('.') === 'state' &&
            issue.message === 'Select a valid Pakistani province or region',
        ),
      )
      assert.ok(
        error.issues.some(
          (issue) =>
            issue.path.join('.') === 'country' &&
            issue.message === 'Delivery addresses must be within Pakistan',
        ),
      )
      return true
    },
  )
})

test('rejects non-Pakistani state or country values', () => {
  assert.throws(
    () =>
      validateCustomerAddress({
        ...validAddress,
        state: 'Not a province',
        country: 'India',
      }),
    (error: unknown) => {
      assert.ok(error instanceof ZodError)
      assert.deepEqual(
        [...new Set(error.issues.map((issue) => issue.path.join('.')))],
        ['state', 'country'],
      )
      return true
    },
  )
})

test('rejects incomplete structured fields required by checkout', () => {
  assert.throws(
    () =>
      validateCustomerAddress({
        ...validAddress,
        recipientName: '',
        houseNo: '',
        street: '',
        area: '',
      }),
    (error: unknown) => {
      assert.ok(error instanceof ZodError)
      const paths = error.issues.map((issue) => issue.path.join('.'))
      assert.deepEqual(paths, ['recipientName', 'houseNo', 'street', 'area'])
      return true
    },
  )
})

test('rejects N/A and Local area placeholders', () => {
  assert.throws(
    () =>
      validateCustomerAddress({
        ...validAddress,
        houseNo: 'N/A',
      }),
    (error: unknown) => {
      assert.ok(error instanceof HttpError)
      assert.equal(error.status, 400)
      assert.match(error.message, /house or flat number/i)
      return true
    },
  )
  assert.throws(
    () =>
      validateCustomerAddress({
        ...validAddress,
        area: 'Local area',
      }),
    (error: unknown) => {
      assert.ok(error instanceof HttpError)
      assert.equal(error.status, 400)
      assert.match(error.message, /actual area/i)
      return true
    },
  )
})

test('requires a map pin inside Pakistan', () => {
  assert.throws(
    () =>
      validateCustomerAddress({
        ...validAddress,
        latitude: null,
        longitude: null,
      }),
    (error: unknown) => {
      assert.ok(error instanceof HttpError)
      assert.equal(error.status, 400)
      assert.match(error.message, /verified map location/i)
      return true
    },
  )
  assert.throws(
    () =>
      validateCustomerAddress({
        ...validAddress,
        latitude: 40.7128,
        longitude: -74.006,
      }),
    (error: unknown) => {
      assert.ok(error instanceof HttpError)
      assert.equal(error.status, 400)
      assert.match(error.message, /within Pakistan/i)
      return true
    },
  )
})
