import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { HttpError } from '../lib/http.js'
import { GeocoderUnavailableError } from '../services/geocode.js'
import { geocoderHttpError } from './addresses.js'

describe('geocoderHttpError', () => {
  it('maps an upstream geocoder failure to a retryable 503 without leaking details', () => {
    const mapped = geocoderHttpError(new GeocoderUnavailableError('http'), 'search')
    assert.ok(mapped instanceof HttpError)
    assert.equal(mapped.status, 503)
    assert.equal(mapped.code, 'GEOCODER_UNAVAILABLE')
    assert.match(mapped.message, /temporarily unavailable/i)
    assert.match(mapped.message, /try again/i)
  })

  it('distinguishes timeouts from other geocoder failures', () => {
    const search = geocoderHttpError(new GeocoderUnavailableError('timeout'), 'search')
    const reverse = geocoderHttpError(new GeocoderUnavailableError('timeout'), 'reverse')
    const save = geocoderHttpError(new GeocoderUnavailableError('timeout'), 'save')
    for (const mapped of [search, reverse, save]) {
      assert.ok(mapped instanceof HttpError)
      assert.equal(mapped.status, 503)
      assert.equal(mapped.code, 'GEOCODER_TIMEOUT')
      assert.match(mapped.message, /timed out/i)
      assert.match(mapped.message, /try again/i)
    }
    assert.notEqual((search as HttpError).message, (reverse as HttpError).message)
  })

  it('leaves non-geocoder errors unchanged for normal route handling', () => {
    const validation = new HttpError(400, 'Delivery locations must be within Pakistan')
    assert.equal(geocoderHttpError(validation, 'reverse'), validation)
  })
})
