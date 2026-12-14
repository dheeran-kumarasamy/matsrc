import { auth } from "@/auth";
import { callAdminInternalApi } from "./internal-api";
import { type ServiceUserIdentity } from "./service-auth";

export type AuthenticatedAdminSession = {
  userId: string;
  email: string;
  role: string;
  sessionId: string | null;
  identity: ServiceUserIdentity;
};

export async function requireAuthenticatedAdminForMfa(): Promise<
  | { ok: true; admin: AuthenticatedAdminSession }
  | { ok: false; status: 401 | 403; body: { message: string } }
> {
  const session = await auth();
  const user = session?.user as
    | { id?: string; email?: string | null; name?: string | null; role?: string; sessionId?: string | null; adminRoles?: string[] }
    | undefined;

  if (!user?.email || !user?.id) {
    return { ok: false, status: 401, body: { message: "Unauthorized" } };
  }
  if (user.role !== "ADMIN" && user.role !== "SUPER_ADMIN") {
    return { ok: false, status: 403, body: { message: "Forbidden" } };
  }

  return {
    ok: true,
    admin: {
      userId: user.id,
      email: user.email,
      role: user.role,
      sessionId: user.sessionId ?? null,
      identity: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        adminRoles: user.adminRoles,
      },
    },
  };
}

export async function forwardMfaApiCall(
  admin: AuthenticatedAdminSession,
  path: string,
  method: "GET" | "POST" = "POST",
  body?: unknown,
  headers?: Headers
) {
  const host = headers?.get("x-forwarded-host") || headers?.get("host") || "";
  const proto = headers?.get("x-forwarded-proto") || "";
  return callAdminInternalApi(path, {
    method,
    body,
    actor: admin.identity,
    extraHeaders: {
      ...(host ? { "x-forwarded-host": host, host } : {}),
      ...(proto ? { "x-forwarded-proto": proto } : {}),
    },
  });
}
