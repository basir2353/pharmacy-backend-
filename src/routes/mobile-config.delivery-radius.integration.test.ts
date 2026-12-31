import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import test, { after, before } from 'node:test'
import { Prisma } from '@prisma/client'
import { createApp } from '../app.js'
import { hashPassword, signToken } from '../lib/auth.js'
import { prisma } from '../lib/prisma.js'

const app = createApp()
const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`

type SavedSetting = {
  mobileConfig: Prisma.JsonValue
  currency: string
}

let originalSetting: SavedSetting | null = null
let touchedSetting = false
let server: http.Server
let baseUrl = ''
let adminToken = ''
let customerToken = ''
let adminUserId = ''
let customerId = ''
let storeId = ''
let productId = ''
let nearAddressId = ''
let lahoreAddressId = ''
const createdUserIds: string[] = []
const createdStoreIds: string[] = []

function tokenFor(user: { id: string; email: string; name: string }, role: 'ADMIN' | 'CUSTOMER') {
  return signToken({
    id: user.id,
    email: user.email,
    name: user.name,
    role,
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

async function restoreSetting() {
  if (!originalSetting) return
  await prisma.setting.update({
    where: { id: 'default' },
    data: {
      mobileConfig:
        originalSetting.mobileConfig === null
          ? Prisma.JsonNull
          : (originalSetting.mobileConfig as Prisma.InputJsonValue),
      currency: originalSetting.currency,
    },
  })
  touchedSetting = false
}

before(async () => {
  const existingSetting = await prisma.setting.findUnique({ where: { id: 'default' } })
  assert.ok(existingSetting, 'Default Setting row must exist for mobile-config integration test')
  originalSetting = {
    mobileConfig: existingSetting.mobileConfig,
    currency: existingSetting.currency,
  }

  const passwordHash = await hashPassword('MobileRadius!234')
  const admin = await prisma.user.create({
    data: {
      email: `mobile.radius.admin.${suffix}@hera.care`,
      name: 'Mobile Radius Admin',
      role: 'ADMIN',
      passwordHash,
      emailVerifiedAt: new Date(),
    },
  })
  adminUserId = admin.id
  createdUserIds.push(admin.id)
  adminToken = tokenFor(admin, 'ADMIN')

  const customer = await prisma.user.create({
    data: {
      email: `mobile.radius.customer.${suffix}@hera.care`,
      name: 'Mobile Radius Customer',
      role: 'CUSTOMER',
      passwordHash,
      emailVerifiedAt: new Date(),
    },
  })
  customerId = customer.id
  createdUserIds.push(customer.id)
  customerToken = tokenFor(customer, 'CUSTOMER')

  const store = await prisma.store.create({
    data: {
      code: `M${suffix.slice(0, 7)}`.toUpperCase().slice(0, 12),
      name: 'Mobile Radius Test Pharmacy',
      address: 'Test Address, Karachi',
      city: 'Karachi',
      area: 'Clifton',
      country: 'Pakistan',
      deliveryCities: ['Islamabad'],
      maxDeliveryDistanceKm: 2000,
      mapLat: 24.8607,
      mapLng: 67.0011,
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
      sku: `MCR-${suffix}`,
      name: `Mobile Config Radius Product ${suffix}`,
      price: 200,
      stock: 10,
      expiry: '12/2030',
      held: false,
      onlineSale: true,
      published: true,
      rxRequired: false,
    },
  })
  productId = product.id

  const near = await prisma.customerAddress.create({
    data: {
      customerId,
      label: 'Near Karachi',
      line: '4, Shahrah-e-Faisal, Clifton, Karachi',
      recipientName: 'Mobile Radius Customer',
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

  const lahore = await prisma.customerAddress.create({
    data: {
      customerId,
      label: 'Lahore Home',
      line: '8, MM Alam Road, Gulberg, Lahore',
      recipientName: 'Mobile Radius Customer',
      houseNo: '8',
      street: 'MM Alam Road',
      subCity: 'Gulberg',
      city: 'Lahore',
      state: 'Punjab',
      country: 'Pakistan',
      phone: '+923001234567',
      latitude: 31.5204,
      longitude: 74.3587,
      isDefault: true,
    },
  })
  lahoreAddressId = lahore.id

  server = http.createServer(app)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

after(async () => {
  if (touchedSetting) {
    await restoreSetting().catch(() => undefined)
  }
  if (customerId) {
    await prisma.customerAddress.deleteMany({ where: { customerId } }).catch(() => undefined)
  }
  if (adminUserId) {
    await prisma.auditLog.deleteMany({ where: { actorId: adminUserId } }).catch(() => undefined)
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

test('Admin mobile-config rejects invalid deliveryRadiusKm values and preserves saved config', async () => {
  const before = await api('GET', '/admin/mobile-config', { token: adminToken })
  assert.equal(before.status, 200)
  const beforeConfig = before.body?.config as Record<string, unknown>
  assert.ok(beforeConfig)
  const beforeRadius = beforeConfig.deliveryRadiusKm
  const beforeCurrencyCode = beforeConfig.currencyCode
  const beforeHeroLight = beforeConfig.heroLight

  for (const invalid of [0, -1, 1825.01, 5000, '100', null, true]) {
    const response = await api('PUT', '/admin/mobile-config', {
      token: adminToken,
      body: { config: { deliveryRadiusKm: invalid } },
    })
    assert.equal(response.status, 400, `deliveryRadiusKm=${String(invalid)} should be rejected`)
    assert.match(String(response.body?.message ?? ''), /Delivery radius/i)
  }

  const after = await api('GET', '/admin/mobile-config', { token: adminToken })
  assert.equal(after.status, 200)
  const afterConfig = after.body?.config as Record<string, unknown>
  assert.equal(afterConfig.deliveryRadiusKm, beforeRadius)
  assert.equal(afterConfig.currencyCode, beforeCurrencyCode)
  assert.equal(afterConfig.heroLight, beforeHeroLight)
})

test('Admin valid radius save preserves unrelated config and currency ownership', async () => {
  const before = await api('GET', '/admin/mobile-config', { token: adminToken })
  const beforeConfig = before.body?.config as Record<string, unknown>
  const storedBefore = await prisma.setting.findUniqueOrThrow({ where: { id: 'default' } })

  try {
    touchedSetting = true
    const response = await api('PUT', '/admin/mobile-config', {
      token: adminToken,
      body: {
        config: {
          deliveryRadiusKm: 100,
          heroBold: beforeConfig.heroBold,
        },
      },
    })
    assert.equal(response.status, 200)
    const saved = response.body?.config as Record<string, unknown>
    assert.equal(saved.deliveryRadiusKm, 100)
    assert.equal(saved.heroLight, beforeConfig.heroLight)
    assert.equal(saved.heroBold, beforeConfig.heroBold)
    assert.equal(saved.currencyCode, beforeConfig.currencyCode)
    assert.deepEqual(saved.quickActions, beforeConfig.quickActions)
    assert.deepEqual(saved.tracking, beforeConfig.tracking)

    const stored = await prisma.setting.findUniqueOrThrow({ where: { id: 'default' } })
    assert.equal(stored.currency, storedBefore.currency)
    const rawConfig = stored.mobileConfig as Record<string, unknown>
    assert.equal(rawConfig.deliveryRadiusKm, 100)
    assert.equal(Object.prototype.hasOwnProperty.call(rawConfig, 'currency'), false)
    assert.equal(Object.prototype.hasOwnProperty.call(rawConfig, 'currencyCode'), false)
    assert.equal(Object.prototype.hasOwnProperty.call(rawConfig, 'currencyConfig'), false)

    const publicConfig = await api('GET', '/catalog/mobile-config')
    assert.equal(publicConfig.status, 200)
    const publicValue = publicConfig.body?.config as Record<string, unknown>
    assert.equal(publicValue.deliveryRadiusKm, 100)
  } finally {
    await restoreSetting()
  }
})

test('lowering the Admin radius changes listing, availability, nearby stores, and quotes', async () => {
  try {
    touchedSetting = true
    const saved = await api('PUT', '/admin/mobile-config', {
      token: adminToken,
      body: { config: { deliveryRadiusKm: 100 } },
    })
    assert.equal(saved.status, 200)

    const nearListing = await api('GET', `/catalog/stores?addressId=${nearAddressId}`, {
      token: customerToken,
    })
    assert.equal(nearListing.status, 200)
    const nearStores = nearListing.body?.stores as Array<Record<string, unknown>>
    const nearStore = nearStores.find((store) => store.id === storeId)
    assert.ok(nearStore)
    assert.equal(nearStore.available, true)
    assert.equal(nearStore.orderEligible, true)
    assert.ok(typeof nearStore.deliveryDistanceKm === 'number')
    assert.ok(Number(nearStore.deliveryDistanceKm) < 100)
    assert.equal(Object.prototype.hasOwnProperty.call(nearStore, 'deliveryCities'), false)
    assert.equal(Object.prototype.hasOwnProperty.call(nearStore, 'maxDeliveryDistanceKm'), false)

    const lahoreListing = await api('GET', `/catalog/stores?addressId=${lahoreAddressId}`, {
      token: customerToken,
    })
    assert.equal(lahoreListing.status, 200)
    const lahoreStores = lahoreListing.body?.stores as Array<Record<string, unknown>>
    const lahoreStore = lahoreStores.find((store) => store.id === storeId)
    assert.ok(lahoreStore)
    assert.equal(lahoreStore.available, false)
    assert.match(String(lahoreStore.deliveryUnavailableReason ?? ''), /100 km/)

    const nearDetail = await api('GET', `/catalog/stores/${storeId}?addressId=${nearAddressId}`, {
      token: customerToken,
    })
    assert.equal(nearDetail.status, 200)
    assert.equal((nearDetail.body?.store as Record<string, unknown>).available, true)

    const lahoreDetail = await api('GET', `/catalog/stores/${storeId}?addressId=${lahoreAddressId}`, {
      token: customerToken,
    })
    assert.equal(lahoreDetail.status, 200)
    const lahoreDetailStore = lahoreDetail.body?.store as Record<string, unknown>
    assert.equal(lahoreDetailStore.available, false)
    assert.match(String(lahoreDetailStore.deliveryUnavailableReason ?? ''), /100 km/)

    const nearAvailability = await api(
      'GET',
      `/catalog/products/${productId}/availability?addressId=${nearAddressId}`,
      { token: customerToken },
    )
    assert.equal(nearAvailability.status, 200)
    const nearAvailabilityStores = nearAvailability.body?.stores as Array<Record<string, unknown>>
    assert.ok(nearAvailabilityStores.some((store) => store.storeId === storeId))

    const lahoreAvailability = await api(
      'GET',
      `/catalog/products/${productId}/availability?addressId=${lahoreAddressId}`,
      { token: customerToken },
    )
    assert.equal(lahoreAvailability.status, 200)
    const lahoreAvailabilityStores = lahoreAvailability.body?.stores as Array<Record<string, unknown>>
    assert.equal(lahoreAvailabilityStores.some((store) => store.storeId === storeId), false)

    const nearNearby = await api('POST', '/orders/nearby-stores', {
      token: customerToken,
      body: { addressId: nearAddressId, deliveryType: 'standard' },
    })
    assert.equal(nearNearby.status, 200)
    const nearNearbyStores = nearNearby.body?.stores as Array<Record<string, unknown>>
    const nearNearbyStore = nearNearbyStores.find((store) => store.id === storeId)
    assert.ok(nearNearbyStore)
    assert.ok(Number(nearNearbyStore.distanceKm) < 100)
    assert.equal(nearNearbyStore.deliveryFee, 100)

    const lahoreNearby = await api('POST', '/orders/nearby-stores', {
      token: customerToken,
      body: { addressId: lahoreAddressId, deliveryType: 'standard' },
    })
    assert.equal(lahoreNearby.status, 200)
    const lahoreNearbyStores = lahoreNearby.body?.stores as Array<Record<string, unknown>>
    assert.equal(lahoreNearbyStores.some((store) => store.id === storeId), false)
    assert.match(String(lahoreNearby.body?.message ?? ''), /100 km/)

    const nearQuote = await api('POST', '/orders/quote', {
      token: customerToken,
      body: {
        storeId,
        deliveryType: 'standard',
        addressId: nearAddressId,
        items: [{ productId, quantity: 1 }],
      },
    })
    assert.equal(nearQuote.status, 200)
    assert.equal(typeof nearQuote.body?.total, 'number')

    const lahoreQuote = await api('POST', '/orders/quote', {
      token: customerToken,
      body: {
        storeId,
        deliveryType: 'standard',
        addressId: lahoreAddressId,
        items: [{ productId, quantity: 1 }],
      },
    })
    assert.equal(lahoreQuote.status, 400)
    assert.equal(lahoreQuote.body?.code, 'OUT_OF_CITY')
    assert.match(String(lahoreQuote.body?.message ?? ''), /100 km/)

    const orderCount = await prisma.order.count({ where: { customerId } })
    assert.equal(orderCount, 0)
  } finally {
    await restoreSetting()
  }
})
