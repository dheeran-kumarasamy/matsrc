import NextAuth from "next-auth";
import { NextResponse } from "next/server";
import { adminAuthEdgeConfig } from "@/auth.config";
import { evaluateAdminRequest } from "@/lib/admin-middleware";

const { auth } = NextAuth(adminAuthEdgeConfig);

export default auth((req) => {
  const { pathname } = req.nextUrl;
  const user = req.auth?.user as { email?: string | null; role?: string | null } | undefined;
  const decision = evaluateAdminRequest(pathname, user);

  if (decision.action === "json") {
    return NextResponse.json({ error: decision.message }, { status: decision.status });
  }

  if (decision.action === "redirect") {
    const target = new URL(decision.pathname, req.url);
    if (decision.callbackUrl) {
      target.searchParams.set("callbackUrl", decision.callbackUrl);
    }
    return NextResponse.redirect(target);
  }

  // Strip any client-supplied identity headers before forwarding.
  const requestHeaders = new Headers(req.headers);
  requestHeaders.delete("x-user-id");
  requestHeaders.delete("x-user-email");
  requestHeaders.delete("x-user-role");
  requestHeaders.delete("x-user-name");

  return NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });
});

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon\\.ico$).*)"],
};

