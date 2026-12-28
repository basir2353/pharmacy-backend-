import { prisma } from '../lib/prisma.js'
import { HttpError } from '../lib/http.js'
import { isCustomerListableStore } from '../domain/pakistanLocation.js'
import { getStoreOrderEligibility } from '../domain/storeAvailability.js'
import { sellableStock } from './inventory.js'
import { money } from './money.js'
import { listCurrentMedicineApprovals } from './medicineEquivalence.js'
import { matchesReviewedListing } from './medicineEquivalenceRules.js'
import { COMPANY_ALTERNATIVE_WARNING } from './alternativeWarning.js'

/** Read only explicit, current clinical decisions. No catalog match creates an approval. */
export async function getApprovedComparisonListings(productId: string) {
  const product = await prisma.product.findUnique({ where: { id: productId }, include: { medicine: true } })
  if (!product || !product.published || !product.onlineSale || product.held) throw new HttpError(404, 'Product not found')
  if (!product.medicine || !matchesReviewedListing(product, product.medicine)) {
    return { approvals: [], warning: COMPANY_ALTERNATIVE_WARNING, pharmacistApprovalRequired: true }
  }
  const reviews = await listCurrentMedicineApprovals(product.medicine.id)
  const approvals = await Promise.all(reviews.map(async (review) => {
    const medicine = review.alternativeFormulation.medicine
    const products = await prisma.product.findMany({
      where: { medicineId: medicine.id, held: false, published: true, onlineSale: true,
        store: { isOpen: true, status: 'active', acceptingOrders: true } },
      include: { store: true }, orderBy: [{ price: 'asc' }, { id: 'asc' }],
    })
    const listings = (await Promise.all(products.map(async (row) => {
      if (!matchesReviewedListing(row, medicine) || !isCustomerListableStore(row.store) || !getStoreOrderEligibility(row.store).eligible) return null
      const stock = await sellableStock(row.id)
      return { productId: row.id, storeId: row.storeId, storeName: row.store.name,
        name: row.name, brand: row.brand, genericName: row.genericName, strength: row.strength,
        dosageForm: medicine.dosageForm, unitLabel: row.unitLabel, price: money(row.price), available: stock > 0 }
    }))).filter((row): row is NonNullable<typeof row> => row !== null)
    return { reviewId: review.id, policyVersion: review.policy!.version,
      approvedAt: review.events[0].createdAt.toISOString(), listings }
  }))
  return { approvals, warning: COMPANY_ALTERNATIVE_WARNING, pharmacistApprovalRequired: true }
}
