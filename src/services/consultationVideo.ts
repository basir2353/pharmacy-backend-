import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { consultationVideoRecordingEnabled } from './consultationVideoRequirements.js'

const require = createRequire(import.meta.url)
const { RtcRole, RtcTokenBuilder } = require('agora-token') as {
  RtcRole: { PUBLISHER: number }
  RtcTokenBuilder: { buildTokenWithUid: (appId: string, certificate: string, channel: string, uid: number, role: number, tokenExpire: number, privilegeExpire: number) => string }
}

export type ConsultationVideoSession = {
  provider: 'agora'
  appId: string
  channel: string
  token: string
  uid: number
  expiresAt: Date
  recording: false
}

export function agoraAppId() {
  return process.env.AGORA_APP_ID?.trim() ?? ''
}

function agoraCertificate() {
  return process.env.AGORA_APP_CERTIFICATE?.trim() ?? ''
}

export function consultationVideoConfigured() {
  return Boolean(agoraAppId() && agoraCertificate())
}

export function videoPaidUsageEnabled() {
  return process.env.HERA_VIDEO_PAID_USAGE_ENABLED === '1'
}

export function videoFreeStandardMinutes() {
  const value = Number(process.env.HERA_VIDEO_FREE_STANDARD_MINUTES ?? 10_000)
  return Number.isInteger(value) && value > 0 ? value : 10_000
}

export function videoQuotaAlertThreshold(free = videoFreeStandardMinutes()) {
  return Math.floor(free * 0.8)
}

export function videoQuotaAlertReached(standardMinutes: number, free = videoFreeStandardMinutes()) {
  return standardMinutes >= videoQuotaAlertThreshold(free)
}

export function videoQuotaBlocked(standardMinutes: number, free = videoFreeStandardMinutes(), paidUsageEnabled = videoPaidUsageEnabled()) {
  return !paidUsageEnabled && standardMinutes >= free
}

export function consultationVideoCapabilities() {
  return {
    video: consultationVideoConfigured(),
    recording: consultationVideoRecordingEnabled(),
    providerConfigured: consultationVideoConfigured(),
    provider: consultationVideoConfigured() ? 'agora' as const : null,
    paidUsageEnabled: videoPaidUsageEnabled(),
    recordingEnabled: false,
  }
}

export function agoraChannelName(appointmentId: string) {
  return `hera${createHash('sha256').update(`video:${appointmentId}`).digest('hex').slice(0, 24)}`
}

export function agoraUid(participantId: string) {
  const uid = createHash('sha256').update(`uid:${participantId}`).digest().readUInt32BE(0) & 0x7fffffff
  return uid === 0 ? 1 : uid
}

export function hdStandardMinutes(participantSeconds: number) {
  if (!Number.isFinite(participantSeconds) || participantSeconds <= 0) return 0
  return Math.ceil((participantSeconds * 4) / 60)
}

export function buildAgoraRtcToken(input: { channel: string; uid: number; expiresAt: Date; now?: Date }) {
  const credentialsAppId = agoraAppId()
  const certificate = agoraCertificate()
  if (!credentialsAppId || !certificate) throw new Error('Agora credentials are not configured')
  const now = input.now ?? new Date()
  const ttl = Math.max(1, Math.floor((input.expiresAt.getTime() - now.getTime()) / 1000))
  const token = RtcTokenBuilder.buildTokenWithUid(credentialsAppId, certificate, input.channel, input.uid, RtcRole.PUBLISHER, ttl, ttl)
  if (!token) throw new Error('Agora token generation failed')
  return token
}

export function validConsultationVideoSession(session: ConsultationVideoSession, now: Date, endsAt: Date) {
  return session.provider === 'agora' && Boolean(session.appId) && /^hera[a-f0-9]{24}$/.test(session.channel) &&
    Boolean(session.token) && Number.isInteger(session.uid) && session.uid > 0 && session.recording === false &&
    Number.isFinite(session.expiresAt.getTime()) && session.expiresAt > now && session.expiresAt <= endsAt
}
