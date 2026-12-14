// Client-safe admin API helpers.
// Routes every client-component mutation/query through this Next.js app's
// server-side `/api/admin/proxy/*` route handler, which validates the Admin
// NextAuth session and attaches signed service credentials (`X-Service-Key`
// + `X-User-Assertion`) server-side so no secret keys are ever exposed to the
// browser.

import { attachAdminCsrfHeader } from "./csrf-client";

const PROXY_BASE_PATH = "/api/admin/proxy";

function buildProxyUrl(path: string): string {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return `${PROXY_BASE_PATH}${normalized}`;
}

export class AdminApiError extends Error {
  status: number;
  code: string | null;
  data: Record<string, unknown> | null;

  constructor(message: string, status: number, code: string | null = null, data: Record<string, unknown> | null = null) {
    super(message);
    this.name = "AdminApiError";
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

async function throwAdminApiError(response: Response, fallback: string): Promise<never> {
  let code: string | null = null;
  let dataObj: Record<string, unknown> | null = null;
  let message = fallback;
  try {
    const parsed = await response.clone().json();
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      dataObj = parsed as Record<string, unknown>;
      if (typeof dataObj.code === "string") code = dataObj.code;
      if (Array.isArray(dataObj.message) && dataObj.message.length > 0) {
        message = String(dataObj.message[0]);
      } else if (typeof dataObj.message === "string" && dataObj.message.trim()) {
        message = dataObj.message;
      } else if (typeof dataObj.error === "string" && dataObj.error.trim()) {
        message = dataObj.error;
      }
    }
  } catch {
    // Non-JSON response body
  }
  throw new AdminApiError(message, response.status, code, dataObj);
}

export async function adminApiGet<T>(path: string): Promise<T> {
  const response = await fetch(buildProxyUrl(path), {
    cache: "no-store",
  });

  if (!response.ok) {
    await throwAdminApiError(response, `Admin API request failed: ${response.status}`);
  }

  return response.json() as Promise<T>;
}

export async function adminApiPatch<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(
    buildProxyUrl(path),
    attachAdminCsrfHeader({
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
  );

  if (!response.ok) {
    await throwAdminApiError(response, `Admin API patch failed: ${response.status}`);
  }

  return response.json() as Promise<T>;
}

export async function adminApiPost<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(
    buildProxyUrl(path),
    attachAdminCsrfHeader({
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
  );

  if (!response.ok) {
    await throwAdminApiError(response, `Admin API post failed: ${response.status}`);
  }

  return response.json() as Promise<T>;
}

export async function adminApiPut<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(
    buildProxyUrl(path),
    attachAdminCsrfHeader({
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
  );

  if (!response.ok) {
    await throwAdminApiError(response, `Admin API put failed: ${response.status}`);
  }

  return response.json() as Promise<T>;
}

export async function adminApiDelete<T>(path: string): Promise<T> {
  const response = await fetch(
    buildProxyUrl(path),
    attachAdminCsrfHeader({
      method: "DELETE",
    })
  );

  if (!response.ok) {
    await throwAdminApiError(response, `Admin API delete failed: ${response.status}`);
  }

  return response.json() as Promise<T>;
}
