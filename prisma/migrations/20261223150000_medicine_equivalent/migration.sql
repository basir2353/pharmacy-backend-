CREATE TABLE "MedicineEquivalent" (
  "id" TEXT NOT NULL,
  "medicineAId" TEXT NOT NULL,
  "medicineBId" TEXT NOT NULL,
  "pharmacistName" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MedicineEquivalent_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "MedicineEquivalent_medicineAId_medicineBId_key" ON "MedicineEquivalent"("medicineAId", "medicineBId");
