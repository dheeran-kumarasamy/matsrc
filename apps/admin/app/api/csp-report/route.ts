import { NextRequest, NextResponse } from "next/server";

const MAX_CSP_REPORT_BYTES = 8 * 1024;

function safePath(rawUri: unknown): string | undefined {
  if (typeof rawUri !== "string" || !rawUri) return undefined;
  try {
    const parsed = new URL(rawUri);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return rawUri.slice(0, 64);
  }
}

export async function POST(req: NextRequest) {
  try {
    const contentLength = Number(req.headers.get("content-length") ?? "0");
    if (contentLength > MAX_CSP_REPORT_BYTES) {
      return new NextResponse(null, { status: 413 });
    }

    const raw = await req.text();
    if (raw.length > MAX_CSP_REPORT_BYTES) {
      return new NextResponse(null, { status: 413 });
    }

    const payload = JSON.parse(raw || "{}");
    const report = payload?.["csp-report"] ?? payload?.body ?? payload ?? {};

    console.warn("[admin-csp-violation]", {
      violatedDirective: typeof report["violated-directive"] === "string" ? report["violated-directive"] : report?.effectiveDirective,
      blockedUri: safePath(report["blocked-uri"] ?? report?.blockedURL),
      documentUri: safePath(report["document-uri"] ?? report?.documentURL),
    });
  } catch {
    // Ignore malformed CSP report bodies safely
  }

  return new NextResponse(null, { status: 204 });
}

