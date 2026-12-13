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

async function extractApiError(response: Response, fallback: string): Promise<string> {
  try {
    const data = await response.clone().json();
    if (Array.isArray(data?.message) && data.message.length > 0) {
      return String(data.message[0]);
    }
    if (typeof data?.message === "string" && data.message.trim()) {
      return data.message;
    }
    if (typeof data?.error === "string" && data.error.trim()) {
      return data.error;
    }
  } catch {
    // Non-JSON response body
  }
  return fallback;
}

export async function adminApiGet<T>(path: string): Promise<T> {
  const response = await fetch(buildProxyUrl(path), {
    cache: "no-store",
  });

  if (!response.ok) {
    throw new Error(await extractApiError(response, `Admin API request failed: ${response.status}`));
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
    throw new Error(await extractApiError(response, `Admin API patch failed: ${response.status}`));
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
    throw new Error(await extractApiError(response, `Admin API post failed: ${response.status}`));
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
    const data = await response.json().catch(() => null);
    throw new Error(data?.message || data?.error || `Admin API put failed: ${response.status}`);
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
    throw new Error(await extractApiError(response, `Admin API delete failed: ${response.status}`));
  }

  return response.json() as Promise<T>;
}
