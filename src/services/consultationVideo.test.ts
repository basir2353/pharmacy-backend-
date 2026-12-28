import test from 'node:test'
import assert from 'node:assert/strict'
import { agoraChannelName, agoraUid, consultationVideoCapabilities, hdStandardMinutes, validConsultationVideoSession,
  videoQuotaAlertReached, videoQuotaAlertThreshold, videoQuotaBlocked } from './consultationVideo.js'
import { consultationVideoRecordingEnabled, consultationVideoRequirements } from './consultationVideoRequirements.js'

const now = new Date('2026-12-25T10:00:00Z')
const end = new Date('2026-12-25T10:30:00Z')
const session = { provider: 'agora' as const, appId: 'app', channel: agoraChannelName('appt-1'), token: 'token',
  uid: agoraUid('user-1'), expiresAt: end, recording: false as const }

test('video sessions must expire within the booked appointment', () => {
  assert.equal(validConsultationVideoSession(session, now, end), true)
  assert.equal(validConsultationVideoSession({ ...session, expiresAt: now }, now, end), false)
  assert.equal(validConsultationVideoSession({ ...session, expiresAt: new Date(end.getTime() + 1) }, now, end), false)
  assert.equal(validConsultationVideoSession({ ...session, expiresAt: new Date('invalid') }, now, end), false)
})

test('video stays unconfigured and recording stays disabled until the company supplies a provider', () => {
  const previousId = process.env.AGORA_APP_ID
  const previousCert = process.env.AGORA_APP_CERTIFICATE
  delete process.env.AGORA_APP_ID
  delete process.env.AGORA_APP_CERTIFICATE
  try {
    assert.equal(consultationVideoRecordingEnabled(), false)
    assert.equal(consultationVideoRequirements.recordingEnabled, false)
    assert.deepEqual(consultationVideoCapabilities(), { video: false, recording: false, providerConfigured: false,
      provider: null, paidUsageEnabled: false, recordingEnabled: false })
  } finally {
    if (previousId === undefined) delete process.env.AGORA_APP_ID
    else process.env.AGORA_APP_ID = previousId
    if (previousCert === undefined) delete process.env.AGORA_APP_CERTIFICATE
    else process.env.AGORA_APP_CERTIFICATE = previousCert
  }
})

test('channel names and uids stay opaque and contain no personal data', () => {
  const channel = agoraChannelName('appointment-secret')
  assert.match(channel, /^hera[a-f0-9]{24}$/)
  assert.equal(channel.includes('appointment-secret'), false)
  assert.equal(agoraUid('customer-1') === agoraUid('customer-1'), true)
  assert.notEqual(agoraUid('customer-1'), agoraUid('pharmacist-1'))
  assert.ok(agoraUid('customer-1') > 0)
})

test('HD video usage converts participant seconds into standard minutes', () => {
  assert.equal(hdStandardMinutes(0), 0)
  assert.equal(hdStandardMinutes(15), 1)
  assert.equal(hdStandardMinutes(60), 4)
})

test('usage alerts at 80 percent and blocks new sessions at 100 percent while paid usage is off', () => {
  assert.equal(videoQuotaAlertThreshold(10_000), 8_000)
  assert.equal(videoQuotaAlertReached(7_999, 10_000), false)
  assert.equal(videoQuotaAlertReached(8_000, 10_000), true)
  assert.equal(videoQuotaBlocked(9_999, 10_000, false), false)
  assert.equal(videoQuotaBlocked(10_000, 10_000, false), true)
  assert.equal(videoQuotaBlocked(10_000, 10_000, true), false)
})

test('invalid provider sessions cannot open a consultation', () => {
  assert.equal(validConsultationVideoSession({ ...session, token: '' }, now, end), false)
  assert.equal(validConsultationVideoSession({ ...session, channel: 'customer-name' }, now, end), false)
  assert.equal(validConsultationVideoSession({ ...session, uid: 0 }, now, end), false)
})
