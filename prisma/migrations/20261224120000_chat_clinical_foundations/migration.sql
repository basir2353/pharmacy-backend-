-- CreateEnum
CREATE TYPE "MedicineEquivalenceStatus" AS ENUM ('pending', 'approved', 'rejected', 'revoked');

-- CreateTable
CREATE TABLE "MedicineFormulationRecord" (
    "id" TEXT NOT NULL,
    "medicineId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "identitySnapshot" JSONB NOT NULL,
    "activeIngredients" JSONB NOT NULL,
    "route" TEXT NOT NULL,
    "releaseCharacteristics" TEXT NOT NULL,
    "evidenceReference" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MedicineFormulationRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MedicineEquivalencePolicy" (
    "id" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MedicineEquivalencePolicy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MedicineEquivalenceReview" (
    "id" TEXT NOT NULL,
    "sourceFormulationId" TEXT NOT NULL,
    "alternativeFormulationId" TEXT NOT NULL,
    "policyId" TEXT,
    "status" "MedicineEquivalenceStatus" NOT NULL DEFAULT 'pending',
    "evidenceReference" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MedicineEquivalenceReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MedicineEquivalenceEvent" (
    "id" TEXT NOT NULL,
    "reviewId" TEXT NOT NULL,
    "reviewerId" TEXT NOT NULL,
    "decision" "MedicineEquivalenceStatus" NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MedicineEquivalenceEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConsultationRecord" (
    "id" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "pharmacistId" TEXT,
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),

    CONSTRAINT "ConsultationRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PrescriptionClarification" (
    "id" TEXT NOT NULL,
    "consultationId" TEXT NOT NULL,
    "prescriptionId" TEXT NOT NULL,
    "messageId" TEXT,
    "question" TEXT NOT NULL,
    "response" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answeredAt" TIMESTAMP(3),

    CONSTRAINT "PrescriptionClarification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MedicineFormulationRecord_medicineId_version_key" ON "MedicineFormulationRecord"("medicineId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "MedicineEquivalencePolicy_version_key" ON "MedicineEquivalencePolicy"("version");

-- CreateIndex
CREATE INDEX "MedicineEquivalenceReview_status_policyId_idx" ON "MedicineEquivalenceReview"("status", "policyId");

-- CreateIndex
CREATE UNIQUE INDEX "MedicineEquivalenceReview_sourceFormulationId_alternativeFo_key" ON "MedicineEquivalenceReview"("sourceFormulationId", "alternativeFormulationId");

-- CreateIndex
CREATE INDEX "MedicineEquivalenceEvent_reviewId_createdAt_idx" ON "MedicineEquivalenceEvent"("reviewId", "createdAt");

-- CreateIndex
CREATE INDEX "ConsultationRecord_threadId_openedAt_idx" ON "ConsultationRecord"("threadId", "openedAt");

-- CreateIndex
CREATE INDEX "PrescriptionClarification_consultationId_createdAt_idx" ON "PrescriptionClarification"("consultationId", "createdAt");

-- CreateIndex
CREATE INDEX "PrescriptionClarification_prescriptionId_idx" ON "PrescriptionClarification"("prescriptionId");

-- CreateIndex
CREATE INDEX "Message_threadId_createdAt_id_idx" ON "Message"("threadId", "createdAt", "id");

-- AddForeignKey
ALTER TABLE "MedicineFormulationRecord" ADD CONSTRAINT "MedicineFormulationRecord_medicineId_fkey" FOREIGN KEY ("medicineId") REFERENCES "Medicine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MedicineEquivalenceReview" ADD CONSTRAINT "MedicineEquivalenceReview_sourceFormulationId_fkey" FOREIGN KEY ("sourceFormulationId") REFERENCES "MedicineFormulationRecord"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MedicineEquivalenceReview" ADD CONSTRAINT "MedicineEquivalenceReview_alternativeFormulationId_fkey" FOREIGN KEY ("alternativeFormulationId") REFERENCES "MedicineFormulationRecord"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MedicineEquivalenceReview" ADD CONSTRAINT "MedicineEquivalenceReview_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "MedicineEquivalencePolicy"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MedicineEquivalenceEvent" ADD CONSTRAINT "MedicineEquivalenceEvent_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "MedicineEquivalenceReview"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MedicineEquivalenceEvent" ADD CONSTRAINT "MedicineEquivalenceEvent_reviewerId_fkey" FOREIGN KEY ("reviewerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsultationRecord" ADD CONSTRAINT "ConsultationRecord_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "MessageThread"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsultationRecord" ADD CONSTRAINT "ConsultationRecord_pharmacistId_fkey" FOREIGN KEY ("pharmacistId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrescriptionClarification" ADD CONSTRAINT "PrescriptionClarification_consultationId_fkey" FOREIGN KEY ("consultationId") REFERENCES "ConsultationRecord"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrescriptionClarification" ADD CONSTRAINT "PrescriptionClarification_prescriptionId_fkey" FOREIGN KEY ("prescriptionId") REFERENCES "Prescription"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrescriptionClarification" ADD CONSTRAINT "PrescriptionClarification_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "Message"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
