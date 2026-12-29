"use client";

export const ADMIN_CSRF_COOKIE_HTTPS = "__Host-buildohub.admin.csrf-token";
export const ADMIN_CSRF_COOKIE_DEV = "buildohub.admin.csrf-token";
export const ADMIN_CSRF_HEADER = "x-csrf-token";

export function readAdminCsrfTokenFromDocument(): string | null {
  if (typeof document === "undefined") return null;
  const cookies = document.cookie ? document.cookie.split(";") : [];
  for (const raw of cookies) {
    const idx = raw.indexOf("=");
    if (idx === -1) continue;
    const name = raw.slice(0, idx).trim();
    if (name === ADMIN_CSRF_COOKIE_HTTPS || name === ADMIN_CSRF_COOKIE_DEV) {
      return decodeURIComponent(raw.slice(idx + 1).trim());
    }
  }
  return null;
}

export function attachAdminCsrfHeader(init?: RequestInit): RequestInit {
  const token = readAdminCsrfTokenFromDocument();
  if (!token) return init ?? {};
  const headers = new Headers(init?.headers);
  if (!headers.has(ADMIN_CSRF_HEADER)) {
    headers.set(ADMIN_CSRF_HEADER, token);
  }
  return { ...(init ?? {}), headers };
}

let installed = false;
let redirectingToSignIn = false;

function shouldRedirectOn401(pathname: string): boolean {
  if (!pathname.startsWith("/api/admin/")) return false;
  if (
    pathname.startsWith("/api/admin/auth/") ||
    pathname.startsWith("/api/admin/mfa/") ||
    pathname.startsWith("/api/admin/invites/")
  ) {
    return false;
  }
  return true;
}

/**
 * Installs a lightweight client-side fetch wrapper so:
 *  - all same-origin mutating requests to `/api/admin/*` automatically include `x-csrf-token`
 *  - any 401 (expired/revoked session) from a protected `/api/admin/*` request cleanly redirects
 *    back to `/sign-in?callbackUrl=<currentPath>` instead of failing silently in place.
 */
export function installAdminCsrfFetchInterceptor(): void {
  if (installed || typeof window === "undefined" || typeof window.fetch !== "function") {
    return;
  }
  installed = true;
  const originalFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = (
      init?.method ??
      (typeof input === "object" && input !== null && "method" in input ? input.method : "GET")
    ).toUpperCase();
    const isMutating = method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE";

    const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    let isSameOriginAdminApi = false;
    let resolvedPathname = "";
    try {
      const resolved = new URL(urlStr, window.location.origin);
      resolvedPathname = resolved.pathname;
      isSameOriginAdminApi =
        resolved.origin === window.location.origin && resolved.pathname.startsWith("/api/admin/");
    } catch {
      isSameOriginAdminApi = false;
    }

    let response: Response;
    if (!isMutating || !isSameOriginAdminApi) {
      response = await originalFetch(input, init);
    } else {
      const token = readAdminCsrfTokenFromDocument();
      if (!token) {
        response = await originalFetch(input, init);
      } else if (input instanceof Request) {
        const headers = new Headers(input.headers);
        if (init?.headers) {
          new Headers(init.headers).forEach((v, k) => headers.set(k, v));
        }
        if (!headers.has(ADMIN_CSRF_HEADER)) {
          headers.set(ADMIN_CSRF_HEADER, token);
        }
        response = await originalFetch(new Request(input, { ...init, headers }));
      } else {
        response = await originalFetch(input, attachAdminCsrfHeader(init));
      }
    }

    if (
      response.status === 401 &&
      isSameOriginAdminApi &&
      shouldRedirectOn401(resolvedPathname) &&
      window.location.pathname !== "/sign-in" &&
      !redirectingToSignIn
    ) {
      redirectingToSignIn = true;
      const callbackUrl = `${window.location.pathname}${window.location.search}`;
      window.location.assign(`/sign-in?callbackUrl=${encodeURIComponent(callbackUrl)}`);
    }

    return response;
  };
}

