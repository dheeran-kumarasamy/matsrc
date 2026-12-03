import { beforeEach, describe, expect, it, vi } from "vitest";

const orderFindFirst = vi.fn();
const supplierRatingUpdate = vi.fn();
const supplierRatingCreate = vi.fn();

const ORDER_ID = "order-1";

vi.mock("@/lib/builder-db", () => {
  const prisma: any = {
    order: { findFirst: (...args: unknown[]) => orderFindFirst(...args) },
    supplierRating: {
      update: (...args: unknown[]) => supplierRatingUpdate(...args),
      create: (...args: unknown[]) => supplierRatingCreate(...args),
    },
  };

  return {
    prisma,
    getOrCreateBuilder: async (userId: string) => ({ id: userId }),
    getUserCtx: (request: Request) => {
      const userId = request.headers.get("X-User-Id");
      const email = request.headers.get("X-User-Email");
      if (!userId || !email) throw new Error("UNAUTHENTICATED");
      return { userId, email, name: "Builder" };
    },
  };
});

function makeRequest(method: "GET" | "POST", body?: unknown, userId = "owner") {
  return new Request(`http://localhost/api/builder/orders/${ORDER_ID}/rating`, {
    method,
    headers: {
      "X-User-Id": userId,
      "X-User-Email": `${userId}@example.com`,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

describe("GET /api/builder/orders/[id]/rating", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 404 when the order does not belong to the requesting builder", async () => {
    orderFindFirst.mockResolvedValue(null);
    const { GET } = await import("../app/api/builder/orders/[id]/rating/route");

    const res = await GET(makeRequest("GET", undefined, "stranger"), { params: { id: ORDER_ID } });
    expect(res.status).toBe(404);
  });

  it("returns exists=false when no rating has been submitted yet", async () => {
    orderFindFirst.mockResolvedValue({ id: ORDER_ID, supplierRating: null });
    const { GET } = await import("../app/api/builder/orders/[id]/rating/route");

    const res = await GET(makeRequest("GET"), { params: { id: ORDER_ID } });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ exists: false, rating: null });
  });

  it("returns the saved rating, receipt metadata, and canEdit=true within 72h", async () => {
    const recent = new Date(Date.now() - 2 * 60 * 60 * 1000);
    orderFindFirst.mockResolvedValue({
      id: ORDER_ID,
      supplierRating: {
        id: "rat-1",
        orderId: ORDER_ID,
        deliveryRating: 5,
        qualityRating: 4,
        comment: "Prompt delivery",
        createdAt: recent,
        updatedAt: recent,
        receiptFileName: "pod.pdf",
        receiptUploadedAt: recent,
        receiptSize: 12345,
      },
    });
    const { GET } = await import("../app/api/builder/orders/[id]/rating/route");

    const res = await GET(makeRequest("GET"), { params: { id: ORDER_ID } });
    expect(res.status).toBe(200);
    const payload = await res.json();
    expect(payload.exists).toBe(true);
    expect(payload.rating).toMatchObject({
      id: "rat-1",
      orderId: ORDER_ID,
      deliveryRating: 5,
      qualityRating: 4,
      comment: "Prompt delivery",
      canEdit: true,
      receipt: { exists: true, fileName: "pod.pdf", size: 12345 },
    });
  });

  it("returns canEdit=false after the 72h edit window expires", async () => {
    const expired = new Date(Date.now() - 80 * 60 * 60 * 1000);
    orderFindFirst.mockResolvedValue({
      id: ORDER_ID,
      supplierRating: {
        id: "rat-1",
        orderId: ORDER_ID,
        deliveryRating: 4,
        qualityRating: 5,
        comment: null,
        createdAt: expired,
        updatedAt: expired,
        receiptFileName: null,
        receiptUploadedAt: null,
        receiptSize: null,
      },
    });
    const { GET } = await import("../app/api/builder/orders/[id]/rating/route");

    const res = await GET(makeRequest("GET"), { params: { id: ORDER_ID } });
    const payload = await res.json();
    expect(payload.exists).toBe(true);
    expect(payload.rating.canEdit).toBe(false);
  });
});

describe("POST /api/builder/orders/[id]/rating", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("saves a new rating using selectedSupplierId and returns serialized rating", async () => {
    const now = new Date();
    orderFindFirst.mockResolvedValue({
      id: ORDER_ID,
      status: "DELIVERED",
      selectedSupplierId: "sup-selected",
      items: [{ supplierId: "sup-item" }],
      supplierRating: null,
    });
    supplierRatingCreate.mockResolvedValue({
      id: "rat-new",
      orderId: ORDER_ID,
      supplierId: "sup-selected",
      builderId: "owner",
      deliveryRating: 5,
      qualityRating: 5,
      comment: "Great service",
      createdAt: now,
      updatedAt: now,
    });
    const { POST } = await import("../app/api/builder/orders/[id]/rating/route");

    const res = await POST(
      makeRequest("POST", { deliveryRating: 5, qualityRating: 5, comment: "  Great service  " }),
      { params: { id: ORDER_ID } },
    );

    expect(res.status).toBe(201);
    expect(supplierRatingCreate).toHaveBeenCalledWith({
      data: {
        orderId: ORDER_ID,
        supplierId: "sup-selected",
        builderId: "owner",
        deliveryRating: 5,
        qualityRating: 5,
        comment: "Great service",
      },
    });
    const payload = await res.json();
    expect(payload).toMatchObject({
      id: "rat-new",
      orderId: ORDER_ID,
      updated: false,
      rating: {
        deliveryRating: 5,
        qualityRating: 5,
        comment: "Great service",
        canEdit: true,
      },
    });
  });

  it("updates an existing rating within 72h and rejects updates after 72h", async () => {
    const recent = new Date(Date.now() - 10 * 60 * 60 * 1000);
    const updatedAt = new Date();
    orderFindFirst.mockResolvedValue({
      id: ORDER_ID,
      status: "DELIVERED",
      selectedSupplierId: "sup-1",
      items: [],
      supplierRating: { id: "rat-1", createdAt: recent },
    });
    supplierRatingUpdate.mockResolvedValue({
      id: "rat-1",
      orderId: ORDER_ID,
      deliveryRating: 3,
      qualityRating: 4,
      comment: "Updated review",
      createdAt: recent,
      updatedAt,
    });
    const { POST } = await import("../app/api/builder/orders/[id]/rating/route");

    const okRes = await POST(
      makeRequest("POST", { deliveryRating: 3, qualityRating: 4, comment: "Updated review" }),
      { params: { id: ORDER_ID } },
    );
    expect(okRes.status).toBe(200);
    const okPayload = await okRes.json();
    expect(okPayload.updated).toBe(true);
    expect(okPayload.rating.deliveryRating).toBe(3);

    orderFindFirst.mockResolvedValue({
      id: ORDER_ID,
      status: "DELIVERED",
      selectedSupplierId: "sup-1",
      items: [],
      supplierRating: { id: "rat-1", createdAt: new Date(Date.now() - 75 * 60 * 60 * 1000) },
    });
    const expiredRes = await POST(
      makeRequest("POST", { deliveryRating: 2, qualityRating: 2 }),
      { params: { id: ORDER_ID } },
    );
    expect(expiredRes.status).toBe(400);
  });
});
