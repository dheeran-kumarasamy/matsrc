import "server-only";
import { auth } from "@/auth";
import { getBackendApiUrl } from "@/lib/admin-proxy";
import { getAdminServiceHeaders, type ServiceUserIdentity } from "@/lib/service-auth";

type AdminSessionUser = ServiceUserIdentity;

async function getSessionUser(): Promise<AdminSessionUser | null> {
  const session = await auth();
  return (session?.user as AdminSessionUser) || null;
}

async function getAdminHeaders(extra?: HeadersInit): Promise<HeadersInit> {
  const user = await getSessionUser();
  if (!user?.email) {
    throw new Error("Not authenticated");
  }

  return {
    ...(extra || {}),
    ...getAdminServiceHeaders(user),
  };
}

export async function adminApiGet<T>(path: string): Promise<T> {
  const headers = await getAdminHeaders();
  const response = await fetch(`${getBackendApiUrl()}${path}`, {
    cache: "no-store",
    headers,
  });

  if (!response.ok) {
    throw new Error(`Admin API request failed: ${response.status}`);
  }

  return response.json() as Promise<T>;
}

export async function adminApiPatch<T>(path: string, body: unknown): Promise<T> {
  const headers = await getAdminHeaders({ "Content-Type": "application/json" });
  const response = await fetch(`${getBackendApiUrl()}${path}`, {
    method: "PATCH",
    headers,
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    throw new Error(`Admin API patch failed: ${response.status}`);
  }

  return response.json() as Promise<T>;
}

export async function adminApiPost<T>(path: string, body?: unknown): Promise<T> {
  const headers = await getAdminHeaders({ "Content-Type": "application/json" });
  const response = await fetch(`${getBackendApiUrl()}${path}`, {
    method: "POST",
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  if (!response.ok) {
    throw new Error(`Admin API post failed: ${response.status}`);
  }

  return response.json() as Promise<T>;
}
