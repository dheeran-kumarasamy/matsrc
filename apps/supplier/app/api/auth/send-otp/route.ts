import { NextRequest, NextResponse } from "next/server";
import {
  prisma,
  Role,
  findIdentity,
  OtpPurpose,
  isCentralizedOtpEngineEnabled,
  callCentralizedOtpEndpoint,
  hashOtpIdentifier,
} from "@matsrc/db";
import {
  isAllowedOtpPhoneCountry,
  verifyTurnstileToken,
  resolveOrMintOtpDeviceCookie,
  enforceOtpSendAbuseGuards,
  isOtpEnumerationParityEnabled,
  ensureConstantResponseFloor,
} from "@matsrc/db/lib/otp-abuse-guards";
import { getTrustedClientIp } from "@matsrc/db/lib/client-ip";
import { getBackendApiUrl } from "@/lib/service-auth";
import {
  issueSupplierOtpChallenge,
  deliverSupplierOtpViaWhatsApp,
  deliverSupplierOtpViaEmail,
  normalizeSupplierPhone,
  checkSupplierOtpSendRateLimit,
} from "@/lib/otp-service";

export const dynamic = "force-dynamic";

// NEW Supplier portal login OTP — send step (WhatsApp primary, email
// explicit fallback). Mirrors apps/web/app/api/auth/send-otp/route.ts's
// structure/behavior exactly, adapted to apps/supplier's own prisma import
// convention and the Supplier (not Builder) role. Does NOT touch Google
// login (apps/supplier/auth.ts's Google provider/signIn callback are
// completely separate and unmodified).
export async function POST(req: NextRequest) {
  const startedAt = Date.now();
  const device = resolveOrMintOtpDeviceCookie({ cookieHeader: req.headers.get("cookie") });
  const withDeviceCookie = (res: NextResponse) => {
    if (device.setCookieValue) {
      res.cookies.set(device.cookieName, device.setCookieValue, {
        httpOnly: true,
        secure: device.isHttps,
        sameSite: "lax",
        path: "/",
        maxAge: 30 * 24 * 60 * 60,
      });
    }
    return res;
  };

  try {
    const body = await req.json().catch(() => null);
    const rawChannel = body?.channel;
    const channel: "whatsapp" | "email" = rawChannel === "email" ? "email" : "whatsapp";
    const rawIdentifier = typeof body?.identifier === "string" ? body.identifier.trim() : "";
    const intent: "login" | "signup" = body?.intent === "signup" ? "signup" : "login";
    const turnstileToken = typeof body?.turnstileToken === "string" ? body.turnstileToken : null;
    const hostname = req.headers.get("host")?.split(":")[0] ?? null;

    if (!rawIdentifier) {
      return withDeviceCookie(
        NextResponse.json(
          { message: channel === "whatsapp" ? "Enter your WhatsApp number." : "Enter your email address." },
          { status: 400 }
        )
      );
    }

    const ip = getTrustedClientIp(req.headers);
    const ipLimit = await checkSupplierOtpSendRateLimit(ip);
    if (!ipLimit.allowed) {
      if (ipLimit.unavailable) {
        return withDeviceCookie(
          NextResponse.json({ message: "Verification service temporarily unavailable." }, { status: 503 })
        );
      }
      return withDeviceCookie(
        NextResponse.json({ message: "Too many OTP requests. Please try again later." }, { status: 429 })
      );
    }

    let identifier: string | null;
    if (channel === "email") {
      identifier = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawIdentifier) ? rawIdentifier.trim().toLowerCase() : null;
    } else {
      identifier = normalizeSupplierPhone(rawIdentifier);
    }
    if (!identifier) {
      return withDeviceCookie(
        NextResponse.json(
          { message: channel === "whatsapp" ? "Enter a valid WhatsApp number." : "Enter a valid email address." },
          { status: 400 }
        )
      );
    }

    if (channel === "whatsapp" && !isAllowedOtpPhoneCountry(identifier).allowed) {
      return withDeviceCookie(
        NextResponse.json(
          { message: "Verification is currently supported only for approved country codes.", code: "UNSUPPORTED_COUNTRY" },
          { status: 400 }
        )
      );
    }

    const linkedIdentity = await findIdentity(prisma as any, {
      provider: channel === "email" ? "EMAIL" : "WHATSAPP",
      providerIdentifier: identifier,
      role: "SUPPLIER",
    });
    const existingUser = linkedIdentity
      ? await prisma.user.findUnique({ where: { id: linkedIdentity.userId } })
      : channel === "email"
        ? await prisma.user.findUnique({ where: { email: identifier } })
        : await prisma.user.findFirst({ where: { phone: identifier, role: Role.SUPPLIER } });

    const isPlaceholderEmail = Boolean(existingUser?.email && /@(?:supplier\.)?phone\.buildohub\.in$/i.test(existingUser.email));
    const hasVerifiedRealEmail = Boolean(existingUser && !isPlaceholderEmail && (existingUser as any).emailVerifiedAt);
    const alertEmail = hasVerifiedRealEmail ? existingUser!.email : null;
    const parityEnabled = isOtpEnumerationParityEnabled();

    if (isCentralizedOtpEngineEnabled()) {
      const deliveryTarget =
        channel === "whatsapp"
          ? existingUser?.whatsappNumber?.trim() || existingUser?.phone?.trim() || identifier
          : identifier;
      const upstream = await callCentralizedOtpEndpoint({
        service: "supplier",
        backendUrl: getBackendApiUrl(),
        action: "send",
        clientIp: ip,
        user: existingUser?.email ? { id: existingUser.id, email: existingUser.email, name: existingUser.name } : null,
        body: {
          purpose: OtpPurpose.LOGIN_OTP,
          channel,
          identifier,
          deliveryTarget,
          userId: existingUser?.id ?? null,
          deviceIdHash: device.deviceIdHash,
          turnstileToken,
          hostname,
          intent,
          knownUser: Boolean(existingUser),
          emailVerified: hasVerifiedRealEmail,
          alertEmail,
        },
      });
      if (!upstream.ok || !upstream.data?.ok) {
        const code = upstream.data?.code;
        if (upstream.status === 400 || code === "UNSUPPORTED_COUNTRY") {
          return withDeviceCookie(
            NextResponse.json({ message: upstream.data?.message || "Invalid request.", code }, { status: 400 })
          );
        }
        if (upstream.status === 403 || code === "BOT_CHALLENGE_REQUIRED" || code === "BOT_CHALLENGE_FAILED") {
          return withDeviceCookie(
            NextResponse.json({ message: upstream.data?.message || "Human verification failed.", code }, { status: 403 })
          );
        }
        if (code === "COOLDOWN" || code === "RATE_LIMITED" || upstream.status === 429) {
          return withDeviceCookie(
            NextResponse.json(
              { message: upstream.data?.message || "Too many OTP requests. Please try again later.", code },
              { status: 429 }
            )
          );
        }
        return withDeviceCookie(
          NextResponse.json(
            { message: upstream.data?.message || "Verification service temporarily unavailable.", code },
            { status: 503 }
          )
        );
      }
      const upstreamChannel = channel === "whatsapp" ? "WHATSAPP" : "EMAIL";
      return withDeviceCookie(
        NextResponse.json({
          ok: true,
          channel: upstreamChannel,
          maskedTarget: parityEnabled ? null : upstream.data.maskedTarget,
          message: parityEnabled
            ? "If this contact is eligible, a verification code has been sent."
            : upstreamChannel === "WHATSAPP"
              ? "We've sent your OTP to WhatsApp."
              : `We've sent your OTP to your registered email address (${upstream.data.maskedTarget}).`,
        })
      );
    }

    const turnstile = await verifyTurnstileToken({
      token: turnstileToken,
      remoteIp: ip,
      expectedAction: "send_otp",
      expectedHostname: hostname,
    });
    if (!turnstile.ok) {
      return withDeviceCookie(
        NextResponse.json({ message: turnstile.message, code: turnstile.code }, { status: turnstile.status })
      );
    }

    const accountKey = existingUser
      ? `uid:${existingUser.id}`
      : `id:${hashOtpIdentifier(identifier, OtpPurpose.LOGIN_OTP)}`;
    const abuseGuard = await enforceOtpSendAbuseGuards({
      accountKey,
      ip,
      deviceIdHash: device.deviceIdHash,
      intent,
    });
    if (!abuseGuard.ok) {
      return withDeviceCookie(
        NextResponse.json({ message: abuseGuard.message, code: abuseGuard.code }, { status: abuseGuard.status })
      );
    }

    if (
      parityEnabled &&
      ((intent !== "signup" && !existingUser) || (channel === "email" && !hasVerifiedRealEmail))
    ) {
      await ensureConstantResponseFloor(startedAt, 180, 120);
      return withDeviceCookie(
        NextResponse.json({
          ok: true,
          channel: channel === "whatsapp" ? "WHATSAPP" : "EMAIL",
          maskedTarget: null,
          message: "If this contact is eligible, a verification code has been sent.",
        })
      );
    }

    const issued = await issueSupplierOtpChallenge({
      identifier,
      userId: existingUser?.id ?? null,
      defaultChannel: channel === "whatsapp" ? "WHATSAPP" : "EMAIL",
    });

    if (!issued.ok) {
      return withDeviceCookie(NextResponse.json({ message: issued.message }, { status: 429 }));
    }

    if (channel === "whatsapp") {
      const whatsappTarget = existingUser?.whatsappNumber?.trim() || existingUser?.phone?.trim() || identifier;
      const delivery = await deliverSupplierOtpViaWhatsApp(issued.challengeId, whatsappTarget, issued.otp);

      if (!delivery.ok) {
        return withDeviceCookie(NextResponse.json({ message: delivery.message, code: delivery.code }, { status: 503 }));
      }

      if (parityEnabled) await ensureConstantResponseFloor(startedAt, 180, 120);
      return withDeviceCookie(
        NextResponse.json({
          ok: true,
          channel: delivery.channel,
          maskedTarget: parityEnabled ? null : delivery.maskedTarget,
          message: parityEnabled
            ? "If this contact is eligible, a verification code has been sent."
            : "We've sent your OTP to WhatsApp.",
        })
      );
    }

    const delivery = await deliverSupplierOtpViaEmail(issued.challengeId, identifier, issued.otp);
    if (!delivery.ok) {
      return withDeviceCookie(NextResponse.json({ message: delivery.message }, { status: 503 }));
    }

    if (parityEnabled) await ensureConstantResponseFloor(startedAt, 180, 120);
    return withDeviceCookie(
      NextResponse.json({
        ok: true,
        channel: delivery.channel,
        maskedTarget: parityEnabled ? null : delivery.maskedTarget,
        message: parityEnabled
          ? "If this contact is eligible, a verification code has been sent."
          : `We've sent your OTP to your registered email address (${delivery.maskedTarget}).`,
      })
    );
  } catch (error) {
    console.error("supplier send-otp error:", error);
    return withDeviceCookie(NextResponse.json({ message: "Failed to send OTP" }, { status: 400 }));
  }
}
