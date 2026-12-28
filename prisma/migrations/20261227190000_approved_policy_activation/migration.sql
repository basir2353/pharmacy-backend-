-- Additive local activation support for approved membership, clinical verification,
-- consultation no-show, join tracking, and retention configuration.
-- This migration does not delete consultation records or invent pharmacist identities.

ALTER TYPE "ConsultationAppointmentStatus" ADD VALUE IF NOT EXISTS 'no_show';

ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "consultationBookingPausedUntil" TIMESTAMP(3);

ALTER TABLE "ConsultationAppointment" ADD COLUMN IF NOT EXISTS "joinedAt" TIMESTAMP(3);

ALTER TABLE "ConsultationSchedulePolicy" ADD COLUMN IF NOT EXISTS "noShowAfterMinutes" INTEGER;
ALTER TABLE "ConsultationSchedulePolicy" ADD COLUMN IF NOT EXISTS "noShowLimitCount" INTEGER;
ALTER TABLE "ConsultationSchedulePolicy" ADD COLUMN IF NOT EXISTS "noShowWindowDays" INTEGER;
ALTER TABLE "ConsultationSchedulePolicy" ADD COLUMN IF NOT EXISTS "bookingPauseDays" INTEGER;
ALTER TABLE "ConsultationSchedulePolicy" ADD COLUMN IF NOT EXISTS "minNoticeMinutes" INTEGER;
ALTER TABLE "ConsultationSchedulePolicy" ADD COLUMN IF NOT EXISTS "bookingHorizonDays" INTEGER;
ALTER TABLE "ConsultationSchedulePolicy" ADD COLUMN IF NOT EXISTS "responseTargetMinutes" INTEGER;
ALTER TABLE "ConsultationSchedulePolicy" ADD COLUMN IF NOT EXISTS "consultationRetentionYears" INTEGER;
ALTER TABLE "ConsultationSchedulePolicy" ADD COLUMN IF NOT EXISTS "ordinaryChatRetentionMonths" INTEGER;

CREATE TABLE IF NOT EXISTS "PharmacistVerification" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "registrationNumber" TEXT NOT NULL,
  "issuingCouncil" TEXT NOT NULL,
  "registrationExpiresAt" TIMESTAMP(3) NOT NULL,
  "verifiedAt" TIMESTAMP(3) NOT NULL,
  "verifiedById" TEXT NOT NULL,
  "suspended" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PharmacistVerification_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "PharmacistVerification_userId_key" ON "PharmacistVerification"("userId");

DO $$ BEGIN
  ALTER TABLE "PharmacistVerification"
    ADD CONSTRAINT "PharmacistVerification_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "PharmacistVerification"
    ADD CONSTRAINT "PharmacistVerification_verifiedById_fkey"
    FOREIGN KEY ("verifiedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
