import { createHmac } from "crypto";
import { describe, expect, it, vi } from "vitest";
import { issueOtpLoginToken, verifyAndConsumeOtpLoginToken } from "./otp-login-token";

const ENV = {
  AUTH_SECRET: "unit-test-portal-auth-secret-abc",
};

function makeInMemoryPrisma() {
  const rows: any[] = [];
  return {
    rows,
    otpChallenge: {
      create: vi.fn(async ({ data }: any) => {
        const row = { id: `row-${rows.length + 1}`, ...data };
        rows.push(row);
        return row;
      }),
      updateMany: vi.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const row of rows) {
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
      }),
    },
  };
}

describe("otp-login-token", () => {
  it("issues a 60s single-use HMAC token and consumes it exactly once from the DB", async () => {
    const prisma = makeInMemoryPrisma();
    const issuedAt = new Date("2026-12-11T10:00:00.000Z");

    const { loginToken, expiresAt } = await issueOtpLoginToken(prisma, {
      userId: "user-1",
      email: "buyer@example.com",
      role: "BUILDER",
      name: "Buyer One",
      portal: "web",
      channel: "WHATSAPP",
      env: ENV,
      now: issuedAt,
    });

    expect(expiresAt.getTime() - issuedAt.getTime()).toBe(60_000);
    expect(prisma.rows).toHaveLength(1);
    expect(prisma.rows[0].usedAt).toBeNull();

    // First consumption succeeds within 60s
    const first = await verifyAndConsumeOtpLoginToken(prisma, {
      token: loginToken,
      expectedPortal: "web",
      env: ENV,
      now: new Date("2026-12-11T10:00:30.000Z"),
    });
    expect(first).toEqual({
      id: "user-1",
      email: "buyer@example.com",
      name: "Buyer One",
      role: "BUILDER",
    });
    expect(prisma.rows[0].usedAt).toBeInstanceOf(Date);

    // Replay with the same token immediately fails because usedAt is set in DB
    const second = await verifyAndConsumeOtpLoginToken(prisma, {
      token: loginToken,
      expectedPortal: "web",
      env: ENV,
      now: new Date("2026-12-11T10:00:31.000Z"),
    });
    expect(second).toBeNull();
  });

  it("rejects expired tokens, wrong-portal tokens, tampered signatures, and placeholder secrets", async () => {
    const prisma = makeInMemoryPrisma();
    const issuedAt = new Date("2026-12-11T10:00:00.000Z");

    const { loginToken } = await issueOtpLoginToken(prisma, {
      userId: "sup-1",
      email: "sup@example.com",
      role: "SUPPLIER",
      portal: "supplier",
      channel: "EMAIL",
      env: ENV,
      now: issuedAt,
    });

    // Wrong portal cannot redeem supplier token on web
    expect(
      await verifyAndConsumeOtpLoginToken(prisma, {
        token: loginToken,
        expectedPortal: "web",
        env: ENV,
        now: new Date("2026-12-11T10:00:10.000Z"),
      })
    ).toBeNull();

    // Expired at 61s
    expect(
      await verifyAndConsumeOtpLoginToken(prisma, {
        token: loginToken,
        expectedPortal: "supplier",
        env: ENV,
        now: new Date("2026-12-11T10:01:01.000Z"),
      })
    ).toBeNull();

    // Tampered payload
    const [h, , s] = loginToken.split(".");
    const spoofedPayload = Buffer.from(
      JSON.stringify({
        jti: "1234567890abcdef",
        sub: "victim",
        email: "victim@example.com",
        role: "SUPPLIER",
        portal: "supplier",
        iss: "matsrc-otp-login",
        aud: "matsrc-supplier",
        exp: Math.floor(issuedAt.getTime() / 1000) + 60,
      })
    ).toString("base64url");
    expect(
      await verifyAndConsumeOtpLoginToken(prisma, {
        token: `${h}.${spoofedPayload}.${s}`,
        expectedPortal: "supplier",
        env: ENV,
        now: issuedAt,
      })
    ).toBeNull();

    // Refuses banned fallback secrets
    await expect(
      issueOtpLoginToken(prisma, {
        userId: "u1",
        email: "a@b.com",
        role: "BUILDER",
        portal: "web",
        channel: "EMAIL",
        env: { AUTH_SECRET: "matsrc-web-dev-secret" },
      })
    ).rejects.toThrow(/AUTH_SECRET/);

    // Forged signature using another key fails
    const badSig = createHmac("sha256", "wrong-secret").update(`${h}.${spoofedPayload}`).digest("base64url");
    expect(
      await verifyAndConsumeOtpLoginToken(prisma, {
        token: `${h}.${spoofedPayload}.${badSig}`,
        expectedPortal: "supplier",
        env: ENV,
        now: issuedAt,
      })
    ).toBeNull();
  });
});

