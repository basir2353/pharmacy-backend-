-- CreateEnum
CREATE TYPE "LoyaltyUnit" AS ENUM ('points', 'currency');

-- CreateEnum
CREATE TYPE "LoyaltyBucket" AS ENUM ('points', 'cashback', 'promotional_credit');

-- CreateEnum
CREATE TYPE "LoyaltyEntryKind" AS ENUM ('earn', 'redemption', 'cashback', 'promotional_credit', 'referral', 'refund_reversal', 'expiration', 'adjustment');

-- CreateEnum
CREATE TYPE "LoyaltyReferralStatus" AS ENUM ('pending', 'qualified', 'rejected', 'credited');

-- CreateTable
CREATE TABLE "LoyaltyAccount" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LoyaltyAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LoyaltyPolicy" (
    "id" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "rules" JSONB NOT NULL DEFAULT '{}',
    "approvalReference" TEXT,
    "approvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LoyaltyPolicy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LoyaltyTier" (
    "id" TEXT NOT NULL,
    "policyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "eligibility" JSONB NOT NULL,

    CONSTRAINT "LoyaltyTier_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LoyaltyMembership" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "tierId" TEXT NOT NULL,
    "enrolledAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "LoyaltyMembership_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LoyaltyReferral" (
    "id" TEXT NOT NULL,
    "referrerId" TEXT NOT NULL,
    "referredId" TEXT NOT NULL,
    "policyId" TEXT,
    "status" "LoyaltyReferralStatus" NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LoyaltyReferral_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LoyaltyLedgerEntry" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "kind" "LoyaltyEntryKind" NOT NULL,
    "bucket" "LoyaltyBucket" NOT NULL,
    "unit" "LoyaltyUnit" NOT NULL,
    "amount" DECIMAL(16,2) NOT NULL,
    "currency" TEXT,
    "sourceKey" TEXT NOT NULL,
    "orderId" TEXT,
    "policyId" TEXT,
    "reversesEntryId" TEXT,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LoyaltyLedgerEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LoyaltyAccount_customerId_key" ON "LoyaltyAccount"("customerId");

-- CreateIndex
CREATE UNIQUE INDEX "LoyaltyPolicy_version_key" ON "LoyaltyPolicy"("version");

-- CreateIndex
CREATE UNIQUE INDEX "LoyaltyTier_policyId_name_key" ON "LoyaltyTier"("policyId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "LoyaltyMembership_accountId_key" ON "LoyaltyMembership"("accountId");

-- CreateIndex
CREATE INDEX "LoyaltyReferral_referredId_idx" ON "LoyaltyReferral"("referredId");

-- CreateIndex
CREATE UNIQUE INDEX "LoyaltyReferral_referrerId_referredId_key" ON "LoyaltyReferral"("referrerId", "referredId");

-- CreateIndex
CREATE UNIQUE INDEX "LoyaltyLedgerEntry_sourceKey_key" ON "LoyaltyLedgerEntry"("sourceKey");

-- CreateIndex
CREATE INDEX "LoyaltyLedgerEntry_accountId_createdAt_id_idx" ON "LoyaltyLedgerEntry"("accountId", "createdAt", "id");

-- CreateIndex
CREATE INDEX "LoyaltyLedgerEntry_orderId_idx" ON "LoyaltyLedgerEntry"("orderId");

-- CreateIndex
CREATE INDEX "LoyaltyLedgerEntry_reversesEntryId_idx" ON "LoyaltyLedgerEntry"("reversesEntryId");

-- AddForeignKey
ALTER TABLE "LoyaltyAccount" ADD CONSTRAINT "LoyaltyAccount_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoyaltyTier" ADD CONSTRAINT "LoyaltyTier_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "LoyaltyPolicy"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoyaltyMembership" ADD CONSTRAINT "LoyaltyMembership_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "LoyaltyAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoyaltyMembership" ADD CONSTRAINT "LoyaltyMembership_tierId_fkey" FOREIGN KEY ("tierId") REFERENCES "LoyaltyTier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoyaltyReferral" ADD CONSTRAINT "LoyaltyReferral_referrerId_fkey" FOREIGN KEY ("referrerId") REFERENCES "LoyaltyAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoyaltyReferral" ADD CONSTRAINT "LoyaltyReferral_referredId_fkey" FOREIGN KEY ("referredId") REFERENCES "LoyaltyAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoyaltyReferral" ADD CONSTRAINT "LoyaltyReferral_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "LoyaltyPolicy"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoyaltyLedgerEntry" ADD CONSTRAINT "LoyaltyLedgerEntry_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "LoyaltyAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoyaltyLedgerEntry" ADD CONSTRAINT "LoyaltyLedgerEntry_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoyaltyLedgerEntry" ADD CONSTRAINT "LoyaltyLedgerEntry_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "LoyaltyPolicy"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoyaltyLedgerEntry" ADD CONSTRAINT "LoyaltyLedgerEntry_reversesEntryId_fkey" FOREIGN KEY ("reversesEntryId") REFERENCES "LoyaltyLedgerEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Monetary buckets require a currency, and points do not carry one.
ALTER TABLE "LoyaltyLedgerEntry" ADD CONSTRAINT "LoyaltyLedgerEntry_bucket_unit_check"
  CHECK (("bucket" = 'points' AND "unit" = 'points' AND "currency" IS NULL) OR
         ("bucket" IN ('cashback', 'promotional_credit') AND "unit" = 'currency' AND
          "currency" IS NOT NULL AND "currency" ~ '^[A-Z]{3}$'));
