import { describe, expect, it } from "vitest";
import {
  buildBuyerLedger,
  serializeBuyerLedgerCsv,
  type BuyerLedgerInput,
  type BuyerLedgerSourceOrder,
} from "./buyer-ledger";
import { renderBuyerLedgerPdf } from "./buyer-ledger-pdf";

function makeOrder(overrides: Partial<BuyerLedgerSourceOrder> = {}): BuyerLedgerSourceOrder {
  return {
    id: "ord-1",
    enquiryId: "EQ/2609/00001",
    orderNumber: "OD/2609/00001",
    status: "DELIVERED",
    paymentStatus: "PAID",
    paymentMethod: "BANK_TRANSFER",
    totalAmount: 10000,
    taxAmount: 1800,
    finalPayableAmount: 11800,
    createdAt: "2026-12-01T10:00:00.000Z",
    siteId: "site-1",
    siteName: "Greenfield Tower",
    invoice: { id: "inv-1", invoiceNumber: "INV-2026-000001", invoiceDate: "2026-12-01T12:00:00.000Z" },
    supplierInvoice: null,
    paymentVerification: null,
    paymentTransactions: [],
    advanceTransactions: [],
    activeReservationAmount: 0,
    items: [
      {
        id: "item-1",
        productName: "TMT Bar 12mm",
        unit: "MT",
        quantity: 2,
        unitPrice: 5000,
        taxAmount: 1800,
      },
    ],
    ...overrides,
  };
}

function makeInput(overrides: Partial<BuyerLedgerInput> = {}): BuyerLedgerInput {
  return {
    orders: [],
    advanceDeposits: [],
    standaloneAdvanceAdjustments: [],
    availableAdvanceBalance: 0,
    pendingAdvanceBalance: 0,
    sites: [{ id: "site-1", name: "Greenfield Tower" }],
    ...overrides,
  };
}

describe("buildBuyerLedger", () => {
  it("excludes unconfirmed PLACED enquiries and CANCELLED orders by default, and includes them when toggled", () => {
    const input = makeInput({
      orders: [
        makeOrder({ id: "o-conf", orderNumber: "OD/2609/00010", status: "PROCESSING", finalPayableAmount: 11800 }),
        makeOrder({ id: "o-placed", orderNumber: null, enquiryId: "EQ/2609/00011", status: "PLACED", finalPayableAmount: null, totalAmount: 5000 }),
        makeOrder({ id: "o-cancel", orderNumber: null, enquiryId: "EQ/2609/00012", status: "CANCELLED", finalPayableAmount: 8000 }),
      ],
    });

    const defaultView = buildBuyerLedger(input);
    expect(defaultView.orders.map((o) => o.orderId)).toEqual(["o-conf"]);
    expect(defaultView.summary.totalPurchases).toBe(11800);

    const withUnconfirmed = buildBuyerLedger(input, { includeUnconfirmed: true });
    expect(withUnconfirmed.orders).toHaveLength(3);
    // CANCELLED and PLACED do not inflate confirmed purchase liability
    expect(withUnconfirmed.summary.totalPurchases).toBe(11800);
    expect(withUnconfirmed.summary.totalBalanceDue).toBe(11800);
  });

  it("prevents double-counting advance wallet deposits vs order advance settlements", () => {
    const input = makeInput({
      availableAdvanceBalance: 5000,
      advanceDeposits: [
        {
          id: "dep-1",
          referenceNumber: "AP/2612/00001",
          amount: 10000,
          status: "APPROVED",
          paymentMethod: "MANUAL",
          paymentReference: "UTR123",
          submittedAt: "2026-12-01T08:00:00.000Z",
          approvedAt: "2026-12-01T09:00:00.000Z",
          receiptId: "rec-1",
          receiptNumber: "AR/2612/00001",
        },
        {
          id: "dep-pending",
          referenceNumber: "AP/2612/00002",
          amount: 3000,
          status: "PENDING",
          paymentMethod: "MANUAL",
          paymentReference: "UTR999",
          submittedAt: "2026-12-03T08:00:00.000Z",
          approvedAt: null,
          receiptId: null,
          receiptNumber: null,
        },
      ],
      pendingAdvanceBalance: 3000,
      orders: [
        makeOrder({
          id: "ord-1",
          status: "DELIVERED",
          finalPayableAmount: 11800,
          supplierInvoice: { status: "CONFIRMED", confirmedTotalAmount: 12000 },
          advanceTransactions: [
            {
              id: "at-1",
              type: "ORDER_PAYMENT",
              amount: 5000,
              reference: "OD/2609/00001",
              createdAt: "2026-12-02T10:00:00.000Z",
            },
          ],
          paymentVerification: {
            id: "pv-1",
            status: "APPROVED",
            paymentMethod: "BANK_TRANSFER",
            amount: 7000,
            submittedAt: "2026-12-02T11:00:00.000Z",
            reviewedAt: "2026-12-02T12:00:00.000Z",
          },
        }),
      ],
    });

    const ledger = buildBuyerLedger(input);

    // Order uses SupplierInvoice.confirmedTotalAmount (12,000) and shows settled 5,000 adv + 7,000 direct
    expect(ledger.orders[0].purchaseAmount).toBe(12000);
    expect(ledger.orders[0].directPaidAmount).toBe(7000);
    expect(ledger.orders[0].advanceAppliedAmount).toBe(5000);
    expect(ledger.orders[0].settledAmount).toBe(12000);
    expect(ledger.orders[0].balanceDue).toBe(0);
    expect(ledger.orders[0].paymentState).toBe("PAID");

    // Total Paid to Buildohub = 7,000 direct + 10,000 advance deposit = 17,000 (not 22,000!)
    expect(ledger.summary.totalPaidDirect).toBe(7000);
    expect(ledger.summary.totalAdvanceDeposits).toBe(10000);
    expect(ledger.summary.totalPaidToBuildohub).toBe(17000);
    expect(ledger.summary.totalAdvanceApplied).toBe(5000);
    expect(ledger.summary.availableAdvanceBalance).toBe(5000);
    expect(ledger.summary.pendingAdvanceBalance).toBe(3000);

    // Statement chronological running balance:
    // 1) Dec 01 09:00: Advance Deposit +10,000 credit -> balance -10,000
    // 2) Dec 01 10:00: Order Purchase +12,000 debit -> balance +2,000
    // 3) Dec 02 12:00: Direct Payment +7,000 credit -> balance -5,000 (matches unused ₹5,000 advance credit!)
    expect(ledger.statement.map((s) => s.entryType)).toEqual(["ADVANCE_DEPOSIT", "PURCHASE", "DIRECT_PAYMENT"]);
    expect(ledger.statement.map((s) => s.runningBalance)).toEqual([-10000, 2000, -5000]);
  });

  it("surfaces pending payment proofs without marking the order paid and supports site/status filters", () => {
    const input = makeInput({
      sites: [
        { id: "site-1", name: "Greenfield Tower" },
        { id: "site-2", name: "Metro Depot" },
      ],
      orders: [
        makeOrder({
          id: "o1",
          siteId: "site-1",
          siteName: "Greenfield Tower",
          finalPayableAmount: 10000,
          paymentVerification: {
            id: "pv-p",
            status: "PENDING",
            paymentMethod: "BANK_TRANSFER",
            amount: 10000,
            submittedAt: "2026-12-03T10:00:00.000Z",
            reviewedAt: null,
          },
        }),
        makeOrder({
          id: "o2",
          siteId: "site-2",
          siteName: "Metro Depot",
          orderNumber: "OD/2609/00099",
          finalPayableAmount: 6000,
        }),
      ],
    });

    const all = buildBuyerLedger(input);
    expect(all.orders.find((o) => o.orderId === "o1")?.paymentState).toBe("PENDING_VERIFICATION");
    expect(all.orders.find((o) => o.orderId === "o1")?.balanceDue).toBe(10000);
    expect(all.summary.pendingOrderVerificationAmount).toBe(10000);

    const site2Only = buildBuyerLedger(input, { siteId: "site-2" });
    expect(site2Only.orders).toHaveLength(1);
    expect(site2Only.orders[0].orderId).toBe("o2");
    expect(site2Only.summary.totalPurchases).toBe(6000);
  });

  it("serializes CSV and renders a real PDF statement buffer", async () => {
    const ledger = buildBuyerLedger(
      makeInput({
        orders: [makeOrder()],
      }),
    );

    const csv = serializeBuyerLedgerCsv(ledger);
    expect(csv).toContain("BUILDOHUB BUYER ACCOUNT LEDGER");
    expect(csv).toContain("OD/2609/00001");
    expect(csv).toContain("11800.00");

    const pdf = await renderBuyerLedgerPdf(ledger, { name: "Acme Builders" });
    expect(pdf.subarray(0, 4).toString("utf8")).toBe("%PDF");
    expect(pdf.length).toBeGreaterThan(500);
  });
});

