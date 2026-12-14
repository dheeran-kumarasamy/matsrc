import { createHmac } from "crypto";

export function maskPhone(raw: string | null | undefined): string {
  const digits = String(raw || "").replace(/\D/g, "");
  if (digits.length < 4) return "******";
  return `******${digits.slice(-4)}`;
}

export function maskEmail(raw: string | null | undefined): string {
  const trimmed = String(raw || "").trim();
  const at = trimmed.indexOf("@");
  if (at <= 0) return "***";
  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);
  return `${local[0]}***@${domain}`;
}

export function maskPan(raw: string | null | undefined): string {
  const clean = String(raw || "").trim().toUpperCase();
  if (clean.length < 5) return "***";
  return `${clean.slice(0, 2)}***${clean.slice(-4)}`;
}

export function maskGst(raw: string | null | undefined): string {
  const clean = String(raw || "").trim().toUpperCase();
  if (clean.length < 6) return "***";
  return `${clean.slice(0, 2)}******${clean.slice(-4)}`;
}

export function maskBankAccount(raw: string | null | undefined): string {
  const clean = String(raw || "").replace(/\s+/g, "");
  if (clean.length < 4) return "****";
  return `${"X".repeat(Math.max(4, clean.length - 4))}${clean.slice(-4)}`;
}

export function hashAuditValue(
  raw: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env
): string | null {
  const val = String(raw || "").trim();
  if (!val) return null;
  const salt =
    env.AUDIT_LOG_SALT?.trim() ||
    env.OTP_PEPPER?.trim() ||
    env.NEXTAUTH_SECRET?.trim() ||
    "matsrc-audit-salt";
  return createHmac("sha256", salt).update(val, "utf8").digest("hex");
}

export function summarizeInboundMessageForAudit(text: string | null | undefined): {
  textLength: number;
  hasDigits: boolean;
} {
  const str = String(text || "");
  return {
    textLength: str.length,
    hasDigits: /\d{4,}/.test(str),
  };
}

