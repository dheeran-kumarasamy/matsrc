import { hashAuditValue } from "./pii-masking";

export type SecurityAlertSeverity = "P0" | "P1" | "P2";

export type SecurityAlertPayload = {
  source: string;
  severity: SecurityAlertSeverity;
  eventType: string;
  actorId?: string | null;
  actorMasked?: string | null;
  ip?: string | null;
  details?: Record<string, string | number | boolean | null>;
};

export async function dispatchSecurityAlert(
  event: SecurityAlertPayload,
  env: NodeJS.ProcessEnv = process.env
): Promise<void> {
  const payload = {
    source: event.source,
    timestamp: new Date().toISOString(),
    severity: event.severity,
    eventType: event.eventType,
    actorId: event.actorId ?? null,
    actorMasked: event.actorMasked ?? null,
    ipHash: hashAuditValue(event.ip ?? null, env),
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
        text: `[${payload.severity}] ${payload.eventType}${payload.actorMasked ? ` (${payload.actorMasked})` : ""}`,
        ...payload,
      }),
      signal: AbortSignal.timeout(2500),
      cache: "no-store",
    });
  } catch {
    // Non-blocking alert emission; already captured by stdout/log drains.
  }
}

