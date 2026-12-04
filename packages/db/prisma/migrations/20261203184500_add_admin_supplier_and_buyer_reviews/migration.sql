-- AdminSupplierReview (Admin -> Supplier ratings) and BuyerBehaviorReview
-- (Admin -> Buyer / Contractor repository) models for Phase 2.

DO $$ BEGIN
  CREATE TYPE "BuyerRiskTier" AS ENUM ('PREFERRED', 'STANDARD', 'WATCHLIST', 'HIGH_RISK');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

CREATE TABLE IF NOT EXISTS "AdminSupplierReview" (
  "id" TEXT NOT NULL,
  "supplierId" TEXT NOT NULL,
  "orderId" TEXT,
  "adminUserId" TEXT NOT NULL,
  "deliveryServiceRating" INTEGER NOT NULL,
  "productQualityRating" INTEGER NOT NULL,
  "serviceConvenienceRating" INTEGER NOT NULL,
  "overallScore" DECIMAL(3,2) NOT NULL,
  "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "comment" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AdminSupplierReview_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "BuyerBehaviorReview" (
  "id" TEXT NOT NULL,
  "buyerId" TEXT NOT NULL,
  "orderId" TEXT,
  "adminUserId" TEXT NOT NULL,
  "paymentPromptnessRating" INTEGER NOT NULL,
  "orderCommitmentRating" INTEGER NOT NULL,
  "siteCoordinationRating" INTEGER NOT NULL,
  "documentationComplianceRating" INTEGER NOT NULL,
  "overallScore" DECIMAL(3,2) NOT NULL,
  "riskTier" "BuyerRiskTier" NOT NULL DEFAULT 'STANDARD',
  "recommendedCreditDays" INTEGER,
  "recommendedTerms" TEXT,
  "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "notes" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "BuyerBehaviorReview_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "AdminSupplierReview_supplierId_createdAt_idx" ON "AdminSupplierReview"("supplierId", "createdAt");
CREATE INDEX IF NOT EXISTS "AdminSupplierReview_orderId_idx" ON "AdminSupplierReview"("orderId");
CREATE INDEX IF NOT EXISTS "AdminSupplierReview_adminUserId_idx" ON "AdminSupplierReview"("adminUserId");

CREATE INDEX IF NOT EXISTS "BuyerBehaviorReview_buyerId_createdAt_idx" ON "BuyerBehaviorReview"("buyerId", "createdAt");
CREATE INDEX IF NOT EXISTS "BuyerBehaviorReview_orderId_idx" ON "BuyerBehaviorReview"("orderId");
CREATE INDEX IF NOT EXISTS "BuyerBehaviorReview_adminUserId_idx" ON "BuyerBehaviorReview"("adminUserId");

DO $$ BEGIN
  ALTER TABLE "AdminSupplierReview" ADD CONSTRAINT "AdminSupplierReview_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "SupplierProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  ALTER TABLE "AdminSupplierReview" ADD CONSTRAINT "AdminSupplierReview_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  ALTER TABLE "AdminSupplierReview" ADD CONSTRAINT "AdminSupplierReview_adminUserId_fkey" FOREIGN KEY ("adminUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  ALTER TABLE "BuyerBehaviorReview" ADD CONSTRAINT "BuyerBehaviorReview_buyerId_fkey" FOREIGN KEY ("buyerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  ALTER TABLE "BuyerBehaviorReview" ADD CONSTRAINT "BuyerBehaviorReview_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  ALTER TABLE "BuyerBehaviorReview" ADD CONSTRAINT "BuyerBehaviorReview_adminUserId_fkey" FOREIGN KEY ("adminUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
