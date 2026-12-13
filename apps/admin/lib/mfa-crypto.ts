import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "crypto";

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

