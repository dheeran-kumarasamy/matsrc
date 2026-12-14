import { Controller, Get, Optional, Param, Post, Query, Req, Res, UseGuards } from "@nestjs/common";
import type { Response } from "express";
import { getTrustedClientIp } from "@matsrc/db/lib/client-ip";
import { AdminRoles } from "src/auth/admin-roles.decorator";
import { ServiceAuthGuard } from "src/auth/service-auth.guard";
import { Roles } from "src/auth/roles.decorator";
import { RoleGuard } from "src/auth/role.guard";
import { RequireStepUp } from "src/auth/step-up.decorator";
import { CurrentUser } from "src/auth/current-user.decorator";
import { AuditService } from "src/admin/audit/audit.service";
import { InvoicesService } from "./invoices.service";
import { renderInvoicePdf } from "./invoice-pdf.util";
import { mapInvoiceToSiteReceiptSheet } from "./site-receipt-sheet-dto";
import { renderSiteReceiptSheetPdf } from "./site-receipt-sheet-pdf.util";

// Admin-only invoice generation/read endpoints. Mirrors the existing
// admin/payments controller pattern: ServiceAuthGuard resolves the
// caller, RoleGuard + @Roles("ADMIN") enforces authorization server-side —
// a Contractor/Client or Supplier caller is rejected with 403 before any
// service method runs, including the eligibility check below. SUPER_ADMIN
// is implicitly allowed too (see RoleGuard's built-in bypass).
@Controller("admin/orders/:orderId/invoice")
@UseGuards(ServiceAuthGuard, RoleGuard)
@Roles("ADMIN")
export class AdminInvoicesController {
  constructor(private readonly invoicesService: InvoicesService) {}

  // Returns whether this order currently satisfies every prerequisite for
  // invoice generation — used by the Admin order detail page to decide
  // whether to render an active "Generate Invoice" button. The frontend
  // check is advisory only; generate() below re-validates everything.
  @Get("eligibility")
  async eligibility(@Param("orderId") orderId: string) {
    const { eligible, reason } = await this.invoicesService.checkEligibility(orderId);
    return { eligible, reason: reason ?? null };
  }

  @Get()
  async getInvoice(@Param("orderId") orderId: string) {
    return this.invoicesService.findByOrderId(orderId);
  }

  // PDF built from the STORED invoice snapshot — never live order/product
  // pricing — so downloading always reproduces the same issued document.
  @Get("pdf")
  async getInvoicePdf(@Param("orderId") orderId: string, @Res() res: Response) {
    const invoice = await this.invoicesService.findByOrderId(orderId);
    const buffer = await renderInvoicePdf(invoice);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="${invoice.invoiceNumber}.pdf"`);
    res.send(buffer);
  }

  @Get("delivery-challan/pdf")
  async getDeliveryChallanPdf(@Param("orderId") orderId: string, @Res() res: Response) {
    const invoice = await this.invoicesService.findByOrderId(orderId);
    const receiptSheetData = mapInvoiceToSiteReceiptSheet(invoice);
    const buffer = await renderSiteReceiptSheetPdf(receiptSheetData);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="${receiptSheetData.receiptSheetNumber.replace(/\//g, "-")}.pdf"`);
    res.send(buffer);
  }

  // Alias endpoint for backward compatibility
  @Get("site-receipt-sheet/pdf")
  async getSiteReceiptSheetPdf(@Param("orderId") orderId: string, @Res() res: Response) {
    return this.getDeliveryChallanPdf(orderId, res);
  }

  // The single Admin-only "Generate Invoice" action. Idempotent — a repeat
  // call for an order that already has an invoice returns the existing
  // invoice instead of creating a duplicate.
  @Post()
  async generate(@Param("orderId") orderId: string, @CurrentUser() user: any) {
    return this.invoicesService.generate(orderId, user.userId);
  }
}

@Controller("admin/invoices")
@UseGuards(ServiceAuthGuard, RoleGuard)
@Roles("ADMIN")
export class AdminInvoicesBulkController {
  constructor(
    private readonly invoicesService: InvoicesService,
    @Optional() private readonly auditService?: AuditService
  ) {}

  @Get("bulk-export/preview")
  previewBulkExport(
    @Query("buyerId") buyerId?: string,
    @Query("supplierId") supplierId?: string,
    @Query("dateFrom") dateFrom?: string,
    @Query("dateTo") dateTo?: string,
    @Query("paymentStatus") paymentStatus?: string,
  ) {
    return this.invoicesService.previewAdminBulkExport({
      buyerId,
      supplierId,
      dateFrom,
      dateTo,
      paymentStatus,
    });
  }

  @Get("bulk-export")
  @RequireStepUp(300)
  @AdminRoles("FINANCE", "OPS_MANAGER", "SUPER_ADMIN")
  async downloadBulkExport(
    @Res() res: Response,
    @Query("buyerId") buyerId?: string,
    @Query("supplierId") supplierId?: string,
    @Query("dateFrom") dateFrom?: string,
    @Query("dateTo") dateTo?: string,
    @Query("paymentStatus") paymentStatus?: string,
    @CurrentUser() user?: any,
    @Req() req?: any,
  ) {
    const { buffer, fileName } = await this.invoicesService.exportAdminBulkZip({
      buyerId,
      supplierId,
      dateFrom,
      dateTo,
      paymentStatus,
    });
    await this.auditService?.recordAudit({
      actorId: user?.userId ?? "system",
      action: "ADMIN_BUYER_INVOICES_BULK_EXPORT",
      entityType: "Invoice",
      entityId: "bulk-export",
      ip: getTrustedClientIp(req?.headers, req?.ip),
      userAgent: req?.headers?.["user-agent"] ?? null,
      metadata: {
        buyerId: buyerId ?? null,
        supplierId: supplierId ?? null,
        dateFrom: dateFrom ?? null,
        dateTo: dateTo ?? null,
        fileName,
      },
    });
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
    res.setHeader("Cache-Control", "private, no-store");
    res.send(buffer);
  }
}
