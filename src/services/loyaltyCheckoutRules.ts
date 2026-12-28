/** Financial checkout guards that are independent of any earning/redemption policy. */
export function financialCheckoutBlocker(input: {
  split: boolean
  hasPromotion: boolean
  hasLoyaltyRedemption: boolean
  allowPromotionStacking?: boolean
}): string | null {
  if (input.hasPromotion && input.hasLoyaltyRedemption && !input.allowPromotionStacking) {
    return 'Loyalty redemption cannot be combined with a promotion'
  }
  if (input.split && input.hasPromotion) {
    return 'Promotion discounts cannot be allocated across split pharmacies yet'
  }
  if (input.split && input.hasLoyaltyRedemption) {
    return 'Loyalty redemption requires a single pharmacy checkout'
  }
  return null
}

/** Promotions are merchandise discounts; they must not erase delivery/tax/fees. */
export function promoDiscountFitsMerchandise(discountMinor: bigint, merchandiseMinor: bigint): boolean {
  return discountMinor >= 0n && merchandiseMinor >= 0n && discountMinor <= merchandiseMinor
}
