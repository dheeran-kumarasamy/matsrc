import type { CorsOptions } from "@nestjs/common/interfaces/external/cors-options.interface";

const PRODUCTION_APP_ORIGINS = [
  "https://buildohub.in",
  "https://www.buildohub.in",
  "https://web-sable-nine-97.vercel.app",
  "https://admin.buildohub.in",
  "https://matsrc-admin.vercel.app",
  "https://supplier.buildohub.in",
  "https://matsrc-supplier.vercel.app",
  "https://uat.buildohub.in",
  "https://uat-admin.buildohub.in",
  "https://uat-supplier.buildohub.in",
] as const;

const LOCAL_DEV_ORIGINS = [
  "http://localhost:3000",
  "http://localhost:3001",
  "http://localhost:3002",
  "http://127.0.0.1:3000",
  "http://127.0.0.1:3001",
  "http://127.0.0.1:3002",
] as const;

const ENV_ORIGIN_KEYS = [
  "BUILDER_PORTAL_URL",
  "NEXT_PUBLIC_APP_URL",
  "ADMIN_PORTAL_URL",
  "NEXT_PUBLIC_ADMIN_APP_URL",
  "SUPPLIER_PORTAL_URL",
  "NEXT_PUBLIC_SUPPLIER_APP_URL",
] as const;

function normalizeHttpOrigin(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "*") return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

export function getAllowedCorsOrigins(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const allowed = new Set<string>(PRODUCTION_APP_ORIGINS);

  const isProd = env.VERCEL_ENV === "production" || env.NODE_ENV === "production";
  if (!isProd) {
    for (const origin of LOCAL_DEV_ORIGINS) {
      allowed.add(origin);
    }
  }

  for (const key of ENV_ORIGIN_KEYS) {
    const normalized = normalizeHttpOrigin(env[key]);
    if (normalized) {
      allowed.add(normalized);
    }
  }

  const extraOrigins = env.CORS_ALLOWED_ORIGINS?.split(",") ?? [];
  for (const raw of extraOrigins) {
    const normalized = normalizeHttpOrigin(raw);
    if (normalized) {
      allowed.add(normalized);
    }
  }

  return allowed;
}

export function createCorsOptions(env: NodeJS.ProcessEnv = process.env): CorsOptions {
  const allowedOrigins = getAllowedCorsOrigins(env);

  return {
    origin: (origin, callback) => {
      if (!origin) {
        callback(null, true);
        return;
      }
      const normalized = normalizeHttpOrigin(origin);
      if (normalized && allowedOrigins.has(normalized)) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
    credentials: true,
    methods: ["GET", "HEAD", "PUT", "PATCH", "POST", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "X-Requested-With",
      "X-Service-Key",
      "X-Service-Assertion",
    ],
  };
}

