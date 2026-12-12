import { createHash, createHmac, randomBytes } from "crypto";
import { BANNED_PLACEHOLDER_SECRETS, constantTimeEqual } from "./service-auth";

export type OtpLoginPortal = "web" | "supplier";

export const OTP_LOGIN_TOKEN_TTL_SECONDS = 60;
export const OTP_LOGIN_TOKEN_ISSUER = "matsrc-otp-login";

export type OtpLoginTokenPrisma = {
  otpChallenge: {
    create: (args: any) => Promise<any>;
    updateMany: (args: any) => Promise<{ count: number }>;
  };
};

function resolveLoginTokenSecret(env: NodeJS.ProcessEnv = process.env): string {
  const candidates = [env.AUTH_SECRET, env.NEXTAUTH_SECRET, env.OTP_LOGIN_TOKEN_SECRET];
  for (const raw of candidates) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (BANNED_PLACEHOLDER_SECRETS.has(trimmed)) continue;
    return trimmed;
  }
  throw new Error("AUTH_SECRET or NEXTAUTH_SECRET must be configured for OTP login tokens");
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function base64url(input: string | Buffer): string {
  return Buffer.from(input).toString("base64url");
}

export async function issueOtpLoginToken(
  prisma: OtpLoginTokenPrisma,
  params: {
    userId: string;
    email: string;
    role: "BUILDER" | "SUPPLIER";
    name?: string | null;
    portal: OtpLoginPortal;
    channel: "EMAIL" | "WHATSAPP";
    env?: NodeJS.ProcessEnv;
    now?: Date;
  }
): Promise<{ loginToken: string; expiresAt: Date }> {
  const secret = resolveLoginTokenSecret(params.env ?? process.env);
  const email = params.email.trim();
  const userId = params.userId.trim();
  if (!userId || !email) {
    throw new Error("Cannot issue OTP login token without userId and email");
  }

  const now = params.now ?? new Date();
  const iat = Math.floor(now.getTime() / 1000);
  const exp = iat + OTP_LOGIN_TOKEN_TTL_SECONDS;
  const expiresAt = new Date(exp * 1000);
  const jti = randomBytes(16).toString("hex");

  const headerB64 = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payloadB64 = base64url(
    JSON.stringify({
      jti,
      sub: userId,
      email,
      name: params.name ?? "",
      role: params.role,
      portal: params.portal,
      iss: OTP_LOGIN_TOKEN_ISSUER,
      aud: `matsrc-${params.portal}`,
      iat,
      exp,
    })
  );
  const data = `${headerB64}.${payloadB64}`;
  const sig = createHmac("sha256", secret).update(data).digest("base64url");
  const loginToken = `${data}.${sig}`;

  await prisma.otpChallenge.create({
    data: {
      purpose: "LOGIN_OTP",
      userId,
      identifier: `otp-login-token:${jti}`,
      purchaseOrderId: `login-token:${params.portal}`,
      otpHash: sha256Hex(loginToken),
      otpSalt: jti,
      expiresAt,
      maxAttempts: 1,
      usedAt: null,
      channel: params.channel,
      provider: "otp-login-token",
      deliveryStatus: "SENT",
    },
  });

  return { loginToken, expiresAt };
}

export async function verifyAndConsumeOtpLoginToken(
  prisma: OtpLoginTokenPrisma,
  params: {
    token: string;
    expectedPortal: OtpLoginPortal;
    env?: NodeJS.ProcessEnv;
    now?: Date;
  }
): Promise<{ id: string; email: string; name: string; role: "BUILDER" | "SUPPLIER" } | null> {
  if (!params.token || typeof params.token !== "string") {
    return null;
  }

  let secret: string;
  try {
    secret = resolveLoginTokenSecret(params.env ?? process.env);
  } catch {
    return null;
  }

  const parts = params.token.trim().split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    return null;
  }
  const [headerB64, payloadB64, providedSig] = parts;

  let header: Record<string, unknown>;
  let payload: Record<string, unknown>;
  try {
    header = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8"));
    payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
  } catch {
    return null;
  }

  if (header.alg !== "HS256" || header.typ !== "JWT") {
    return null;
  }

  const expectedSig = createHmac("sha256", secret).update(`${headerB64}.${payloadB64}`).digest("base64url");
  if (!constantTimeEqual(providedSig, expectedSig)) {
    return null;
  }

  const expectedRole = params.expectedPortal === "web" ? "BUILDER" : "SUPPLIER";
  const now = params.now ?? new Date();
  const nowSeconds = Math.floor(now.getTime() / 1000);

  if (
    payload.iss !== OTP_LOGIN_TOKEN_ISSUER ||
    payload.aud !== `matsrc-${params.expectedPortal}` ||
    payload.portal !== params.expectedPortal ||
    payload.role !== expectedRole ||
    typeof payload.exp !== "number" ||
    !Number.isFinite(payload.exp) ||
    nowSeconds >= payload.exp
  ) {
    return null;
  }

  const jti = typeof payload.jti === "string" ? payload.jti.trim() : "";
  const sub = typeof payload.sub === "string" ? payload.sub.trim() : "";
  const email = typeof payload.email === "string" ? payload.email.trim() : "";
  const name = typeof payload.name === "string" ? payload.name : "";

  if (!jti || !sub || !email) {
    return null;
  }

  // Atomically claim the single-use database token row (`usedAt: null` -> now).
  const consumed = await prisma.otpChallenge.updateMany({
    where: {
      purpose: "LOGIN_OTP",
      identifier: `otp-login-token:${jti}`,
      purchaseOrderId: `login-token:${params.expectedPortal}`,
      userId: sub,
      otpHash: sha256Hex(params.token.trim()),
      usedAt: null,
      expiresAt: { gt: now },
    },
    data: { usedAt: now },
  });

  if (!consumed || consumed.count !== 1) {
    return null;
  }

  return {
    id: sub,
    email,
    name,
    role: expectedRole,
  };
}

