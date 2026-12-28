import assert from 'node:assert/strict'
import test from 'node:test'
import { catalogRouter } from './catalog.js'
import { clinicalReviewsRouter } from './clinicalReviews.js'
import { consultationsRouter } from './consultations.js'
import { loyaltyRouter } from './loyalty.js'
import { pharmacistChatRouter } from './pharmacistChat.js'
import { adminRouter } from './admin.js'

type RouteMethod = 'get' | 'post' | 'patch' | 'put' | 'delete'
type RouteLayer = { route?: { path: string | string[]; methods: Partial<Record<RouteMethod, boolean>> } }
function contract(router: unknown) {
  const stack = (router as { stack: RouteLayer[] }).stack
  return new Set(stack.flatMap((layer) => layer.route
    ? (Object.entries(layer.route.methods) as Array<[RouteMethod, boolean]>).filter(([, enabled]) => enabled)
      .map(([method]) => `${method.toUpperCase()} ${layer.route!.path}`)
    : []))
}

function has(actual: Set<string>, ...expected: string[]) {
  for (const route of expected) assert.ok(actual.has(route), `missing Backend route ${route}`)
}

test('Customer comparison adapters have matching catalog endpoints', () => {
  has(contract(catalogRouter), 'GET /products/:id', 'GET /products/:id/alternatives',
    'GET /products/:id/availability', 'GET /products/:id/approved-alternatives')
})

test('Customer loyalty and membership adapters have matching read and capability endpoints', () => {
  has(contract(loyaltyRouter), 'GET /mine', 'POST /referral-code', 'POST /referrals/claim', 'POST /redemption/quote')
})

test('Customer consultation and pharmacist chat adapters have matching endpoints', () => {
  has(contract(consultationsRouter), 'GET /capabilities', 'GET /slots', 'GET /appointments', 'POST /appointments',
    'POST /appointments/:id/change', 'POST /appointments/:id/video-session',
    'GET /video-calls/incoming', 'GET /appointments/:id/video-call', 'POST /appointments/:id/video-call/reject',
    'POST /appointments/:id/video-call/heartbeat', 'POST /appointments/:id/video-call/end')
  has(contract(pharmacistChatRouter), 'GET /mine', 'GET /mine/messages', 'POST /mine/messages',
    'GET /mine/clarifications', 'POST /mine/clarifications', 'GET /mine/threads')
})

test('Admin clinical review, clarification and schedule draft adapters have matching endpoints', () => {
  has(contract(clinicalReviewsRouter), 'GET /medicines', 'GET /formulations', 'GET /reviews',
    'GET /policies', 'POST /policies', 'POST /policies/:id/enable',
    'POST /formulations', 'POST /reviews', 'POST /reviews/:id/decision')
  has(contract(adminRouter), 'GET /loyalty/defaults', 'GET /loyalty/policies', 'POST /loyalty/policies',
    'POST /loyalty/policies/:policyId/silver-default', 'GET /consultations/policies', 'POST /consultations/policies',
    'GET /messages/:threadId/clarifications', 'POST /clarifications/:id/answer',
    'GET /consultations/video-status')
})
