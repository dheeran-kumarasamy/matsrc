import NextAuth from "next-auth";
import { NextResponse } from "next/server";
import { adminAuthEdgeConfig } from "@/auth.config";
import { evaluateAdminRequest } from "@/lib/admin-middleware";
import { buildAdminCspHeaders, isAllowedAdminHost } from "@/lib/host-lockdown";

const { auth } = NextAuth(adminAuthEdgeConfig);

const NO_INDEX_VALUE = "noindex, nofollow, noarchive, nosnippet";
const NO_STORE_VALUE = "no-store, no-cache, must-revalidate, private";

function applyAdminSecurityHeaders(
  response: NextResponse,
  cspHeaders: { csp: string; cspReportOnly: string | null }
): NextResponse {
  response.headers.set("X-Robots-Tag", NO_INDEX_VALUE);
  response.headers.set("Cache-Control", NO_STORE_VALUE);
  response.headers.set("Pragma", "no-cache");
  response.headers.set("Content-Security-Policy", cspHeaders.csp);
  if (cspHeaders.cspReportOnly) {
    response.headers.set("Content-Security-Policy-Report-Only", cspHeaders.cspReportOnly);
  }
  return response;
}

export default auth((req) => {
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

  const { pathname } = req.nextUrl;
  const user = req.auth?.user as { email?: string | null; role?: string | null } | undefined;
  const decision = evaluateAdminRequest(pathname, user, req.method);

  if (decision.action === "json") {
    return applyAdminSecurityHeaders(
      NextResponse.json({ error: decision.message }, { status: decision.status }),
      cspHeaders
    );
  }

  if (decision.action === "redirect") {
    const target = new URL(decision.pathname, req.url);
    if (decision.callbackUrl) {
      target.searchParams.set("callbackUrl", decision.callbackUrl);
    }
    return applyAdminSecurityHeaders(NextResponse.redirect(target), cspHeaders);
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
    cspHeaders
  );
});

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon\\.ico$).*)"],
};
