import { Router } from 'express'
import { prisma } from '../lib/prisma.js'
import { requireAuth, requireRole } from '../middleware/auth.js'
import { money } from '../services/money.js'

const LEVELS = [
  { name: 'Silver', from: 0, multiplier: 1 },
  { name: 'Gold', from: 20000, multiplier: 1.5 },
  { name: 'Platinum', from: 50000, multiplier: 2 },
]
const levelFor = (spent: number) => LEVELS.filter((l) => spent >= l.from).pop()!

export const rewardsRouter = Router()

rewardsRouter.get('/', requireAuth, requireRole('CUSTOMER'), async (req, res, next) => {
  try {
    const orders = await prisma.order.findMany({
      where: { customerId: req.user!.id, status: { in: ['delivered', 'collected'] }, paymentStatus: { not: 'refunded' } },
      orderBy: { createdAt: 'desc' },
    })
    let spent = 0
    const history = [...orders].reverse().map((o) => {
      const amount = Math.max(0, money(o.productSubtotal) - money(o.discount) - money(o.refundAmount))
      const points = Math.floor(Math.floor(amount / 100) * levelFor(spent).multiplier)
      spent += amount
      return { orderNumber: o.number, date: o.createdAt, amount, points }
    }).reverse()
    const level = levelFor(spent)
    const next = LEVELS.find((l) => l.from > spent)
    res.json({
      level: level.name, multiplier: level.multiplier, spent,
      nextLevel: next?.name ?? null, toNext: next ? next.from - spent : 0,
      points: history.reduce((sum, h) => sum + h.points, 0), history,
    })
  } catch (error) { next(error) }
})