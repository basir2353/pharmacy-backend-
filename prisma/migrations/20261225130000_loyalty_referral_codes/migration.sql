ALTER TABLE "LoyaltyAccount" ADD COLUMN "referralCode" TEXT;
CREATE UNIQUE INDEX "LoyaltyAccount_referralCode_key" ON "LoyaltyAccount"("referralCode");
