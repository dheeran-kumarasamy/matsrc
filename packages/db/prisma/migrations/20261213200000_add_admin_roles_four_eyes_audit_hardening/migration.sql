-- CreateEnum
CREATE TYPE "AdminFunctionalRole" AS ENUM ('KYC_REVIEWER', 'SUPPORT', 'DISPUTE_MANAGER', 'FINANCE', 'OPS_MANAGER', 'SUPER_ADMIN');

-- CreateEnum
CREATE TYPE "AdminApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'EXPIRED', 'EXECUTED');

-- CreateTable
CREATE TABLE "AdminRoleAssignment" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" "AdminFunctionalRole" NOT NULL,
    "grantedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdminRoleAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PendingAdminApproval" (
    "id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "amountInr" DECIMAL(14,2),
    "payload" JSONB NOT NULL,
    "requestedById" TEXT NOT NULL,
    "approvedById" TEXT,
    "rejectedById" TEXT,
    "status" "AdminApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "reason" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "decidedAt" TIMESTAMP(3),
    "executedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PendingAdminApproval_pkey" PRIMARY KEY ("id")
);

-- AlterTable AuditLog
ALTER TABLE "AuditLog"
    ADD COLUMN "beforeState" JSONB,
    ADD COLUMN "afterState" JSONB,
    ADD COLUMN "ipHash" TEXT,
    ADD COLUMN "userAgent" TEXT,
    ADD COLUMN "requestId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "AdminRoleAssignment_userId_role_key" ON "AdminRoleAssignment"("userId", "role");
CREATE INDEX "AdminRoleAssignment_userId_idx" ON "AdminRoleAssignment"("userId");

CREATE INDEX "PendingAdminApproval_status_expiresAt_idx" ON "PendingAdminApproval"("status", "expiresAt");
CREATE INDEX "PendingAdminApproval_requestedById_idx" ON "PendingAdminApproval"("requestedById");
CREATE INDEX "PendingAdminApproval_entityType_entityId_idx" ON "PendingAdminApproval"("entityType", "entityId");

CREATE INDEX "AuditLog_createdAt_idx" ON "AuditLog"("createdAt");
CREATE INDEX "AuditLog_action_createdAt_idx" ON "AuditLog"("action", "createdAt");

-- AddForeignKey
ALTER TABLE "AdminRoleAssignment" ADD CONSTRAINT "AdminRoleAssignment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AdminRoleAssignment" ADD CONSTRAINT "AdminRoleAssignment_grantedById_fkey" FOREIGN KEY ("grantedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "PendingAdminApproval" ADD CONSTRAINT "PendingAdminApproval_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PendingAdminApproval" ADD CONSTRAINT "PendingAdminApproval_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "PendingAdminApproval" ADD CONSTRAINT "PendingAdminApproval_rejectedById_fkey" FOREIGN KEY ("rejectedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Enforce append-only immutability on AuditLog
CREATE OR REPLACE FUNCTION prevent_audit_log_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'AuditLog is append-only and cannot be modified or deleted';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_log_append_only_trigger ON "AuditLog";
CREATE TRIGGER audit_log_append_only_trigger
  BEFORE UPDATE OR DELETE ON "AuditLog"
  FOR EACH ROW
  EXECUTE FUNCTION prevent_audit_log_mutation();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'matsrc_runtime') THEN
    REVOKE UPDATE, DELETE, TRUNCATE ON "AuditLog" FROM matsrc_runtime;
  END IF;
END $$;

