import type { HeaderLike } from "@matsrc/db/lib/client-ip";

function readHeader(headers: HeaderLike, name: string): string | null {
  if (!headers) return null;
  if (typeof (headers as Headers).get === "function") {
    return (headers as Headers).get(name);
  }
  const map = headers as Record<string, string | string[] | undefined>;
  const val = map[name.toLowerCase()] ?? map[name];
  if (Array.isArray(val)) return val[0] ?? null;
  return typeof val === "string" ? val : null;
}

type JwksCache = { fetchedAt: number; keys: JsonWebKey[] };
let jwksCache: JwksCache | null = null;
const JWKS_CACHE_TTL_MS = 5 * 60_000;

function base64urlToBytes(b64url: string): Uint8Array {
  const padded = b64url.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b64url.length + 3) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

async function fetchCloudflareAccessKeys(teamDomain: string): Promise<JsonWebKey[]> {
  const now = Date.now();
  if (jwksCache && now - jwksCache.fetchedAt < JWKS_CACHE_TTL_MS) {
    return jwksCache.keys;
  }

  const normalized = teamDomain.replace(/\/$/, "");
  const res = await fetch(`${normalized}/cdn-cgi/access/certs`, { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`Cloudflare Access JWKS fetch failed: ${res.status}`);
  }
  const body = (await res.json()) as { keys?: JsonWebKey[] };
  const keys = Array.isArray(body?.keys) ? body.keys : [];
  jwksCache = { fetchedAt: now, keys };
  return keys;
}

/**
 * Optional Cloudflare Zero Trust Access edge JWT hook.
 * Inactive by default (`ADMIN_EDGE_GATEWAY_REQUIRED !== "true"`) until Cloudflare Access
 * is provisioned in front of `admin.buildohub.in`.
 */
export async function verifyCloudflareAccessEdgeHook(
  headers: HeaderLike,
  env: NodeJS.ProcessEnv = process.env
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (env.ADMIN_EDGE_GATEWAY_REQUIRED !== "true") {
    return { ok: true };
  }

  const teamDomain = env.CLOUDFLARE_ACCESS_TEAM_DOMAIN?.trim();
  const expectedAud = env.CLOUDFLARE_ACCESS_AUD?.trim();
  if (!teamDomain || !expectedAud) {
    return { ok: false, reason: "Cloudflare Access configuration missing" };
  }

  const token = readHeader(headers, "cf-access-jwt-assertion")?.trim();
  if (!token) {
    return { ok: false, reason: "Missing Cloudflare Access assertion" };
  }

  const parts = token.split(".");
  if (parts.length !== 3) {
    return { ok: false, reason: "Malformed Cloudflare Access JWT" };
  }

  try {
    const header = JSON.parse(new TextDecoder().decode(base64urlToBytes(parts[0]))) as {
      alg?: string;
      kid?: string;
    };
    const payload = JSON.parse(new TextDecoder().decode(base64urlToBytes(parts[1]))) as {
      aud?: string | string[];
      exp?: number;
      iss?: string;
    };

    if (header.alg !== "RS256") {
      return { ok: false, reason: "Unsupported Cloudflare Access JWT algorithm" };
    }

    const audList = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!audList.includes(expectedAud)) {
      return { ok: false, reason: "Invalid Cloudflare Access audience" };
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (typeof payload.exp !== "number" || nowSec >= payload.exp) {
      return { ok: false, reason: "Cloudflare Access JWT expired" };
    }

    const keys = await fetchCloudflareAccessKeys(teamDomain);
    const matchingKeys = header.kid ? keys.filter((k: any) => k.kid === header.kid) : keys;
    const signingData = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
    const sigBytes = base64urlToBytes(parts[2]);

    for (const jwk of matchingKeys) {
      try {
        const key = await crypto.subtle.importKey(
          "jwk",
          jwk,
          { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
          false,
          ["verify"]
        );
        const valid = await crypto.subtle.verify(
          "RSASSA-PKCS1-v1_5",
          key,
          sigBytes as BufferSource,
          signingData
        );
        if (valid) {
          return { ok: true };
        }
      } catch {
        // Try next key
      }
    }

    return { ok: false, reason: "Invalid Cloudflare Access signature" };
  } catch {
    return { ok: false, reason: "Failed to verify Cloudflare Access JWT" };
  }
}

