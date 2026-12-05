// S12 Phase 1 — Defect B regression tests for the pure OrderTimeline
// view-model logic (components/orders/OrderTimeline.tsx renders exactly
// what this module returns — see that file's own doc comment).

import { describe, expect, it } from "vitest";
import {
  buildTimelineDisplayEvents,
  buildTimelineDisplayGroups,
  formatRecordedAt,
  humanizeStatus,
  STATUS_HEADLINES,
} from "./order-timeline";
import type { OrderTrackingEvent } from "./order-timeline";

function event(overrides: Partial<OrderTrackingEvent> & Pick<OrderTrackingEvent, "id">): OrderTrackingEvent {
  return {
    status: "PLACED",
    label: "PLACED",
    recordedAt: "2026-10-07T05:02:00.000Z",
    ...overrides,
  };
}

describe("Test 5: OrderTimeline renders actual tracking events", () => {
  it("produces one display event per real OrderTracking row, in the same order", () => {
    const tracking: OrderTrackingEvent[] = [
      event({ id: "t1", status: "PLACED", label: "PLACED", recordedAt: "2026-10-07T05:00:00.000Z" }),
      event({ id: "t2", status: "PROCESSING", label: "PROCESSING", recordedAt: "2026-10-07T06:30:00.000Z" }),
    ];
    const result = buildTimelineDisplayEvents(tracking);
    expect(result).toHaveLength(2);
    expect(result.map((e) => e.id)).toEqual(["t1", "t2"]);
    expect(result[0].headline).toBe(STATUS_HEADLINES.PLACED);
    expect(result[1].headline).toBe(STATUS_HEADLINES.PROCESSING);
  });

  it("never fabricates an event beyond what was passed in", () => {
    const tracking: OrderTrackingEvent[] = [event({ id: "t1" })];
    expect(buildTimelineDisplayEvents(tracking)).toHaveLength(1);
  });

  it("marks only the final event as the latest/active one", () => {
    const tracking: OrderTrackingEvent[] = [
      event({ id: "t1", recordedAt: "2026-10-07T05:00:00.000Z" }),
      event({ id: "t2", recordedAt: "2026-10-07T06:00:00.000Z" }),
      event({ id: "t3", recordedAt: "2026-10-07T07:00:00.000Z" }),
    ];
    const result = buildTimelineDisplayEvents(tracking);
    expect(result[0].isLatest).toBe(false);
    expect(result[1].isLatest).toBe(false);
    expect(result[2].isLatest).toBe(true);
  });

  it("falls back to a humanized status when the status has no known headline", () => {
    const tracking: OrderTrackingEvent[] = [event({ id: "t1", status: "SOME_NEW_STATUS", label: "SOME_NEW_STATUS" })];
    expect(buildTimelineDisplayEvents(tracking)[0].headline).toBe("Some New Status");
    expect(humanizeStatus("SOME_NEW_STATUS")).toBe("Some New Status");
  });
});

describe("Test 6: tracking timestamps use recordedAt", () => {
  it("formats the exact recordedAt value for each event using the en-IN convention", () => {
    const tracking: OrderTrackingEvent[] = [event({ id: "t1", recordedAt: "2026-01-15T08:30:00.000Z" })];
    const result = buildTimelineDisplayEvents(tracking);
    expect(result[0].formattedRecordedAt).toBe(formatRecordedAt("2026-01-15T08:30:00.000Z"));
    // Sanity: formatRecordedAt actually reflects the given instant (day +
    // month present), not a hard-coded/invented string.
    expect(result[0].formattedRecordedAt).toMatch(/2026/);
  });

  it("gives two tracking events with different recordedAt values different formatted timestamps", () => {
    const tracking: OrderTrackingEvent[] = [
      event({ id: "t1", recordedAt: "2026-01-01T10:00:00.000Z" }),
      event({ id: "t2", recordedAt: "2026-01-02T11:30:00.000Z" }),
    ];
    const result = buildTimelineDisplayEvents(tracking);
    expect(result[0].formattedRecordedAt).not.toBe(result[1].formattedRecordedAt);
  });
});

describe("Test 7: tracking notes are displayed when present", () => {
  it("surfaces a distinct supplier-entered note as its own field", () => {
    const tracking: OrderTrackingEvent[] = [
      event({ id: "t1", status: "CANCELLED", label: "Declined — out of stock for this SKU" }),
    ];
    expect(buildTimelineDisplayEvents(tracking)[0].note).toBe("Declined — out of stock for this SKU");
  });

  it("does not duplicate the headline as a note when label is just the bare status token", () => {
    const tracking: OrderTrackingEvent[] = [event({ id: "t1", status: "PROCESSING", label: "PROCESSING" })];
    expect(buildTimelineDisplayEvents(tracking)[0].note).toBeNull();
  });
});

describe("Test 8: empty tracking history renders a sensible empty state", () => {
  it("returns an empty array (never a fabricated placeholder event) for an empty tracking array", () => {
    expect(buildTimelineDisplayEvents([])).toEqual([]);
  });

  it("returns an empty array for an undefined/null tracking input", () => {
    expect(buildTimelineDisplayEvents(undefined)).toEqual([]);
    expect(buildTimelineDisplayEvents(null)).toEqual([]);
  });
});

describe("Test 9: tracking scoping — this module only ever transforms what it is given", () => {
  it("never reaches outside the provided tracking array (no hidden global/shared state)", () => {
    const orderATracking: OrderTrackingEvent[] = [event({ id: "a1", status: "PLACED" })];
    const orderBTracking: OrderTrackingEvent[] = [
      event({ id: "b1", status: "PLACED" }),
      event({ id: "b2", status: "PROCESSING" }),
    ];

    const resultA = buildTimelineDisplayEvents(orderATracking);
    const resultB = buildTimelineDisplayEvents(orderBTracking);

    expect(resultA).toHaveLength(1);
    expect(resultB).toHaveLength(2);
    expect(resultA.map((e) => e.id)).toEqual(["a1"]);
    expect(resultB.map((e) => e.id)).toEqual(["b1", "b2"]);
  });
});

describe("Test 10: Quotation Received timeline step display", () => {
  it("renders 'Quotation Received' as headline when supplier submits quotation for enquiry", () => {
    const tracking: OrderTrackingEvent[] = [
      event({
        id: "t1",
        status: "PLACED",
        label: "Pending supplier confirmation",
        note: "Pending supplier confirmation",
        recordedAt: "2026-10-07T05:00:00.000Z",
      }),
      event({
        id: "t2",
        status: "PLACED",
        label: "Supplier submitted quotation for enquiry",
        note: "Supplier submitted quotation for enquiry",
        recordedAt: "2026-10-07T06:00:00.000Z",
      }),
    ];

    const result = buildTimelineDisplayEvents(tracking);
    expect(result).toHaveLength(2);

    // Event 1: Initial enquiry sent
    expect(result[0].headline).toBe("Enquiry sent");
    expect(result[0].note).toBe("Pending supplier confirmation");
    expect(result[0].isLatest).toBe(false);

    // Event 2: Quotation received
    expect(result[1].headline).toBe("Quotation Received");
    expect(result[1].note).toBe("Supplier submitted quotation for enquiry");
    expect(result[1].isLatest).toBe(true);
  });

  it("handles explicit QUOTATION_SUBMITTED and QUOTED status tokens", () => {
    const tracking: OrderTrackingEvent[] = [
      event({ id: "t1", status: "QUOTATION_SUBMITTED", label: "QUOTATION_SUBMITTED" }),
      event({ id: "t2", status: "QUOTED", label: "Supplier quotation submitted" }),
    ];

    const result = buildTimelineDisplayEvents(tracking);
    expect(result[0].headline).toBe("Quotation Received");
    expect(result[0].note).toBeNull(); // bare status token not repeated

    expect(result[1].headline).toBe("Quotation Received");
    expect(result[1].note).toBe("Supplier quotation submitted");
  });

  it("does not classify decline or cancellation as quotation even if note mentions price", () => {
    const tracking: OrderTrackingEvent[] = [
      event({
        id: "t1",
        status: "CANCELLED",
        label: "Cancelled by builder: found better quote elsewhere",
      }),
    ];

    const result = buildTimelineDisplayEvents(tracking);
    expect(result[0].headline).toBe("Enquiry declined");
    expect(result[0].note).toBe("Cancelled by builder: found better quote elsewhere");
  });
});

describe("Test 11: buildTimelineDisplayGroups consolidates consecutive same-status updates", () => {
  it("consolidates multiple consecutive DISPATCHED updates under a single 'Dispatched' headline", () => {
    const tracking: OrderTrackingEvent[] = [
      event({
        id: "t1",
        status: "PROCESSING",
        label: "Supplier confirmed enquiry",
        note: "Supplier confirmed enquiry",
        recordedAt: "2026-12-03T04:00:00.000Z",
      }),
      event({
        id: "t2",
        status: "DISPATCHED",
        label: "Supplier marked order as DISPATCHED",
        note: "Supplier marked order as DISPATCHED",
        recordedAt: "2026-12-03T04:50:00.000Z",
      }),
      event({
        id: "t3",
        status: "DISPATCHED",
        label: "Payment screenshot submitted — awaiting admin verification",
        note: "Payment screenshot submitted — awaiting admin verification",
        recordedAt: "2026-12-03T04:54:00.000Z",
      }),
      event({
        id: "t4",
        status: "DISPATCHED",
        label: "Payment verified by admin (order already DISPATCHED)",
        note: "Payment verified by admin (order already DISPATCHED)",
        recordedAt: "2026-12-03T04:55:00.000Z",
      }),
    ];

    const groups = buildTimelineDisplayGroups(tracking);
    expect(groups).toHaveLength(2);

    expect(groups[0]).toEqual({
      id: "t1",
      headline: "Confirmed",
      isLatest: false,
      updates: [
        {
          id: "t1",
          formattedRecordedAt: formatRecordedAt("2026-12-03T04:00:00.000Z"),
          note: "Supplier confirmed enquiry",
        },
      ],
    });

    expect(groups[1]).toEqual({
      id: "t2",
      headline: "Dispatched",
      isLatest: true,
      updates: [
        {
          id: "t2",
          formattedRecordedAt: formatRecordedAt("2026-12-03T04:50:00.000Z"),
          note: "Supplier marked order as DISPATCHED",
        },
        {
          id: "t3",
          formattedRecordedAt: formatRecordedAt("2026-12-03T04:54:00.000Z"),
          note: "Payment screenshot submitted — awaiting admin verification",
        },
        {
          id: "t4",
          formattedRecordedAt: formatRecordedAt("2026-12-03T04:55:00.000Z"),
          note: "Payment verified by admin (order already DISPATCHED)",
        },
      ],
    });
  });

  it("keeps Enquiry sent and Quotation Received separate even when both have PLACED status", () => {
    const tracking: OrderTrackingEvent[] = [
      event({
        id: "t1",
        status: "PLACED",
        label: "Pending supplier confirmation",
        note: "Pending supplier confirmation",
        recordedAt: "2026-10-07T05:00:00.000Z",
      }),
      event({
        id: "t2",
        status: "PLACED",
        label: "Supplier submitted quotation for enquiry",
        note: "Supplier submitted quotation for enquiry",
        recordedAt: "2026-10-07T06:00:00.000Z",
      }),
    ];

    const groups = buildTimelineDisplayGroups(tracking);
    expect(groups).toHaveLength(2);
    expect(groups[0].headline).toBe("Enquiry sent");
    expect(groups[0].isLatest).toBe(false);
    expect(groups[1].headline).toBe("Quotation Received");
    expect(groups[1].isLatest).toBe(true);
  });

  it("returns empty array for empty or missing input", () => {
    expect(buildTimelineDisplayGroups([])).toEqual([]);
    expect(buildTimelineDisplayGroups(undefined)).toEqual([]);
    expect(buildTimelineDisplayGroups(null)).toEqual([]);
  });
});
