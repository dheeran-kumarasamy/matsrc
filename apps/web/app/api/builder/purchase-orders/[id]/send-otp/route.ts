import { NextResponse } from "next/server";
import { PurchaseOrderStatus, OtpPurpose, isCentralizedOtpEngineEnabled, callCentralizedOtpEndpoint } from "@matsrc/db";
import { getTrustedClientIp } from "@matsrc/db/lib/client-ip";
import { prisma, getOrCreateBuilder, getUserCtx } from "@/lib/builder-db";
import { normalizePhone } from "@/lib/contact-verification/validation";
import { issueOtpChallenge, deliverOtp, deliverOtpViaWhatsApp, checkOtpSendRateLimit } from "@/lib/otp-service";
import { isPoApprovalOtpRequired } from "@/lib/po-approval-config";
import { getBackendApiUrl } from "@/lib/service-auth";

export const dynamic = "force-dynamic";

function isPlaceholderEmail(email?: string | null): boolean {
  return Boolean(email && /@(?:supplier\.)?phone\.buildohub\.in$/i.test(email.trim()));
}

function resolveWhatsappTarget(builder: {
  whatsappNumber?: string | null;
  phone?: string | null;
}): string | null {
  for (const candidate of [builder.whatsappNumber, builder.phone]) {
    if (!candidate) continue;
    const normalized = normalizePhone(candidate);
    if (normalized) return normalized;
  }
  return null;
}

// POST /api/builder/purchase-orders/[id]/send-otp — C37 fix.
//
// New endpoint: the previous implementation had NO send-OTP step at all —
// the approval UI collected a 6-digit code and posted it straight to
// /approve, which only checked its syntactic shape. This endpoint actually
// generates and dispatches a real, PO-scoped OTP challenge before approval
// can be attempted.
//
// Authorization: identical ownership check as the approve route below
// (PO must belong to the authenticated builder) — the OTP send step must
// never leak whether a PO exists to a user who doesn't own it, and must
// never let another builder trigger an OTP send for someone else's PO.
export async function POST(request: Request, { params }: { params: { id: string } }) {
  try {
    if (!isPoApprovalOtpRequired()) {
      return NextResponse.json(
        { error: "OTP verification is currently disabled for purchase order approval." },
        { status: 400 }
      );
    }

    const ctx = getUserCtx(request);
    const user = await getOrCreateBuilder(ctx.userId, ctx.email, ctx.name);

    const ip = getTrustedClientIp(request.headers);
    const ipLimit = await checkOtpSendRateLimit(ip);
    if (!ipLimit.allowed) {
      if (ipLimit.unavailable) {
        return NextResponse.json({ error: "Verification service temporarily unavailable." }, { status: 503 });
      }
      return NextResponse.json({ error: "Too many OTP requests. Please try again later." }, { status: 429 });
    }

    const po = await prisma.purchaseOrder.findFirst({
      where: { id: params.id, builderId: user.id },
      include: { builder: true },
    });

    if (!po) {
      return NextResponse.json({ error: "Purchase order not found" }, { status: 404 });
    }

    if (po.status !== PurchaseOrderStatus.DRAFT) {
      return NextResponse.json({ error: "Only draft purchase orders can be approved" }, { status: 400 });
    }

    const realEmail = po.builder.email && !isPlaceholderEmail(po.builder.email) ? po.builder.email : null;
    const whatsappTarget = resolveWhatsappTarget(po.builder);

    if (!po.builder.email || (!whatsappTarget && !realEmail)) {
      return NextResponse.json(
        { error: "No registered WhatsApp number or email on file to send the approval OTP to." },
        { status: 400 }
      );
    }

    if (isCentralizedOtpEngineEnabled()) {
      const backendUrl = getBackendApiUrl();
      if (whatsappTarget) {
        const waRes = await callCentralizedOtpEndpoint({
          service: "web",
          backendUrl,
          action: "send",
          clientIp: ip,
          user: { id: user.id, email: po.builder.email, name: user.name },
          body: {
            purpose: OtpPurpose.PO_APPROVAL_OTP,
            channel: "whatsapp",
            identifier: po.builder.email,
            deliveryTarget: whatsappTarget,
            userId: user.id,
            purchaseOrderId: po.id,
          },
        });
        if (waRes.ok && waRes.data?.ok) {
          return NextResponse.json({
            ok: true,
            channel: "WHATSAPP",
            maskedTarget: waRes.data.maskedTarget,
            message: `OTP sent via WhatsApp to ${waRes.data.maskedTarget}.`,
          });
        }
        if (waRes.data?.code === "COOLDOWN" || waRes.data?.code === "RATE_LIMITED" || waRes.status === 429) {
          return NextResponse.json(
            { error: waRes.data?.message || "Too many OTP requests. Please try again later." },
            { status: 429 }
          );
        }
        if (!realEmail) {
          return NextResponse.json(
            { error: waRes.data?.message || "Unable to send OTP via WhatsApp." },
            { status: 503 }
          );
        }
      }

      const emailRes = await callCentralizedOtpEndpoint({
        service: "web",
        backendUrl,
        action: "send",
        clientIp: ip,
        user: { id: user.id, email: po.builder.email, name: user.name },
        body: {
          purpose: OtpPurpose.PO_APPROVAL_OTP,
          channel: "email",
          identifier: po.builder.email,
          deliveryTarget: realEmail,
          userId: user.id,
          purchaseOrderId: po.id,
        },
      });
      if (!emailRes.ok || !emailRes.data?.ok) {
        const status = emailRes.data?.code === "COOLDOWN" || emailRes.data?.code === "RATE_LIMITED" || emailRes.status === 429 ? 429 : 503;
        return NextResponse.json(
          { error: emailRes.data?.message || "Unable to send approval OTP." },
          { status }
        );
      }
      return NextResponse.json({
        ok: true,
        channel: "EMAIL",
        maskedTarget: emailRes.data.maskedTarget,
        message: `OTP sent to your registered email (${emailRes.data.maskedTarget}).`,
      });
    }

    // Scoped to (purpose, identifier=po.builder.email, purchaseOrderId) — matches
    // approve/route.ts's verification scope even when delivered over WhatsApp
    // (phone-login builders carry a synthetic `@phone.buildohub.in` User.email).
    const issued = await issueOtpChallenge({
      purpose: OtpPurpose.PO_APPROVAL_OTP,
      identifier: po.builder.email,
      userId: user.id,
      purchaseOrderId: po.id,
    });

    if (!issued.ok) {
      return NextResponse.json({ error: issued.message }, { status: 429 });
    }

    // Prefer WhatsApp (matches login OTP primary channel and works for
    // phone-registered builders whose User.email is `@phone.buildohub.in`).
    if (whatsappTarget) {
      const waDelivery = await deliverOtpViaWhatsApp(issued.challengeId, whatsappTarget, issued.otp);
      if (waDelivery.ok) {
        return NextResponse.json({
          ok: true,
          channel: waDelivery.channel,
          maskedTarget: waDelivery.maskedTarget,
          message: `OTP sent via WhatsApp to ${waDelivery.maskedTarget}.`,
        });
      }
      if (!realEmail) {
        return NextResponse.json({ error: waDelivery.message }, { status: 503 });
      }
    }

    // SMS (MSG91) is currently disabled (same as C20) — deliver to real email
    // when no WhatsApp number is available or as fallback when WhatsApp fails.
    const delivery = await deliverOtp(
      issued.challengeId,
      { phone: po.builder.phone ?? null, email: realEmail },
      issued.otp
    );

    if (!delivery.ok) {
      return NextResponse.json({ error: delivery.message }, { status: 503 });
    }

    return NextResponse.json({
      ok: true,
      channel: delivery.channel,
      maskedTarget: delivery.maskedTarget,
      message:
        delivery.channel === "EMAIL"
          ? `OTP sent to your registered email (${delivery.maskedTarget}).`
          : `OTP sent via SMS to ${delivery.maskedTarget}.`,
    });
  } catch (error) {
    console.error("Purchase order send-otp error:", error);
    return NextResponse.json({ error: "Failed to send OTP" }, { status: 500 });
  }
}
