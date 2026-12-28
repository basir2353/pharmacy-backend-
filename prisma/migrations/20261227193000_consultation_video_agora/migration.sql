CREATE TYPE "ConsultationVideoCallStatus" AS ENUM ('ringing', 'active', 'ended', 'rejected', 'missed');

CREATE TABLE "ConsultationVideoCall" (
    "id" TEXT NOT NULL,
    "appointmentId" TEXT NOT NULL,
    "channelName" TEXT NOT NULL,
    "status" "ConsultationVideoCallStatus" NOT NULL DEFAULT 'ringing',
    "startedById" TEXT NOT NULL,
    "startedByRole" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acceptedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "endedById" TEXT,
    "durationSeconds" INTEGER NOT NULL DEFAULT 0,
    "customerJoinedAt" TIMESTAMP(3),
    "pharmacistJoinedAt" TIMESTAMP(3),
    "customerLastSeenAt" TIMESTAMP(3),
    "pharmacistLastSeenAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ConsultationVideoCall_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ConsultationVideoCall_appointmentId_key" ON "ConsultationVideoCall"("appointmentId");
CREATE UNIQUE INDEX "ConsultationVideoCall_channelName_key" ON "ConsultationVideoCall"("channelName");

ALTER TABLE "ConsultationVideoCall" ADD CONSTRAINT "ConsultationVideoCall_appointmentId_fkey" FOREIGN KEY ("appointmentId") REFERENCES "ConsultationAppointment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "ConsultationVideoParticipant" (
    "id" TEXT NOT NULL,
    "callId" TEXT NOT NULL,
    "participantId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "uid" INTEGER NOT NULL,
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leftAt" TIMESTAMP(3),
    "seconds" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ConsultationVideoParticipant_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ConsultationVideoParticipant_callId_participantId_key" ON "ConsultationVideoParticipant"("callId", "participantId");
CREATE INDEX "ConsultationVideoParticipant_participantId_joinedAt_idx" ON "ConsultationVideoParticipant"("participantId", "joinedAt");

ALTER TABLE "ConsultationVideoParticipant" ADD CONSTRAINT "ConsultationVideoParticipant_callId_fkey" FOREIGN KEY ("callId") REFERENCES "ConsultationVideoCall"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "ConsultationVideoUsageMonth" (
    "id" TEXT NOT NULL,
    "yearMonth" TEXT NOT NULL,
    "participantSeconds" INTEGER NOT NULL DEFAULT 0,
    "standardMinutes" INTEGER NOT NULL DEFAULT 0,
    "alertedAt" TIMESTAMP(3),
    "blockedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ConsultationVideoUsageMonth_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ConsultationVideoUsageMonth_yearMonth_key" ON "ConsultationVideoUsageMonth"("yearMonth");
