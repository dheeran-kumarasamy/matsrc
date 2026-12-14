-- AlterTable (additive Phase 1 for OtpChallenge hardening)
ALTER TABLE "OtpChallenge"
    ADD COLUMN "identifierHash" TEXT,
    ADD COLUMN "identifierMasked" TEXT,
    ADD COLUMN "ipHash" TEXT,
    ADD COLUMN "codeHash" TEXT,
    ADD COLUMN "consumedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "OtpChallenge_identifierHash_purpose_createdAt_idx" ON "OtpChallenge"("identifierHash", "purpose", "createdAt");
CREATE INDEX "OtpChallenge_consumedAt_idx" ON "OtpChallenge"("consumedAt");

