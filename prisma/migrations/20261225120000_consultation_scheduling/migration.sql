-- Existing reviews remain unpublished until an expiry is explicitly recorded.
ALTER TABLE "MedicineEquivalenceReview" ADD COLUMN "validUntil" TIMESTAMP(3);

CREATE TYPE "ConsultationSlotStatus" AS ENUM ('open', 'booked', 'withdrawn');
CREATE TYPE "ConsultationAppointmentStatus" AS ENUM ('booked', 'cancelled', 'completed');

CREATE TABLE "ConsultationSchedulePolicy" (
  "id" TEXT NOT NULL, "version" TEXT NOT NULL, "enabled" BOOLEAN NOT NULL DEFAULT false,
  "approvalReference" TEXT, "approvedAt" TIMESTAMP(3), "cancellationLeadMinutes" INTEGER NOT NULL,
  "rescheduleLeadMinutes" INTEGER NOT NULL, CONSTRAINT "ConsultationSchedulePolicy_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ConsultationSchedulePolicy_version_key" ON "ConsultationSchedulePolicy"("version");

CREATE TABLE "ConsultationSlot" (
  "id" TEXT NOT NULL, "pharmacistId" TEXT NOT NULL, "storeId" TEXT NOT NULL, "policyId" TEXT NOT NULL,
  "startsAt" TIMESTAMP(3) NOT NULL, "endsAt" TIMESTAMP(3) NOT NULL,
  "status" "ConsultationSlotStatus" NOT NULL DEFAULT 'open', CONSTRAINT "ConsultationSlot_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ConsultationSlot_pharmacistId_startsAt_idx" ON "ConsultationSlot"("pharmacistId", "startsAt");
CREATE INDEX "ConsultationSlot_storeId_status_startsAt_idx" ON "ConsultationSlot"("storeId", "status", "startsAt");
ALTER TABLE "ConsultationSlot" ADD CONSTRAINT "ConsultationSlot_pharmacistId_fkey" FOREIGN KEY ("pharmacistId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ConsultationSlot" ADD CONSTRAINT "ConsultationSlot_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ConsultationSlot" ADD CONSTRAINT "ConsultationSlot_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "ConsultationSchedulePolicy"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "ConsultationAppointment" (
  "id" TEXT NOT NULL, "customerId" TEXT NOT NULL, "slotId" TEXT NOT NULL,
  "status" "ConsultationAppointmentStatus" NOT NULL DEFAULT 'booked',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ConsultationAppointment_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ConsultationAppointment_customerId_createdAt_idx" ON "ConsultationAppointment"("customerId", "createdAt");
CREATE INDEX "ConsultationAppointment_slotId_status_idx" ON "ConsultationAppointment"("slotId", "status");
ALTER TABLE "ConsultationAppointment" ADD CONSTRAINT "ConsultationAppointment_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ConsultationAppointment" ADD CONSTRAINT "ConsultationAppointment_slotId_fkey" FOREIGN KEY ("slotId") REFERENCES "ConsultationSlot"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "ConsultationAppointmentEvent" (
  "id" TEXT NOT NULL, "appointmentId" TEXT NOT NULL, "requestKey" TEXT NOT NULL, "action" TEXT NOT NULL,
  "previousSlotId" TEXT, "nextSlotId" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ConsultationAppointmentEvent_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ConsultationAppointmentEvent_requestKey_key" ON "ConsultationAppointmentEvent"("requestKey");
CREATE INDEX "ConsultationAppointmentEvent_appointmentId_createdAt_idx" ON "ConsultationAppointmentEvent"("appointmentId", "createdAt");
ALTER TABLE "ConsultationAppointmentEvent" ADD CONSTRAINT "ConsultationAppointmentEvent_appointmentId_fkey" FOREIGN KEY ("appointmentId") REFERENCES "ConsultationAppointment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
