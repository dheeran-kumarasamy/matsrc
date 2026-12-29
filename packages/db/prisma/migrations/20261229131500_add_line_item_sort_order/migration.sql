-- Additive, nullable sortOrder column to preserve cart-add ordering and
-- category+product-family grouping for FUTURE orders only.
-- Existing rows remain NULL so historical orders, POs, and invoices are
-- completely unaffected.

ALTER TABLE "CartItem" ADD COLUMN "sortOrder" INTEGER;
ALTER TABLE "OrderItem" ADD COLUMN "sortOrder" INTEGER;
ALTER TABLE "PurchaseOrderLineItem" ADD COLUMN "sortOrder" INTEGER;
ALTER TABLE "SupplierInvoiceLineItem" ADD COLUMN "sortOrder" INTEGER;
ALTER TABLE "InvoiceLineItem" ADD COLUMN "sortOrder" INTEGER;

