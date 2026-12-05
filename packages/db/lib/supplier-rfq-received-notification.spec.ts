import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  notifySupplierRfqReceived,
  getSupplierRfqReceivedWhatsAppMode,
  buildSupplierRfqReceivedDedupeKey,
  buildRfqPromotionDedupeSuffix,
  formatSupplierRfqTemplateFields,
  resolveSupplierQuoteDeadline,
  buildRfqButtonUrlSuffix,
} from "./supplier-rfq-received-notification";

// End-to-end style tests exercising the REAL policy-evaluation and Meta-send
// logic in this module (only Prisma and `fetch` are faked) — mirrors
// customer-order-status-notification.spec.ts's harness style exactly, since
// this is the shared implementation apps/api's NestJS wrapper
// (SupplierRfqReceivedNotificationService), apps/web (order-checkout.ts),
// and apps/supplier (candidate-promotion decline cascade) all route through.

const RFQ_POLICY = {
  enabled: true,
  templateName: "supplier_quote_alert",
  channel: "WHATSAPP",
  priority: "P1",
};

function makeOrderItem(overrides: Partial<any> = {}) {
  return {
    id: "item-1",
    orderId: "order-1",
    supplierId: "sup-1",
    quantity: 50,
    product: { name: "TMT Bar 12mm", unit: "BAG" },
    order: { id: "order-1", deliveryAddress: "123 Site Road, Chennai", createdAt: new Date("2026-01-01T00:00:00Z") },
    supplier: { id: "sup-1", user: { id: "user-sup-1", phone: "919876543210", whatsappNumber: null } },
    ...overrides,
  };
}

function buildHarness(options: { policyEnabled?: boolean; globalEnabled?: boolean; orderItem?: any; order?: any } = {}) {
  const notificationEvents = new Map<string, any>();
  let eventCounter = 0;

  const prisma: any = {
    order: options.order !== undefined ? { findUnique: vi.fn().mockResolvedValue(options.order) } : undefined,
    orderItem: { findUnique: vi.fn().mockResolvedValue(options.orderItem ?? makeOrderItem()) },
    notificationEventPolicy: {
      findUnique: vi.fn().mockResolvedValue({ ...RFQ_POLICY, enabled: options.policyEnabled ?? true }),
    },
    notificationGlobalSettings: {
      findUnique: vi.fn().mockResolvedValue({ whatsappBusinessEnabled: options.globalEnabled ?? true }),
    },
    notificationPreference: { findUnique: vi.fn().mockResolvedValue(null) },
    notificationEvent: {
      findUnique: vi.fn().mockImplementation(async ({ where }: any) => notificationEvents.get(where.dedupeKey) ?? null),
      create: vi.fn().mockImplementation(async ({ data }: any) => {
        eventCounter += 1;
        const row = { id: `event-${eventCounter}`, ...data };
        if (data.dedupeKey) notificationEvents.set(data.dedupeKey, row);
        return row;
      }),
      update: vi.fn().mockResolvedValue({}),
    },
    whatsAppMessageLog: {
      create: vi.fn().mockImplementation(async ({ data }: any) => ({ id: `log-${eventCounter}`, ...data })),
      update: vi.fn().mockImplementation(async ({ data }: any) => data),
    },
  };

  return { prisma };
}

const originalEnv = { ...process.env };

beforeEach(() => {
  process.env = { ...originalEnv };
  delete process.env.NOTIFICATION_ENGINE_WHATSAPP_MODE;
  delete process.env.WHATSAPP_PHONE_NUMBER_ID;
  delete process.env.WHATSAPP_ACCESS_TOKEN;
  delete process.env.QUOTE_DEADLINE_MINUTES;
  vi.unstubAllGlobals();
});

describe("getSupplierRfqReceivedWhatsAppMode", () => {
  it("defaults to dry-run when unset", () => {
    expect(getSupplierRfqReceivedWhatsAppMode()).toBe("dry-run");
  });

  it("forces dry-run in Preview environment even when live mode is requested", () => {
    process.env.VERCEL_ENV = "preview";
    process.env.NOTIFICATION_ENGINE_WHATSAPP_MODE = "live";
    expect(getSupplierRfqReceivedWhatsAppMode()).toBe("dry-run");
  });

  it("reads live/off/dry-run case-insensitively, falling back to dry-run for anything else", () => {
    process.env.NOTIFICATION_ENGINE_WHATSAPP_MODE = "LIVE";
    expect(getSupplierRfqReceivedWhatsAppMode()).toBe("live");
    process.env.NOTIFICATION_ENGINE_WHATSAPP_MODE = "off";
    expect(getSupplierRfqReceivedWhatsAppMode()).toBe("off");
    process.env.NOTIFICATION_ENGINE_WHATSAPP_MODE = "garbage";
    expect(getSupplierRfqReceivedWhatsAppMode()).toBe("dry-run");
  });

  it("preserves live mode in Production environment", () => {
    process.env.VERCEL_ENV = "production";
    process.env.NOTIFICATION_ENGINE_WHATSAPP_MODE = "live";
    expect(getSupplierRfqReceivedWhatsAppMode()).toBe("live");
  });
});

describe("buildSupplierRfqReceivedDedupeKey", () => {
  it("builds a key distinguishing orderItemId + supplierId", () => {
    expect(buildSupplierRfqReceivedDedupeKey("item-1", "sup-1")).toBe("SUPPLIER_RFQ_RECEIVED:item-1:sup-1");
    expect(buildSupplierRfqReceivedDedupeKey("item-1", "sup-2")).not.toBe(buildSupplierRfqReceivedDedupeKey("item-1", "sup-1"));
  });
});

describe("resolveSupplierQuoteDeadline", () => {
  it("falls back to the existing 24-hour RFQ response window when QUOTE_DEADLINE_MINUTES is unset", () => {
    const createdAt = new Date("2026-01-01T00:00:00Z");
    const deadline = resolveSupplierQuoteDeadline(createdAt);
    expect(deadline.getTime() - createdAt.getTime()).toBe(24 * 60 * 60 * 1000);
  });

  it("uses QUOTE_DEADLINE_MINUTES when configured", () => {
    process.env.QUOTE_DEADLINE_MINUTES = "120";
    const createdAt = new Date("2026-01-01T00:00:00Z");
    const deadline = resolveSupplierQuoteDeadline(createdAt);
    expect(deadline.getTime() - createdAt.getTime()).toBe(120 * 60 * 1000);
  });
});

// Test A — correct trigger / recipient
describe("notifySupplierRfqReceived — trigger and recipient resolution", () => {
  it("never throws and skips cleanly when the orderItem cannot be found", async () => {
    const { prisma } = buildHarness();
    prisma.orderItem.findUnique.mockResolvedValueOnce(null);
    await expect(notifySupplierRfqReceived(prisma, { orderItemId: "missing" })).resolves.toBeUndefined();
    expect(prisma.notificationEvent.create).not.toHaveBeenCalled();
  });

  it("never throws even if the underlying prisma lookup rejects", async () => {
    const { prisma } = buildHarness();
    prisma.orderItem.findUnique.mockRejectedValueOnce(new Error("DB down"));
    await expect(notifySupplierRfqReceived(prisma, { orderItemId: "item-1" })).resolves.toBeUndefined();
  });

  it("resolves the correct supplier (the OrderItem's current supplierId's user) as recipient", async () => {
    const { prisma } = buildHarness();
    process.env.NOTIFICATION_ENGINE_WHATSAPP_MODE = "dry-run";
    await notifySupplierRfqReceived(prisma, { orderItemId: "item-1" });

    expect(prisma.notificationEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ recipientId: "user-sup-1", recipientType: "supplier" }) })
    );
  });
});

// Test B — exact template variable values
describe("notifySupplierRfqReceived — template variables", () => {
  it("passes exactly {{1}} material, {{2}} quantity, {{3}} delivery location, {{4}} quote deadline", async () => {
    const { prisma } = buildHarness();
    process.env.NOTIFICATION_ENGINE_WHATSAPP_MODE = "live";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "PHONE_ID";
    process.env.WHATSAPP_ACCESS_TOKEN = "SECRET_TOKEN";
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ messages: [{ id: "wamid.RFQ-1" }] }),
    });
    vi.stubGlobal("fetch", fetchSpy);

    await notifySupplierRfqReceived(prisma, { orderItemId: "item-1" });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const sentBody = JSON.parse(fetchSpy.mock.calls[0][1].body);
    expect(sentBody.template.name).toBe("supplier_quote_alert");
    const params = sentBody.template.components[0].parameters.map((p: any) => p.text);
    expect(params[0]).toBe("TMT Bar 12mm");
    expect(params[1]).toBe("50 BAG");
    expect(params[2]).toBe("See order for delivery details");
    expect(params[3]).toBe("02 Jan");
  });

  it("extracts and sends only the 6-digit pincode when site/deliveryAddress includes one", async () => {
    const { prisma } = buildHarness({
      orderItem: makeOrderItem({
        order: {
          id: "order-1",
          deliveryAddress: "123 Site Road, Chennai",
          site: { pincode: "600001" },
          createdAt: new Date("2026-01-01T00:00:00Z"),
        },
      }),
    });
    process.env.NOTIFICATION_ENGINE_WHATSAPP_MODE = "dry-run";
    await notifySupplierRfqReceived(prisma, { orderItemId: "item-1" });

    expect(prisma.whatsAppMessageLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          parameters: ["TMT Bar 12mm", "50 BAG", "600001", "02 Jan"],
        }),
      })
    );
  });

  it("falls back to 'See order for delivery details' when the Order has no deliveryAddress", async () => {
    const { prisma } = buildHarness({
      orderItem: makeOrderItem({ order: { id: "order-1", deliveryAddress: null, createdAt: new Date("2026-01-01T00:00:00Z") } }),
    });
    process.env.NOTIFICATION_ENGINE_WHATSAPP_MODE = "dry-run";
    await notifySupplierRfqReceived(prisma, { orderItemId: "item-1" });

    expect(prisma.whatsAppMessageLog.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ parameters: expect.arrayContaining(["See order for delivery details"]) }) })
    );
  });
});

// Test C — template registration
describe("notifySupplierRfqReceived — template registration", () => {
  it("uses templateName supplier_quote_alert from the NotificationEventPolicy row", async () => {
    const { prisma } = buildHarness();
    process.env.NOTIFICATION_ENGINE_WHATSAPP_MODE = "dry-run";
    await notifySupplierRfqReceived(prisma, { orderItemId: "item-1" });

    expect(prisma.whatsAppMessageLog.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ templateName: "supplier_quote_alert" }) })
    );
  });
});

// Test D — recipient resolution (with / without WhatsApp number)
describe("notifySupplierRfqReceived — recipient phone resolution", () => {
  it("sends to whatsappNumber when present, falling back to phone otherwise", async () => {
    const { prisma } = buildHarness({
      orderItem: makeOrderItem({ supplier: { id: "sup-1", user: { id: "user-sup-1", phone: "919000000000", whatsappNumber: "918888888888" } } }),
    });
    process.env.NOTIFICATION_ENGINE_WHATSAPP_MODE = "dry-run";
    await notifySupplierRfqReceived(prisma, { orderItemId: "item-1" });

    expect(prisma.whatsAppMessageLog.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ phoneNumber: "918888888888" }) })
    );
  });

  it("fails safely (never crashes) and marks the event failed when the supplier has no phone/whatsappNumber", async () => {
    const { prisma } = buildHarness({
      orderItem: makeOrderItem({ supplier: { id: "sup-1", user: { id: "user-sup-1", phone: null, whatsappNumber: null } } }),
    });
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    await expect(notifySupplierRfqReceived(prisma, { orderItemId: "item-1" })).resolves.toBeUndefined();

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(prisma.whatsAppMessageLog.create).not.toHaveBeenCalled();
    expect(prisma.notificationEvent.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "failed" } })
    );
  });
});

// Test E — deduplication
describe("notifySupplierRfqReceived — deduplication", () => {
  it("sends exactly once for the same (orderItem, supplier) assignment; a retry is a no-op", async () => {
    const { prisma } = buildHarness();
    process.env.NOTIFICATION_ENGINE_WHATSAPP_MODE = "live";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "PHONE_ID";
    process.env.WHATSAPP_ACCESS_TOKEN = "SECRET_TOKEN";
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ messages: [{ id: "wamid.RFQ-1" }] }),
    });
    vi.stubGlobal("fetch", fetchSpy);

    await notifySupplierRfqReceived(prisma, { orderItemId: "item-1" });
    await notifySupplierRfqReceived(prisma, { orderItemId: "item-1" });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("sends a NEW notification when a different supplier is promoted onto the same OrderItem", async () => {
    const { prisma } = buildHarness();
    process.env.NOTIFICATION_ENGINE_WHATSAPP_MODE = "live";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "PHONE_ID";
    process.env.WHATSAPP_ACCESS_TOKEN = "SECRET_TOKEN";
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ messages: [{ id: "wamid.RFQ-1" }] }),
    });
    vi.stubGlobal("fetch", fetchSpy);

    await notifySupplierRfqReceived(prisma, { orderItemId: "item-1" });

    prisma.orderItem.findUnique.mockResolvedValueOnce(
      makeOrderItem({ supplierId: "sup-2", supplier: { id: "sup-2", user: { id: "user-sup-2", phone: "919111111111", whatsappNumber: null } } })
    );
    await notifySupplierRfqReceived(prisma, { orderItemId: "item-1" });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});

// Test F — policy enabled/disabled
describe("notifySupplierRfqReceived — policy", () => {
  it("suppresses (and never calls Meta) when the NotificationEventPolicy row is disabled", async () => {
    const { prisma } = buildHarness({ policyEnabled: false });
    process.env.NOTIFICATION_ENGINE_WHATSAPP_MODE = "live";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "PHONE_ID";
    process.env.WHATSAPP_ACCESS_TOKEN = "TOKEN";
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    await notifySupplierRfqReceived(prisma, { orderItemId: "item-1" });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(prisma.notificationEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "suppressed", suppressReason: "TEMPLATE_DISABLED" }) })
    );
  });

  it("allows send when policy is enabled and global WhatsApp channel is enabled", async () => {
    const { prisma } = buildHarness();
    process.env.NOTIFICATION_ENGINE_WHATSAPP_MODE = "dry-run";
    await notifySupplierRfqReceived(prisma, { orderItemId: "item-1" });

    expect(prisma.notificationEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "created" }) })
    );
  });

  it("suppresses when the global WhatsApp business kill-switch is off", async () => {
    const { prisma } = buildHarness({ globalEnabled: false });
    await notifySupplierRfqReceived(prisma, { orderItemId: "item-1" });
    expect(prisma.notificationEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "suppressed", suppressReason: "CHANNEL_DISABLED_GLOBALLY" }) })
    );
  });
});

// Test G — Meta failure never crashes the RFQ operation
describe("notifySupplierRfqReceived — Meta failure handling", () => {
  it("records a Meta failure as failed and never throws", async () => {
    const { prisma } = buildHarness();
    process.env.NOTIFICATION_ENGINE_WHATSAPP_MODE = "live";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "PHONE_ID";
    process.env.WHATSAPP_ACCESS_TOKEN = "SECRET_TOKEN";
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ error: { message: "Internal error", code: 999 } }),
    });
    vi.stubGlobal("fetch", fetchSpy);

    await expect(notifySupplierRfqReceived(prisma, { orderItemId: "item-1" })).resolves.toBeUndefined();

    expect(prisma.whatsAppMessageLog.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "failed" }) })
    );
    expect(prisma.notificationEvent.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "failed" } })
    );
  });
});

// Test H — dry-run mode
describe("notifySupplierRfqReceived — dry-run mode", () => {
  it("creates the event and a WhatsAppMessageLog row, simulates success, and never calls fetch", async () => {
    const { prisma } = buildHarness();
    process.env.NOTIFICATION_ENGINE_WHATSAPP_MODE = "dry-run";
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    await notifySupplierRfqReceived(prisma, { orderItemId: "item-1" });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(prisma.whatsAppMessageLog.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ templateName: "supplier_quote_alert", mode: "dry-run" }) })
    );
    expect(prisma.notificationEvent.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "sent" } })
    );
  });

  it("suppresses external fetch in VERCEL_ENV=preview even when NOTIFICATION_ENGINE_WHATSAPP_MODE=live", async () => {
    const { prisma } = buildHarness();
    process.env.VERCEL_ENV = "preview";
    process.env.NOTIFICATION_ENGINE_WHATSAPP_MODE = "live";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "PHONE_ID";
    process.env.WHATSAPP_ACCESS_TOKEN = "SECRET_TOKEN";
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    await notifySupplierRfqReceived(prisma, { orderItemId: "item-1" });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(prisma.whatsAppMessageLog.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ templateName: "supplier_quote_alert", mode: "dry-run" }) })
    );
    expect(prisma.notificationEvent.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "sent" } })
    );
  });
});

// Test I — live mode: Meta adapter receives the correct template, body
// variables, and the dynamic URL button.
describe("notifySupplierRfqReceived — live mode (Meta Cloud API)", () => {
  it("calls Meta exactly once with templateName supplier_quote_alert, exactly 4 body parameters, and a dynamic URL button, no header", async () => {
    const { prisma } = buildHarness();
    process.env.NOTIFICATION_ENGINE_WHATSAPP_MODE = "live";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "PHONE_ID";
    process.env.WHATSAPP_ACCESS_TOKEN = "SECRET_TOKEN";
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ messages: [{ id: "wamid.RFQ-LIVE-1" }] }),
    });
    vi.stubGlobal("fetch", fetchSpy);

    await notifySupplierRfqReceived(prisma, { orderItemId: "item-1" });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const sentBody = JSON.parse(fetchSpy.mock.calls[0][1].body);
    expect(sentBody.template.name).toBe("supplier_quote_alert");
    expect(sentBody.template.components).toHaveLength(2);

    const bodyComponent = sentBody.template.components.find((c: any) => c.type === "body");
    expect(bodyComponent.parameters).toHaveLength(4);
    expect(bodyComponent.parameters[0]).toEqual({ type: "text", text: "TMT Bar 12mm" });

    // Dynamic URL button — Meta's approved fixed prefix is
    // https://supplier.buildohub.in/orders/{{1}}, so only the bare parent
    // Order id (orderItem.orderId — "order-1" — NEVER the OrderItem's own
    // id "item-1") is sent, and NO query-string/`respond` suffix is ever
    // included.
    const buttonComponent = sentBody.template.components.find((c: any) => c.type === "button");
    expect(buttonComponent).toEqual({
      type: "button",
      sub_type: "url",
      index: 0,
      parameters: [{ type: "text", text: "order-1" }],
    });
    expect(sentBody.template.components.some((c: any) => c.type === "header")).toBe(false);
    expect(prisma.whatsAppMessageLog.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "sent", metaMessageId: "wamid.RFQ-LIVE-1" }) })
    );
    expect(prisma.notificationEvent.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "sent" } })
    );
  });

  it("uses the triggering OrderItem's parent Order id for the button suffix, never the OrderItem's own id or a full URL", async () => {
    const { prisma } = buildHarness({ orderItem: makeOrderItem({ id: "item-99", orderId: "order-55" }) });
    process.env.NOTIFICATION_ENGINE_WHATSAPP_MODE = "live";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "PHONE_ID";
    process.env.WHATSAPP_ACCESS_TOKEN = "SECRET_TOKEN";
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ messages: [{ id: "wamid.RFQ-LIVE-2" }] }),
    });
    vi.stubGlobal("fetch", fetchSpy);

    await notifySupplierRfqReceived(prisma, { orderItemId: "item-99" });

    const sentBody = JSON.parse(fetchSpy.mock.calls[0][1].body);
    const buttonComponent = sentBody.template.components.find((c: any) => c.type === "button");
    expect(buttonComponent.parameters[0].text).toBe("order-55");
    expect(buttonComponent.parameters[0].text).not.toBe("item-99");
    expect(buttonComponent.parameters[0].text).not.toMatch(/^https?:\/\//);
    expect(buttonComponent.parameters[0].text).not.toContain("buildohub.in");
    expect(buttonComponent.parameters[0].text).not.toContain("orders/");
    expect(buttonComponent.parameters[0].text).not.toContain("?");
    expect(buttonComponent.parameters[0].text).not.toContain("respond");
  });

  it("resolves to the correct supplier order page for a representative order id, with no duplicated path segment or query string", async () => {
    const { prisma } = buildHarness({ orderItem: makeOrderItem({ orderId: "order-abc123" }) });
    process.env.NOTIFICATION_ENGINE_WHATSAPP_MODE = "live";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "PHONE_ID";
    process.env.WHATSAPP_ACCESS_TOKEN = "SECRET_TOKEN";
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ messages: [{ id: "wamid.RFQ-LIVE-3" }] }),
    });
    vi.stubGlobal("fetch", fetchSpy);

    await notifySupplierRfqReceived(prisma, { orderItemId: "item-1" });

    const sentBody = JSON.parse(fetchSpy.mock.calls[0][1].body);
    const buttonText = sentBody.template.components.find((c: any) => c.type === "button").parameters[0].text;
    const resolvedUrl = `https://supplier.buildohub.in/orders/${buttonText}`;
    expect(resolvedUrl).toBe("https://supplier.buildohub.in/orders/order-abc123");
    expect(resolvedUrl).not.toContain("orders/orders");
    expect(resolvedUrl).not.toContain("?");
  });
});

describe("buildRfqButtonUrlSuffix", () => {
  it("returns the bare orderId with no query string, path prefix, or scheme", () => {
    expect(buildRfqButtonUrlSuffix("order-xyz")).toBe("order-xyz");
    expect(buildRfqButtonUrlSuffix("order-xyz")).not.toContain("?");
    expect(buildRfqButtonUrlSuffix("order-xyz")).not.toContain("respond");
    expect(buildRfqButtonUrlSuffix("order-xyz")).not.toMatch(/^https?:\/\//);
  });
});

describe("notifySupplierRfqReceived — multi-supplier candidate fan-out", () => {
  it("dispatches notifications to both primary supplier and all eligible candidates under the same order", async () => {
    const multiSupplierItem = makeOrderItem({
      candidates: [
        { supplierId: "sup-1", supplier: { id: "sup-1", user: { id: "user-sup-1", phone: "919876543210" } } },
        { supplierId: "sup-2", supplier: { id: "sup-2", user: { id: "user-sup-2", phone: "919876543211" } } },
        { supplierId: "sup-3", supplier: { id: "sup-3", user: { id: "user-sup-3", phone: "919876543212" } } },
      ],
    });
    const { prisma } = buildHarness({ orderItem: multiSupplierItem });

    await notifySupplierRfqReceived(prisma, { orderItemId: "item-1" });

    // Verify 3 distinct NotificationEvent rows were created (one per candidate supplier)
    expect(prisma.notificationEvent.create).toHaveBeenCalledTimes(3);

    const calls = prisma.notificationEvent.create.mock.calls;
    const recipientIds = calls.map((call: any) => call[0].data.recipientId);
    expect(recipientIds).toEqual(["user-sup-1", "user-sup-2", "user-sup-3"]);

    const dedupeKeys = calls.map((call: any) => call[0].data.dedupeKey);
    expect(dedupeKeys).toEqual([
      "SUPPLIER_RFQ_RECEIVED:order-1:sup-1",
      "SUPPLIER_RFQ_RECEIVED:order-1:sup-2",
      "SUPPLIER_RFQ_RECEIVED:order-1:sup-3",
    ]);

    // Verify WhatsApp message log rows created for all 3 suppliers
    expect(prisma.whatsAppMessageLog.create).toHaveBeenCalledTimes(3);
  });
});

describe("notifySupplierRfqReceived — consolidated per-order dispatch", () => {
  it("formats single-item and multi-item template fields cleanly without newlines", () => {
    expect(
      formatSupplierRfqTemplateFields([
        { quantity: 10, product: { name: "TMT Bar 10mm", unit: "MT" } },
      ])
    ).toEqual({
      material: "TMT Bar 10mm",
      quantity: "10 MT",
    });

    expect(
      formatSupplierRfqTemplateFields([
        { quantity: 5, product: { name: "TMT Bar 10mm", unit: "MT" } },
        { quantity: 3, product: { name: "TMT Bar 12mm", unit: "MT" } },
      ])
    ).toEqual({
      material: "TMT Bar 10mm (5 MT), TMT Bar 12mm (3 MT)",
      quantity: "2 line items (see order link)",
    });

    expect(
      formatSupplierRfqTemplateFields([
        { quantity: 2, product: { name: "TMT 8mm", unit: "MT" } },
        { quantity: 5, product: { name: "TMT 10mm", unit: "MT" } },
        { quantity: 3, product: { name: "TMT 12mm", unit: "MT" } },
        { quantity: 4, product: { name: "TMT 16mm", unit: "MT" } },
      ])
    ).toEqual({
      material: "TMT 8mm (2 MT), TMT 10mm (5 MT) +2 more",
      quantity: "4 line items (see order link)",
    });
  });

  it("sends exactly one consolidated message per supplier covering all their line items in the order", async () => {
    const order = {
      id: "order-multi-1",
      deliveryAddress: "42 Site Avenue, Bengaluru 560001",
      createdAt: new Date("2026-01-01T00:00:00Z"),
      items: [
        {
          id: "item-1",
          orderId: "order-multi-1",
          supplierId: "sup-1",
          quantity: 5,
          product: { name: "Vizag 10mm TMT", unit: "MT" },
          supplier: { id: "sup-1", user: { id: "user-sup-1", phone: "919876543210", whatsappNumber: null } },
          candidates: [
            { supplierId: "sup-1", status: "PENDING", supplier: { id: "sup-1", user: { id: "user-sup-1", phone: "919876543210", whatsappNumber: null } } },
            { supplierId: "sup-2", status: "PENDING", supplier: { id: "sup-2", user: { id: "user-sup-2", phone: "919876543211", whatsappNumber: null } } },
          ],
        },
        {
          id: "item-2",
          orderId: "order-multi-1",
          supplierId: "sup-1",
          quantity: 3,
          product: { name: "Vizag 12mm TMT", unit: "MT" },
          supplier: { id: "sup-1", user: { id: "user-sup-1", phone: "919876543210", whatsappNumber: null } },
          candidates: [],
        },
        {
          id: "item-3",
          orderId: "order-multi-1",
          supplierId: "sup-1",
          quantity: 100,
          product: { name: "OPC 53 Cement", unit: "BAG" },
          supplier: { id: "sup-1", user: { id: "user-sup-1", phone: "919876543210", whatsappNumber: null } },
          candidates: [
            { supplierId: "sup-2", status: "PENDING", supplier: { id: "sup-2", user: { id: "user-sup-2", phone: "919876543211", whatsappNumber: null } } },
          ],
        },
      ],
    };

    const { prisma } = buildHarness({ order });

    await notifySupplierRfqReceived(prisma, { orderId: "order-multi-1" });

    // Only 2 messages total (1 for sup-1 across 3 items, 1 for sup-2 across 2 candidate items), NOT 5!
    expect(prisma.notificationEvent.create).toHaveBeenCalledTimes(2);
    expect(prisma.whatsAppMessageLog.create).toHaveBeenCalledTimes(2);

    const sup1Log = prisma.whatsAppMessageLog.create.mock.calls[0][0].data;
    expect(sup1Log.parameters).toEqual([
      "Vizag 10mm TMT (5 MT), Vizag 12mm TMT (3 MT) +1 more",
      "3 line items (see order link)",
      "560001",
      "02 Jan",
    ]);

    const sup2Log = prisma.whatsAppMessageLog.create.mock.calls[1][0].data;
    expect(sup2Log.parameters).toEqual([
      "Vizag 10mm TMT (5 MT), OPC 53 Cement (100 BAG)",
      "2 line items (see order link)",
      "560001",
      "02 Jan",
    ]);
  });

  it("re-notifies a supplier with 1 consolidated alert when promoted onto additional items after a decline", async () => {
    const order = {
      id: "order-promo-1",
      deliveryAddress: "123 Site Road, Chennai",
      createdAt: new Date("2026-01-01T00:00:00Z"),
      items: [
        {
          id: "item-1",
          orderId: "order-promo-1",
          supplierId: "sup-2",
          quantity: 10,
          product: { name: "Item A", unit: "MT" },
          supplier: { id: "sup-2", user: { id: "user-sup-2", phone: "919876543211", whatsappNumber: null } },
          candidates: [
            { supplierId: "sup-2", status: "PENDING", supplier: { id: "sup-2", user: { id: "user-sup-2", phone: "919876543211", whatsappNumber: null } } },
          ],
        },
        {
          id: "item-2",
          orderId: "order-promo-1",
          supplierId: "sup-2",
          quantity: 20,
          product: { name: "Item B", unit: "BAG" },
          supplier: { id: "sup-2", user: { id: "user-sup-2", phone: "919876543211", whatsappNumber: null } },
          candidates: [
            { supplierId: "sup-1", status: "DECLINED", supplier: { id: "sup-1", user: { id: "user-sup-1", phone: "919876543210", whatsappNumber: null } } },
            { supplierId: "sup-2", status: "PENDING", supplier: { id: "sup-2", user: { id: "user-sup-2", phone: "919876543211", whatsappNumber: null } } },
          ],
        },
      ],
    };

    const { prisma } = buildHarness({ order });

    // Initial order creation already notified sup-2 once at order-promo-1:sup-2
    await notifySupplierRfqReceived(prisma, { orderId: "order-promo-1", orderItemIds: ["item-1"] });
    expect(prisma.whatsAppMessageLog.create).toHaveBeenCalledTimes(1);

    // Later sup-1 declines item-2 and sup-2 is promoted onto item-2 -> sup-2 IS re-notified
    await notifySupplierRfqReceived(prisma, {
      orderId: "order-promo-1",
      orderItemIds: ["item-2"],
      includeCandidates: false,
      dedupeSuffix: buildRfqPromotionDedupeSuffix(["item-2"]),
    });
    expect(prisma.whatsAppMessageLog.create).toHaveBeenCalledTimes(2);
    expect(prisma.whatsAppMessageLog.create.mock.calls[1][0].data.parameters[0]).toBe("Item B");
    expect(prisma.whatsAppMessageLog.create.mock.calls[1][0].data.parameters[1]).toBe("20 BAG");
  });
});
