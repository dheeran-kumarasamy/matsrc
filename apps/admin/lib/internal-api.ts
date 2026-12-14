import "server-only";
import { getBackendApiUrl } from "./admin-proxy";
import { getAdminServiceHeaders, type ServiceUserIdentity } from "./service-auth";

const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{4,64}$/;

export function isValidAdminId(value: string | null | undefined): value is string {
  if (!value || typeof value !== "string") return false;
  const trimmed = value.trim();
  if (trimmed.includes("..") || trimmed.includes("/") || trimmed.includes("\\")) return false;
  return SAFE_ID_REGEX.test(trimmed);
}

const SYSTEM_ADMIN_ACTOR: ServiceUserIdentity = {
  id: "admin-portal-system",
  email: "system@admin.buildohub.in",
  name: "Admin Portal System",
  role: "SUPER_ADMIN",
};

export type InternalApiResult<T = any> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; message: string; code?: string; data?: any };

export async function callAdminInternalApi<T = any>(
  path: string,
  options?: {
    method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
    body?: unknown;
    actor?: ServiceUserIdentity | null;
    extraHeaders?: Record<string, string>;
  }
): Promise<InternalApiResult<T>> {
  const actor = options?.actor?.email ? options.actor : SYSTEM_ADMIN_ACTOR;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...getAdminServiceHeaders(actor),
    ...(options?.extraHeaders ?? {}),
  };

  const response = await fetch(`${getBackendApiUrl()}${path}`, {
    method: options?.method ?? "GET",
    headers,
    body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
    cache: "no-store",
  });

  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      message: payload?.message || payload?.error || `Request failed (${response.status})`,
      code: payload?.code,
      data: payload,
    };
  }

  return { ok: true, status: response.status, data: payload as T };
}

