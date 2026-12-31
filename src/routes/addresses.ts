import { Router } from 'express'
import { z } from 'zod'
import { HttpError } from '../lib/http.js'
import { isWithinPakistan } from '../lib/pakistanBoundary.js'
import { isPakistanCountry, normalizePakistanPhone, normalizePakistanRegion } from '../lib/pakistanAddress.js'
import { prisma } from '../lib/prisma.js'
import { requireAuth, requireRole } from '../middleware/auth.js'
import {
  GeocoderUnavailableError,
  geocodeStructuredAddress,
  reverseGeocode,
  searchPlaces,
} from '../services/geocode.js'
import { assertDeliveryAddress, deliveryAddressSchema } from '../services/deliveryAddress.js'

const addressInput = z.object({
  label: z.string().trim().min(1).max(40),
  line: z.string().trim().max(240).optional(),
  recipientName: z.string().trim().max(80).optional(),
  houseNo: z.string().trim().max(40).optional(),
  street: z.string().trim().max(120).optional(),
  area: z.string().trim().max(80).optional(),
  subCity: z.string().trim().max(80).optional(),
  city: z.string().trim().max(80).optional(),
  state: z.string().trim().max(80).optional(),
  country: z.string().trim().max(80).optional(),
  postalCode: z.string().trim().max(24).optional(),
  landmark: z.string().trim().max(120).optional(),
  phone: z.string().trim().max(32).optional(),
  deliveryInstructions: z.string().trim().max(240).optional(),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
  isDefault: z.boolean().optional(),
})

type AddressRow = {
  id: string
  label: string
  line: string
  recipientName: string
  houseNo: string
  street: string
  subCity: string
  city: string
  state: string
  country: string
  postalCode: string
  landmark: string
  phone: string
  deliveryInstructions: string
  latitude: number | null
  longitude: number | null
  isDefault: boolean
}

function mapAddress(item: AddressRow) {
  return {
    id: item.id,
    label: item.label,
    line: item.line,
    recipientName: item.recipientName,
    houseNo: item.houseNo,
    street: item.street,
    area: item.subCity,
    subCity: item.subCity,
    city: item.city,
    state: item.state,
    country: item.country,
    postalCode: item.postalCode,
    landmark: item.landmark,
    phone: item.phone,
    deliveryInstructions: item.deliveryInstructions,
    latitude: item.latitude,
    longitude: item.longitude,
    lat: item.latitude,
    lng: item.longitude,
    isDefault: item.isDefault,
  }
}

function isPakistanPlace(place: { country?: string; latitude: number; longitude: number }): boolean {
  return Boolean(
    place.country?.trim().toLowerCase() === 'pakistan' &&
    isWithinPakistan(place.latitude, place.longitude),
  )
}

export type GeocoderAction = 'search' | 'reverse' | 'save'

/** Convert a geocoder outage into a retryable HTTP error without leaking internals. */
export function geocoderHttpError(error: unknown, action: GeocoderAction): unknown {
  if (!(error instanceof GeocoderUnavailableError)) return error
  const timedOut = error.reason === 'timeout'
  const message = timedOut
    ? action === 'search'
      ? 'Address search timed out. Check your connection and try again.'
      : action === 'reverse'
        ? 'Address lookup timed out. Check your connection and try again.'
        : 'Address verification timed out. Check your connection and try again.'
    : action === 'search'
      ? 'Address search is temporarily unavailable. Please try again.'
      : action === 'reverse'
        ? 'Address lookup is temporarily unavailable. Please try again.'
        : 'Address verification is temporarily unavailable. Please try again.'
  return new HttpError(503, message, timedOut ? 'GEOCODER_TIMEOUT' : 'GEOCODER_UNAVAILABLE')
}

function resolveCoords(body: z.infer<typeof addressInput>) {
  const latitude = body.latitude ?? body.lat ?? null
  const longitude = body.longitude ?? body.lng ?? null
  return { latitude, longitude }
}

const ADDRESS_PLACEHOLDERS = new Set(['n/a', 'local area'])

type CustomerAddressSnapshot = {
  label: string
  recipientName: string
  phone: string
  houseNo: string
  street: string
  area: string
  city: string
  state: string
  country: string
  landmark?: string
  deliveryInstructions?: string
  latitude: number | null
  longitude: number | null
}

/** Validate a complete delivery address before a create or update is persisted. */
export function validateCustomerAddress(input: CustomerAddressSnapshot) {
  const parsed = deliveryAddressSchema.parse({
    label: input.label,
    recipientName: input.recipientName,
    phone: input.phone,
    houseNo: input.houseNo,
    street: input.street,
    area: input.area,
    city: input.city,
    state: input.state,
    country: input.country,
    landmark: input.landmark ?? '',
    deliveryInstructions: input.deliveryInstructions ?? '',
    lat: input.latitude,
    lng: input.longitude,
  })
  const requiredFields: Array<[string, string]> = [
    ['recipient name', parsed.recipientName],
    ['house or flat number', parsed.houseNo],
    ['street', parsed.street],
    ['area', parsed.area],
    ['city', parsed.city],
  ]
  for (const [label, value] of requiredFields) {
    if (ADDRESS_PLACEHOLDERS.has(value.trim().toLowerCase())) {
      throw new HttpError(400, `Enter the actual ${label}`)
    }
  }
  const address = assertDeliveryAddress(parsed)
  const { lat, lng } = address
  if (lat == null || lng == null) {
    throw new HttpError(400, 'A verified map location within Pakistan is required')
  }
  return { ...address, lat, lng }
}

export const addressRouter = Router()
addressRouter.use(requireAuth, requireRole('CUSTOMER'))

addressRouter.get('/search', async (req, res, next) => {
  try {
    const q = String(req.query.q ?? '').trim()
    if (q.length < 2) {
      res.json({ places: [] })
      return
    }
    const results = await searchPlaces(q, 12, { countryCodes: 'pk' })
    const places = results.filter((place) => isPakistanPlace(place))
    res.json({ places: places.slice(0, 6) })
  } catch (error) {
    next(geocoderHttpError(error, 'search'))
  }
})

addressRouter.get('/reverse', async (req, res, next) => {
  try {
    const lat = Number(req.query.lat)
    const lng = Number(req.query.lng)
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      throw new HttpError(400, 'Valid latitude and longitude are required')
    }
    if (!isWithinPakistan(lat, lng)) {
      throw new HttpError(400, 'Delivery locations must be within Pakistan')
    }
    const result = await reverseGeocode(lat, lng)
    const place = result && isPakistanPlace(result) ? result : null
    res.json({ place })
  } catch (error) {
    next(geocoderHttpError(error, 'reverse'))
  }
})

addressRouter.get('/mine', async (req, res) => {
  const addresses = await prisma.customerAddress.findMany({
    where: { customerId: req.user!.id },
    orderBy: [{ isDefault: 'desc' }, { label: 'asc' }],
  })
  res.json({
    addresses: addresses.map(mapAddress),
  })
})

addressRouter.post('/', async (req, res, next) => {
  try {
    const body = addressInput.parse(req.body)
    let { latitude, longitude } = resolveCoords(body)

    if ((latitude == null) !== (longitude == null)) {
      throw new HttpError(400, 'Latitude and longitude must be provided together')
    }

    const recipientName = body.recipientName ?? ''
    const houseNo = body.houseNo ?? ''
    let street = body.street ?? ''
    let subCity = body.area ?? body.subCity ?? ''
    let city = body.city ?? ''
    let state = body.state ?? ''
    let country = body.country ?? ''
    let postalCode = body.postalCode ?? ''
    const landmark = body.landmark ?? ''
    const normalizedPhone = normalizePakistanPhone(body.phone ?? '')
    if (!normalizedPhone) {
      throw new HttpError(400, 'Enter a valid Pakistani mobile number')
    }
    const phone = normalizedPhone
    const deliveryInstructions = body.deliveryInstructions ?? ''
    if (country && !isPakistanCountry(country)) {
      throw new HttpError(400, 'Delivery addresses are only supported in Pakistan')
    }
    if (country) country = 'Pakistan'
    if (latitude != null && longitude != null && !isWithinPakistan(latitude, longitude)) {
      throw new HttpError(400, 'Delivery locations must be within Pakistan')
    }

    if (latitude == null || longitude == null) {
      const geocoded = await geocodeStructuredAddress({
        street: [houseNo, street].filter(Boolean).join(' '),
        subCity,
        city,
        state,
        postalCode,
        country,
        line: body.line,
      })
      if (geocoded) {
        if (!isPakistanPlace(geocoded)) {
          throw new HttpError(400, 'Address could not be verified within Pakistan')
        }
        latitude = geocoded.latitude
        longitude = geocoded.longitude
        // Only fill blank structured fields for routing — never overwrite user text.
        if (!street) street = geocoded.street
        if (!subCity) subCity = geocoded.subCity
        if (!city) city = geocoded.city
        if (!state) state = geocoded.state
        if (!country) country = geocoded.country
        if (!postalCode) postalCode = geocoded.postalCode
      }
    } else if (!houseNo && !street && !subCity && !city) {
      // Pin-only save with no typed address: reverse-geocode for English labels.
      const reversed = await reverseGeocode(latitude, longitude)
      if (reversed) {
        if (!isPakistanPlace(reversed)) {
          throw new HttpError(400, 'Map location could not be verified within Pakistan')
        }
        if (!street) street = reversed.street
        if (!subCity) subCity = reversed.subCity
        if (!city) city = reversed.city
        if (!state) state = reversed.state
        if (!country) country = reversed.country
        if (!postalCode) postalCode = reversed.postalCode
      }
    }

    const validated = validateCustomerAddress({
      label: body.label,
      recipientName,
      phone,
      houseNo,
      street,
      area: subCity,
      city,
      state,
      country,
      landmark,
      deliveryInstructions,
      latitude,
      longitude,
    })

    const count = await prisma.customerAddress.count({
      where: { customerId: req.user!.id },
    })

    const created = await prisma.customerAddress.create({
      data: {
        customerId: req.user!.id,
        label: validated.label,
        line: validated.line,
        recipientName: validated.recipientName,
        houseNo: validated.houseNo,
        street: validated.street,
        subCity: validated.area,
        city: validated.city,
        state: validated.state,
        country: validated.country,
        postalCode,
        landmark: validated.landmark,
        phone: validated.phone,
        deliveryInstructions: validated.deliveryInstructions,
        latitude: validated.lat,
        longitude: validated.lng,
        isDefault: body.isDefault ?? count === 0,
      },
    })

    if (created.isDefault) {
      await prisma.customerAddress.updateMany({
        where: { customerId: req.user!.id, NOT: { id: created.id } },
        data: { isDefault: false },
      })
    }

    res.status(201).json(mapAddress(created))
  } catch (error) {
    next(
      error instanceof z.ZodError
        ? new HttpError(400, error.issues[0]?.message || 'Check the address')
        : geocoderHttpError(error, 'save'),
    )
  }
})

addressRouter.patch('/:id', async (req, res, next) => {
  try {
    const body = addressInput.partial().parse(req.body)
    const existing = await prisma.customerAddress.findUnique({
      where: { id: req.params.id },
    })

    if (!existing || existing.customerId !== req.user!.id) {
      throw new HttpError(404, 'Address not found')
    }

    const coordsProvided = body.latitude !== undefined || body.lat !== undefined || body.longitude !== undefined || body.lng !== undefined
    let latitude = existing.latitude
    let longitude = existing.longitude
    if (coordsProvided) {
      const next = resolveCoords({
        ...body,
        label: body.label ?? existing.label,
      } as z.infer<typeof addressInput>)
      if ((next.latitude == null) !== (next.longitude == null)) {
        throw new HttpError(400, 'Latitude and longitude must be updated together')
      }
      latitude = next.latitude
      longitude = next.longitude
    }

    if (coordsProvided && latitude != null && longitude != null && !isWithinPakistan(latitude, longitude)) {
      throw new HttpError(400, 'Map location must be within Pakistan')
    }

    const label = body.label !== undefined ? body.label : existing.label
    const recipientName = body.recipientName !== undefined ? body.recipientName : existing.recipientName
    const houseNo = body.houseNo !== undefined ? body.houseNo : existing.houseNo
    const street = body.street !== undefined ? body.street : existing.street
    const subCity =
      body.area !== undefined ? body.area : body.subCity !== undefined ? body.subCity : existing.subCity
    let city = body.city !== undefined ? body.city : existing.city
    const state = body.state !== undefined ? body.state : existing.state
    const country = body.country !== undefined ? body.country : existing.country
    const postalCode = body.postalCode !== undefined ? body.postalCode : existing.postalCode
    const landmark = body.landmark !== undefined ? body.landmark : existing.landmark
    const phone = body.phone !== undefined ? body.phone : existing.phone
    const deliveryInstructions =
      body.deliveryInstructions !== undefined ? body.deliveryInstructions : existing.deliveryInstructions

    const addressFieldsChanged =
      body.street !== undefined ||
      body.area !== undefined ||
      body.subCity !== undefined ||
      body.city !== undefined ||
      body.state !== undefined ||
      body.country !== undefined ||
      body.postalCode !== undefined ||
      body.houseNo !== undefined ||
      body.line !== undefined

    if (addressFieldsChanged && !coordsProvided) {
      latitude = null
      longitude = null
      const geocoded = await geocodeStructuredAddress({
        street: [houseNo, street].filter(Boolean).join(' '),
        subCity,
        city,
        state,
        postalCode,
        country,
        line: body.line !== undefined ? body.line : existing.line,
      })
      if (geocoded && isPakistanPlace(geocoded)) {
        latitude = geocoded.latitude
        longitude = geocoded.longitude
      }
    }

    const validated = validateCustomerAddress({
      label,
      recipientName,
      phone,
      houseNo,
      street,
      area: subCity,
      city,
      state,
      country,
      landmark,
      deliveryInstructions,
      latitude,
      longitude,
    })

    const nextIsDefault =
      body.isDefault === true || (body.isDefault === undefined && existing.isDefault)

    const updated = await prisma.customerAddress.update({
      where: { id: existing.id },
      data: {
        label: validated.label,
        line: validated.line,
        recipientName: validated.recipientName,
        houseNo: validated.houseNo,
        street: validated.street,
        subCity: validated.area,
        city: validated.city,
        state: validated.state,
        country: validated.country,
        postalCode,
        landmark: validated.landmark,
        phone: validated.phone,
        deliveryInstructions: validated.deliveryInstructions,
        latitude: validated.lat,
        longitude: validated.lng,
        isDefault: nextIsDefault,
      },
    })

    if (updated.isDefault) {
      await prisma.customerAddress.updateMany({
        where: { customerId: req.user!.id, NOT: { id: updated.id } },
        data: { isDefault: false },
      })
    }

    res.json(mapAddress(updated))
  } catch (error) {
    next(
      error instanceof z.ZodError
        ? new HttpError(400, error.issues[0]?.message || 'Check the address')
        : geocoderHttpError(error, 'save'),
    )
  }
})

addressRouter.delete('/:id', async (req, res, next) => {
  try {
    const existing = await prisma.customerAddress.findUnique({
      where: { id: req.params.id },
    })

    if (!existing || existing.customerId !== req.user!.id) {
      throw new HttpError(404, 'Address not found')
    }

    await prisma.customerAddress.delete({ where: { id: existing.id } })

    if (existing.isDefault) {
      const remainingAddresses = await prisma.customerAddress.findMany({
        where: { customerId: req.user!.id },
        orderBy: { label: 'asc' },
      })

      const nextDefault = remainingAddresses.find((address) => Boolean(
        isPakistanCountry(String(address.country ?? '')) &&
        normalizePakistanRegion(String(address.state ?? '')) &&
        normalizePakistanPhone(String(address.phone ?? '')) &&
        address.latitude != null &&
        address.longitude != null &&
        isWithinPakistan(address.latitude, address.longitude)
      ))
      if (nextDefault) {
        await prisma.customerAddress.update({
          where: { id: nextDefault.id },
          data: { isDefault: true },
        })
      }
    }

    res.status(204).end()
  } catch (error) {
    next(error)
  }
})

