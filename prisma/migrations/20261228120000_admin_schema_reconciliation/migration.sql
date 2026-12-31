-- Safe additive reconciliation migration for HERA admin/operations schema.
-- Generated and verified against prisma/schema.prisma and the local PostgreSQL schema on 2026-12-28.
--
-- SAFETY & PRECONDITIONS:
--   1. Take a full pg_dump backup BEFORE applying (see docs/DATABASE_RECONCILIATION_REPORT.md).
--   2. Apply 20261223150000_medicine_equivalent BEFORE this migration.
--   3. Do NOT apply 20261215180000_rider_payout_ledger (superseded legacy tables + unauthorized 100% seed INSERT).
--   4. Strictly additive DDL only: zero DROP, TRUNCATE, DELETE, or UPDATE statements.
--   5. Existing business data is preserved intact.
--   6. Product.controlled is intentionally nullable (NULL = unclassified pending pharmacist review).
--      Unknown existing medicines are NOT silently marked non-controlled (false).
--   7. PromoCode.storeIds defaults to '[]'::jsonb, which in src/services/promos.ts means ALL stores
--      (preserving existing global promo HERA1). Local DB audit on 2026-12-28 confirmed 0 historical
--      promo orders (Order.discount > 0: 0 rows; OrderActivity/OrderCharge/AuditLog promo hits: 0).
--   8. Preserves existing CustomerAllergy/CustomerMedication partial unique indexes created by
--      20261221002000_family_healthcare_profiles (do NOT re-add legacy non-family unique indexes).
--   9. Preserves all 22 tables, 8 enums, 9 columns, and 2 indexes belonging to the 9 applied
--      2026-12-27 migrations whose files are absent from this repository.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- Preflight: abort cleanly if required parent tables are missing.
DO $$
DECLARE
  missing_table TEXT;
BEGIN
  FOREACH missing_table IN ARRAY ARRAY['PromoCode', 'Order', 'Store', 'Product', 'Prescription'] LOOP
    IF to_regclass('public.' || quote_ident(missing_table)) IS NULL THEN
      RAISE EXCEPTION 'Preflight failed: required table public.% does not exist', missing_table;
    END IF;
  END LOOP;
END $$;

-- 1 Enum
DO $$ BEGIN
  CREATE TYPE "ComplaintStatus" AS ENUM ('open', 'in_review', 'responded', 'resolved', 'closed');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 26 Missing Columns
-- PromoCode (5 columns) — '[]' means all stores, preserving existing promo HERA1 targeting.
ALTER TABLE "PromoCode" ADD COLUMN IF NOT EXISTS "startsAt" TIMESTAMP(3);
ALTER TABLE "PromoCode" ADD COLUMN IF NOT EXISTS "endsAt" TIMESTAMP(3);
ALTER TABLE "PromoCode" ADD COLUMN IF NOT EXISTS "maxUses" INTEGER;
ALTER TABLE "PromoCode" ADD COLUMN IF NOT EXISTS "perCustomerLimit" INTEGER;
ALTER TABLE "PromoCode" ADD COLUMN IF NOT EXISTS "storeIds" JSONB NOT NULL DEFAULT '[]';

-- Store (14 columns) — verificationStatus defaults to 'pending' (fail-safe).
ALTER TABLE "Store" ADD COLUMN IF NOT EXISTS "ownerName" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Store" ADD COLUMN IF NOT EXISTS "ownerCnic" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Store" ADD COLUMN IF NOT EXISTS "ownerPhone" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Store" ADD COLUMN IF NOT EXISTS "ownerEmail" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Store" ADD COLUMN IF NOT EXISTS "licenseNumber" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Store" ADD COLUMN IF NOT EXISTS "licenseAuthority" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Store" ADD COLUMN IF NOT EXISTS "licenseExpiry" TIMESTAMP(3);
ALTER TABLE "Store" ADD COLUMN IF NOT EXISTS "ntn" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Store" ADD COLUMN IF NOT EXISTS "strn" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Store" ADD COLUMN IF NOT EXISTS "shopRegistrationNo" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Store" ADD COLUMN IF NOT EXISTS "pharmacistRegNo" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Store" ADD COLUMN IF NOT EXISTS "verificationStatus" TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE "Store" ADD COLUMN IF NOT EXISTS "verificationNote" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Store" ADD COLUMN IF NOT EXISTS "verifiedAt" TIMESTAMP(3);

-- Product (1 column) — nullable: NULL = unclassified pending pharmacist review.
ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "controlled" BOOLEAN;

-- Prescription (6 columns)
ALTER TABLE "Prescription" ADD COLUMN IF NOT EXISTS "quoteItems" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "Prescription" ADD COLUMN IF NOT EXISTS "quoteTotal" DECIMAL(12,2);
ALTER TABLE "Prescription" ADD COLUMN IF NOT EXISTS "quoteStatus" TEXT NOT NULL DEFAULT 'none';
ALTER TABLE "Prescription" ADD COLUMN IF NOT EXISTS "quoteNote" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Prescription" ADD COLUMN IF NOT EXISTS "quoteSentAt" TIMESTAMP(3);
ALTER TABLE "Prescription" ADD COLUMN IF NOT EXISTS "quoteRespondedAt" TIMESTAMP(3);

-- 10 Missing Tables
CREATE TABLE IF NOT EXISTS "PromoRedemption" (
    "id" TEXT NOT NULL,
    "promoId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "discount" DECIMAL(12,2) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PromoRedemption_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "StoreDocument" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "storedName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "uploadedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StoreDocument_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "Complaint" (
    "id" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "customerId" TEXT,
    "customerName" TEXT NOT NULL,
    "storeId" TEXT,
    "orderNumber" TEXT NOT NULL DEFAULT '',
    "category" TEXT NOT NULL DEFAULT 'Other',
    "subject" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "priority" TEXT NOT NULL DEFAULT 'normal',
    "status" "ComplaintStatus" NOT NULL DEFAULT 'open',
    "assignedToId" TEXT,
    "assignedToName" TEXT NOT NULL DEFAULT '',
    "resolution" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "resolvedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),

    CONSTRAINT "Complaint_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "ComplaintNote" (
    "id" TEXT NOT NULL,
    "complaintId" TEXT NOT NULL,
    "author" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ComplaintNote_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "OpsConfig" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "dispatchEnabled" BOOLEAN NOT NULL DEFAULT true,
    "dispatchMaxActiveOrders" INTEGER NOT NULL DEFAULT 5,
    "dispatchMaxDistanceKm" DOUBLE PRECISION NOT NULL DEFAULT 15,
    "dispatchAvgSpeedKmh" DOUBLE PRECISION NOT NULL DEFAULT 25,
    "dispatchLoadMinutes" DOUBLE PRECISION NOT NULL DEFAULT 10,
    "riderSharePercent" DOUBLE PRECISION NOT NULL DEFAULT 80,
    "riderFlatBonus" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "bfpEnabled" BOOLEAN NOT NULL DEFAULT false,
    "loyaltyEnabled" BOOLEAN NOT NULL DEFAULT true,
    "pointsPerCurrency" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "pointValue" DOUBLE PRECISION NOT NULL DEFAULT 0.05,
    "referrerRewardPoints" INTEGER NOT NULL DEFAULT 100,
    "refereeRewardPoints" INTEGER NOT NULL DEFAULT 50,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OpsConfig_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "RiderEarning" (
    "id" TEXT NOT NULL,
    "orderNumber" TEXT NOT NULL,
    "riderId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "deliveryFee" DECIMAL(12,2) NOT NULL,
    "commission" DECIMAL(12,2) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "settleDate" TEXT NOT NULL,
    "decisionNote" TEXT NOT NULL DEFAULT '',
    "decidedAt" TIMESTAMP(3),
    "decidedBy" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RiderEarning_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "Voucher" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "label" TEXT NOT NULL DEFAULT '',
    "kind" TEXT NOT NULL DEFAULT 'FIXED',
    "value" DECIMAL(12,2) NOT NULL,
    "minOrder" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "maxDiscount" DECIMAL(12,2),
    "usageLimit" INTEGER,
    "perCustomerLimit" INTEGER NOT NULL DEFAULT 1,
    "startsAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "usedCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Voucher_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "VoucherRedemption" (
    "id" TEXT NOT NULL,
    "voucherId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "orderNumber" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VoucherRedemption_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "LoyaltyEntry" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "points" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "orderNumber" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LoyaltyEntry_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "Referral" (
    "id" TEXT NOT NULL,
    "referrerId" TEXT NOT NULL,
    "refereeId" TEXT NOT NULL,
    "rewarded" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Referral_pkey" PRIMARY KEY ("id")
);

-- 16 Indexes
CREATE INDEX IF NOT EXISTS "PromoRedemption_promoId_customerId_idx" ON "PromoRedemption"("promoId", "customerId");
CREATE INDEX IF NOT EXISTS "PromoRedemption_orderId_idx" ON "PromoRedemption"("orderId");
CREATE INDEX IF NOT EXISTS "StoreDocument_storeId_kind_idx" ON "StoreDocument"("storeId", "kind");
CREATE UNIQUE INDEX IF NOT EXISTS "Complaint_number_key" ON "Complaint"("number");
CREATE INDEX IF NOT EXISTS "Complaint_status_idx" ON "Complaint"("status");
CREATE INDEX IF NOT EXISTS "Complaint_storeId_idx" ON "Complaint"("storeId");
CREATE INDEX IF NOT EXISTS "ComplaintNote_complaintId_createdAt_idx" ON "ComplaintNote"("complaintId", "createdAt");
CREATE UNIQUE INDEX IF NOT EXISTS "RiderEarning_orderNumber_key" ON "RiderEarning"("orderNumber");
CREATE INDEX IF NOT EXISTS "RiderEarning_riderId_status_idx" ON "RiderEarning"("riderId", "status");
CREATE INDEX IF NOT EXISTS "RiderEarning_settleDate_status_idx" ON "RiderEarning"("settleDate", "status");
CREATE UNIQUE INDEX IF NOT EXISTS "Voucher_code_key" ON "Voucher"("code");
CREATE INDEX IF NOT EXISTS "VoucherRedemption_voucherId_idx" ON "VoucherRedemption"("voucherId");
CREATE INDEX IF NOT EXISTS "VoucherRedemption_customerId_voucherId_idx" ON "VoucherRedemption"("customerId", "voucherId");
CREATE INDEX IF NOT EXISTS "LoyaltyEntry_customerId_createdAt_idx" ON "LoyaltyEntry"("customerId", "createdAt");
CREATE UNIQUE INDEX IF NOT EXISTS "Referral_refereeId_key" ON "Referral"("refereeId");
CREATE INDEX IF NOT EXISTS "Referral_referrerId_idx" ON "Referral"("referrerId");

-- 5 Foreign Keys
DO $$ BEGIN
  ALTER TABLE "PromoRedemption" ADD CONSTRAINT "PromoRedemption_promoId_fkey" FOREIGN KEY ("promoId") REFERENCES "PromoCode"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "PromoRedemption" ADD CONSTRAINT "PromoRedemption_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "StoreDocument" ADD CONSTRAINT "StoreDocument_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "ComplaintNote" ADD CONSTRAINT "ComplaintNote_complaintId_fkey" FOREIGN KEY ("complaintId") REFERENCES "Complaint"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "VoucherRedemption" ADD CONSTRAINT "VoucherRedemption_voucherId_fkey" FOREIGN KEY ("voucherId") REFERENCES "Voucher"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

COMMIT;
