import { createHash, createHmac, randomUUID, timingSafeEqual } from "crypto";

export const DEFAULT_SERVICE_ASSERTION_TTL_SECONDS = 60;

export type ServiceName = "admin" | "web" | "supplier";
export type ServiceIssuer = "matsrc-admin" | "matsrc-web" | "matsrc-supplier";

export interface ServiceUserIdentity {
  id?: string;
  email?: string | null;
  name?: string | null;
  role?: string | null;
  phone?: string | null;
  adminRoles?: string[] | null;
  mfaVerifiedAt?: number | null;
  stepUpVerifiedAt?: number | null;
}

export interface VerifiedServiceUser {
  userId: string;
  email: string;
  role: string;
  name?: string;
  phone?: string;
  serviceName: ServiceName;
  issuer: ServiceIssuer;
  adminRoles?: string[] | null;
  mfaVerifiedAt?: number | null;
  stepUpVerifiedAt?: number | null;
}

export const SERVICE_AUDIENCE = "matsrc-api";

export const BANNED_PLACEHOLDER_SECRETS = new Set([
  "your-secret-key",
  "matsrc-admin-dev-secret",
  "matsrc-admin-assertion-dev-secret",
  "matsrc-web-dev-secret",
  "matsrc-supplier-dev-secret",
  "dev-secret",
  "secret",
  "changeme",
]);

type ServiceDefinition = {
  issuer: ServiceIssuer;
  serviceSecretEnvKeys: readonly string[];
  assertionSecretEnvKeys: readonly string[];
  allowedRoles: readonly string[];
  defaultRole: string;
};

export const SERVICE_AUTH_DEFINITIONS: Record<ServiceName, ServiceDefinition> = {
  admin: {
    issuer: "matsrc-admin",
    serviceSecretEnvKeys: ["ADMIN_SERVICE_SECRET", "INTERNAL_SERVICE_KEY", "API_SERVICE_KEY"],
    assertionSecretEnvKeys: ["ADMIN_ASSERTION_SECRET", "IDENTITY_ASSERTION_SECRET"],
    allowedRoles: ["ADMIN", "SUPER_ADMIN"],
    defaultRole: "ADMIN",
  },
  web: {
    issuer: "matsrc-web",
    serviceSecretEnvKeys: ["WEB_SERVICE_SECRET", "INTERNAL_SERVICE_KEY", "API_SERVICE_KEY"],
    assertionSecretEnvKeys: ["WEB_ASSERTION_SECRET", "IDENTITY_ASSERTION_SECRET"],
    allowedRoles: ["BUILDER"],
    defaultRole: "BUILDER",
  },
  supplier: {
    issuer: "matsrc-supplier",
    serviceSecretEnvKeys: ["SUPPLIER_SERVICE_SECRET", "INTERNAL_SERVICE_KEY", "API_SERVICE_KEY"],
    assertionSecretEnvKeys: ["SUPPLIER_ASSERTION_SECRET", "IDENTITY_ASSERTION_SECRET"],
    allowedRoles: ["SUPPLIER"],
    defaultRole: "SUPPLIER",
  },
};

export function isProductionRuntime(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV === "production" || env.VERCEL_ENV === "production";
}

function shouldAllowSharedFallback(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.ALLOW_SHARED_SERVICE_SECRETS !== "false";
}

function resolveEnvSecret(
  keys: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  isolatedOnly = !shouldAllowSharedFallback(env)
): string | null {
  const candidates = isolatedOnly ? keys.slice(0, 1) : keys;
  for (const key of candidates) {
    const raw = env[key];
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (BANNED_PLACEHOLDER_SECRETS.has(trimmed)) continue;
    return trimmed;
  }
  return null;
}

export function getServiceKeySecret(service: ServiceName, env: NodeJS.ProcessEnv = process.env): string | null {
  return resolveEnvSecret(SERVICE_AUTH_DEFINITIONS[service].serviceSecretEnvKeys, env);
}

export function getServiceAssertionSecret(service: ServiceName, env: NodeJS.ProcessEnv = process.env): string | null {
  return resolveEnvSecret(SERVICE_AUTH_DEFINITIONS[service].assertionSecretEnvKeys, env);
}

export function getApiJwtSecret(env: NodeJS.ProcessEnv = process.env): string | null {
  return resolveEnvSecret(["NEXTAUTH_SECRET", "JWT_SECRET"], env);
}

/**
 * Validates that all required service-to-service and JWT secrets exist when
 * running in production, with zero hard-coded fallbacks.
 */
export function assertApiAuthSecretsConfigured(env: NodeJS.ProcessEnv = process.env): void {
  if (!isProductionRuntime(env)) {
    return;
  }

  const missing: string[] = [];

  if (!getApiJwtSecret(env)) {
    missing.push("NEXTAUTH_SECRET or JWT_SECRET");
  }

  for (const service of Object.keys(SERVICE_AUTH_DEFINITIONS) as ServiceName[]) {
    const def = SERVICE_AUTH_DEFINITIONS[service];
    if (!getServiceKeySecret(service, env)) {
      missing.push(def.serviceSecretEnvKeys.join(" or "));
    }
    if (!getServiceAssertionSecret(service, env)) {
      missing.push(def.assertionSecretEnvKeys.join(" or "));
    }
  }

  if (missing.length > 0) {
    throw new Error(
      `Refusing to start in production: missing required authentication secret(s): ${missing.join(", ")}`
    );
  }
}

export function constantTimeEqual(a: string, b: string): boolean {
  if (!a || !b) return false;
  const hashA = createHash("sha256").update(a, "utf8").digest();
  const hashB = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(hashA, hashB);
}

function base64urlEncode(input: string | Buffer): string {
  return Buffer.from(input).toString("base64url");
}

function normalizeAndValidateRole(service: ServiceName, rawRole?: string | null): string {
  const def = SERVICE_AUTH_DEFINITIONS[service];
  const candidate = (rawRole ?? def.defaultRole).trim().toUpperCase();
  if (!def.allowedRoles.includes(candidate)) {
    throw new Error(`Role "${candidate}" is not permitted for service "${service}"`);
  }
  return candidate;
}

export function signServiceUserAssertion(
  service: ServiceName,
  user: ServiceUserIdentity,
  options?: { expiresInSeconds?: number; secret?: string; nowSeconds?: number; env?: NodeJS.ProcessEnv }
): string {
  const env = options?.env ?? process.env;
  const secret = options?.secret?.trim() || getServiceAssertionSecret(service, env);
  if (!secret || BANNED_PLACEHOLDER_SECRETS.has(secret)) {
    throw new Error(`Missing identity assertion secret for service "${service}"`);
  }

  const email = user.email?.trim();
  const userId = (user.id || email || "").trim();
  if (!userId || !email) {
    throw new Error("User identity must have id and email to sign an assertion token");
  }

  const role = normalizeAndValidateRole(service, user.role);
  const now = options?.nowSeconds ?? Math.floor(Date.now() / 1000);
  const expiresIn = options?.expiresInSeconds ?? DEFAULT_SERVICE_ASSERTION_TTL_SECONDS;
  const def = SERVICE_AUTH_DEFINITIONS[service];

  const payload = {
    sub: userId,
    email,
    name: user.name ?? undefined,
    phone: user.phone ?? undefined,
    role,
    ...(service === "admin" && Array.isArray(user.adminRoles) && user.adminRoles.length > 0
      ? { adminRoles: user.adminRoles.map((r) => String(r).trim().toUpperCase()).filter(Boolean) }
      : {}),
    ...(service === "admin" && typeof user.mfaVerifiedAt === "number"
      ? { mfaVerifiedAt: user.mfaVerifiedAt }
      : {}),
    ...(service === "admin" && typeof user.stepUpVerifiedAt === "number"
      ? { stepUpVerifiedAt: user.stepUpVerifiedAt }
      : {}),
    jti: randomUUID(),
    iss: def.issuer,
    aud: SERVICE_AUDIENCE,
    iat: now,
    exp: now + expiresIn,
  };

  const header = { alg: "HS256", typ: "JWT" };
  const headerB64 = base64urlEncode(JSON.stringify(header));
  const payloadB64 = base64urlEncode(JSON.stringify(payload));
  const data = `${headerB64}.${payloadB64}`;
  const signature = createHmac("sha256", secret).update(data).digest("base64url");

  return `${data}.${signature}`;
}

export function buildServiceAuthHeaders(
  service: ServiceName,
  user: ServiceUserIdentity,
  options?: {
    serviceKey?: string;
    assertionSecret?: string;
    expiresInSeconds?: number;
    env?: NodeJS.ProcessEnv;
  }
): Record<string, string> {
  const env = options?.env ?? process.env;
  const serviceKey = options?.serviceKey?.trim() || getServiceKeySecret(service, env);
  if (!serviceKey || BANNED_PLACEHOLDER_SECRETS.has(serviceKey)) {
    throw new Error(`Missing service key secret for service "${service}"`);
  }

  const assertion = signServiceUserAssertion(service, user, {
    secret: options?.assertionSecret,
    expiresInSeconds: options?.expiresInSeconds,
    env,
  });

  const headers: Record<string, string> = {
    "X-Service-Name": service,
    "X-Service-Key": serviceKey,
    "X-User-Assertion": assertion,
  };

  const bypassSecret = env.VERCEL_AUTOMATION_BYPASS_SECRET?.trim();
  if (bypassSecret) {
    headers["x-vercel-protection-bypass"] = bypassSecret;
  }

  return headers;
}

type HeaderBag = Record<string, string | string[] | undefined>;

function readHeader(headers: HeaderBag | Headers, name: string): string | null {
  if (typeof (headers as Headers).get === "function") {
    const val = (headers as Headers).get(name);
    return val ? val.trim() || null : null;
  }

  const lower = name.toLowerCase();
  const bag = headers as HeaderBag;
  let raw = bag[lower] ?? bag[name];
  if (raw === undefined) {
    for (const key of Object.keys(bag)) {
      if (key.toLowerCase() === lower) {
        raw = bag[key];
        break;
      }
    }
  }
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed || null;
}

export type VerifyServiceRequestResult =
  | { ok: true; user: VerifiedServiceUser }
  | { ok: false; reason: string };

export type VerifyServiceRequestWithJtiResult =
  | { ok: true; user: VerifiedServiceUser; jti: string; exp: number }
  | { ok: false; reason: string };

/**
 * Verifies an inbound request to the NestJS API and returns the verified user + replay `jti` metadata.
 */
export function verifyServiceRequestHeadersWithJti(
  headers: HeaderBag | Headers,
  options?: { nowSeconds?: number; env?: NodeJS.ProcessEnv }
): VerifyServiceRequestWithJtiResult {
  const env = options?.env ?? process.env;
  const providedKey = readHeader(headers, "x-service-key");
  if (!providedKey) {
    return { ok: false, reason: "Missing X-Service-Key" };
  }

  const assertionToken = readHeader(headers, "x-user-assertion");
  if (!assertionToken) {
    return { ok: false, reason: "Missing X-User-Assertion" };
  }

  const declaredService = readHeader(headers, "x-service-name");
  let candidateServices: ServiceName[];
  if (declaredService) {
    if (declaredService !== "admin" && declaredService !== "web" && declaredService !== "supplier") {
      return { ok: false, reason: "Unknown X-Service-Name" };
    }
    candidateServices = [declaredService];
  } else {
    candidateServices = ["admin", "web", "supplier"];
  }

  // Evaluate every candidate in full so timing does not reveal which slot matched.
  const matchedServices: ServiceName[] = [];
  let anyServiceSecretConfigured = false;
  for (const service of candidateServices) {
    const expectedKey = getServiceKeySecret(service, env);
    if (expectedKey) {
      anyServiceSecretConfigured = true;
    }
    if (expectedKey && constantTimeEqual(providedKey, expectedKey)) {
      matchedServices.push(service);
    }
  }

  if (!anyServiceSecretConfigured) {
    return { ok: false, reason: "Service key authentication is not configured" };
  }

  if (matchedServices.length === 0) {
    return { ok: false, reason: "Invalid X-Service-Key" };
  }

  const parts = assertionToken.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    return { ok: false, reason: "Malformed identity assertion token" };
  }
  const [headerB64, payloadB64, providedSig] = parts;

  let parsedHeader: Record<string, unknown>;
  let parsedPayload: Record<string, unknown>;
  try {
    parsedHeader = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8"));
    parsedPayload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
  } catch {
    return { ok: false, reason: "Unparseable identity assertion token" };
  }

  if (parsedHeader.alg !== "HS256" || (parsedHeader.typ !== undefined && parsedHeader.typ !== "JWT")) {
    return { ok: false, reason: "Unsupported identity assertion algorithm" };
  }

  const nowSeconds = options?.nowSeconds ?? Math.floor(Date.now() / 1000);
  const data = `${headerB64}.${payloadB64}`;

  // When multiple services share the same key, narrow to the matching issuer AFTER
  // verifying the signature against that service's assertion secret.
  let verifiedService: ServiceName | null = null;
  for (const service of matchedServices) {
    const def = SERVICE_AUTH_DEFINITIONS[service];
    const assertionSecret = getServiceAssertionSecret(service, env);
    if (!assertionSecret) continue;
    const expectedSig = createHmac("sha256", assertionSecret).update(data).digest("base64url");
    if (constantTimeEqual(providedSig, expectedSig) && parsedPayload.iss === def.issuer) {
      verifiedService = service;
      break;
    }
  }

  if (!verifiedService) {
    return { ok: false, reason: "Invalid identity assertion signature or issuer" };
  }

  const def = SERVICE_AUTH_DEFINITIONS[verifiedService];

  if (parsedPayload.aud !== SERVICE_AUDIENCE) {
    return { ok: false, reason: "Invalid identity assertion audience" };
  }

  if (typeof parsedPayload.exp !== "number" || !Number.isFinite(parsedPayload.exp)) {
    return { ok: false, reason: "Missing identity assertion expiration" };
  }

  if (nowSeconds >= parsedPayload.exp) {
    return { ok: false, reason: "Identity assertion token has expired" };
  }

  if (
    parsedPayload.iat !== undefined &&
    (typeof parsedPayload.iat !== "number" || !Number.isFinite(parsedPayload.iat) || parsedPayload.iat > nowSeconds + 60)
  ) {
    return { ok: false, reason: "Invalid identity assertion issued-at claim" };
  }

  const sub = typeof parsedPayload.sub === "string" ? parsedPayload.sub.trim() : "";
  const email = typeof parsedPayload.email === "string" ? parsedPayload.email.trim() : "";
  const role = typeof parsedPayload.role === "string" ? parsedPayload.role.trim() : "";
  const jti = typeof parsedPayload.jti === "string" ? parsedPayload.jti.trim() : "";

  if (!sub || !email) {
    return { ok: false, reason: "Missing user identity claims in assertion" };
  }

  if (jti.length < 8) {
    return { ok: false, reason: "Missing identity assertion jti" };
  }

  if (!def.allowedRoles.includes(role)) {
    return { ok: false, reason: "Role not permitted for asserting service" };
  }

  return {
    ok: true,
    jti,
    exp: parsedPayload.exp,
    user: {
      userId: sub,
      email,
      role,
      name: typeof parsedPayload.name === "string" ? parsedPayload.name : undefined,
      phone: typeof parsedPayload.phone === "string" ? parsedPayload.phone : undefined,
      serviceName: verifiedService,
      issuer: def.issuer,
      adminRoles:
        verifiedService === "admin" && Array.isArray(parsedPayload.adminRoles)
          ? parsedPayload.adminRoles.map((r) => String(r).trim().toUpperCase()).filter(Boolean)
          : null,
      mfaVerifiedAt:
        verifiedService === "admin" && typeof parsedPayload.mfaVerifiedAt === "number"
          ? parsedPayload.mfaVerifiedAt
          : null,
      stepUpVerifiedAt:
        verifiedService === "admin" && typeof parsedPayload.stepUpVerifiedAt === "number"
          ? parsedPayload.stepUpVerifiedAt
          : null,
    },
  };
}

/**
 * Verifies an inbound request to the NestJS API:
 *  1. Requires a valid X-Service-Key matched in constant time.
 *  2. Verifies the signed HS256 X-User-Assertion (signature, iss, aud, exp, jti, role).
 *  3. Completely ignores X-User-* headers and unverified Authorization Bearer tokens.
 */
export function verifyServiceRequestHeaders(
  headers: HeaderBag | Headers,
  options?: { nowSeconds?: number; env?: NodeJS.ProcessEnv }
): VerifyServiceRequestResult {
  const res = verifyServiceRequestHeadersWithJti(headers, options);
  if (!res.ok) return res;
  return { ok: true, user: res.user };
}
