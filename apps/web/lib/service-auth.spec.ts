import { afterEach, describe, expect, it, vi } from "vitest";
import { verifyServiceRequestHeaders } from "@matsrc/db";

const mockAuth = vi.fn();
vi.mock("@/auth", () => ({
  auth: () => mockAuth(),
}));

describe("web service auth and /api/proxy/[...slug]", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    mockAuth.mockReset();
  });

  it("rejects unauthenticated requests to /api/proxy/[...slug] even if X-User-* headers are supplied", async () => {
    mockAuth.mockResolvedValue(null);
    const { GET } = await import("@/app/api/proxy/[...slug]/route");

    const res = await GET(
      new Request("http://localhost/api/proxy/admin/dashboard", {
        headers: { "X-User-Role": "SUPER_ADMIN", "X-User-Id": "evil", "X-User-Email": "evil@x.com" },
      }),
      { params: { slug: ["admin", "dashboard"] } }
    );

    expect(res.status).toBe(401);
  });

  it("blocks logged-in builders from proxying admin/* or supplier/* endpoints", async () => {
    mockAuth.mockResolvedValue({
      user: { id: "b1", email: "builder@example.com", name: "Builder", role: "BUILDER" },
    });
    const { GET } = await import("@/app/api/proxy/[...slug]/route");

    const res = await GET(new Request("http://localhost/api/proxy/admin/vendors"), {
      params: { slug: ["admin", "vendors"] },
    });
    expect(res.status).toBe(403);
  });

  it("forwards builder/* requests with X-Service-Key and signed X-User-Assertion verifiable by NestJS", async () => {
    vi.stubEnv("INTERNAL_SERVICE_KEY", "web-test-service-key");
    vi.stubEnv("IDENTITY_ASSERTION_SECRET", "web-test-assertion-secret");
    vi.stubEnv("BACKEND_API_URL", "http://backend.local/api");

    mockAuth.mockResolvedValue({
      user: { id: "buyer-7", email: "buyer7@example.com", name: "Buyer 7", role: "SUPER_ADMIN" },
    });

    const fetchSpy = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);

    const { GET } = await import("@/app/api/proxy/[...slug]/route");
    const res = await GET(new Request("http://localhost/api/proxy/builder/orders"), {
      params: { slug: ["builder", "orders"] },
    });

    expect(res.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledOnce();
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe("http://backend.local/api/builder/orders");

    const sentHeaders = init.headers as Record<string, string>;
    expect(sentHeaders["X-User-Id"]).toBeUndefined();
    expect(sentHeaders["X-User-Role"]).toBeUndefined();

    const verified = verifyServiceRequestHeaders(sentHeaders);
    expect(verified).toEqual({
      ok: true,
      user: {
        userId: "buyer-7",
        email: "buyer7@example.com",
        role: "BUILDER",
        name: "Buyer 7",
        phone: undefined,
        serviceName: "web",
        issuer: "matsrc-web",
      },
    });
  });
});

