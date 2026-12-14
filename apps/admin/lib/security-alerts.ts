import { dispatchSecurityAlert } from "@matsrc/db/lib/security-alert-webhook";
import type { SecurityAlertSeverity } from "@matsrc/db/lib/security-alert-webhook";

export type { SecurityAlertSeverity };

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
  await dispatchSecurityAlert(
    {
      source: "matsrc-admin",
      severity: event.severity,
      eventType: event.eventType,
      actorMasked: maskEmailForLog(event.email),
      ip: event.ip ?? null,
      details: event.details,
    },
    env
  );
}

