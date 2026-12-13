import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify } from "crypto";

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
    // EC2 P-256
    const crv = coseMap.get(-1);
    const x: Buffer | undefined = coseMap.get(-2);
    const y: Buffer | undefined = coseMap.get(-3);
    if (crv !== 1 || !Buffer.isBuffer(x) || !Buffer.isBuffer(y)) {
      throw new Error("Unsupported EC2 COSE key parameters");
    }
    const keyObj = createPublicKey({
      key: {
        kty: "EC",
        crv: "P-256",
        x: x.toString("base64url"),
        y: y.toString("base64url"),
      },
      format: "jwk",
    });
    const spki = keyObj.export({ type: "spki", format: "der" }) as Buffer;
    return { spkiBase64Url: spki.toString("base64url"), algorithm: -7 };
  }

  if (kty === 3 && alg === -257) {
    // RSA RS256
    const n: Buffer | undefined = coseMap.get(-1);
    const e: Buffer | undefined = coseMap.get(-2);
    if (!Buffer.isBuffer(n) || !Buffer.isBuffer(e)) {
      throw new Error("Invalid RSA COSE key parameters");
    }
    const keyObj = createPublicKey({
      key: {
        kty: "RSA",
        n: n.toString("base64url"),
        e: e.toString("base64url"),
      },
      format: "jwk",
    });
    const spki = keyObj.export({ type: "spki", format: "der" }) as Buffer;
    return { spkiBase64Url: spki.toString("base64url"), algorithm: -257 };
  }

  if (kty === 1 && alg === -8) {
    // OKP Ed25519
    const crv = coseMap.get(-1);
    const x: Buffer | undefined = coseMap.get(-2);
    if (crv !== 6 || !Buffer.isBuffer(x)) {
      throw new Error("Unsupported OKP COSE key parameters");
    }
    const keyObj = createPublicKey({
      key: {
        kty: "OKP",
        crv: "Ed25519",
        x: x.toString("base64url"),
      },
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
    rp: {
      id: params.config.rpId,
      name: params.config.rpName,
    },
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
    authenticatorSelection: {
      residentKey: "preferred",
      userVerification: "required",
    },
    excludeCredentials: (params.excludeCredentialIds ?? []).map((id) => ({
      id,
      type: "public-key",
    })),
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
  const attestedCredDataPresent = (flags & 0x40) !== 0;
  if (!attestedCredDataPresent || authData.length < 55) {
    throw new Error("Missing attested credential data in WebAuthn registration");
  }

  const credIdLen = authData.readUInt16BE(53);
  const credIdEnd = 55 + credIdLen;
  if (authData.length <= credIdEnd) {
    throw new Error("Truncated WebAuthn credentialId");
  }

  const rawCredId = authData.subarray(55, credIdEnd).toString("base64url");
  const coseKeyBytes = authData.subarray(credIdEnd);
  const coseMap = decodeCborValue(coseKeyBytes, 0).value;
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
