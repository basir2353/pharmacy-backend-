-- Additive refund/accounting snapshots. Existing rows remain NULL because historical
-- order-level discounts cannot be safely allocated after the fact.
ALTER TABLE "OrderItem"
  ADD COLUMN "allocatedOrderDiscount" DECIMAL(12,2),
  ADD COLUMN "eligibleMerchandise" DECIMAL(12,2);

ALTER TABLE "SalesReturn"
  ADD COLUMN "idempotencyKey" TEXT,
  ADD COLUMN "requestHash" TEXT,
  ADD COLUMN "allocatedOrderDiscount" DECIMAL(12,2),
  ADD COLUMN "eligibleMerchandiseAmount" DECIMAL(12,2),
  ADD COLUMN "shippingRefundAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN "otherFeesRefundAmount" DECIMAL(12,2) NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX "SalesReturn_idempotencyKey_key" ON "SalesReturn"("idempotencyKey");

CREATE TABLE "SalesReturnLine" (
  "id" TEXT NOT NULL,
  "salesReturnId" TEXT NOT NULL,
  "orderItemId" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL,
  "grossMerchandise" DECIMAL(12,2) NOT NULL,
  "allocatedOrderDiscount" DECIMAL(12,2) NOT NULL,
  "eligibleMerchandise" DECIMAL(12,2) NOT NULL,
  CONSTRAINT "SalesReturnLine_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SalesReturnLine_quantity_positive" CHECK ("quantity" > 0),
  CONSTRAINT "SalesReturnLine_amounts_nonnegative" CHECK (
    "grossMerchandise" >= 0 AND "allocatedOrderDiscount" >= 0 AND "eligibleMerchandise" >= 0
  )
);

CREATE UNIQUE INDEX "SalesReturnLine_salesReturnId_orderItemId_key"
  ON "SalesReturnLine"("salesReturnId", "orderItemId");
CREATE INDEX "SalesReturnLine_orderItemId_idx" ON "SalesReturnLine"("orderItemId");

ALTER TABLE "SalesReturnLine"
  ADD CONSTRAINT "SalesReturnLine_salesReturnId_fkey"
  FOREIGN KEY ("salesReturnId") REFERENCES "SalesReturn"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "SalesReturnLine_orderItemId_fkey"
  FOREIGN KEY ("orderItemId") REFERENCES "OrderItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "LoyaltyMembershipEvent" (
  "id" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "membershipId" TEXT NOT NULL,
  "policyId" TEXT NOT NULL,
  "fromTierId" TEXT,
  "toTierId" TEXT,
  "kind" TEXT NOT NULL,
  "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LoyaltyMembershipEvent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "LoyaltyMembershipEvent_kind_check" CHECK ("kind" IN ('enrolled', 'tier_changed', 'reactivated', 'ended'))
);

CREATE INDEX "LoyaltyMembershipEvent_accountId_occurredAt_idx"
  ON "LoyaltyMembershipEvent"("accountId", "occurredAt");
CREATE INDEX "LoyaltyMembershipEvent_membershipId_occurredAt_idx"
  ON "LoyaltyMembershipEvent"("membershipId", "occurredAt");

ALTER TABLE "LoyaltyMembershipEvent"
  ADD CONSTRAINT "LoyaltyMembershipEvent_accountId_fkey"
  FOREIGN KEY ("accountId") REFERENCES "LoyaltyAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "LoyaltyMembershipEvent_membershipId_fkey"
  FOREIGN KEY ("membershipId") REFERENCES "LoyaltyMembership"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "LoyaltyMembershipEvent_policyId_fkey"
  FOREIGN KEY ("policyId") REFERENCES "LoyaltyPolicy"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "LoyaltyMembershipEvent_fromTierId_fkey"
  FOREIGN KEY ("fromTierId") REFERENCES "LoyaltyTier"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "LoyaltyMembershipEvent_toTierId_fkey"
  FOREIGN KEY ("toTierId") REFERENCES "LoyaltyTier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
