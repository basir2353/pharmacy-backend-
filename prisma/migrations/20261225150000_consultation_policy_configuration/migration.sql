-- Add company-configurable consultation terms. Nullable values keep every new
-- policy incomplete and disabled until the company supplies its decisions.
ALTER TABLE "ConsultationSchedulePolicy"
  ADD COLUMN "slotDurationMinutes" INTEGER,
  ADD COLUMN "consultationFee" DECIMAL(12,2),
  ADD COLUMN "feeCurrency" TEXT,
  ADD COLUMN "timeZone" TEXT,
  ADD COLUMN "operatingHours" JSONB,
  ADD CONSTRAINT "ConsultationSchedulePolicy_slotDurationMinutes_check"
    CHECK ("slotDurationMinutes" IS NULL OR "slotDurationMinutes" > 0),
  ADD CONSTRAINT "ConsultationSchedulePolicy_consultationFee_check"
    CHECK ("consultationFee" IS NULL OR "consultationFee" >= 0),
  ADD CONSTRAINT "ConsultationSchedulePolicy_feePair_check"
    CHECK (("consultationFee" IS NULL) = ("feeCurrency" IS NULL)),
  ADD CONSTRAINT "ConsultationSchedulePolicy_feeCurrency_format_check"
    CHECK ("feeCurrency" IS NULL OR "feeCurrency" ~ '^[A-Z]{3}$'),
  ADD CONSTRAINT "ConsultationSchedulePolicy_hoursPair_check"
    CHECK (("timeZone" IS NULL) = ("operatingHours" IS NULL));
