import { Injectable } from "@nestjs/common";
import {
  buildOrderMarginReportData,
  buildSupplierRatesReportData,
  parseFilterDateEnd,
  parseFilterDateStart,
  parseSelectedMarginFieldsParam,
  parseSelectedOrderIdsParam,
  parseSelectedReportFieldsParam,
  type OrderMarginReportResult,
  type RatesReportMode,
  type SupplierRatesReportResult,
} from "@matsrc/db";
import { PrismaService } from "src/prisma/prisma.service";

export type SupplierRatesReportQueryParams = {
  dateFrom?: string;
  dateTo?: string;
  status?: string;
  orderIds?: string;
  fields?: string;
  maskSupplier?: string;
  maskBuyer?: string;
  includeCandidateRates?: string;
  reportMode?: RatesReportMode;
};

export type OrderMarginsReportQueryParams = {
  dateFrom?: string;
  dateTo?: string;
  status?: string;
  orderIds?: string;
  fields?: string;
  maskSupplier?: string;
  maskBuyer?: string;
};

function parseBoolParam(raw?: string): boolean {
  return raw === "1" || raw === "true";
}

@Injectable()
export class AdminReportsService {
  constructor(private readonly prisma: PrismaService) {}

  async getSupplierRatesReport(params: SupplierRatesReportQueryParams): Promise<{
    report: SupplierRatesReportResult;
    maskSupplier: boolean;
    maskBuyer: boolean;
    includeCandidateRates: boolean;
  }> {
    const fromDate = parseFilterDateStart(params.dateFrom);
    const toDate = parseFilterDateEnd(params.dateTo);

    const where: Record<string, any> = {};
    if (fromDate || toDate) {
      where.createdAt = {
        ...(fromDate ? { gte: fromDate } : {}),
        ...(toDate ? { lte: toDate } : {}),
      };
    }

    const normalizedStatus = params.status?.trim();
    if (normalizedStatus && normalizedStatus !== "ALL") {
      where.status = normalizedStatus;
    }

    const orders = await this.prisma.order.findMany({
      where,
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        enquiryId: true,
        orderNumber: true,
        status: true,
        createdAt: true,
        selectedSupplierId: true,
        selectedQuoteId: true,
        userId: true,
        user: { select: { id: true, name: true, email: true } },
        items: {
          select: {
            id: true,
            productId: true,
            supplierId: true,
            quantity: true,
            unitPrice: true,
            supplierUnitPrice: true,
            product: { select: { id: true, name: true, unit: true } },
            supplier: { select: { id: true, companyName: true } },
            candidates: {
              select: {
                supplierId: true,
                unitPrice: true,
                rank: true,
                status: true,
                supplier: { select: { id: true, companyName: true } },
              },
              orderBy: { rank: "asc" },
            },
            supplierQuotes: {
              select: {
                id: true,
                supplierId: true,
                lineItemId: true,
                unitPrice: true,
                buyerUnitPrice: true,
                freightCharges: true,
                loadingCharges: true,
                unloadingCharges: true,
                otherCharges: true,
                leadTimeDays: true,
                status: true,
                createdAt: true,
                supplier: { select: { id: true, companyName: true } },
              },
              orderBy: { createdAt: "desc" },
            },
          },
        },
      },
    });

    const reportMode: RatesReportMode = params.reportMode === "buyer-delivered" ? "buyer-delivered" : "supplier";
    const maskSupplier = parseBoolParam(params.maskSupplier);
    const maskBuyer = parseBoolParam(params.maskBuyer);
    const includeCandidateRates = reportMode === "buyer-delivered" ? false : parseBoolParam(params.includeCandidateRates);
    const selectedOrderIds = parseSelectedOrderIdsParam(params.orderIds);
    const fields =
      params.fields?.trim()
        ? parseSelectedReportFieldsParam(params.fields)
        : undefined;

    const report = buildSupplierRatesReportData(orders as any[], {
      reportMode,
      maskSupplier,
      maskBuyer,
      includeCandidateRates,
      selectedOrderIds,
      fields,
    });

    return {
      report,
      maskSupplier,
      maskBuyer,
      includeCandidateRates,
    };
  }

  async getOrderMarginsReport(params: OrderMarginsReportQueryParams): Promise<{
    report: OrderMarginReportResult;
    maskSupplier: boolean;
    maskBuyer: boolean;
  }> {
    const fromDate = parseFilterDateStart(params.dateFrom);
    const toDate = parseFilterDateEnd(params.dateTo);

    const where: Record<string, any> = {};
    if (fromDate || toDate) {
      where.createdAt = {
        ...(fromDate ? { gte: fromDate } : {}),
        ...(toDate ? { lte: toDate } : {}),
      };
    }

    const normalizedStatus = params.status?.trim();
    if (normalizedStatus === "ACTIVE") {
      where.status = { not: "CANCELLED" };
    } else if (normalizedStatus && normalizedStatus !== "ALL") {
      where.status = normalizedStatus;
    }

    const orders = await this.prisma.order.findMany({
      where,
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        enquiryId: true,
        orderNumber: true,
        status: true,
        createdAt: true,
        userId: true,
        user: { select: { id: true, name: true, email: true } },
        selectedSupplierId: true,
        selectedSupplier: { select: { id: true, companyName: true } },
        totalAmount: true,
        taxAmount: true,
        finalPayableAmount: true,
        freightCharges: true,
        loadingCharges: true,
        unloadingCharges: true,
        otherCharges: true,
        items: {
          select: {
            id: true,
            quantity: true,
            unitPrice: true,
            supplierUnitPrice: true,
            taxRatePercent: true,
            supplier: { select: { id: true, companyName: true } },
          },
        },
        invoice: {
          select: {
            id: true,
            invoiceNumber: true,
            status: true,
            subtotal: true,
            taxableValue: true,
            taxAmount: true,
            totalAmount: true,
            roundingAdjustment: true,
          },
        },
        supplierInvoice: {
          select: {
            id: true,
            status: true,
            supplierInvoiceNumber: true,
            confirmedTaxableValue: true,
            confirmedTaxAmount: true,
            confirmedTotalAmount: true,
            supplierConfirmedTaxableValue: true,
            supplierConfirmedTaxAmount: true,
            supplierConfirmedTotalAmount: true,
          },
        },
      },
    });

    const maskSupplier = parseBoolParam(params.maskSupplier);
    const maskBuyer = parseBoolParam(params.maskBuyer);
    const selectedOrderIds = parseSelectedOrderIdsParam(params.orderIds);
    const fields = params.fields?.trim() ? parseSelectedMarginFieldsParam(params.fields) : undefined;

    const report = buildOrderMarginReportData(orders as any[], {
      maskSupplier,
      maskBuyer,
      selectedOrderIds,
      fields,
    });

    return {
      report,
      maskSupplier,
      maskBuyer,
    };
  }
}
