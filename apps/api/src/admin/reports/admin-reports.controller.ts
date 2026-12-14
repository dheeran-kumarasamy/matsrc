import { BadRequestException, Controller, Get, Optional, Query, Req, Res, UseGuards } from "@nestjs/common";
import type { Response } from "express";
import { formatSupplierRatesCsv, formatZipDownloadDateTag } from "@matsrc/db";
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

@Controller("admin/reports")
@UseGuards(ServiceAuthGuard, RoleGuard)
@Roles("ADMIN")
@AdminRoles("FINANCE", "OPS_MANAGER", "SUPER_ADMIN")
export class AdminReportsController {
  constructor(
    private readonly reportsService: AdminReportsService,
    @Optional() private readonly auditService?: AuditService
  ) {}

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
    const normalizedFormat = format.trim().toLowerCase();
    if (normalizedFormat !== "csv" && normalizedFormat !== "pdf") {
      throw new BadRequestException("format must be 'csv' or 'pdf'");
    }

    const { report, maskSupplier: maskedSup, maskBuyer: maskedBuy, includeCandidateRates: inclCand } =
      await this.reportsService.getSupplierRatesReport({
        dateFrom,
        dateTo,
        status,
        orderIds,
        fields,
        maskSupplier,
        maskBuyer,
        includeCandidateRates,
      });

    const dateTag = formatZipDownloadDateTag(dateFrom, dateTo);
    const filenameBase = `supplier-rates-report_${dateTag}`;

    await this.auditService?.recordAudit({
      actorId: user?.userId ?? "system",
      action: "ADMIN_SUPPLIER_RATES_EXPORT",
      entityType: "AdminReport",
      entityId: "supplier-rates",
      ip: getTrustedClientIp(req?.headers, req?.ip),
      userAgent: req?.headers?.["user-agent"] ?? null,
      metadata: { format: normalizedFormat, dateFrom: dateFrom ?? null, dateTo: dateTo ?? null, maskSupplier: maskedSup, maskBuyer: maskedBuy },
    });

    if (normalizedFormat === "csv") {
      const csv = formatSupplierRatesCsv(report);
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${filenameBase}.csv"`);
      res.setHeader("Cache-Control", "private, no-store");
      res.send(csv);
      return;
    }

    const pdf = await renderSupplierRatesReportPdf(report, {
      dateFrom,
      dateTo,
      statusFilter: status,
      maskSupplier: maskedSup,
      maskBuyer: maskedBuy,
      includeCandidateRates: inclCand,
    });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${filenameBase}.pdf"`);
    res.setHeader("Cache-Control", "private, no-store");
    res.send(pdf);
  }
}
