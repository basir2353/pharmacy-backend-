import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import test, { after, before } from 'node:test'
import { createApp } from '../app.js'
import { hashPassword, signToken } from '../lib/auth.js'
import { prisma } from '../lib/prisma.js'

const app = createApp()
const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`

let server: http.Server
let baseUrl = ''
let customerToken = ''
let customerId = ''
let storeId = ''
let wideStoreId = ''
let noCoordsStoreId = ''
let productId = ''
let wideProductId = ''
let noCoordsProductId = ''
let nearAddressId = ''
let farAddressId = ''
let missingCoordsAddressId = ''
let foreignAddressId = ''
const createdStoreIds: string[] = []
const createdUserIds: string[] = []

function tokenFor(user: { id: string; email: string; name: string }) {
  return signToken({
    id: user.id,
    email: user.email,
    name: user.name,
    role: 'CUSTOMER',
    storeId: null,
  })
}

async function api(method: string, path: string, options: { token?: string; body?: unknown } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  })
  const text = await response.text()
  let payload: Record<string, unknown> | null = null
  try {
    payload = text ? (JSON.parse(text) as Record<string, unknown>) : null
  } catch {
    payload = { raw: text }
  }
  return { status: response.status, body: payload }
}

async function createStore(input: {
  code: string
  name: string
  mapLat: number | null
  mapLng: number | null
  maxDeliveryDistanceKm: number | null
  deliveryCities?: string[]
}) {
  const store = await prisma.store.create({
    data: {
      code: input.code,
      name: input.name,
      address: 'Test address, Karachi',
      city: 'Karachi',
      area: 'Clifton',
      country: 'Pakistan',
      deliveryCities: input.deliveryCities ?? [],
      mapLat: input.mapLat,
      mapLng: input.mapLng,
      maxDeliveryDistanceKm: input.maxDeliveryDistanceKm,
      openUntil: '11:59 PM',
      status: 'active',
      isOpen: true,
      acceptingOrders: true,
    },
  })
  createdStoreIds.push(store.id)
  await prisma.storeDeliveryOption.create({
    data: {
      storeId: store.id,
      type: 'standard',
      label: 'Standard',
      available: true,
      fee: 100,
      etaMinutes: 30,
      deliveryArea: '',
    },
  })
  await prisma.chargeRule.create({
    data: {
      storeId: store.id,
      kind: 'DELIVERY',
      label: 'Standard flat',
      mode: 'FIXED',
      amount: 100,
      deliveryType: 'standard',
      active: true,
    },
  })
  return store
}

async function createProduct(storeIdValue: string, sku: string) {
  return prisma.product.create({
    data: {
      storeId: storeIdValue,
      sku,
      name: `Radius Test Product ${sku}`,
      price: 200,
      stock: 10,
      expiry: '12/2030',
      held: false,
      onlineSale: true,
      published: true,
      rxRequired: false,
    },
  })
}

before(async () => {
  const passwordHash = await hashPassword('Radius!234')
  const user = await prisma.user.create({
    data: {
      email: `radius.qa.${suffix}@hera.care`,
      name: 'Radius QA',
      role: 'CUSTOMER',
      passwordHash,
      emailVerifiedAt: new Date(),
    },
  })
  customerId = user.id
  createdUserIds.push(user.id)
  customerToken = tokenFor(user)

  const store = await createStore({
    code: `R${suffix.slice(0, 7)}`.toUpperCase().slice(0, 12),
    name: 'Radius Test Pharmacy',
    mapLat: 24.8607,
    mapLng: 67.0011,
    // Legacy per-store radius + city list below the platform radius: both must be ignored.
    maxDeliveryDistanceKm: 40,
    deliveryCities: ['Islamabad'],
  })
  storeId = store.id
  const product = await createProduct(store.id, `RAD-${suffix}`)
  productId = product.id

  const wideStore = await createStore({
    code: `W${suffix.slice(0, 7)}`.toUpperCase().slice(0, 12),
    name: 'Wide Radius Test Pharmacy',
    mapLat: 24.8607,
    mapLng: 67.0011,
    // Legacy per-store radius above the default: ignored; platform radius governs.
    maxDeliveryDistanceKm: 2000,
  })
  wideStoreId = wideStore.id
  const wideProduct = await createProduct(wideStore.id, `WIDE-${suffix}`)
  wideProductId = wideProduct.id

  const noCoordsStore = await createStore({
    code: `N${suffix.slice(0, 7)}`.toUpperCase().slice(0, 12),
    name: 'No Pin Test Pharmacy',
    mapLat: null,
    mapLng: null,
    maxDeliveryDistanceKm: 1825,
  })
  noCoordsStoreId = noCoordsStore.id
  const noCoordsProduct = await createProduct(noCoordsStore.id, `NOPIN-${suffix}`)
  noCoordsProductId = noCoordsProduct.id

  const near = await prisma.customerAddress.create({
    data: {
      customerId,
      label: 'Near Home',
      line: '4, Shahrah-e-Faisal, Clifton, Karachi',
      recipientName: 'Radius QA',
      houseNo: '4',
      street: 'Shahrah-e-Faisal',
      subCity: 'Clifton',
      city: 'Karachi',
      state: 'Sindh',
      country: 'Pakistan',
      phone: '+923001234567',
      latitude: 24.88,
      longitude: 67.03,
      isDefault: false,
    },
  })
  nearAddressId = near.id

  const far = await prisma.customerAddress.create({
    data: {
      customerId,
      label: 'Far Home',
      line: '12, Main Boulevard, Gulshan, Karachi',
      recipientName: 'Radius QA',
      houseNo: '12',
      street: 'Main Boulevard',
      subCity: 'Gulshan',
      city: 'Karachi',
      state: 'Sindh',
      country: 'Pakistan',
      phone: '+923001234567',
      // Same Karachi metro, but ~55+ km from the store pin.
      latitude: 25.1,
      longitude: 67.4,
      isDefault: true,
    },
  })
  farAddressId = far.id

  const missing = await prisma.customerAddress.create({
    data: {
      customerId,
      label: 'No Pin Home',
      line: '9, Street 2, Clifton, Karachi',
      recipientName: 'Radius QA',
      houseNo: '9',
      street: 'Street 2',
      subCity: 'Clifton',
      city: 'Karachi',
      state: 'Sindh',
      country: 'Pakistan',
      phone: '+923001234567',
      latitude: null,
      longitude: null,
      isDefault: false,
    },
  })
  missingCoordsAddressId = missing.id

  const foreign = await prisma.customerAddress.create({
    data: {
      customerId,
      label: 'Foreign Home',
      line: '1, Sheikh Zayed Road, Dubai',
      recipientName: 'Radius QA',
      houseNo: '1',
      street: 'Sheikh Zayed Road',
      subCity: 'Dubai',
      city: 'Dubai',
      state: 'Dubai',
      country: 'United Arab Emirates',
      phone: '+971501234567',
      latitude: 25.2048,
      longitude: 55.2708,
      isDefault: false,
    },
  })
  foreignAddressId = foreign.id

  server = http.createServer(app)
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address() as AddressInfo
  baseUrl = `http://127.0.0.1:${address.port}`
})

after(async () => {
  if (customerId) {
    await prisma.customerAddress.deleteMany({ where: { customerId } }).catch(() => undefined)
  }
  if (createdUserIds.length) {
    await prisma.auditLog.deleteMany({ where: { actorId: { in: createdUserIds } } }).catch(() => undefined)
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } }).catch(() => undefined)
  }
  for (const id of createdStoreIds) {
    await prisma.storeDeliveryOption.deleteMany({ where: { storeId: id } }).catch(() => undefined)
    await prisma.chargeRule.deleteMany({ where: { storeId: id } }).catch(() => undefined)
    await prisma.product.deleteMany({ where: { storeId: id } }).catch(() => undefined)
    await prisma.storeAssignment.deleteMany({ where: { storeId: id } }).catch(() => undefined)
    await prisma.auditLog.deleteMany({ where: { storeId: id } }).catch(() => undefined)
    await prisma.store.delete({ where: { id } }).catch(() => undefined)
  }
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()))
  })
  await prisma.$disconnect()
})

test('legacy per-store radius and delivery city list are ignored for a nearby quote', async () => {
  const response = await api('POST', '/orders/quote', {
    token: customerToken,
    body: {
      storeId,
      deliveryType: 'standard',
      addressId: nearAddressId,
      items: [{ productId, quantity: 1 }],
    },
  })
  assert.equal(response.status, 200)
  assert.equal(typeof response.body?.total, 'number')
  assert.equal(typeof response.body?.deliveryDistanceKm, 'number')
})

test('legacy per-store 40 km radius no longer blocks an address ~55 km away', async () => {
  const response = await api('POST', '/orders/quote', {
    token: customerToken,
    body: {
      storeId,
      deliveryType: 'standard',
      addressId: farAddressId,
      items: [{ productId, quantity: 1 }],
    },
  })
  assert.equal(response.status, 200)
  assert.equal(typeof response.body?.total, 'number')
})

test('legacy per-store radius above the platform default does not block an in-country address', async () => {
  const response = await api('POST', '/orders/quote', {
    token: customerToken,
    body: {
      storeId: wideStoreId,
      deliveryType: 'standard',
      addressId: farAddressId,
      items: [{ productId: wideProductId, quantity: 1 }],
    },
  })
  assert.equal(response.status, 200)
  assert.equal(typeof response.body?.total, 'number')
})

test('quote fails closed when the selected saved address has no coordinates', async () => {
  const response = await api('POST', '/orders/quote', {
    token: customerToken,
    body: {
      storeId,
      deliveryType: 'standard',
      addressId: missingCoordsAddressId,
      items: [{ productId, quantity: 1 }],
    },
  })
  assert.equal(response.status, 400)
  assert.equal(response.body?.code, 'ADDRESS_GPS_REQUIRED')
})

test('quote fails closed when the selected saved address is outside Pakistan', async () => {
  const response = await api('POST', '/orders/quote', {
    token: customerToken,
    body: {
      storeId,
      deliveryType: 'standard',
      addressId: foreignAddressId,
      items: [{ productId, quantity: 1 }],
    },
  })
  assert.equal(response.status, 400)
  assert.equal(response.body?.code, 'ADDRESS_GPS_REQUIRED')
})

test('quote fails closed when the pharmacy has no coordinates', async () => {
  const response = await api('POST', '/orders/quote', {
    token: customerToken,
    body: {
      storeId: noCoordsStoreId,
      deliveryType: 'standard',
      addressId: nearAddressId,
      items: [{ productId: noCoordsProductId, quantity: 1 }],
    },
  })
  assert.equal(response.status, 400)
  assert.equal(response.body?.code, 'STORE_COORDINATES_MISSING')
})

test('checkout fails closed for an unverified saved address without creating an order', async () => {
  const beforeOrders = await prisma.order.count({ where: { customerId } })
  const response = await api('POST', '/orders/checkout', {
    token: customerToken,
    body: {
      deliveryType: 'standard',
      paymentLabel: 'Cash on Delivery',
      paymentStatus: 'unpaid',
      idempotencyKey: `radius_missing_pin_${suffix}`,
      items: [{ productId, quantity: 1 }],
      addressId: missingCoordsAddressId,
      addressLine: '9, Street 2, Clifton, Karachi',
      recipientName: 'Radius QA',
      recipientPhone: '+923001234567',
      address: {
        label: 'No Pin Home',
        recipientName: 'Radius QA',
        phone: '+923001234567',
        houseNo: '9',
        street: 'Street 2',
        area: 'Clifton',
        city: 'Karachi',
        state: 'Sindh',
        country: 'Pakistan',
        lat: 24.88,
        lng: 67.03,
      },
    },
  })
  assert.equal(response.status, 400)
  assert.equal(response.body?.code, 'ADDRESS_GPS_REQUIRED')
  const afterOrders = await prisma.order.count({ where: { customerId } })
  assert.equal(afterOrders, beforeOrders)
})
