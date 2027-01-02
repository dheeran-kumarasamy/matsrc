import { BadRequestException, Controller, Get, Optional, Query, Req, Res, UseGuards } from "@nestjs/common";
import type { Response } from "express";
import {
  formatOrderMarginsCsv,
  formatSupplierRatesCsv,
  formatZipDownloadDateTag,
} from "@matsrc/db";
import { getTrustedClientIp } from "@matsrc/db/lib/client-ip";
import { AdminRoles } from "src/auth/admin-roles.decorator";
import { CurrentUser } from "src/auth/current-user.decorator";
import { ServiceAuthGuard } from "src/auth/service-auth.guard";
import { Roles } from "src/auth/roles.decorator";
import { RoleGuard } from "src/auth/role.guard";
import { RequireStepUp } from "src/auth/step-up.decorator";
import { AuditService } from "src/admin/audit/audit.service";
import { AdminReportsService } from "./admin-reports.service";
import { renderSupplierRatesReportPdf } from "./supplier-rates-report-pdf.util";
import { renderOrderMarginsReportPdf } from "./order-margins-report-pdf.util";

@Controller("admin/reports")
@UseGuards(ServiceAuthGuard, RoleGuard)
@Roles("ADMIN")
@AdminRoles("FINANCE", "OPS_MANAGER", "SUPER_ADMIN")
export class AdminReportsController {
  constructor(
    private readonly reportsService: AdminReportsService,
    @Optional() private readonly auditService?: AuditService
  ) {}

  private async handleRatesExport(params: {
    res: Response;
    reportMode: "supplier" | "buyer-delivered";
    format: string;
    dateFrom?: string;
    dateTo?: string;
    status?: string;
    orderIds?: string;
    fields?: string;
    maskSupplier?: string;
    maskBuyer?: string;
    includeCandidateRates?: string;
    user?: any;
    req?: any;
  }) {
    const normalizedFormat = params.format.trim().toLowerCase();
    if (normalizedFormat !== "csv" && normalizedFormat !== "pdf") {
      throw new BadRequestException("format must be 'csv' or 'pdf'");
    }

    const isBuyerDelivered = params.reportMode === "buyer-delivered";
    const { report, maskSupplier: maskedSup, maskBuyer: maskedBuy } =
      await this.reportsService.getSupplierRatesReport({
        dateFrom: params.dateFrom,
        dateTo: params.dateTo,
        status: params.status,
        orderIds: params.orderIds,
        fields: params.fields,
        maskSupplier: params.maskSupplier,
        maskBuyer: params.maskBuyer,
        includeCandidateRates: isBuyerDelivered ? "0" : params.includeCandidateRates,
        reportMode: params.reportMode,
      });

    const dateTag = formatZipDownloadDateTag(params.dateFrom, params.dateTo);
    const filenameBase = isBuyerDelivered
      ? `buyer-delivered-rates-report_${dateTag}`
      : `supplier-rates-report_${dateTag}`;

    await this.auditService?.recordAudit({
      actorId: params.user?.userId ?? "system",
      action: isBuyerDelivered ? "ADMIN_BUYER_DELIVERED_RATES_EXPORT" : "ADMIN_SUPPLIER_RATES_EXPORT",
      entityType: "AdminReport",
      entityId: isBuyerDelivered ? "buyer-delivered-rates" : "supplier-rates",
      ip: getTrustedClientIp(params.req?.headers, params.req?.ip),
      userAgent: params.req?.headers?.["user-agent"] ?? null,
      metadata: {
        format: normalizedFormat,
        dateFrom: params.dateFrom ?? null,
        dateTo: params.dateTo ?? null,
        maskSupplier: maskedSup,
        maskBuyer: maskedBuy,
      },
    });

    if (normalizedFormat === "csv") {
      const csv = formatSupplierRatesCsv(report);
      params.res.setHeader("Content-Type", "text/csv; charset=utf-8");
      params.res.setHeader("Content-Disposition", `attachment; filename="${filenameBase}.csv"`);
      params.res.setHeader("Cache-Control", "private, no-store");
      params.res.send(csv);
      return;
    }

    const pdf = await renderSupplierRatesReportPdf(report, {
      dateFrom: params.dateFrom,
      dateTo: params.dateTo,
      statusFilter: params.status,
      maskSupplier: maskedSup,
      maskBuyer: maskedBuy,
      includeCandidateRates: isBuyerDelivered ? false : params.includeCandidateRates === "1" || params.includeCandidateRates === "true",
    });
    params.res.setHeader("Content-Type", "application/pdf");
    params.res.setHeader("Content-Disposition", `attachment; filename="${filenameBase}.pdf"`);
    params.res.setHeader("Cache-Control", "private, no-store");
    params.res.send(pdf);
  }

  @Get("supplier-rates/preview")
  async previewSupplierRates(
    @Query("dateFrom") dateFrom?: string,
    @Query("dateTo") dateTo?: string,
    @Query("status") status?: string,
    @Query("orderIds") orderIds?: string,
    @Query("fields") fields?: string,
    @Query("maskSupplier") maskSupplier?: string,
    @Query("maskBuyer") maskBuyer?: string,
    @Query("includeCandidateRates") includeCandidateRates?: string
  ) {
    const { report } = await this.reportsService.getSupplierRatesReport({
      dateFrom,
      dateTo,
      status,
      orderIds,
      fields,
      maskSupplier,
      maskBuyer,
      includeCandidateRates,
      reportMode: "supplier",
    });
    return report;
  }

  @Get("supplier-rates/export")
  @RequireStepUp(300)
  async exportSupplierRates(
    @Res() res: Response,
    @Query("format") format = "csv",
    @Query("dateFrom") dateFrom?: string,
    @Query("dateTo") dateTo?: string,
    @Query("status") status?: string,
    @Query("orderIds") orderIds?: string,
    @Query("fields") fields?: string,
    @Query("maskSupplier") maskSupplier?: string,
    @Query("maskBuyer") maskBuyer?: string,
    @Query("includeCandidateRates") includeCandidateRates?: string,
    @CurrentUser() user?: any,
    @Req() req?: any
  ) {
    return this.handleRatesExport({
      res,
      reportMode: "supplier",
      format,
      dateFrom,
      dateTo,
      status,
      orderIds,
      fields,
      maskSupplier,
      maskBuyer,
      includeCandidateRates,
      user,
      req,
    });
  }

  @Get("buyer-delivered-rates/preview")
  async previewBuyerDeliveredRates(
    @Query("dateFrom") dateFrom?: string,
    @Query("dateTo") dateTo?: string,
    @Query("status") status?: string,
    @Query("orderIds") orderIds?: string,
    @Query("fields") fields?: string,
    @Query("maskSupplier") maskSupplier?: string,
    @Query("maskBuyer") maskBuyer?: string
  ) {
    const { report } = await this.reportsService.getSupplierRatesReport({
      dateFrom,
      dateTo,
      status,
      orderIds,
      fields,
      maskSupplier,
      maskBuyer,
      includeCandidateRates: "0",
      reportMode: "buyer-delivered",
    });
    return report;
  }

  @Get("buyer-delivered-rates/export")
  @RequireStepUp(300)
  async exportBuyerDeliveredRates(
    @Res() res: Response,
    @Query("format") format = "csv",
    @Query("dateFrom") dateFrom?: string,
    @Query("dateTo") dateTo?: string,
    @Query("status") status?: string,
    @Query("orderIds") orderIds?: string,
    @Query("fields") fields?: string,
    @Query("maskSupplier") maskSupplier?: string,
    @Query("maskBuyer") maskBuyer?: string,
    @CurrentUser() user?: any,
    @Req() req?: any
  ) {
    return this.handleRatesExport({
      res,
      reportMode: "buyer-delivered",
      format,
      dateFrom,
      dateTo,
      status,
      orderIds,
      fields,
      maskSupplier,
      maskBuyer,
      user,
      req,
    });
  }

  @Get("order-margins/preview")
  async previewOrderMargins(
    @Query("dateFrom") dateFrom?: string,
    @Query("dateTo") dateTo?: string,
    @Query("status") status?: string,
    @Query("orderIds") orderIds?: string,
    @Query("fields") fields?: string,
    @Query("maskSupplier") maskSupplier?: string,
    @Query("maskBuyer") maskBuyer?: string
  ) {
    const { report } = await this.reportsService.getOrderMarginsReport({
      dateFrom,
      dateTo,
      status,
      orderIds,
      fields,
      maskSupplier,
      maskBuyer,
    });
    return report;
  }

  @Get("order-margins/export")
  @RequireStepUp(300)
  async exportOrderMargins(
    @Res() res: Response,
    @Query("format") format = "csv",
    @Query("dateFrom") dateFrom?: string,
    @Query("dateTo") dateTo?: string,
    @Query("status") status?: string,
    @Query("orderIds") orderIds?: string,
    @Query("fields") fields?: string,
    @Query("maskSupplier") maskSupplier?: string,
    @Query("maskBuyer") maskBuyer?: string,
    @CurrentUser() user?: any,
    @Req() req?: any
  ) {
    const normalizedFormat = format.trim().toLowerCase();
    if (normalizedFormat !== "csv" && normalizedFormat !== "pdf") {
      throw new BadRequestException("format must be 'csv' or 'pdf'");
    }

    const { report, maskSupplier: maskedSup, maskBuyer: maskedBuy } =
      await this.reportsService.getOrderMarginsReport({
        dateFrom,
        dateTo,
        status,
        orderIds,
        fields,
        maskSupplier,
        maskBuyer,
      });

    const dateTag = formatZipDownloadDateTag(dateFrom, dateTo);
    const filenameBase = `order-margins-report_${dateTag}`;

    await this.auditService?.recordAudit({
      actorId: user?.userId ?? "system",
      action: "ADMIN_ORDER_MARGINS_EXPORT",
      entityType: "AdminReport",
      entityId: "order-margins",
      ip: getTrustedClientIp(req?.headers, req?.ip),
      userAgent: req?.headers?.["user-agent"] ?? null,
      metadata: {
        format: normalizedFormat,
        dateFrom: dateFrom ?? null,
        dateTo: dateTo ?? null,
        status: status ?? null,
        maskSupplier: maskedSup,
        maskBuyer: maskedBuy,
      },
    });

    if (normalizedFormat === "csv") {
      const csv = formatOrderMarginsCsv(report);
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${filenameBase}.csv"`);
      res.setHeader("Cache-Control", "private, no-store");
      res.send(csv);
      return;
    }

    const pdf = await renderOrderMarginsReportPdf(report, {
      dateFrom,
      dateTo,
      statusFilter: status,
      maskSupplier: maskedSup,
      maskBuyer: maskedBuy,
    });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${filenameBase}.pdf"`);
    res.setHeader("Cache-Control", "private, no-store");
    res.send(pdf);
  }
}
