import { buildServiceAuthHeaders, type ServiceUserIdentity } from "./service-auth";

export function isCentralizedOtpEngineEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.OTP_V2_CENTRALIZED_ENGINE === "true";
}

function getRelayIdentity(service: "web" | "supplier", user?: ServiceUserIdentity | null): ServiceUserIdentity {
  if (user?.email) {
    return {
      ...user,
      role: service === "web" ? "BUILDER" : "SUPPLIER",
    };
  }
  return {
    id: `anon-otp-relay-${service}`,
    email: `otp-relay@${service}.internal`,
    role: service === "web" ? "BUILDER" : "SUPPLIER",
    name: "OTP Relay",
  };
}

export async function callCentralizedOtpEndpoint<T = Record<string, any>>(params: {
  service: "web" | "supplier";
  backendUrl: string;
  action: "send" | "verify";
  body: Record<string, unknown>;
  user?: ServiceUserIdentity | null;
  clientIp?: string | null;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: boolean; status: number; data: T }> {
  const fetcher = params.fetchImpl ?? fetch;
  const headers = buildServiceAuthHeaders(params.service, getRelayIdentity(params.service, params.user));
  const url = `${params.backendUrl.replace(/\/$/, "")}/internal/otp/${params.action}`;

  try {
    const response = await fetcher(url, {
      method: "POST",
      headers: {
        ...headers,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ...params.body,
        clientIp: params.clientIp ?? null,
      }),
      cache: "no-store",
    });

    const data = (await response.json().catch(() => ({}))) as T;
    return { ok: response.ok, status: response.status, data };
  } catch {
    return {
      ok: false,
      status: 503,
      data: { message: "Verification service temporarily unavailable." } as unknown as T,
    };
  }
}

