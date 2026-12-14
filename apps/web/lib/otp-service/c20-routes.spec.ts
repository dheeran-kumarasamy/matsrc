// Route-level tests for C20 (Login OTP) send-otp / verify-otp — Prisma and
// the OTP delivery path are mocked (same pattern as
// lib/contact-verification/service.spec.ts); no real database/network
// calls. Placed under lib/ (not app/api/) so it matches this project's
// vitest.config.ts include pattern ("lib/**/*.spec.ts"), importing the
// actual route handlers via the "@/..." alias.

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetMemoryRateLimitStore } from "@matsrc/db/lib/redis-rate-limit";

const userFindUnique = vi.fn();
const userFindFirst = vi.fn();
const userCreate = vi.fn();
const userFindUniqueOrThrow = vi.fn();
const userUpdate = vi.fn();
const otpChallengeRows: any[] = [];
const otpChallengeCreate = vi.fn(async ({ data }: any) => {
  const row = { id: `tok-${otpChallengeRows.length + 1}`, ...data };
  otpChallengeRows.push(row);
  return row;
});
const otpChallengeUpdateMany = vi.fn(async ({ where, data }: any) => {
  let count = 0;
  for (const row of otpChallengeRows) {
    if (
      row.purpose === where.purpose &&
      row.identifier === where.identifier &&
      row.purchaseOrderId === where.purchaseOrderId &&
      row.userId === where.userId &&
      row.otpHash === where.otpHash &&
      row.usedAt === where.usedAt &&
      row.expiresAt.getTime() > where.expiresAt.gt.getTime()
    ) {
      row.usedAt = data.usedAt;
      count += 1;
    }
  }
  return { count };
});

vi.mock("@/lib/builder-db", () => ({
  prisma: {
    user: {
      findUnique: (...args: unknown[]) => userFindUnique(...args),
      // Pre-live-review correction: `phone` is no longer a unique field
      // (see schema.prisma) — the real route now looks up phone-based
      // identifiers via findFirst(), not findUnique(). Both are mocked so
      // this spec continues to reflect the actual call site exactly.
      findFirst: (...args: unknown[]) => userFindFirst(...args),
      create: (...args: unknown[]) => userCreate(...args),
      findUniqueOrThrow: (...args: unknown[]) => userFindUniqueOrThrow(...args),
      update: (...args: unknown[]) => userUpdate(...args),
    },
    otpChallenge: {
      create: (...args: unknown[]) => otpChallengeCreate(...(args as [any])),
      updateMany: (...args: unknown[]) => otpChallengeUpdateMany(...(args as [any])),
    },
  },
}));

// Unified Account Identity: the real route now resolves/links through
// @matsrc/db's identity-resolution layer. These mocks mirror
// packages/db/lib/identity-resolution.ts's actual (testable) behavior
// closely enough for route-level assertions — findIdentity "no identity
// yet" + resolveOrLinkIdentity "create a new User via createUser()" is the
// default path these send-otp/verify-otp specs exercise.
const findIdentityMock = vi.fn(async (..._args: any[]) => null as any);
const detectCrossIdentityConflictMock = vi.fn(async (..._args: any[]) => null as any);
const resolveOrLinkIdentityMock = vi.fn(async (_prisma: any, _scope: any, options: any) => {
  if (options.candidateUserId) return { status: "LINKED_EXISTING", userId: options.candidateUserId };
  const user = await options.createUser();
  return { status: "CREATED_NEW", userId: user.id };
});
const resolveCrossRoleSafeEmailMock = vi.fn(async (_prisma: any, email: string, ..._rest: any[]) => email);

vi.mock("@matsrc/db", async () => {
  const actual = await vi.importActual<any>("@matsrc/db");
  return {
    ...actual,
    findIdentity: (...args: unknown[]) => findIdentityMock(...(args as [any, any])),
    detectCrossIdentityConflict: (...args: unknown[]) => detectCrossIdentityConflictMock(...(args as [any, any, any])),
    resolveOrLinkIdentity: (...args: unknown[]) => resolveOrLinkIdentityMock(...(args as [any, any, any])),
    resolveCrossRoleSafeEmail: (...args: unknown[]) => resolveCrossRoleSafeEmailMock(...(args as [any, any, any])),
  };
});

const issueOtpChallenge = vi.fn();
const verifyOtpChallenge = vi.fn();
const deliverOtp = vi.fn();
const deliverOtpViaWhatsApp = vi.fn();
const checkOtpSendRateLimit = vi.fn((..._args: unknown[]) => ({ allowed: true, remaining: 10, retryAfterMs: 0 }));
const checkOtpVerifyRateLimit = vi.fn((..._args: unknown[]) => ({ allowed: true, remaining: 10, retryAfterMs: 0 }));

vi.mock("@/lib/otp-service", () => ({
  issueOtpChallenge: (...args: unknown[]) => issueOtpChallenge(...args),
  verifyOtpChallenge: (...args: unknown[]) => verifyOtpChallenge(...args),
  deliverOtp: (...args: unknown[]) => deliverOtp(...args),
  deliverOtpViaWhatsApp: (...args: unknown[]) => deliverOtpViaWhatsApp(...args),
  checkOtpSendRateLimit: (...args: unknown[]) => checkOtpSendRateLimit(...args),
  checkOtpVerifyRateLimit: (...args: unknown[]) => checkOtpVerifyRateLimit(...args),
}));

function makeRequest(body: unknown): any {
  return {
    json: async () => body,
    headers: new Headers(),
  };
}

beforeAll(async () => {
  await Promise.all([
    import("@/app/api/auth/send-otp/route"),
    import("@/app/api/auth/verify-otp/route"),
    import("@/lib/credentials-auth"),
  ]);
}, 20000);

beforeEach(() => {
  vi.clearAllMocks();
  resetMemoryRateLimitStore();
  otpChallengeRows.length = 0;
  process.env.AUTH_SECRET = "c20-test-auth-secret-value";
  checkOtpSendRateLimit.mockReturnValue({ allowed: true, remaining: 10, retryAfterMs: 0 });
  checkOtpVerifyRateLimit.mockReturnValue({ allowed: true, remaining: 10, retryAfterMs: 0 });
});

describe("POST /api/auth/send-otp (C20)", () => {
  it("delivers via WhatsApp as the primary channel for a 'whatsapp' request", async () => {
    userFindFirst.mockResolvedValue({ id: "user-1", email: "builder@example.com", whatsappNumber: "+919000000000", phone: "+919000000000" });
    issueOtpChallenge.mockResolvedValue({ ok: true, challengeId: "c1", otp: "123456", expiresAt: new Date() });
    deliverOtpViaWhatsApp.mockResolvedValue({ ok: true, channel: "WHATSAPP", maskedTarget: "+91 ******0000" });

    const { POST } = await import("@/app/api/auth/send-otp/route");
    const res = await POST(makeRequest({ channel: "whatsapp", identifier: "9000000000" }));
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.channel).toBe("WHATSAPP");
    expect(data.message).toContain("WhatsApp");
    expect(deliverOtp).not.toHaveBeenCalled();
  });

  it("legacy 'phone' channel value is treated as a WhatsApp request", async () => {
    userFindFirst.mockResolvedValue({ id: "user-1", email: "builder@example.com", whatsappNumber: null, phone: "+919000000000" });
    issueOtpChallenge.mockResolvedValue({ ok: true, challengeId: "c1", otp: "123456", expiresAt: new Date() });
    deliverOtpViaWhatsApp.mockResolvedValue({ ok: true, channel: "WHATSAPP", maskedTarget: "+91 ******0000" });

    const { POST } = await import("@/app/api/auth/send-otp/route");
    const res = await POST(makeRequest({ channel: "phone", identifier: "9000000000" }));

    expect(res.status).toBe(200);
    expect(deliverOtpViaWhatsApp).toHaveBeenCalled();
  });

  it("fails honestly (never claims success) when WhatsApp delivery fails, and does NOT auto-fallback to email", async () => {
    userFindFirst.mockResolvedValue({ id: "user-1", email: "builder@example.com", whatsappNumber: "+919000000000", phone: "+919000000000" });
    issueOtpChallenge.mockResolvedValue({ ok: true, challengeId: "c1", otp: "123456", expiresAt: new Date() });
    deliverOtpViaWhatsApp.mockResolvedValue({ ok: false, code: "WHATSAPP_SEND_FAILED", message: "We couldn't send the OTP to WhatsApp." });

    const { POST } = await import("@/app/api/auth/send-otp/route");
    const res = await POST(makeRequest({ channel: "whatsapp", identifier: "9000000000" }));

    expect(res.status).toBe(503);
    expect(deliverOtp).not.toHaveBeenCalled();
  });

  it("explicit email fallback delivers via the existing email OTP service", async () => {
    userFindUnique.mockResolvedValue({ id: "user-1", email: "builder@example.com" });
    issueOtpChallenge.mockResolvedValue({ ok: true, challengeId: "c2", otp: "123456", expiresAt: new Date() });
    deliverOtp.mockResolvedValue({ ok: true, channel: "EMAIL", maskedTarget: "bu***@example.com" });

    const { POST } = await import("@/app/api/auth/send-otp/route");
    const res = await POST(makeRequest({ channel: "email", identifier: "builder@example.com" }));
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.channel).toBe("EMAIL");
    expect(data.message).toContain("registered email");
    expect(deliverOtpViaWhatsApp).not.toHaveBeenCalled();
  });

  it("fails honestly when email delivery itself fails", async () => {
    userFindUnique.mockResolvedValue(null);
    issueOtpChallenge.mockResolvedValue({ ok: true, challengeId: "c1", otp: "123456", expiresAt: new Date() });
    deliverOtp.mockResolvedValue({ ok: false, code: "NO_EMAIL_FALLBACK", message: "no fallback" });

    const { POST } = await import("@/app/api/auth/send-otp/route");
    const res = await POST(makeRequest({ channel: "email", identifier: "builder@example.com" }));

    expect(res.status).toBe(503);
  });
});

describe("POST /api/auth/verify-otp (C20)", () => {
  it("accepts the correct OTP and creates/updates the user", async () => {
    verifyOtpChallenge.mockResolvedValue({ ok: true, userId: null, identifier: "builder@example.com" });
    userFindUnique.mockResolvedValue(null);
    userCreate.mockResolvedValue({ id: "user-1", email: "builder@example.com", name: "Builder" });
    userFindUniqueOrThrow.mockResolvedValue({ id: "user-1", email: "builder@example.com", name: "Builder" });

    const { POST } = await import("@/app/api/auth/verify-otp/route");
    const res = await POST(makeRequest({ channel: "email", identifier: "builder@example.com", otp: "123456" }));

    expect(res.status).toBe(200);
    expect(verifyOtpChallenge).toHaveBeenCalledWith(
      expect.objectContaining({ purpose: "LOGIN_OTP", identifier: "builder@example.com" }),
      "123456"
    );
  });

  it("rejects an incorrect OTP", async () => {
    verifyOtpChallenge.mockResolvedValue({ ok: false, code: "INVALID_OTP", message: "Incorrect OTP." });

    const { POST } = await import("@/app/api/auth/verify-otp/route");
    const res = await POST(makeRequest({ channel: "email", identifier: "builder@example.com", otp: "999999" }));

    expect(res.status).toBe(401);
    expect(userCreate).not.toHaveBeenCalled();
  });

  it("rejects an expired OTP", async () => {
    verifyOtpChallenge.mockResolvedValue({ ok: false, code: "EXPIRED", message: "Invalid or expired verification code." });

    const { POST } = await import("@/app/api/auth/verify-otp/route");
    const res = await POST(makeRequest({ channel: "email", identifier: "builder@example.com", otp: "123456" }));

    expect(res.status).toBe(401);
  });

  it("rejects a malformed (non-6-digit) OTP before even querying the challenge service", async () => {
    const { POST } = await import("@/app/api/auth/verify-otp/route");
    const res = await POST(makeRequest({ channel: "email", identifier: "builder@example.com", otp: "12" }));

    expect(res.status).toBe(400);
    expect(verifyOtpChallenge).not.toHaveBeenCalled();
  });
});

describe("POST /api/auth/verify-otp (C20) — Unified Account Identity", () => {
  it("WhatsApp login for an already-known phone links to the pre-existing placeholder-email User instead of creating a second one", async () => {
    verifyOtpChallenge.mockResolvedValue({ ok: true, userId: null, identifier: "+919000000000" });
    // The legacy placeholder-email User already exists from a prior login.
    userFindUnique.mockResolvedValue({ id: "user-1", role: "BUILDER", email: "9000000000@phone.buildohub.in" });
    userFindUniqueOrThrow.mockResolvedValue({ id: "user-1", email: "9000000000@phone.buildohub.in", name: null });

    const { POST } = await import("@/app/api/auth/verify-otp/route");
    const res = await POST(makeRequest({ channel: "whatsapp", identifier: "9000000000", otp: "123456" }));

    expect(res.status).toBe(200);
    // Never creates a brand-new User when a legacy candidate already exists.
    expect(userCreate).not.toHaveBeenCalled();
    expect(resolveOrLinkIdentityMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ provider: "WHATSAPP", role: "BUILDER" }),
      expect.objectContaining({ candidateUserId: "user-1" })
    );
  });

  it("ignores a legacy email match that belongs to a SUPPLIER User — never resolves Buyer login to a Supplier account", async () => {
    verifyOtpChallenge.mockResolvedValue({ ok: true, userId: null, identifier: "shared@example.com" });
    userFindUnique.mockResolvedValue({ id: "supplier-user-1", role: "SUPPLIER", email: "shared@example.com" });
    userCreate.mockResolvedValue({ id: "new-buyer-user", email: "shared@example.com", name: null });
    userFindUniqueOrThrow.mockResolvedValue({ id: "new-buyer-user", email: "shared@example.com", name: null });

    const { POST } = await import("@/app/api/auth/verify-otp/route");
    const res = await POST(makeRequest({ channel: "email", identifier: "shared@example.com", otp: "123456" }));

    expect(res.status).toBe(200);
    expect(resolveOrLinkIdentityMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ candidateUserId: null })
    );
  });

  it("returns a safe 409 conflict instead of silently merging when the identity is already linked to a DIFFERENT User", async () => {
    verifyOtpChallenge.mockResolvedValue({ ok: true, userId: null, identifier: "builder@example.com" });
    userFindUnique.mockResolvedValue({ id: "user-A", role: "BUILDER", email: "builder@example.com" });
    detectCrossIdentityConflictMock.mockResolvedValue({ code: "IDENTITY_CONFLICT", message: "conflict" });

    const { POST } = await import("@/app/api/auth/verify-otp/route");
    const res = await POST(makeRequest({ channel: "email", identifier: "builder@example.com", otp: "123456" }));
    const data = await res.json();

    expect(res.status).toBe(409);
    expect(data.code).toBe("IDENTITY_CONFLICT");
    expect(resolveOrLinkIdentityMock).not.toHaveBeenCalled();
    expect(userCreate).not.toHaveBeenCalled();
  });

  it("verify-otp issues a single-use signed loginToken and Credentials login rejects bare email spoofing", async () => {
    verifyOtpChallenge.mockResolvedValue({ ok: true, userId: "user-1", identifier: "victim@example.com" });
    userFindUnique.mockResolvedValue({ id: "user-1", role: "BUILDER", email: "victim@example.com" });
    userFindUniqueOrThrow.mockResolvedValue({ id: "user-1", email: "victim@example.com", name: "Victim" });

    const { POST } = await import("@/app/api/auth/verify-otp/route");
    const res = await POST(makeRequest({ channel: "email", identifier: "victim@example.com", otp: "123456" }));
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(typeof data.loginToken).toBe("string");

    const { authorizeBuilderCredentials } = await import("@/lib/credentials-auth");

    // Attack: direct /api/auth/callback/credentials with only victim email must return null
    expect(await authorizeBuilderCredentials({ email: "victim@example.com" })).toBeNull();

    // Valid single-use token signs in once and reads email from token
    const authorized = await authorizeBuilderCredentials({
      loginToken: data.loginToken,
      email: "attacker@evil.example",
    });
    expect(authorized).toMatchObject({
      id: "user-1",
      email: "victim@example.com",
      role: "BUILDER",
    });

    // Replay with the same loginToken fails
    expect(await authorizeBuilderCredentials({ loginToken: data.loginToken })).toBeNull();
  });

  it("forwards send-otp and verify-otp through /internal/otp/* when OTP_V2_CENTRALIZED_ENGINE=true", async () => {
    const prevFlag = process.env.OTP_V2_CENTRALIZED_ENGINE;
    const prevKey = process.env.INTERNAL_SERVICE_KEY;
    const prevSecret = process.env.IDENTITY_ASSERTION_SECRET;
    process.env.OTP_V2_CENTRALIZED_ENGINE = "true";
    process.env.INTERNAL_SERVICE_KEY = "c20-test-internal-service-key-012345";
    process.env.IDENTITY_ASSERTION_SECRET = "c20-test-identity-assertion-secret-012345";

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url: any) => {
      if (String(url).endsWith("/internal/otp/send")) {
        return new Response(JSON.stringify({ ok: true, challengeId: "ch-api-1", maskedTarget: "******0000" }), { status: 200 });
      }
      if (String(url).endsWith("/internal/otp/verify")) {
        return new Response(JSON.stringify({ ok: true, userId: "user-1", identifier: "+919000000000" }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    });

    try {
      userFindFirst.mockResolvedValue({ id: "user-1", email: "builder@example.com", whatsappNumber: "+919000000000", phone: "+919000000000" });
      userFindUnique.mockResolvedValue({ id: "user-1", role: "BUILDER", email: "builder@example.com" });
      userFindUniqueOrThrow.mockResolvedValue({ id: "user-1", email: "builder@example.com", name: "Builder" });

      const { POST: sendPost } = await import("@/app/api/auth/send-otp/route");
      const sendRes = await sendPost(makeRequest({ channel: "whatsapp", identifier: "9000000000" }));
      expect(sendRes.status).toBe(200);
      expect(issueOtpChallenge).not.toHaveBeenCalled();

      const { POST: verifyPost } = await import("@/app/api/auth/verify-otp/route");
      const verifyRes = await verifyPost(makeRequest({ channel: "whatsapp", identifier: "9000000000", otp: "123456" }));
      expect(verifyRes.status).toBe(200);
      expect(verifyOtpChallenge).not.toHaveBeenCalled();
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    } finally {
      fetchSpy.mockRestore();
      process.env.OTP_V2_CENTRALIZED_ENGINE = prevFlag;
      process.env.INTERNAL_SERVICE_KEY = prevKey;
      process.env.IDENTITY_ASSERTION_SECRET = prevSecret;
    }
  });

  it("PR 8: rejects non-+91 phones, fails closed on missing Turnstile when enabled, and preserves unknown-account parity", async () => {
    const prevParity = process.env.OTP_ENUMERATION_PARITY;
    const prevBot = process.env.OTP_BOT_CHALLENGE_ENABLED;
    const prevSecret = process.env.TURNSTILE_SECRET_KEY;

    try {
      const { POST } = await import("@/app/api/auth/send-otp/route");

      // 1. Unsupported country code rejected before DB or provider call
      const nonInRes = await POST(makeRequest({ channel: "whatsapp", identifier: "+14155550100" }));
      expect(nonInRes.status).toBe(400);
      expect(issueOtpChallenge).not.toHaveBeenCalled();

      // 2. Enumeration parity: unknown LOGIN_OTP returns generic 200 without calling provider
      process.env.OTP_ENUMERATION_PARITY = "true";
      userFindFirst.mockResolvedValue(null);
      userFindUnique.mockResolvedValue(null);
      const parityRes = await POST(makeRequest({ channel: "whatsapp", identifier: "9000000000", intent: "login" }));
      const parityData = await parityRes.json();
      expect(parityRes.status).toBe(200);
      expect(parityData.maskedTarget).toBeNull();
      expect(issueOtpChallenge).not.toHaveBeenCalled();
      expect(deliverOtpViaWhatsApp).not.toHaveBeenCalled();

      // 3. Turnstile fail-closed when enabled
      resetMemoryRateLimitStore();
      process.env.OTP_BOT_CHALLENGE_ENABLED = "true";
      process.env.TURNSTILE_SECRET_KEY = "turnstile-secret";
      const botRes = await POST(makeRequest({ channel: "whatsapp", identifier: "9000000000" }));
      expect(botRes.status).toBe(403);
    } finally {
      process.env.OTP_ENUMERATION_PARITY = prevParity;
      process.env.OTP_BOT_CHALLENGE_ENABLED = prevBot;
      process.env.TURNSTILE_SECRET_KEY = prevSecret;
    }
  });
});
