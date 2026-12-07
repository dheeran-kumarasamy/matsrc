import { describe, expect, it } from "vitest";
import {
  classifySupplierSettlementStatus,
  formatZipDownloadDateTag,
  parseFilterDateEnd,
  parseFilterDateStart,
} from "./invoice-export-filters";

describe("invoice-export-filters", () => {
  it("parses calendar YYYY-MM-DD bounds using IST +05:30 start and end of day", () => {
    const start = parseFilterDateStart("2026-12-01");
    const end = parseFilterDateEnd("2026-12-07");

    expect(start?.toISOString()).toBe("2026-11-30T18:30:00.000Z");
    expect(end?.toISOString()).toBe("2026-12-07T18:29:59.999Z");
    expect(parseFilterDateStart("")).toBeNull();
    expect(parseFilterDateEnd("not-a-date")).toBeNull();
  });

  it("classifies supplier payment settlement states consistently", () => {
    expect(
      classifySupplierSettlementStatus({ invoiceStatus: "PENDING_REVIEW", confirmedTotalAmount: null, amountPaid: 0 })
    ).toBe("NOT_CONFIRMED");

    expect(
      classifySupplierSettlementStatus({ invoiceStatus: "CONFIRMED", confirmedTotalAmount: 10000, amountPaid: 0 })
    ).toBe("UNPAID");

    expect(
      classifySupplierSettlementStatus({ invoiceStatus: "CONFIRMED", confirmedTotalAmount: 10000, amountPaid: 4500 })
    ).toBe("PARTIALLY_PAID");

    expect(
      classifySupplierSettlementStatus({ invoiceStatus: "CONFIRMED", confirmedTotalAmount: 10000, amountPaid: 10000 })
    ).toBe("PAID");
  });

  it("formats ZIP download filename date tags cleanly", () => {
    expect(formatZipDownloadDateTag("", "")).toBe("all_till_date");
    expect(formatZipDownloadDateTag("2026-04-01", "2026-12-07")).toBe("2026-04-01_to_2026-12-07");
    expect(formatZipDownloadDateTag("2026-04-01", null)).toBe("from_2026-04-01");
    expect(formatZipDownloadDateTag(null, "2026-12-07")).toBe("upto_2026-12-07");
  });
});
