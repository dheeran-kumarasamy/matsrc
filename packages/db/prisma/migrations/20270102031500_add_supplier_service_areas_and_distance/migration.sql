-- Additive migration: structured supplier dispatch origin, service areas,
-- service radius mode, per-km-per-MT freight rate, and route distance cache.
-- Existing rows are preserved with NULL/default values for backward compatibility.

DO $$ BEGIN
  CREATE TYPE "SupplierServiceAreaMode" AS ENUM ('STRICT_AREAS', 'RADIUS_AROUND_ORIGIN');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

ALTER TABLE "SupplierProfile"
  ADD COLUMN IF NOT EXISTS "dispatchDistrictId" TEXT,
  ADD COLUMN IF NOT EXISTS "dispatchAddressLine" TEXT,
  ADD COLUMN IF NOT EXISTS "dispatchCity" TEXT,
  ADD COLUMN IF NOT EXISTS "dispatchPincode" TEXT,
  ADD COLUMN IF NOT EXISTS "dispatchLat" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "dispatchLng" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "serviceAreaMode" "SupplierServiceAreaMode",
  ADD COLUMN IF NOT EXISTS "serviceRadiusKm" INTEGER,
  ADD COLUMN IF NOT EXISTS "defaultFreightPerKmPerMt" DECIMAL(10, 2),
  ADD COLUMN IF NOT EXISTS "servesAllDistricts" BOOLEAN NOT NULL DEFAULT false;

DO $$ BEGIN
  ALTER TABLE "SupplierProfile"
    ADD CONSTRAINT "SupplierProfile_dispatchDistrictId_fkey"
    FOREIGN KEY ("dispatchDistrictId") REFERENCES "pricing_district"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

CREATE TABLE IF NOT EXISTS "SupplierServiceArea" (
  "id" TEXT NOT NULL,
  "supplierId" TEXT NOT NULL,
  "districtId" TEXT NOT NULL,
  "freightPerKmPerMt" DECIMAL(10, 2),
  "estimatedDeliveryDays" INTEGER,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SupplierServiceArea_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SupplierServiceArea_supplierId_fkey"
    FOREIGN KEY ("supplierId") REFERENCES "SupplierProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "SupplierServiceArea_districtId_fkey"
    FOREIGN KEY ("districtId") REFERENCES "pricing_district"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "SupplierServiceArea_supplierId_districtId_key"
  ON "SupplierServiceArea"("supplierId", "districtId");
CREATE INDEX IF NOT EXISTS "SupplierServiceArea_districtId_isActive_idx"
  ON "SupplierServiceArea"("districtId", "isActive");
CREATE INDEX IF NOT EXISTS "SupplierServiceArea_supplierId_idx"
  ON "SupplierServiceArea"("supplierId");

CREATE TABLE IF NOT EXISTS "RouteDistanceCache" (
  "id" TEXT NOT NULL,
  "originKey" TEXT NOT NULL,
  "destKey" TEXT NOT NULL,
  "roadDistanceKm" DOUBLE PRECISION NOT NULL,
  "durationMinutes" INTEGER,
  "provider" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RouteDistanceCache_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "RouteDistanceCache_originKey_destKey_key"
  ON "RouteDistanceCache"("originKey", "destKey");
CREATE INDEX IF NOT EXISTS "RouteDistanceCache_updatedAt_idx"
  ON "RouteDistanceCache"("updatedAt");

