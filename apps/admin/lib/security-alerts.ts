import { hashSessionContextValue } from "./admin-session";

export type SecurityAlertSeverity = "P0" | "P1" | "P2";

export type AdminSecurityAlertEvent = {
  eventType:
    | "ADMIN_BREAKGLASS_LOGIN_ATTEMPT"
    | "ADMIN_LOGIN_LOCKOUT"
    | "ADMIN_NEW_DEVICE_LOGIN"
    | "ADMIN_INVITE_CREATED"
    | "ADMIN_MFA_RESET"
    | "ADMIN_PASSWORD_ROTATED";
  severity: SecurityAlertSeverity;
  email?: string | null;
  ip?: string | null;
  details?: Record<string, string | number | boolean | null>;
};

export function maskEmailForLog(email?: string | null): string {
  const trimmed = (email ?? "").trim();
  const at = trimmed.indexOf("@");
  if (at <= 0) return "***";
  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);
  return `${local.slice(0, Math.min(2, local.length))}***@${domain}`;
}

export async function emitAdminSecurityAlert(
  event: AdminSecurityAlertEvent,
  env: NodeJS.ProcessEnv = process.env
): Promise<void> {
  const payload = {
    source: "matsrc-admin",
    timestamp: new Date().toISOString(),
    severity: event.severity,
    eventType: event.eventType,
    actorEmail: maskEmailForLog(event.email),
    ipHash: hashSessionContextValue(event.ip ?? null),
    details: event.details ?? {},
  };

  console.warn(`[SECURITY ALERT][${payload.severity}] ${payload.eventType}`, JSON.stringify(payload));

  const webhookUrl = env.SECURITY_ALERT_WEBHOOK_URL?.trim();
  if (!webhookUrl) return;

  try {
    await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: `[${payload.severity}] ${payload.eventType} (${payload.actorEmail})`,
        ...payload,
      }),
      signal: AbortSignal.timeout(2500),
      cache: "no-store",
    });
  } catch {
    // Non-blocking alert delivery; already logged to stdout/stderr drains.
  }
}

