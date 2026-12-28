-- Keep cancellation and rescheduling cutoffs unset until the company supplies them.
-- Existing integer values remain unchanged. Activation still requires both values.
ALTER TABLE "ConsultationSchedulePolicy" ALTER COLUMN "cancellationLeadMinutes" DROP NOT NULL;
ALTER TABLE "ConsultationSchedulePolicy" ALTER COLUMN "rescheduleLeadMinutes" DROP NOT NULL;
