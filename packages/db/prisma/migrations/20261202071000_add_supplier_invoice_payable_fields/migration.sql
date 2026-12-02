-- Add separate supplier-payable charge and confirmed total columns to SupplierInvoice
-- so Buildohub's payout to the supplier (e.g. supplier freight / loading charges)
-- is tracked independently from what Buildohub charges the buyer.

ALTER TABLE "SupplierInvoice"
  ADD COLUMN IF NOT EXISTS "supplierFreightChargeAmount" DECIMAL(12, 2),
  ADD COLUMN IF NOT EXISTS "supplierOtherChargesAmount" DECIMAL(12, 2),
  ADD COLUMN IF NOT EXISTS "supplierDiscountAmount" DECIMAL(12, 2),
  ADD COLUMN IF NOT EXISTS "supplierRoundingAdjustment" DECIMAL(12, 2),
  ADD COLUMN IF NOT EXISTS "supplierConfirmedTaxableValue" DECIMAL(12, 2),
  ADD COLUMN IF NOT EXISTS "supplierConfirmedTaxAmount" DECIMAL(12, 2),
  ADD COLUMN IF NOT EXISTS "supplierConfirmedTotalAmount" DECIMAL(12, 2);
