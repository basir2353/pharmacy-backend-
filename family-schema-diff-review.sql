-- CreateEnum
CREATE TYPE "CaregiverAccessStatus" AS ENUM ('requested', 'approved', 'rejected', 'revoked');

-- AlterTable
ALTER TABLE "Account" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "BankAccount" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "CheckoutGroup" ADD COLUMN     "familyMemberId" TEXT;

-- AlterTable
ALTER TABLE "CustomerAllergy" ADD COLUMN     "familyMemberId" TEXT,
ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "CustomerCreditAccount" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "CustomerMedication" ADD COLUMN     "familyMemberId" TEXT,
ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "DrugInteraction" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "Expense" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "Medicine" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "MedicineInfoReport" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "MedicineMonograph" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "familyMemberId" TEXT;

-- AlterTable
ALTER TABLE "PaymentTransaction" ALTER COLUMN "currency" SET DEFAULT 'PKR';

-- AlterTable
ALTER TABLE "PendingMedicine" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "Prescription" ADD COLUMN     "familyMemberId" TEXT;

-- AlterTable
ALTER TABLE "Reminder" ADD COLUMN     "familyMemberId" TEXT;

-- AlterTable
ALTER TABLE "ScannerAssistanceRequest" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- DropTable
DROP TABLE "StockMovement_backup_20261201";

-- DropTable
DROP TABLE "StockMovement_backup_pre_unitcost_20261201";

-- CreateTable
CREATE TABLE "FamilyMember" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "relationship" TEXT NOT NULL DEFAULT 'other',
    "dateOfBirth" TIMESTAMP(3),
    "gender" TEXT NOT NULL DEFAULT '',
    "isSelf" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FamilyMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CaregiverAccess" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "caregiverUserId" TEXT NOT NULL,
    "status" "CaregiverAccessStatus" NOT NULL DEFAULT 'requested',
    "viewHealth" BOOLEAN NOT NULL DEFAULT false,
    "manageMedications" BOOLEAN NOT NULL DEFAULT false,
    "manageReminders" BOOLEAN NOT NULL DEFAULT false,
    "viewPrescriptions" BOOLEAN NOT NULL DEFAULT false,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CaregiverAccess_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FamilyMember_ownerId_isActive_idx" ON "FamilyMember"("ownerId", "isActive");

-- CreateIndex
CREATE INDEX "FamilyMember_ownerId_isSelf_idx" ON "FamilyMember"("ownerId", "isSelf");

-- CreateIndex
CREATE UNIQUE INDEX "FamilyMember_id_ownerId_key" ON "FamilyMember"("id", "ownerId");

-- CreateIndex
CREATE INDEX "CaregiverAccess_caregiverUserId_status_idx" ON "CaregiverAccess"("caregiverUserId", "status");

-- CreateIndex
CREATE INDEX "CaregiverAccess_ownerId_status_idx" ON "CaregiverAccess"("ownerId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CaregiverAccess_ownerId_caregiverUserId_key" ON "CaregiverAccess"("ownerId", "caregiverUserId");

-- AddForeignKey
ALTER TABLE "FamilyMember" ADD CONSTRAINT "FamilyMember_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CaregiverAccess" ADD CONSTRAINT "CaregiverAccess_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CaregiverAccess" ADD CONSTRAINT "CaregiverAccess_caregiverUserId_fkey" FOREIGN KEY ("caregiverUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CheckoutGroup" ADD CONSTRAINT "CheckoutGroup_familyMemberId_customerId_fkey" FOREIGN KEY ("familyMemberId", "customerId") REFERENCES "FamilyMember"("id", "ownerId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerAllergy" ADD CONSTRAINT "CustomerAllergy_familyMemberId_customerId_fkey" FOREIGN KEY ("familyMemberId", "customerId") REFERENCES "FamilyMember"("id", "ownerId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerMedication" ADD CONSTRAINT "CustomerMedication_familyMemberId_customerId_fkey" FOREIGN KEY ("familyMemberId", "customerId") REFERENCES "FamilyMember"("id", "ownerId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_familyMemberId_customerId_fkey" FOREIGN KEY ("familyMemberId", "customerId") REFERENCES "FamilyMember"("id", "ownerId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Prescription" ADD CONSTRAINT "Prescription_familyMemberId_customerId_fkey" FOREIGN KEY ("familyMemberId", "customerId") REFERENCES "FamilyMember"("id", "ownerId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reminder" ADD CONSTRAINT "Reminder_familyMemberId_customerId_fkey" FOREIGN KEY ("familyMemberId", "customerId") REFERENCES "FamilyMember"("id", "ownerId") ON DELETE RESTRICT ON UPDATE CASCADE;

