import { prisma } from "@/lib/builder-db";
import {
  buildBuyerLedger,
  type BuyerLedgerFilters,
  type BuyerLedgerResponse,
} from "@/lib/buyer-ledger";

export function parseBuyerLedgerFilters(url: URL): BuyerLedgerFilters {
  const includeParam = url.searchParams.get("includeUnconfirmed");
  return {
    siteId: url.searchParams.get("siteId") ?? "all",
    dateFrom: url.searchParams.get("dateFrom") ?? undefined,
    dateTo: url.searchParams.get("dateTo") ?? undefined,
    paymentStatus: url.searchParams.get("paymentStatus") ?? "all",
    search: url.searchParams.get("search") ?? undefined,
    includeUnconfirmed: includeParam === "true" || includeParam === "1",
  };
}

/**
 * Loads the authenticated builder's orders, payments, advance deposits,
 * advance wallet balance, and sites, then computes the ledger server-side.
 * Scoped strictly to `userId` — no cross-buyer or supplier data is selected.
 */
export async function loadBuyerLedgerForUser(
  userId: string,
  filters: BuyerLedgerFilters = {},
): Promise<BuyerLedgerResponse> {
  const [orders, advanceAccount, advanceDeposits, sites] = await Promise.all([
    prisma.order.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        enquiryId: true,
        orderNumber: true,
        status: true,
        paymentStatus: true,
        paymentMethod: true,
        totalAmount: true,
        taxAmount: true,
        finalPayableAmount: true,
        createdAt: true,
        siteId: true,
        site: { select: { name: true } },
        invoice: { select: { id: true, invoiceNumber: true, invoiceDate: true, status: true } },
        supplierInvoice: { select: { status: true, confirmedTotalAmount: true } },
        paymentVerification: {
          select: {
            id: true,
            status: true,
            paymentMethod: true,
            amount: true,
            submittedAt: true,
            reviewedAt: true,
          },
        },
        paymentTransactions: {
          select: {
            id: true,
            paymentReference: true,
            status: true,
            amount: true,
            createdAt: true,
          },
        },
        advanceTransactions: {
          where: { type: { in: ["ORDER_PAYMENT", "REFUND", "REVERSAL"] } },
          select: { id: true, type: true, amount: true, reference: true, createdAt: true },
        },
        advanceReservation: { select: { status: true, amount: true } },
        items: {
          select: {
            id: true,
            quantity: true,
            unitPrice: true,
            taxAmount: true,
            product: { select: { name: true, unit: true } },
          },
        },
      },
    }),
    prisma.customerAdvanceAccount.findUnique({
      where: { buyerId: userId },
      select: { id: true, availableBalance: true },
    }),
    prisma.advancePayment.findMany({
      where: { buyerId: userId },
      orderBy: { submittedAt: "desc" },
      select: {
        id: true,
        referenceNumber: true,
        amount: true,
        status: true,
        paymentMethod: true,
        paymentReference: true,
        submittedAt: true,
        approvedAt: true,
        creditTransaction: {
          select: {
            receipt: { select: { id: true, receiptNumber: true } },
          },
        },
      },
    }),
    prisma.site.findMany({
      where: { builderId: userId },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
  ]);

  const standaloneAdvanceAdjustments = advanceAccount
    ? await prisma.customerAdvanceTransaction.findMany({
        where: {
          accountId: advanceAccount.id,
          orderId: null,
          type: { in: ["ADJUSTMENT", "REFUND", "REVERSAL"] },
        },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          type: true,
          amount: true,
          reference: true,
          orderId: true,
          createdAt: true,
        },
      })
    : [];

  const pendingAdvanceBalance = advanceDeposits
    .filter((dep) => dep.status === "PENDING")
    .reduce((sum, dep) => sum + Number(dep.amount), 0);

  return buildBuyerLedger(
    {
      orders: orders.map((order) => ({
        id: order.id,
        enquiryId: order.enquiryId,
        orderNumber: order.orderNumber,
        status: order.status,
        paymentStatus: order.paymentStatus,
        paymentMethod: order.paymentMethod,
        totalAmount: Number(order.totalAmount),
        taxAmount: order.taxAmount == null ? null : Number(order.taxAmount),
        finalPayableAmount: order.finalPayableAmount == null ? null : Number(order.finalPayableAmount),
        createdAt: order.createdAt,
        siteId: order.siteId,
        siteName: order.site?.name ?? null,
        invoice:
          order.invoice && order.invoice.status === "GENERATED"
            ? {
                id: order.invoice.id,
                invoiceNumber: order.invoice.invoiceNumber,
                invoiceDate: order.invoice.invoiceDate,
              }
            : null,
        supplierInvoice: order.supplierInvoice
          ? {
              status: order.supplierInvoice.status,
              confirmedTotalAmount:
                order.supplierInvoice.confirmedTotalAmount == null
                  ? null
                  : Number(order.supplierInvoice.confirmedTotalAmount),
            }
          : null,
        paymentVerification: order.paymentVerification
          ? {
              id: order.paymentVerification.id,
              status: order.paymentVerification.status,
              paymentMethod: order.paymentVerification.paymentMethod,
              amount: Number(order.paymentVerification.amount),
              submittedAt: order.paymentVerification.submittedAt,
              reviewedAt: order.paymentVerification.reviewedAt,
            }
          : null,
        paymentTransactions: order.paymentTransactions.map((t) => ({
          id: t.id,
          paymentReference: t.paymentReference,
          status: t.status,
          amount: Number(t.amount),
          createdAt: t.createdAt,
        })),
        advanceTransactions: order.advanceTransactions.map((t) => ({
          id: t.id,
          type: t.type,
          amount: Number(t.amount),
          reference: t.reference,
          createdAt: t.createdAt,
        })),
        activeReservationAmount:
          order.advanceReservation && order.advanceReservation.status === "ACTIVE"
            ? Number(order.advanceReservation.amount)
            : 0,
        items: order.items.map((item) => ({
          id: item.id,
          productName: item.product.name,
          unit: item.product.unit,
          quantity: item.quantity,
          unitPrice: Number(item.unitPrice),
          taxAmount: item.taxAmount == null ? null : Number(item.taxAmount),
        })),
      })),
      advanceDeposits: advanceDeposits.map((dep) => ({
        id: dep.id,
        referenceNumber: dep.referenceNumber,
        amount: Number(dep.amount),
        status: dep.status,
        paymentMethod: dep.paymentMethod,
        paymentReference: dep.paymentReference,
        submittedAt: dep.submittedAt,
        approvedAt: dep.approvedAt,
        receiptId: dep.creditTransaction?.receipt?.id ?? null,
        receiptNumber: dep.creditTransaction?.receipt?.receiptNumber ?? null,
      })),
      standaloneAdvanceAdjustments: standaloneAdvanceAdjustments.map((adj) => ({
        id: adj.id,
        type: adj.type,
        amount: Number(adj.amount),
        reference: adj.reference,
        orderId: adj.orderId,
        orderReference: null,
        createdAt: adj.createdAt,
      })),
      availableAdvanceBalance: Number(advanceAccount?.availableBalance ?? 0),
      pendingAdvanceBalance,
      sites,
    },
    filters,
  );
}

