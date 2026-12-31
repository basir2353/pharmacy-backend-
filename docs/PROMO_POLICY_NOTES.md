# Promo policy enforcement notes

## What is enforced

Promo validation is centralized in `src/domain/promoPolicy.ts` and applied through
`assertPromoUsable` in `src/services/promos.ts`:

- `active` flag (`PROMO_INVALID`)
- `startsAt` / `endsAt` schedule (`PROMO_NOT_STARTED`, `PROMO_EXPIRED`, boundaries inclusive)
- `storeIds` targeting (empty array = all stores; `PROMO_STORE`)
- `maxUses` global limit (`PROMO_LIMIT`)
- `perCustomerLimit` customer limit (`PROMO_CUSTOMER_LIMIT`), when a customer is known

The policy is invoked by `quoteOrder` (single-store quote/legacy order) and once per
checkout group by `buildCheckoutPlan` (used by `/orders/plan`, `/orders/checkout`,
and the checkout transaction). `GET /catalog/promos/validate` uses the same rules.

Promo codes are fixed monetary amounts only (`PromoCode.discount Decimal(12,2)`;
the Admin API and portal treat `discount` as a fixed amount, with no percent/type
column). The separate loyalty `Voucher` model has a `PERCENT` kind, but it is not
wired to quote/plan/checkout and was left untouched.

Admin promo routes (`POST/PATCH /admin/promos`, `GET /admin/mobile-config`, and the
read-only `GET /admin/promos/:id/redemptions` and `GET /admin/promos/:id/check`
used by the existing Admin Portal promo panel) persist and return the
schedule/limit/store fields.

## Split-cart fixed-discount allocation

`allocateFixedPromoDiscount` in `src/domain/promoPolicy.ts` implements the approved
split-cart policy:

1. Convert the advertised fixed discount and each pharmacy's product subtotal
   (`productSubtotal`, before delivery/service/BFP charges) to integer minor units
   (paisa/cents).
2. Filter eligible pharmacies using `promo.storeIds` (empty = every pharmacy).
   Non-eligible stores always receive `0` discount.
3. Cap the applied group discount at `min(advertised discount, sum of eligible
   pharmacy subtotals)`.
4. Allocate the applied group discount in proportion to each eligible store's
   subtotal using the largest-remainder method with `BigInt` numerators and
   denominators. Each store first receives the floor of its exact share; leftover
   minor units are assigned one each to stores with the largest remainders, with
   ties broken by ascending `storeId` so the result is deterministic regardless of
   cart/store order.
5. The sum of store allocations always equals the applied group discount and every
   allocation satisfies `0 <= store discount <= store subtotal`.

`quoteOrder` applies the same cap for a single store (`min(discount, productSubtotal)`).
`buildCheckoutPlan` quotes stores without applying the promo per store, validates
the promo once for the group, allocates across eligible store subtotals, and sets
each store plan's `discount`, `total = charges.total - discount`, and `promoCode`.
If no store in the cart is eligible, it throws the existing `400 PROMO_STORE`
error (`This promo is not available at this store`). `placeMultiStoreCheckout`
re-runs the same plan inside its transaction and passes each store's allocated
discount into `placeOrder`, so quote/plan/checkout use identical allocation and
minor-unit totals.

Worked example: cart spans stores `a` (subtotal `10.00`), `b` (`20.00`), and `c`
(`30.00`); fixed promo discount is `10.00`. Exact shares are `1.666...`, `3.333...`,
and `5.00`. Floors sum to `9.99`; the remaining `0.01` goes to `a` (largest
remainder), producing allocations `a = 1.67`, `b = 3.33`, `c = 5.00` and a group
discount of exactly `10.00`. If all subtotals are equal (`10.00` each) and the
discount is `1.00`, the same remainder goes to the lowest `storeId` (`a = 0.34`,
`b = 0.33`, `c = 0.33`). If a `500.00` promo is restricted to stores with
subtotals `30.00` and `20.00`, the applied discount is capped at `50.00` and the
allocations are `30.00` and `20.00`.

## Redemption semantics and schema blocker

Single-order paths work unchanged: the legacy `POST /orders` flow and a
single-store `/orders/checkout` group create exactly one `PromoRedemption` attached
to that order with the applied (capped) discount. A split cart whose promo
discount lands on exactly one order (for example a store-targeted promo with only
one eligible pharmacy in the cart) also records exactly one redemption on that
discounted order; usage/limits count one per group.

Group-level redemption for a discount that spans multiple orders cannot be safely
represented with the current schema:

- `PromoRedemption` requires `orderId String` as a foreign key to `Order`
  (`onDelete: Cascade`); it has no `checkoutGroupId`.
- `CheckoutGroup` has no promo/redemption relation.
- There is no unique constraint that could anchor one redemption per checkout
  group.

Creating one `PromoRedemption` per sub-order double-counts global and per-customer
usage and breaks limited promos on split carts. Anchoring a group's whole discount
to one member order would misattribute the discount, and cancellation of that
anchor would stop counting an active sibling group order (and deleting the anchor
would cascade the row away). Per the constraints, no schema change was made and no
fake/duplicate group record was created.

Resulting split-cart behavior while the blocker remains:

- If a split cart's allocation has 2+ discounted orders **and the promo has
  `maxUses` or `perCustomerLimit`**, plan and checkout fail closed with
  `409 PROMO_SPLIT_REDEMPTION_UNSUPPORTED` before claiming payment, because the
  usage limit cannot be counted safely.
- If a split cart's allocation has 2+ discounted orders **and the promo has no
  usage limits**, proportional allocation is applied to the orders and no
  `PromoRedemption` rows are created. As a result, admin redemption history,
  `used` counts, and `totalDiscount` do not include these uncapped split uses.
  This is the stopped group-level-redemption portion of the work.

A future migration needs a group-level redemption anchor, for example a nullable
`PromoRedemption.checkoutGroupId` with a unique constraint and nullable `orderId`
(or a separate `CheckoutGroupPromoRedemption` keyed by `checkoutGroupId`), plus
group-aware cancellation/counting and admin redemption queries. With that in
place the fail-closed gate and uncapped no-row path can be replaced by exactly one
group redemption in the same checkout transaction.

## Financial behavior checked

- `calculateCharges` total is `productSubtotal + deliveryCharge + serviceCharge +
  bfpCharge` (rounded to minor units). Promo allocation is applied after charges
  and capped at eligible product subtotal, so per-order `total =
  charges.total - allocated discount` in minor units and combined totals are the
  exact minor-unit sum of order totals.
- `placeMultiStoreCheckout` claims card payments against the planned combined
  total and, inside the transaction after all orders are created, asserts the
  claimed amount matches the actual combined order total to the cent
  (`assertPaymentAmountMatches`).
- `Order.codExpectedAmount` is set from each order's discounted `total`; rider
  earnings and COD settlement fields continue to use delivery/order totals as
  before (promo discount does not change delivery charge).
- Admin refunds are bounded by each order's discounted `total` (`refundAmount` can
  never exceed `order.total`); cancellation/refund updates the order status and
  `promoUsage` excludes redemptions on cancelled orders.
- Replay returns the committed `CheckoutGroup` by unique `idempotencyKey` without
  creating new orders or redemptions. Concurrent duplicate checkouts collide on
  that unique key and replay the winner; failed transactions roll back orders,
  redemptions, and stock together (and release a claimed payment). Checkout
  transactions take a transaction-scoped advisory lock on the promo id before
  usage checks so concurrent promo-limited transactions serialize.

## Residual risk (unchanged)

Deleting a promo code still cascades to `PromoRedemption` rows because of the
existing foreign key (`ON DELETE CASCADE`). No deletion policy was specified, so
this was left untouched.
