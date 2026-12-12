import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

const SESSION_COOKIE_BASE_NAMES = [
  "authjs.session-token",
  "__Secure-authjs.session-token",
  "next-auth.session-token",
  "__Secure-next-auth.session-token",
];

const SESSION_COOKIE_PATTERN = /^(?:__Secure-)?(?:authjs|next-auth)\.session-token(?:\.\d+)?$/;

/**
 * Clears stale or orphaned NextAuth session cookies (including chunked
 * `.0`, `.1`, ... cookies) and redirects cleanly to `/sign-in`.
 *
 * Placed under `/api/auth/*` so `middleware.ts` always lets the request
 * through instead of bouncing an invalid cookie back to `/dashboard`.
 */
export async function GET(req: NextRequest) {
  const redirectUrl = new URL("/sign-in?sessionExpired=1", req.url);
  const response = NextResponse.redirect(redirectUrl);

  const cookieNames = new Set<string>(SESSION_COOKIE_BASE_NAMES);
  for (const cookie of req.cookies.getAll()) {
    if (SESSION_COOKIE_PATTERN.test(cookie.name)) {
      cookieNames.add(cookie.name);
    }
  }

  for (const name of cookieNames) {
    response.cookies.set({
      name,
      value: "",
      path: "/",
      maxAge: 0,
      expires: new Date(0),
      httpOnly: true,
      sameSite: "lax",
      secure: name.startsWith("__Secure-") || req.nextUrl.protocol === "https:",
    });
  }

  return response;
}

