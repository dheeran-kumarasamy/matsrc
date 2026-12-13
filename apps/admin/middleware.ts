import NextAuth from "next-auth";
import { NextResponse } from "next/server";
import { adminAuthEdgeConfig } from "@/auth.config";
import { evaluateAdminRequest } from "@/lib/admin-middleware";
import { verifyCloudflareAccessEdgeHook } from "@/lib/cloudflare-access";
import {
  getAdminCsrfCookieName,
  isAllowedAdminOrigin,
  isCsrfExemptPath,
  isMutatingHttpMethod,
  shouldUseSecureAdminCookies,
  verifyCsrfDoubleSubmit,
} from "@/lib/csrf";
import { buildAdminCspHeaders, getValidatedAdminOrigin, isAllowedAdminHost } from "@/lib/host-lockdown";

const { auth } = NextAuth(adminAuthEdgeConfig);

const NO_INDEX_VALUE = "noindex, nofollow, noarchive, nosnippet";
const NO_STORE_VALUE = "no-store, no-cache, must-revalidate, private";

function applyAdminSecurityHeaders(
  response: NextResponse,
  cspHeaders: { csp: string; cspReportOnly: string | null },
  csrfSetup?: { cookieName: string; cookieValue: string; secure: boolean }
): NextResponse {
  response.headers.set("X-Robots-Tag", NO_INDEX_VALUE);
  response.headers.set("Cache-Control", NO_STORE_VALUE);
  response.headers.set("Pragma", "no-cache");
  response.headers.set("Content-Security-Policy", cspHeaders.csp);
  if (cspHeaders.cspReportOnly) {
    response.headers.set("Content-Security-Policy-Report-Only", cspHeaders.cspReportOnly);
  }
  if (csrfSetup) {
    response.cookies.set({
      name: csrfSetup.cookieName,
      value: csrfSetup.cookieValue,
      httpOnly: false,
      sameSite: "strict",
      path: "/",
      secure: csrfSetup.secure,
    });
  }
  return response;
}

export default auth(async (req) => {
  // Enforce host allowlist BEFORE auth or redirects so *.vercel.app and
  // spoofed Host headers always fail closed with 404 (never redirecting).
  if (!isAllowedAdminHost(req.headers)) {
    return new NextResponse("Not Found", {
      status: 404,
      headers: {
        "X-Robots-Tag": NO_INDEX_VALUE,
        "Cache-Control": NO_STORE_VALUE,
        Pragma: "no-cache",
      },
    });
  }

  const nonce = btoa(crypto.randomUUID());
  const cspHeaders = buildAdminCspHeaders({
    nonce,
    isDev: process.env.NODE_ENV === "development",
    isPreview: process.env.VERCEL_ENV === "preview",
    mode: process.env.ADMIN_CSP_MODE,
  });

  // Optional Cloudflare Zero Trust Access edge gateway check (disabled until
  // ADMIN_EDGE_GATEWAY_REQUIRED="true").
  const cfGate = await verifyCloudflareAccessEdgeHook(req.headers);
  if (!cfGate.ok) {
    return applyAdminSecurityHeaders(
      NextResponse.json({ error: cfGate.reason }, { status: 403 }),
      cspHeaders
    );
  }

  const secureCookies = shouldUseSecureAdminCookies();
  const csrfCookieName = getAdminCsrfCookieName(secureCookies);
  const existingCsrfCookie = req.cookies.get(csrfCookieName)?.value;
  const csrfSetup = existingCsrfCookie
    ? undefined
    : {
        cookieName: csrfCookieName,
        cookieValue: `${crypto.randomUUID()}${crypto.randomUUID()}`.replace(/-/g, ""),
        secure: secureCookies,
      };

  const { pathname } = req.nextUrl;

  if (isMutatingHttpMethod(req.method) && !isCsrfExemptPath(pathname)) {
    if (!isAllowedAdminOrigin(req.headers)) {
      return applyAdminSecurityHeaders(
        NextResponse.json({ error: "Invalid request origin" }, { status: 403 }),
        cspHeaders,
        csrfSetup
      );
    }

    if (
      !verifyCsrfDoubleSubmit({
        headers: req.headers,
        cookieValue: existingCsrfCookie,
      })
    ) {
      return applyAdminSecurityHeaders(
        NextResponse.json({ error: "Invalid CSRF token" }, { status: 403 }),
        cspHeaders,
        csrfSetup
      );
    }
  }

  const user = req.auth?.user as
    | {
        email?: string | null;
        role?: string | null;
        mfaEnrolled?: boolean;
        mfaPending?: boolean;
        mustRotatePassword?: boolean;
      }
    | undefined;
  const decision = evaluateAdminRequest(pathname, user, req.method);

  if (decision.action === "json") {
    return applyAdminSecurityHeaders(
      NextResponse.json(
        { error: decision.message, ...(decision.code ? { code: decision.code } : {}) },
        { status: decision.status }
      ),
      cspHeaders,
      csrfSetup
    );
  }

  if (decision.action === "redirect") {
    const origin = getValidatedAdminOrigin(req.headers, req.url);
    const target = new URL(decision.pathname, origin);
    if (decision.callbackUrl) {
      target.searchParams.set("callbackUrl", decision.callbackUrl);
    }
    return applyAdminSecurityHeaders(NextResponse.redirect(target), cspHeaders, csrfSetup);
  }

  // Strip any client-supplied identity headers and pass CSP nonce downstream.
  const requestHeaders = new Headers(req.headers);
  requestHeaders.delete("x-user-id");
  requestHeaders.delete("x-user-email");
  requestHeaders.delete("x-user-role");
  requestHeaders.delete("x-user-name");
  requestHeaders.set("x-nonce", nonce);

  return applyAdminSecurityHeaders(
    NextResponse.next({
      request: {
        headers: requestHeaders,
      },
    }),
    cspHeaders,
    csrfSetup
  );
});

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon\\.ico$).*)"],
};
