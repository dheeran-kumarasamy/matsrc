import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPublicKey,
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
  verify,
} from "crypto";
import { promisify } from "util";

const scrypt = promisify(scryptCallback);
const PASSWORD_KEY_LEN = 64;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const derived = (await scrypt(password, salt, PASSWORD_KEY_LEN)) as Buffer;
  return `${salt}:${derived.toString("hex")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt, hashHex] = stored.split(":");
  if (!salt || !hashHex) return false;
  const derived = (await scrypt(password, salt, PASSWORD_KEY_LEN)) as Buffer;
  const storedBuf = Buffer.from(hashHex, "hex");
  if (storedBuf.length !== derived.length) return false;
  return timingSafeEqual(storedBuf, derived);
}

// ---------------------------------------------------------------------------
// Strong password policy & HIBP k-anonymity check
// ---------------------------------------------------------------------------

export type PasswordValidationResult = {
  valid: boolean;
  reason?: string;
};

export type BreachedPasswordCheckResult = {
  safe: boolean;
  breached?: boolean;
  count?: number;
  skippedRemoteCheck?: boolean;
  reason?: string;
};

const COMMON_WEAK_PASSWORDS = new Set([
  "password123456",
  "admin123456789",
  "buildohub12345",
  "buildohub@2026",
  "qwerty12345678",
  "letmein1234567",
  "welcome1234567",
  "changeme123456",
  "12345678901234",
]);

export function validateStrongPassword(
  password: string,
  context?: { email?: string | null; name?: string | null }
): PasswordValidationResult {
  if (!password || password.length < 14) {
    return { valid: false, reason: "Password must be at least 14 characters long" };
  }
  if (password.length > 128) {
    return { valid: false, reason: "Password must not exceed 128 characters" };
  }

  let classes = 0;
  if (/[a-z]/.test(password)) classes += 1;
  if (/[A-Z]/.test(password)) classes += 1;
  if (/\d/.test(password)) classes += 1;
  if (/[^a-zA-Z0-9]/.test(password)) classes += 1;
  if (classes < 3) {
    return {
      valid: false,
      reason: "Password must contain at least 3 of: lowercase, uppercase, digits, and symbols",
    };
  }

  const lower = password.toLowerCase();
  if (COMMON_WEAK_PASSWORDS.has(lower)) {
    return { valid: false, reason: "Password is too common" };
  }

  const localEmail = (context?.email || "").split("@")[0]?.toLowerCase() ?? "";
  if (localEmail.length >= 4 && lower.includes(localEmail)) {
    return { valid: false, reason: "Password must not contain your email address" };
  }

  const normalizedName = (context?.name || "").trim().toLowerCase();
  if (normalizedName.length >= 4 && lower.includes(normalizedName)) {
    return { valid: false, reason: "Password must not contain your name" };
  }

  return { valid: true };
}

export async function checkBreachedPassword(
  password: string,
  fetchImpl: typeof fetch = fetch
): Promise<BreachedPasswordCheckResult> {
  const sha1 = createHash("sha1").update(password, "utf8").digest("hex").toUpperCase();
  const prefix = sha1.slice(0, 5);
  const suffix = sha1.slice(5);

  try {
    const response = await fetchImpl(`https://api.pwnedpasswords.com/range/${prefix}`, {
      headers: {
        "Add-Padding": "true",
        "User-Agent": "Buildohub-Admin-PasswordPolicy",
      },
      signal: AbortSignal.timeout(2500),
      cache: "no-store",
    });

    if (!response.ok) {
      return { safe: true, skippedRemoteCheck: true };
    }

    const text = await response.text();
    for (const line of text.split(/\r?\n/)) {
      const [candidateSuffix, countStr] = line.trim().split(":");
      if (candidateSuffix?.toUpperCase() === suffix) {
        const count = Number(countStr || "0");
        if (count > 0) {
          return {
            safe: false,
            breached: true,
            count,
            reason: "This password has appeared in a public data breach. Please choose a unique password.",
          };
        }
      }
    }

    return { safe: true, breached: false };
  } catch {
    return { safe: true, skippedRemoteCheck: true };
  }
}

// ---------------------------------------------------------------------------
// AES-256-GCM TOTP Secret Encryption, RFC 6238 TOTP & Recovery Codes
// ---------------------------------------------------------------------------

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const TOTP_STEP_SECONDS = 30;
const TOTP_DIGITS = 6;
const ENCRYPTED_PREFIX = "v1";

export type RecoveryCodeRecord = {
  id: string;
  hash: string;
  usedAt: string | null;
};

function isProductionEnv(env: NodeJS.ProcessEnv): boolean {
  return env.VERCEL_ENV === "production" || (env.NODE_ENV === "production" && env.VERCEL_ENV !== "preview");
}

function parseKeyMaterial(raw: string): Buffer | null {
  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }
  const b64 = Buffer.from(trimmed, "base64");
  if (b64.length === 32) {
    return b64;
  }
  return null;
}

export function getMfaEncryptionKey(env: NodeJS.ProcessEnv = process.env): Buffer {
  const configured = env.ADMIN_MFA_ENCRYPTION_KEY?.trim();
  if (configured) {
    const parsed = parseKeyMaterial(configured);
    if (parsed) return parsed;
    if (isProductionEnv(env)) {
      throw new Error("ADMIN_MFA_ENCRYPTION_KEY must be 32 bytes (64 hex chars or base64)");
    }
    return createHash("sha256").update(configured, "utf8").digest();
  }

  if (isProductionEnv(env)) {
    throw new Error("ADMIN_MFA_ENCRYPTION_KEY is required in production");
  }

  const fallbackSeed = env.NEXTAUTH_SECRET || env.AUTH_SECRET || "matsrc-admin-dev-mfa-key";
  return createHash("sha256").update(fallbackSeed, "utf8").digest();
}

export function encryptMfaSecret(plaintext: string, env: NodeJS.ProcessEnv = process.env): string {
  const key = getMfaEncryptionKey(env);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENCRYPTED_PREFIX}.${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
}

export function decryptMfaSecret(payload: string, env: NodeJS.ProcessEnv = process.env): string {
  const parts = payload.split(".");
  if (parts.length !== 4 || parts[0] !== ENCRYPTED_PREFIX) {
    throw new Error("Invalid encrypted MFA secret format");
  }
  const [, ivB64, tagB64, dataB64] = parts;
  const key = getMfaEncryptionKey(env);
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64url"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
  const decrypted = Buffer.concat([decipher.update(Buffer.from(dataB64, "base64url")), decipher.final()]);
  return decrypted.toString("utf8");
}

export function base32Encode(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = "";
  for (let i = 0; i < buffer.length; i += 1) {
    value = (value << 8) | buffer[i];
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function base32Decode(input: string): Buffer {
  const normalized = input.replace(/=+$/g, "").replace(/\s+/g, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];

  for (let i = 0; i < normalized.length; i += 1) {
    const idx = BASE32_ALPHABET.indexOf(normalized[i]);
    if (idx === -1) {
      throw new Error("Invalid Base32 character in TOTP secret");
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateTotpSecret(byteLength = 20): string {
  return base32Encode(randomBytes(byteLength));
}

export function buildTotpOtpAuthUri(params: {
  secret: string;
  email: string;
  issuer?: string;
}): string {
  const issuer = (params.issuer ?? "Buildohub Admin").trim();
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(params.email.trim().toLowerCase())}`;
  const query = new URLSearchParams({
    secret: params.secret,
    issuer,
    algorithm: "SHA1",
    digits: String(TOTP_DIGITS),
    period: String(TOTP_STEP_SECONDS),
  });
  return `otpauth://totp/${label}?${query.toString()}`;
}

export function computeTotpCode(secret: string, stepCounter: number, digits = TOTP_DIGITS): string {
  const key = base32Decode(secret);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(stepCounter));
  const hmac = createHmac("sha1", key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  const mod = 10 ** digits;
  return String(binary % mod).padStart(digits, "0");
}

function constantTimeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function verifyTotpCode(params: {
  secret: string;
  code: string;
  nowMs?: number;
  lastStepUsed?: number | null;
  windowSteps?: number;
}): { ok: true; step: number } | { ok: false; reason: string } {
  const normalizedCode = params.code.replace(/[\s-]+/g, "").trim();
  if (!/^\d{6}$/.test(normalizedCode)) {
    return { ok: false, reason: "Verification code must be 6 digits" };
  }

  const nowMs = params.nowMs ?? Date.now();
  const currentStep = Math.floor(nowMs / 1000 / TOTP_STEP_SECONDS);
  const windowSteps = params.windowSteps ?? 1;

  for (let delta = -windowSteps; delta <= windowSteps; delta += 1) {
    const candidateStep = currentStep + delta;
    if (candidateStep < 0) continue;
    const expected = computeTotpCode(params.secret, candidateStep);
    if (constantTimeStringEqual(normalizedCode, expected)) {
      if (typeof params.lastStepUsed === "number" && candidateStep <= params.lastStepUsed) {
        return { ok: false, reason: "TOTP code already used; wait for the next 30-second code" };
      }
      return { ok: true, step: candidateStep };
    }
  }

  return { ok: false, reason: "Invalid verification code" };
}

function hashRecoveryCode(code: string, saltHex: string): string {
  const normalized = code.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
  return createHmac("sha256", Buffer.from(saltHex, "hex")).update(normalized, "utf8").digest("hex");
}

export function generateRecoveryCodes(count = 10): {
  plainCodes: string[];
  hashedRecords: RecoveryCodeRecord[];
} {
  const plainCodes: string[] = [];
  const hashedRecords: RecoveryCodeRecord[] = [];
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

  for (let i = 0; i < count; i += 1) {
    const bytes = randomBytes(12);
    let raw = "";
    for (let j = 0; j < 12; j += 1) {
      raw += alphabet[bytes[j] % alphabet.length];
    }
    const formatted = `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
    const saltHex = randomBytes(16).toString("hex");
    plainCodes.push(formatted);
    hashedRecords.push({
      id: `${saltHex}`,
      hash: hashRecoveryCode(formatted, saltHex),
      usedAt: null,
    });
  }

  return { plainCodes, hashedRecords };
}

export function consumeRecoveryCode(
  records: RecoveryCodeRecord[],
  inputCode: string,
  now = new Date()
): { ok: true; updatedRecords: RecoveryCodeRecord[] } | { ok: false } {
  const normalized = inputCode.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
  if (normalized.length < 8) return { ok: false };

  let matchedIndex = -1;
  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i];
    if (!rec || rec.usedAt) continue;
    const candidateHash = hashRecoveryCode(normalized, rec.id);
    if (constantTimeStringEqual(candidateHash, rec.hash)) {
      matchedIndex = i;
    }
  }

  if (matchedIndex === -1) return { ok: false };

  const updatedRecords = records.map((rec, idx) =>
    idx === matchedIndex ? { ...rec, usedAt: now.toISOString() } : rec
  );
  return { ok: true, updatedRecords };
}

// ---------------------------------------------------------------------------
// FIDO2 / WebAuthn Passkey Verification
// ---------------------------------------------------------------------------

export const SUPPORTED_WEBAUTHN_ALGORITHMS = [-7, -257, -8] as const;

export type WebAuthnConfig = {
  rpId: string;
  rpName: string;
  origins: string[];
};

export type StoredPasskey = {
  id: string;
  credentialId: string;
  publicKey: string;
  algorithm: number;
  counter: number;
  transports?: string[];
};

export function getWebAuthnConfig(
  headers?: { get?: (name: string) => string | null } | null,
  env: NodeJS.ProcessEnv = process.env
): WebAuthnConfig {
  const configuredOrigin = env.ADMIN_WEBAUTHN_ORIGIN?.trim() || env.NEXTAUTH_URL?.trim();
  const isProd = env.VERCEL_ENV === "production" || (env.NODE_ENV === "production" && env.VERCEL_ENV !== "preview");

  const origins = new Set<string>();
  if (configuredOrigin) {
    origins.add(configuredOrigin.replace(/\/+$/, ""));
  }
  if (!isProd && headers?.get) {
    const host = (headers.get("x-forwarded-host") || headers.get("host") || "").trim();
    const proto = (headers.get("x-forwarded-proto") || (host.startsWith("localhost") ? "http" : "https")).trim();
    if (host) {
      origins.add(`${proto}://${host}`);
    }
  }
  if (origins.size === 0) {
    origins.add(isProd ? "https://admin.buildohub.in" : "http://localhost:3002");
  }

  let rpId = env.ADMIN_WEBAUTHN_RP_ID?.trim();
  if (!rpId) {
    const firstOrigin = [...origins][0];
    rpId = new URL(firstOrigin).hostname;
  }

  return {
    rpId,
    rpName: "Buildohub Admin",
    origins: [...origins],
  };
}

export function generateWebAuthnChallenge(): string {
  return randomBytes(32).toString("base64url");
}

function decodeCborValue(buf: Buffer, offset = 0): { value: any; nextOffset: number } {
  if (offset >= buf.length) {
    throw new Error("Unexpected end of CBOR input");
  }
  const initial = buf[offset];
  const majorType = initial >> 5;
  const additional = initial & 0x1f;
  let pos = offset + 1;

  const readUint = (info: number): number => {
    if (info < 24) return info;
    if (info === 24) {
      const val = buf[pos];
      pos += 1;
      return val;
    }
    if (info === 25) {
      const val = buf.readUInt16BE(pos);
      pos += 2;
      return val;
    }
    if (info === 26) {
      const val = buf.readUInt32BE(pos);
      pos += 4;
      return val;
    }
    throw new Error(`Unsupported CBOR integer length: ${info}`);
  };

  if (majorType === 0) {
    return { value: readUint(additional), nextOffset: pos };
  }
  if (majorType === 1) {
    return { value: -1 - readUint(additional), nextOffset: pos };
  }
  if (majorType === 2) {
    const len = readUint(additional);
    const slice = buf.subarray(pos, pos + len);
    if (slice.length !== len) throw new Error("Truncated CBOR byte string");
    return { value: Buffer.from(slice), nextOffset: pos + len };
  }
  if (majorType === 3) {
    const len = readUint(additional);
    const slice = buf.subarray(pos, pos + len);
    if (slice.length !== len) throw new Error("Truncated CBOR text string");
    return { value: slice.toString("utf8"), nextOffset: pos + len };
  }
  if (majorType === 4) {
    const len = readUint(additional);
    const arr: any[] = [];
    for (let i = 0; i < len; i += 1) {
      const item = decodeCborValue(buf, pos);
      arr.push(item.value);
      pos = item.nextOffset;
    }
    return { value: arr, nextOffset: pos };
  }
  if (majorType === 5) {
    const len = readUint(additional);
    const map = new Map<any, any>();
    for (let i = 0; i < len; i += 1) {
      const k = decodeCborValue(buf, pos);
      const v = decodeCborValue(buf, k.nextOffset);
      map.set(k.value, v.value);
      pos = v.nextOffset;
    }
    return { value: map, nextOffset: pos };
  }
  if (majorType === 7) {
    if (additional === 20) return { value: false, nextOffset: pos };
    if (additional === 21) return { value: true, nextOffset: pos };
    if (additional === 22) return { value: null, nextOffset: pos };
  }

  throw new Error(`Unsupported CBOR type: ${majorType}`);
}

function coseKeyToSpkiBase64Url(coseMap: Map<any, any>): { spkiBase64Url: string; algorithm: number } {
  const kty = coseMap.get(1);
  const alg = coseMap.get(3);

  if (kty === 2 && alg === -7) {
    const crv = coseMap.get(-1);
    const x: Buffer | undefined = coseMap.get(-2);
    const y: Buffer | undefined = coseMap.get(-3);
    if (crv !== 1 || !Buffer.isBuffer(x) || !Buffer.isBuffer(y)) {
      throw new Error("Unsupported EC2 COSE key parameters");
    }
    const keyObj = createPublicKey({
      key: { kty: "EC", crv: "P-256", x: x.toString("base64url"), y: y.toString("base64url") },
      format: "jwk",
    });
    const spki = keyObj.export({ type: "spki", format: "der" }) as Buffer;
    return { spkiBase64Url: spki.toString("base64url"), algorithm: -7 };
  }

  if (kty === 3 && alg === -257) {
    const n: Buffer | undefined = coseMap.get(-1);
    const e: Buffer | undefined = coseMap.get(-2);
    if (!Buffer.isBuffer(n) || !Buffer.isBuffer(e)) {
      throw new Error("Invalid RSA COSE key parameters");
    }
    const keyObj = createPublicKey({
      key: { kty: "RSA", n: n.toString("base64url"), e: e.toString("base64url") },
      format: "jwk",
    });
    const spki = keyObj.export({ type: "spki", format: "der" }) as Buffer;
    return { spkiBase64Url: spki.toString("base64url"), algorithm: -257 };
  }

  if (kty === 1 && alg === -8) {
    const crv = coseMap.get(-1);
    const x: Buffer | undefined = coseMap.get(-2);
    if (crv !== 6 || !Buffer.isBuffer(x)) {
      throw new Error("Unsupported OKP COSE key parameters");
    }
    const keyObj = createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: x.toString("base64url") },
      format: "jwk",
    });
    const spki = keyObj.export({ type: "spki", format: "der" }) as Buffer;
    return { spkiBase64Url: spki.toString("base64url"), algorithm: -8 };
  }

  throw new Error(`Unsupported WebAuthn COSE algorithm: kty=${kty}, alg=${alg}`);
}

function parseClientDataAndValidate(params: {
  clientDataJSONB64u: string;
  expectedType: "webauthn.create" | "webauthn.get";
  expectedChallenge: string;
  expectedOrigins: string[];
}): Buffer {
  const clientDataBuf = Buffer.from(params.clientDataJSONB64u, "base64url");
  const parsed = JSON.parse(clientDataBuf.toString("utf8")) as {
    type?: string;
    challenge?: string;
    origin?: string;
  };

  if (parsed.type !== params.expectedType) {
    throw new Error(`Invalid WebAuthn clientData type: ${parsed.type ?? "missing"}`);
  }

  const chalA = Buffer.from(parsed.challenge ?? "", "utf8");
  const chalB = Buffer.from(params.expectedChallenge, "utf8");
  if (chalA.length === 0 || chalA.length !== chalB.length || !timingSafeEqual(chalA, chalB)) {
    throw new Error("WebAuthn challenge mismatch");
  }

  const origin = (parsed.origin ?? "").replace(/\/+$/, "");
  if (!params.expectedOrigins.includes(origin)) {
    throw new Error(`Unexpected WebAuthn origin: ${origin}`);
  }

  return createHash("sha256").update(clientDataBuf).digest();
}

function validateRpAndFlags(authData: Buffer, rpId: string, requireUserVerification: boolean) {
  if (authData.length < 37) {
    throw new Error("Malformed WebAuthn authenticatorData");
  }
  const expectedRpHash = createHash("sha256").update(rpId, "utf8").digest();
  const rpHash = authData.subarray(0, 32);
  if (!timingSafeEqual(rpHash, expectedRpHash)) {
    throw new Error("WebAuthn RP ID hash mismatch");
  }
  const flags = authData[32];
  const userPresent = (flags & 0x01) !== 0;
  const userVerified = (flags & 0x04) !== 0;
  if (!userPresent) {
    throw new Error("WebAuthn User Present flag missing");
  }
  if (requireUserVerification && !userVerified) {
    throw new Error("WebAuthn User Verification flag missing");
  }
  const signCount = authData.readUInt32BE(33);
  return { flags, signCount };
}

export function buildRegistrationOptions(params: {
  userId: string;
  userEmail: string;
  userName?: string | null;
  challenge: string;
  config: WebAuthnConfig;
  excludeCredentialIds?: string[];
}) {
  return {
    challenge: params.challenge,
    rp: { id: params.config.rpId, name: params.config.rpName },
    user: {
      id: Buffer.from(params.userId, "utf8").toString("base64url"),
      name: params.userEmail,
      displayName: params.userName || params.userEmail,
    },
    pubKeyCredParams: [
      { type: "public-key", alg: -7 },
      { type: "public-key", alg: -257 },
      { type: "public-key", alg: -8 },
    ],
    timeout: 60_000,
    attestation: "none",
    authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
    excludeCredentials: (params.excludeCredentialIds ?? []).map((id) => ({ id, type: "public-key" })),
  };
}

export function verifyRegistrationResponse(params: {
  credential: {
    id: string;
    response: {
      clientDataJSON: string;
      attestationObject: string;
      transports?: string[];
    };
  };
  expectedChallenge: string;
  config: WebAuthnConfig;
}): {
  credentialId: string;
  publicKey: string;
  algorithm: number;
  counter: number;
  transports: string[];
} {
  parseClientDataAndValidate({
    clientDataJSONB64u: params.credential.response.clientDataJSON,
    expectedType: "webauthn.create",
    expectedChallenge: params.expectedChallenge,
    expectedOrigins: params.config.origins,
  });

  const attObjBuf = Buffer.from(params.credential.response.attestationObject, "base64url");
  const decoded = decodeCborValue(attObjBuf, 0).value;
  if (!(decoded instanceof Map)) {
    throw new Error("Invalid WebAuthn attestationObject");
  }
  const authData: Buffer | undefined = decoded.get("authData");
  if (!Buffer.isBuffer(authData)) {
    throw new Error("Missing authData in attestationObject");
  }

  const { flags, signCount } = validateRpAndFlags(authData, params.config.rpId, true);
  if ((flags & 0x40) === 0 || authData.length < 55) {
    throw new Error("Missing attested credential data in WebAuthn registration");
  }

  const credIdLen = authData.readUInt16BE(53);
  const credIdEnd = 55 + credIdLen;
  if (authData.length <= credIdEnd) {
    throw new Error("Truncated WebAuthn credentialId");
  }

  const rawCredId = authData.subarray(55, credIdEnd).toString("base64url");
  const coseMap = decodeCborValue(authData.subarray(credIdEnd), 0).value;
  if (!(coseMap instanceof Map)) {
    throw new Error("Malformed COSE public key");
  }

  const { spkiBase64Url, algorithm } = coseKeyToSpkiBase64Url(coseMap);
  return {
    credentialId: rawCredId,
    publicKey: spkiBase64Url,
    algorithm,
    counter: signCount,
    transports: Array.isArray(params.credential.response.transports)
      ? params.credential.response.transports.map(String).slice(0, 8)
      : [],
  };
}

export function buildAuthenticationOptions(params: {
  challenge: string;
  config: WebAuthnConfig;
  allowCredentials: { credentialId: string; transports?: string[] }[];
}) {
  return {
    challenge: params.challenge,
    timeout: 60_000,
    rpId: params.config.rpId,
    userVerification: "required",
    allowCredentials: params.allowCredentials.map((cred) => ({
      id: cred.credentialId,
      type: "public-key",
      ...(cred.transports && cred.transports.length > 0 ? { transports: cred.transports } : {}),
    })),
  };
}

export function verifyAuthenticationResponse(params: {
  credential: {
    id: string;
    response: {
      clientDataJSON: string;
      authenticatorData: string;
      signature: string;
    };
  };
  passkey: StoredPasskey;
  expectedChallenge: string;
  config: WebAuthnConfig;
}): { newCounter: number } {
  const clientDataHash = parseClientDataAndValidate({
    clientDataJSONB64u: params.credential.response.clientDataJSON,
    expectedType: "webauthn.get",
    expectedChallenge: params.expectedChallenge,
    expectedOrigins: params.config.origins,
  });

  const authData = Buffer.from(params.credential.response.authenticatorData, "base64url");
  const { signCount } = validateRpAndFlags(authData, params.config.rpId, true);

  if (params.passkey.counter > 0 && signCount <= params.passkey.counter) {
    throw new Error("WebAuthn authenticator counter regression detected");
  }

  const signedData = Buffer.concat([authData, clientDataHash]);
  const signature = Buffer.from(params.credential.response.signature, "base64url");
  const keyObj = createPublicKey({
    key: Buffer.from(params.passkey.publicKey, "base64url"),
    format: "der",
    type: "spki",
  });

  let ok = false;
  if (params.passkey.algorithm === -8) {
    ok = verify(null, signedData, keyObj, signature);
  } else if (params.passkey.algorithm === -7 || params.passkey.algorithm === -257) {
    ok = verify("sha256", signedData, keyObj, signature);
  } else {
    throw new Error(`Unsupported WebAuthn algorithm: ${params.passkey.algorithm}`);
  }

  if (!ok) {
    throw new Error("Invalid WebAuthn signature");
  }

  return { newCounter: signCount };
}

