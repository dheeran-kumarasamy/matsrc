import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { describe, it } from "node:test";
import {
  base32Decode,
  base32Encode,
  buildTotpOtpAuthUri,
  computeTotpCode,
  consumeRecoveryCode,
  decryptMfaSecret,
  encryptMfaSecret,
  generateRecoveryCodes,
  generateTotpSecret,
  verifyTotpCode,
} from "./mfa-crypto";
import { checkBreachedPassword, validateStrongPassword } from "./password-policy";
import {
  buildAuthenticationOptions,
  buildRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "./webauthn";

function encodeCborBytes(bytes: Buffer): Buffer {
  const len = bytes.length;
  if (len < 24) return Buffer.concat([Buffer.from([0x40 | len]), bytes]);
  if (len < 256) return Buffer.concat([Buffer.from([0x58, len]), bytes]);
  const hdr = Buffer.alloc(3);
  hdr[0] = 0x59;
  hdr.writeUInt16BE(len, 1);
  return Buffer.concat([hdr, bytes]);
}

function encodeCborText(text: string): Buffer {
  const buf = Buffer.from(text, "utf8");
  const len = buf.length;
  if (len < 24) return Buffer.concat([Buffer.from([0x60 | len]), buf]);
  return Buffer.concat([Buffer.from([0x78, len]), buf]);
}

function encodeCborInt(val: number): Buffer {
  if (val >= 0) {
    if (val < 24) return Buffer.from([val]);
    return Buffer.from([0x18, val]);
  }
  const n = -1 - val;
  if (n < 24) return Buffer.from([0x20 | n]);
  return Buffer.from([0x38, n]);
}

describe("mfa-crypto, password policy, and WebAuthn", () => {
  it("encrypts and decrypts TOTP secrets with AES-256-GCM and fails closed in prod without key", () => {
    const devSecret = generateTotpSecret();
    const envWithKey = {
      NODE_ENV: "production",
      VERCEL_ENV: "production",
      ADMIN_MFA_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    } as NodeJS.ProcessEnv;

    const encrypted = encryptMfaSecret(devSecret, envWithKey);
    assert.ok(encrypted.startsWith("v1."));
    assert.equal(decryptMfaSecret(encrypted, envWithKey), devSecret);

    assert.throws(() =>
      encryptMfaSecret(devSecret, { NODE_ENV: "production", VERCEL_ENV: "production" } as NodeJS.ProcessEnv)
    );
  });

  it("matches RFC 6238 SHA-1 TOTP test vector and blocks step replay", () => {
    // RFC 6238 ASCII secret "12345678901234567890"
    const secret = base32Encode(Buffer.from("12345678901234567890", "ascii"));
    assert.equal(base32Decode(secret).toString("ascii"), "12345678901234567890");

    // Timestamp 59s -> counter step 1 -> RFC 6238 SHA1 8-digit 94287082 -> 6-digit 287082
    const step = 1;
    const expected6 = computeTotpCode(secret, step);
    assert.equal(expected6, "287082");

    const ok = verifyTotpCode({ secret, code: expected6, nowMs: 59_000, lastStepUsed: null });
    assert.deepEqual(ok, { ok: true, step: 1 });

    // Replaying same step or earlier step must fail
    const replayed = verifyTotpCode({ secret, code: expected6, nowMs: 59_000, lastStepUsed: 1 });
    assert.equal(replayed.ok, false);

    const uri = buildTotpOtpAuthUri({ secret, email: "Admin@Buildohub.in" });
    assert.ok(uri.startsWith("otpauth://totp/Buildohub%20Admin:admin%40buildohub.in"));
  });

  it("issues single-use recovery codes and rejects reuse", () => {
    const { plainCodes, hashedRecords } = generateRecoveryCodes(5);
    assert.equal(plainCodes.length, 5);
    assert.equal(hashedRecords.length, 5);

    const first = consumeRecoveryCode(hashedRecords, plainCodes[2]);
    assert.equal(first.ok, true);
    if (!first.ok) return;

    const replay = consumeRecoveryCode(first.updatedRecords, plainCodes[2]);
    assert.equal(replay.ok, false);
  });

  it("enforces strong password rules and HIBP k-anonymity checks", async () => {
    assert.equal(validateStrongPassword("short123!").valid, false);
    assert.equal(
      validateStrongPassword("alice.sharma@2026!", { email: "alice.sharma@buildohub.in" }).valid,
      false
    );
    assert.equal(
      validateStrongPassword("V3ryStrong#AdminPassphrase99", { email: "ops@buildohub.in", name: "Ops User" }).valid,
      true
    );

    const targetPwd = "Compl3x#AdminSecret2026!";
    const sha1Suffix = createHash("sha1").update(targetPwd).digest("hex").toUpperCase().slice(5);
    const mockFetch: typeof fetch = async () =>
      new Response(`${sha1Suffix}:42\nOTHER000:1\n`, { status: 200 });

    const breached = await checkBreachedPassword(targetPwd, mockFetch);
    assert.equal(breached.safe, false);
    assert.equal(breached.breached, true);
    assert.equal(breached.count, 42);
  });

  it("verifies ES256 WebAuthn registration and assertion end-to-end", () => {
    const config = {
      rpId: "admin.buildohub.in",
      rpName: "Buildohub Admin",
      origins: ["https://admin.buildohub.in"],
    };
    const regChallenge = "reg-challenge-base64url";
    const regOpts = buildRegistrationOptions({
      userId: "user-1",
      userEmail: "ops@buildohub.in",
      userName: "Ops Admin",
      challenge: regChallenge,
      config,
    });
    assert.equal(regOpts.rp.id, "admin.buildohub.in");

    // Generate P-256 keypair and build COSE key + attestationObject
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
    const xBuf = Buffer.from(jwk.x, "base64url");
    const yBuf = Buffer.from(jwk.y, "base64url");

    const coseKey = Buffer.concat([
      Buffer.from([0xa5]), // map(5)
      encodeCborInt(1),
      encodeCborInt(2), // EC2
      encodeCborInt(3),
      encodeCborInt(-7), // ES256
      encodeCborInt(-1),
      encodeCborInt(1), // P-256
      encodeCborInt(-2),
      encodeCborBytes(xBuf),
      encodeCborInt(-3),
      encodeCborBytes(yBuf),
    ]);

    const rpHash = createHash("sha256").update(config.rpId, "utf8").digest();
    const credId = Buffer.from("passkey-cred-id-1", "utf8");
    const credLen = Buffer.alloc(2);
    credLen.writeUInt16BE(credId.length, 0);
    const signCount0 = Buffer.alloc(4);
    signCount0.writeUInt32BE(0, 0);
    const authData = Buffer.concat([
      rpHash,
      Buffer.from([0x45]), // UP | UV | AT
      signCount0,
      Buffer.alloc(16), // AAGUID
      credLen,
      credId,
      coseKey,
    ]);

    const attestationObject = Buffer.concat([
      Buffer.from([0xa3]), // map(3)
      encodeCborText("fmt"),
      encodeCborText("none"),
      encodeCborText("attStmt"),
      Buffer.from([0xa0]),
      encodeCborText("authData"),
      encodeCborBytes(authData),
    ]).toString("base64url");

    const clientDataReg = Buffer.from(
      JSON.stringify({
        type: "webauthn.create",
        challenge: regChallenge,
        origin: "https://admin.buildohub.in",
      })
    ).toString("base64url");

    const stored = verifyRegistrationResponse({
      credential: {
        id: credId.toString("base64url"),
        response: {
          clientDataJSON: clientDataReg,
          attestationObject,
          transports: ["internal"],
        },
      },
      expectedChallenge: regChallenge,
      config,
    });

    assert.equal(stored.credentialId, credId.toString("base64url"));
    assert.equal(stored.algorithm, -7);

    // Authentication assertion
    const authChallenge = "auth-challenge-base64url";
    const authOpts = buildAuthenticationOptions({
      challenge: authChallenge,
      config,
      allowCredentials: [{ credentialId: stored.credentialId }],
    });
    assert.equal(authOpts.allowCredentials.length, 1);

    const clientDataAuth = Buffer.from(
      JSON.stringify({
        type: "webauthn.get",
        challenge: authChallenge,
        origin: "https://admin.buildohub.in",
      })
    );
    const clientDataHash = createHash("sha256").update(clientDataAuth).digest();
    const signCount1 = Buffer.alloc(4);
    signCount1.writeUInt32BE(1, 0);
    const authDataGet = Buffer.concat([rpHash, Buffer.from([0x05]), signCount1]);
    const sig = sign("sha256", Buffer.concat([authDataGet, clientDataHash]), privateKey);

    const authResult = verifyAuthenticationResponse({
      credential: {
        id: stored.credentialId,
        response: {
          clientDataJSON: clientDataAuth.toString("base64url"),
          authenticatorData: authDataGet.toString("base64url"),
          signature: sig.toString("base64url"),
        },
      },
      passkey: {
        id: "pk-1",
        credentialId: stored.credentialId,
        publicKey: stored.publicKey,
        algorithm: stored.algorithm,
        counter: 0,
      },
      expectedChallenge: authChallenge,
      config,
    });

    assert.equal(authResult.newCounter, 1);
  });
});

