-- CreateEnum
CREATE TYPE "OnboardingStatus" AS ENUM ('draft', 'submitted', 'corrections_requested', 'rejected', 'approved', 'suspended');

-- CreateTable
CREATE TABLE "OnboardingApplication" (
    "id" TEXT NOT NULL,
    "storeId" TEXT,
    "pharmacistId" TEXT,
    "status" "OnboardingStatus" NOT NULL DEFAULT 'draft',
    "revision" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "OnboardingApplication_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OnboardingApplication_subject_check" CHECK (("storeId" IS NULL) <> ("pharmacistId" IS NULL)),
    CONSTRAINT "OnboardingApplication_revision_check" CHECK ("revision" >= 0)
);

CREATE TABLE "OnboardingDocument" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "category" TEXT NOT NULL,
    "storageReference" TEXT NOT NULL,
    "mediaType" TEXT NOT NULL,
    "byteSize" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OnboardingDocument_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OnboardingDocument_size_check" CHECK ("byteSize" > 0 AND "revision" > 0)
);

CREATE TABLE "OnboardingEvent" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "fromStatus" "OnboardingStatus" NOT NULL,
    "toStatus" "OnboardingStatus" NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OnboardingEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "OnboardingApplication_storeId_key" ON "OnboardingApplication"("storeId");
CREATE UNIQUE INDEX "OnboardingApplication_pharmacistId_key" ON "OnboardingApplication"("pharmacistId");
CREATE UNIQUE INDEX "OnboardingDocument_applicationId_revision_category_key" ON "OnboardingDocument"("applicationId", "revision", "category");
CREATE INDEX "OnboardingEvent_applicationId_createdAt_idx" ON "OnboardingEvent"("applicationId", "createdAt");

ALTER TABLE "OnboardingApplication" ADD CONSTRAINT "OnboardingApplication_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OnboardingApplication" ADD CONSTRAINT "OnboardingApplication_pharmacistId_fkey" FOREIGN KEY ("pharmacistId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OnboardingDocument" ADD CONSTRAINT "OnboardingDocument_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "OnboardingApplication"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OnboardingEvent" ADD CONSTRAINT "OnboardingEvent_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "OnboardingApplication"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OnboardingEvent" ADD CONSTRAINT "OnboardingEvent_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
