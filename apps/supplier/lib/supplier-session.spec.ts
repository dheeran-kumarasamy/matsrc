import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const authMock = vi.fn();
const userFindFirstMock = vi.fn();
const redirectMock = vi.fn((url: string) => {
  const err = new Error(`NEXT_REDIRECT:${url}`);
  (err as any).digest = `NEXT_REDIRECT;replace;${url};307;`;
  throw err;
});

vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return {
    ...actual,
    cache: <T extends (...args: any[]) => any>(fn: T) => fn,
  };
});

vi.mock("next/navigation", () => ({
  redirect: (url: string) => redirectMock(url),
}));

vi.mock("@/auth", () => ({
  auth: () => authMock(),
}));

vi.mock("@matsrc/db", () => ({
  prisma: {
    user: {
      findFirst: (args: unknown) => userFindFirstMock(args),
    },
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
});

describe("requireSupplierSession", () => {
  it("redirects to /sign-in when there is no session email", async () => {
    authMock.mockResolvedValue(null);
    const { requireSupplierSession } = await import("./supplier-session");

    await expect(requireSupplierSession()).rejects.toThrow("NEXT_REDIRECT:/sign-in");
    expect(userFindFirstMock).not.toHaveBeenCalled();
  });

  it("redirects to /api/auth/clear-session when the session email has no Postgres User row", async () => {
    authMock.mockResolvedValue({ user: { email: "missing@example.com" } });
    userFindFirstMock.mockResolvedValue(null);
    const { requireSupplierSession } = await import("./supplier-session");

    await expect(requireSupplierSession()).rejects.toThrow("NEXT_REDIRECT:/api/auth/clear-session");
  });

  it("redirects to /api/auth/clear-session when the resolved User belongs to a non-SUPPLIER role", async () => {
    authMock.mockResolvedValue({ user: { email: "buyer@example.com" } });
    userFindFirstMock.mockResolvedValue({
      id: "buyer-1",
      email: "buyer@example.com",
      role: "BUILDER",
      kycStatus: "PENDING",
      name: "Buyer",
      supplierProfile: null,
    });
    const { requireSupplierSession } = await import("./supplier-session");

    await expect(requireSupplierSession()).rejects.toThrow("NEXT_REDIRECT:/api/auth/clear-session");
  });

  it("returns the canonical DB user and email for a valid SUPPLIER session", async () => {
    authMock.mockResolvedValue({ user: { email: "Supplier@Example.com" } });
    userFindFirstMock.mockResolvedValue({
      id: "sup-1",
      email: "supplier@example.com",
      role: "SUPPLIER",
      kycStatus: "APPROVED",
      name: "Steel Supply Co",
      supplierProfile: { companyName: "Steel Supply Co" },
    });
    const { requireSupplierSession } = await import("./supplier-session");

    const res = await requireSupplierSession();
    expect(res.email).toBe("supplier@example.com");
    expect(res.user.id).toBe("sup-1");
    expect(res.user.kycStatus).toBe("APPROVED");
  });
});

describe("GET /api/auth/clear-session", () => {
  it("clears session cookies (including chunked tokens) and redirects to /sign-in", async () => {
    const { GET } = await import("@/app/api/auth/clear-session/route");
    const req = new NextRequest("https://supplier.buildohub.in/api/auth/clear-session", {
      headers: {
        cookie: "__Secure-authjs.session-token.0=chunk0; __Secure-authjs.session-token.1=chunk1; unrelated=keep",
      },
    });

    const res = await GET(req);
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("https://supplier.buildohub.in/sign-in?sessionExpired=1");

    const setCookieHeader = res.headers.get("set-cookie") ?? "";
    expect(setCookieHeader).toContain("__Secure-authjs.session-token=");
    expect(setCookieHeader).toContain("__Secure-authjs.session-token.0=");
    expect(setCookieHeader).toContain("__Secure-authjs.session-token.1=");
    expect(setCookieHeader).toContain("authjs.session-token=");
    expect(setCookieHeader).not.toContain("unrelated=");
  });
});

