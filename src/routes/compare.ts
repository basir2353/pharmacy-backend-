import { Router } from 'express'
import { prisma } from '../lib/prisma.js'
import { HttpError } from '../lib/http.js'
import { requireAuth, requireRole } from '../middleware/auth.js'
import { money } from '../services/money.js'
import { sellableStock } from '../services/inventory.js'
import { writeAudit } from '../services/permissions.js'
import { isCustomerListableStore } from '../domain/pakistanLocation.js'
import { getStoreOrderEligibility } from '../domain/storeAvailability.js'

export const compareRouter = Router()
const norm = (v: string) => v.toLowerCase().replace(/\s+/g, '')
const live = { held: false, onlineSale: true, published: true }

async function offers(where: object) {
  const rows = await prisma.product.findMany({ where: { ...live, ...where }, include: { store: true }, orderBy: { price: 'asc' } })
  const list = rows.filter((r) => isCustomerListableStore(r.store) && getStoreOrderEligibility(r.store).eligible)
  return Promise.all(list.map(async (r) => ({
    productId: r.id, storeName: r.store.name, price: money(r.price), stock: await sellableStock(r.id),
  })))
}

compareRouter.get('/equivalents/medicines', requireAuth, requireRole('ADMIN'), async (_req, res, next) => {
  try {
    const medicines = await prisma.medicine.findMany({ orderBy: { canonicalName: 'asc' } })
    res.json({ medicines })
  } catch (error) { next(error) }
})

// Pharmacist-approved equivalents
compareRouter.get('/equivalents', requireAuth, requireRole('ADMIN'), async (_req, res, next) => {
  try {
    const items = await prisma.medicineEquivalent.findMany({ orderBy: { createdAt: 'desc' } })
    res.json({ items })
  } catch (error) { next(error) }
})

compareRouter.post('/equivalents', requireAuth, requireRole('ADMIN'), async (req, res, next) => {
  try {
    const pharmacistName = String(req.body?.pharmacistName || '').trim().slice(0, 120)
    if (!pharmacistName) throw new HttpError(400, 'Pharmacist name is required')
    const ids = [String(req.body?.medicineAId || ''), String(req.body?.medicineBId || '')].sort()
    const [a, b] = await Promise.all(ids.map((id) => prisma.medicine.findUnique({ where: { id } })))
    if (!a || !b || a.id === b.id) throw new HttpError(400, 'Choose two different medicines')
    if (!a.genericName || norm(a.genericName) !== norm(b.genericName) || norm(a.strength) !== norm(b.strength) || norm(String(a.dosageForm ?? '')) !== norm(String(b.dosageForm ?? ''))) {
      throw new HttpError(400, 'Generic name, strength and form must match')
    }
    const item = await prisma.medicineEquivalent.upsert({
      where: { medicineAId_medicineBId: { medicineAId: a.id, medicineBId: b.id } },
      create: { medicineAId: a.id, medicineBId: b.id, pharmacistName },
      update: { pharmacistName },
    })
    await writeAudit({ actorId: req.user!.id, action: 'medicine_equivalent.approve', detail: pharmacistName, meta: { id: item.id } })
    res.status(201).json({ item })
  } catch (error) { next(error) }
})

compareRouter.delete('/equivalents/:id', requireAuth, requireRole('ADMIN'), async (req, res, next) => {
  try {
    await prisma.medicineEquivalent.deleteMany({ where: { id: String(req.params.id) } })
    await writeAudit({ actorId: req.user!.id, action: 'medicine_equivalent.remove', detail: 'Removed', meta: { id: String(req.params.id) } })
    res.json({ ok: true })
  } catch (error) { next(error) }
})

// Compare up to 3 products
compareRouter.get('/', async (req, res, next) => {
  try {
    const ids = String(req.query.ids || '').split(',').filter(Boolean).slice(0, 3)
    const products = await prisma.product.findMany({ where: { ...live, id: { in: ids } }, include: { medicine: true } })
    const items = await Promise.all(products.map(async (p) => {
      const same = p.medicineId
        ? { medicineId: p.medicineId }
        : { name: p.name, brand: p.brand, strength: p.strength }
      const links = p.medicineId
        ? await prisma.medicineEquivalent.findMany({ where: { OR: [{ medicineAId: p.medicineId }, { medicineBId: p.medicineId }] } })
        : []
      const equivalents = (await Promise.all(links.map(async (l) => {
        const id = l.medicineAId === p.medicineId ? l.medicineBId : l.medicineAId
        const m = await prisma.medicine.findUnique({ where: { id } })
        if (!m) return null
        const best = (await offers({ medicineId: id })).find((o) => o.stock > 0)
        return { name: m.canonicalName, brand: m.brand, dosageForm: m.dosageForm, approvedBy: l.pharmacistName, best: best ?? null }
      }))).filter(Boolean)
      const units = Number(/^\s*(\d+)/.exec(p.unitLabel)?.[1] || 0)
      return {
        id: p.id, name: p.name, brand: p.brand, genericName: p.genericName, strength: p.strength,
        dosageForm: p.medicine?.dosageForm || '', unitLabel: p.unitLabel, rxRequired: p.rxRequired,
        price: money(p.price), unitPrice: units > 1 ? Math.round((Number(p.price) / units) * 100) / 100 : null,
        offers: await offers(same), equivalents,
      }
    }))
    res.json({ items })
  } catch (error) { next(error) }
})
