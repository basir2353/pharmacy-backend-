import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import test, { after, before } from 'node:test'
import { createApp } from '../app.js'
import { hashPassword, signToken } from '../lib/auth.js'
import { prisma } from '../lib/prisma.js'
import { parseCheckoutDeliveryAddress } from './customerOrders.js'

const app = createApp()
const suffix = `${Date.now().toString(36)}`

let server: http.Server
let baseUrl = ''
let customerToken = ''
let customerId = ''
let storeId = ''
let productId = ''
let mismatchedCityAddressId = ''
const createdUserIds: string[] = []
const createdStoreIds: string[] = []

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

before(async () => {
  const passwordHash = await hashPassword('AddrGps!234')
  const user = await prisma.user.create({
    data: {
      email: `addr.gps.${suffix}@hera.care`,
      name: 'Addr GPS QA',
      role: 'CUSTOMER',
      passwordHash,
      emailVerifiedAt: new Date(),
    },
  })
  customerId = user.id
  createdUserIds.push(user.id)
  customerToken = signToken({
    id: user.id,
    email: user.email,
    name: user.name,
    role: 'CUSTOMER',
    storeId: null,
  })

  const store = await prisma.store.create({
    data: {
      code: `G${suffix.slice(0, 7)}`.toUpperCase().slice(0, 12),
      name: 'GPS-Only Test Pharmacy',
      address: 'Main Road, F-10, Islamabad',
      city: 'Islamabad',
      area: 'F-10',
      country: 'Pakistan',
      deliveryCities: ['Islamabad'],
      maxDeliveryDistanceKm: 10,
      mapLat: 33.6844,
      mapLng: 73.0479,
      openUntil: '11:59 PM',
      status: 'active',
      isOpen: true,
      acceptingOrders: true,
    },
  })
  storeId = store.id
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

  const product = await prisma.product.create({
    data: {
      storeId: store.id,
      sku: `GPS-${suffix}`,
      name: `GPS Only Product ${suffix}`,
      price: 150,
      stock: 10,
      expiry: '12/2030',
      held: false,
      onlineSale: true,
      published: true,
      rxRequired: false,
    },
  })
  productId = product.id

  const address = await prisma.customerAddress.create({
    data: {
      customerId,
      label: 'Mismatched City Text',
      line: 'House 1, Lane, Karachi',
      recipientName: 'Addr GPS QA',
      houseNo: '1',
      street: 'Lane',
      subCity: 'Local area',
      city: 'Karachi',
      state: 'Sindh',
      country: 'Pakistan',
      phone: '+923001234567',
      // Islamabad pin right next to the Islamabad store, despite Karachi city text.
      latitude: 33.6845,
      longitude: 73.048,
      isDefault: true,
    },
  })
  mismatchedCityAddressId = address.id

  await new Promise<void>((resolve, reject) => {
    server = http.createServer(app)
    server.listen(0, () => {
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
      resolve()
    })
    server.on('error', reject)
  })
})

after(async () => {
  await new Promise<void>((resolve) => server?.close(() => resolve()))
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
  await prisma.$disconnect()
})

test('checkout address parsing keeps Karachi city text with an Islamabad pin', () => {
  const address = parseCheckoutDeliveryAddress({
    label: 'Home',
    recipientName: 'Addr GPS QA',
    phone: '+923001234567',
    houseNo: '1',
    street: 'Lane',
    area: 'Local area',
    city: 'Karachi',
    state: 'Islamabad Capital Territory',
    country: 'Pakistan',
    lat: 33.6844,
    lng: 73.0479,
  })
  assert.equal(address.city, 'Karachi')
  assert.equal(address.lat, 33.6844)
  assert.equal(address.lng, 73.0479)
})

test('quote accepts a saved address whose city text mismatches its Islamabad PIN', async () => {
  const response = await api('POST', '/orders/quote', {
    token: customerToken,
    body: {
      storeId,
      deliveryType: 'standard',
      addressId: mismatchedCityAddressId,
      items: [{ productId, quantity: 1 }],
    },
  })
  assert.equal(response.status, 200)
  assert.equal(typeof response.body?.total, 'number')
  assert.equal(typeof response.body?.deliveryDistanceKm, 'number')
  assert.ok(Number(response.body?.deliveryDistanceKm) < 5)
})

test('nearby stores uses GPS distance and does not gate on mismatched city text', async () => {
  const response = await api('POST', '/orders/nearby-stores', {
    token: customerToken,
    body: {
      addressId: mismatchedCityAddressId,
      deliveryType: 'standard',
    },
  })
  assert.equal(response.status, 200)
  const stores = response.body?.stores as Array<{ id: string; distanceKm: number | null }>
  assert.ok(Array.isArray(stores))
  const matched = stores.find((store) => store.id === storeId)
  assert.ok(matched)
  assert.ok(typeof matched.distanceKm === 'number' && matched.distanceKm < 5)
})

test('no order is created by the GPS-only quote/nearby checks', async () => {
  const count = await prisma.order.count({ where: { customerId } })
  assert.equal(count, 0)
})
