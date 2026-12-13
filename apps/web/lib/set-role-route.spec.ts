import { afterEach, describe, expect, it, vi } from "vitest";

const mockResolveUserCtx = vi.fn();
const mockGetOrCreateBuilder = vi.fn();
const mockUserUpdate = vi.fn();
const mockPrefUpsert = vi.fn();

vi.mock("@/lib/builder-db", () => ({
  resolveUserCtx: (...args: any[]) => mockResolveUserCtx(...args),
  getOrCreateBuilder: (...args: any[]) => mockGetOrCreateBuilder(...args),
  prisma: {
    user: { update: (...args: any[]) => mockUserUpdate(...args) },
    notificationPreference: { upsert: (...args: any[]) => mockPrefUpsert(...args) },
  },
}));

describe("POST /api/auth/set-role", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("rejects SUPPLIER or ADMIN role escalation attempts on the buyer portal", async () => {
    mockResolveUserCtx.mockResolvedValue({ userId: "u1", email: "b@example.com", name: "Buyer" });
    mockGetOrCreateBuilder.mockResolvedValue({ id: "u1", email: "b@example.com", role: "BUILDER" });

    const { POST } = await import("@/app/api/auth/set-role/route");

    for (const badRole of ["SUPPLIER", "ADMIN", "SUPER_ADMIN"]) {
      const res = await POST(
        new Request("http://localhost/api/auth/set-role", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ role: badRole }),
        })
      );
      expect(res.status).toBe(403);
      expect(mockUserUpdate).not.toHaveBeenCalled();
    }
  });

  it("persists BUILDER role and WhatsApp preferences cleanly", async () => {
    mockResolveUserCtx.mockResolvedValue({ userId: "u1", email: "b@example.com", name: "Buyer" });
    mockGetOrCreateBuilder.mockResolvedValue({ id: "u1", email: "b@example.com", role: "BUILDER" });
    mockUserUpdate.mockResolvedValue({ id: "u1" });
    mockPrefUpsert.mockResolvedValue({ id: "p1" });

    const { POST } = await import("@/app/api/auth/set-role/route");
    const res = await POST(
      new Request("http://localhost/api/auth/set-role", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: "BUILDER", whatsappNumber: "+919876543210", whatsappConsent: true }),
      })
    );

    expect(res.status).toBe(200);
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: "u1" },
      data: { role: "BUILDER", whatsappNumber: "+919876543210" },
    });
  });
});

