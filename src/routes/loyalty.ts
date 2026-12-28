import { Router } from 'express'
import { requireAuth, requireRole } from '../middleware/auth.js'
import { getCustomerLoyalty } from '../services/loyalty.js'
import { claimReferral, getReferralCode } from '../services/loyaltyReferrals.js'
import { z } from 'zod'
import { HttpError } from '../lib/http.js'
import { quoteLoyaltyRedemption } from '../services/loyaltyRedemption.js'

export const loyaltyRouter = Router()
loyaltyRouter.use(requireAuth, requireRole('CUSTOMER'))

loyaltyRouter.post('/referral-code', async (req, res, next) => {
  try { res.json(await getReferralCode(req.user!.id)) } catch (error) { next(error) }
})
loyaltyRouter.post('/referrals/claim', async (req, res, next) => {
  try {
    const code = z.string().regex(/^[a-f0-9]{32}$/).parse(req.body?.code)
    res.status(201).json({ referral: await claimReferral(req.user!.id, code) })
  } catch (error) { next(error instanceof z.ZodError ? new HttpError(400, 'Enter a valid referral code') : error) }
})
loyaltyRouter.post('/redemption/quote', async (req, res, next) => {
  try {
    const body = z.object({ bucket: z.enum(['points', 'cashback', 'promotional_credit']), amountMinor: z.number().int().positive().max(1_000_000_000),
      merchandiseMinor: z.number().int().positive().max(1_000_000_000_000) }).parse(req.body)
    const result = await quoteLoyaltyRedemption(req.user!.id, { bucket: body.bucket, amountMinor: body.amountMinor }, BigInt(body.merchandiseMinor))
    res.json({ discount: Number(result.discount) / 100, currency: result.currency,
      amount: Number(body.amountMinor) / 100, bucket: body.bucket })
  } catch (error) { next(error instanceof z.ZodError ? new HttpError(400, 'Check redemption details') : error) }
})

loyaltyRouter.get('/mine', async (req, res, next) => {
  try {
    const before = typeof req.query.before === 'string' ? req.query.before : undefined
    res.json(await getCustomerLoyalty(req.user!.id, before))
  } catch (error) {
    next(error)
  }
})
