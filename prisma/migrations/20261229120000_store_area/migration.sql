-- Add store area/neighbourhood (additive, defaulted for existing rows).
ALTER TABLE "Store"
ADD COLUMN IF NOT EXISTS "area" TEXT NOT NULL DEFAULT '';
