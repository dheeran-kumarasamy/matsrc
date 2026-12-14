import { createHmac, timingSafeEqual } from "crypto";
import { Controller, Get, Headers, HttpCode, HttpStatus, Inject, Logger, Post, Query, RawBodyRequest, Req, Res, UseGuards } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import type { Request, Response } from "express";
import { Public } from "src/auth/public.decorator";
import { maskPhone, summarizeInboundMessageForAudit } from "@matsrc/db";
import { ApiThrottlerGuard } from "../common/redis-throttler.storage";
import { WhatsAppRouterService } from "./whatsapp-router.service";
import { WhatsAppSessionService } from "./whatsapp-session.service";
import { WhatsAppAuditHelper } from "./whatsapp-audit.helper";
import { WHATSAPP_SEND_PROVIDER, WhatsAppSendAdapter } from "./adapters/whatsapp-send.interface";
import { WhatsAppWebhookStatusProcessorService } from "../notification-engine/whatsapp/whatsapp-webhook-status-processor.service";


type MetaWebhookMessage = {
  id: string;
  from: string;
  timestamp: string;
  type: string;
  text?: { body: string };
  interactive?: {
    type: string;
    list_reply?: { id: string; title: string };
    button_reply?: { id: string; title: string };
  };
  // Quick-reply TEMPLATE button tap (distinct from `interactive.button_reply`,
  // which only ever describes a tap on a Reply Button / List message THIS bot
  // sent as part of the menu flow). Meta always sets `type: "button"` for this
  // case and includes `context.id` — the wamid of the outbound TEMPLATE
  // message the tapped button belongs to (see
  // https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/button).
  // `button.payload` equals the static button's label text for a QUICK_REPLY
  // button (never a dynamic URL button, which generates no inbound webhook at
  // all — see InboundTemplateReplyFlow's doc comment for the full audit of
  // which templates/buttons this applies to).
  button?: { text: string; payload: string };
  context?: { id: string };
};

type MetaWebhookStatus = {
  id: string;
  status: "sent" | "delivered" | "read" | "failed";
  timestamp: string;
  recipient_id: string;
  errors?: unknown;
};

type MetaWebhookPayload = {
  object?: string;
  entry?: Array<{
    id: string;
    changes: Array<{
      field: string;
      value: {
        messaging_product?: string;
        metadata?: { display_phone_number: string; phone_number_id: string };
        messages?: MetaWebhookMessage[];
        statuses?: MetaWebhookStatus[];
      };
    }>;
  }>;
  // Simplified mock-friendly shape, retained for local/dev testing without a real
  // Meta webhook payload (see `MockWhatsAppSendAdapter`-based dev flow).
  phone?: string;
  from?: string;
  text?: string;
  message?: string;
};

/**
 * Webhook endpoints for the Supplier WhatsApp bot.
 *
 * Supports both:
 *  - The real WhatsApp Cloud API webhook shape (`entry[].changes[].value.messages[]` /
 *    `.statuses[]`), verified via `X-Hub-Signature-256` when `WHATSAPP_APP_SECRET` is
 *    configured (i.e. in production / `WHATSAPP_ADAPTER=meta`).
 *  - A simplified `{phone, text}` mock shape for local/dev/test use with
 *    `MockWhatsAppSendAdapter`, where no signature is present/required.
 */
@Public()
@UseGuards(ApiThrottlerGuard)
@Throttle({ default: { limit: 120, ttl: 60_000 } })
@Controller("whatsapp/webhook")
export class WhatsAppController {
  private readonly logger = new Logger(WhatsAppController.name);

  constructor(
    private readonly router: WhatsAppRouterService,
    private readonly sessionService: WhatsAppSessionService,
    private readonly auditHelper: WhatsAppAuditHelper,
    @Inject(WHATSAPP_SEND_PROVIDER) private readonly sendAdapter: WhatsAppSendAdapter,
    private readonly webhookStatusProcessor: WhatsAppWebhookStatusProcessorService
  ) {}


  private isProductionRuntime(): boolean {
    return (
      process.env.VERCEL_ENV === "production" ||
      (process.env.NODE_ENV === "production" && process.env.VERCEL_ENV !== "preview")
    );
  }

  /** WhatsApp Cloud API verification handshake. */
  @Get()
  verify(
    @Query("hub.mode") mode: string | undefined,
    @Query("hub.verify_token") token: string | undefined,
    @Query("hub.challenge") challenge: string | undefined,
    @Res() res: Response
  ) {
    const configuredToken = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN?.trim();
    const expectedToken = configuredToken || (this.isProductionRuntime() ? "" : "matsrc-dev-verify-token");
    if (!expectedToken) {
      this.logger.error("[WhatsApp Webhook] Rejecting verification handshake: WHATSAPP_WEBHOOK_VERIFY_TOKEN is not configured in production");
      res.status(HttpStatus.FORBIDDEN).send("verification_failed");
      return;
    }
    if (mode === "subscribe" && token === expectedToken) {
      res.status(HttpStatus.OK).send(challenge ?? "");
      return;
    }
    res.status(HttpStatus.FORBIDDEN).send("verification_failed");
  }

  /** Inbound message / delivery-status webhook. */
  @Post()
  @HttpCode(HttpStatus.OK)
  async receive(
    @Req() req: RawBodyRequest<Request>,
    @Headers("x-hub-signature-256") signatureHeader: string | undefined,
    @Res() res: Response
  ) {
    // Meta expects a fast 200 ack for every webhook delivery, retrying (with backoff) on
    // anything else. Wrapping the whole handler means an unexpected error downstream
    // (router/audit/send-adapter) never surfaces as a 5xx here, which would otherwise
    // trigger duplicate re-deliveries for an event we may have already partially processed.
    //
    // Request-scoped timing via `performance.now()` instead of `console.time`/`timeEnd`:
    // those use a single global label keyed by string, so concurrent webhook deliveries
    // (very common — Meta can fire several in quick succession) stomp on each other's
    // timers and log bogus durations / "No such label" warnings. A local `startTime`
    // closes over this specific invocation only.
    const startTime = performance.now();
    try {
      await this.processWebhookEvent(req, signatureHeader, res);
    } catch (error) {
      this.logger.error("Unhandled error processing WhatsApp webhook", error as Error);
      if (!res.headersSent) {
        res.status(HttpStatus.OK).send("EVENT_RECEIVED");
      }
    } finally {
      const duration = (performance.now() - startTime).toFixed(2);
      console.log(`[WhatsApp Webhook] Processed in ${duration}ms`);
    }
  }

  private async processWebhookEvent(
    req: RawBodyRequest<Request>,
    signatureHeader: string | undefined,
    res: Response
  ): Promise<void> {
    const body = req.body as MetaWebhookPayload;
    const appSecret = process.env.WHATSAPP_APP_SECRET?.trim();

    if (this.isProductionRuntime() && !appSecret) {
      this.logger.error(
        "[WhatsApp Webhook] Rejecting webhook request: WHATSAPP_APP_SECRET is not configured in production"
      );
      res.status(HttpStatus.UNAUTHORIZED).json({ ok: false, error: "Webhook signature secret is not configured" });
      return;
    }

    // Outside production (dev/test/preview without a secret), allow mock flows;
    // whenever a secret is present (or always in production), verify X-Hub-Signature-256.
    if (appSecret) {
      if (!this.isValidSignature(req.rawBody, signatureHeader, appSecret)) {
        this.logger.warn(
          `[WhatsApp Webhook] Signature verification failed (rawBody=${!!req.rawBody}, signatureHeader=${!!signatureHeader})`
        );
        res.status(HttpStatus.UNAUTHORIZED).json({ ok: false, error: "Invalid webhook signature" });
        return;
      }
    }

    // Meta's real Cloud API payloads are always `{ object: "whatsapp_business_account", ... }`.
    // The simplified `{phone, text}` mock shape used in local/dev/test has no `object` field,
    // so we only gate on it when it's present — this keeps the mock flow working unchanged
    // while giving us an explicit, documented check against the real Meta contract.
    if (body?.object !== undefined && body.object !== "whatsapp_business_account") {
      this.logger.warn(`[WhatsApp Webhook] Ignoring unrecognized payload object: ${body.object}`);
      res.status(HttpStatus.OK).send("EVENT_RECEIVED");
      return;
    }

    const value = body.entry?.[0]?.changes?.[0]?.value;

    if (value?.statuses && value.statuses.length > 0) {
      for (const status of value.statuses) {
        this.logger.log(
          `[WhatsApp Webhook] Status update for message ${status.id}: ${status.status} (recipient ${maskPhone(status.recipient_id)})`
        );
      }
    }

    const statuses = this.extractStatuses(body);
    if (statuses.length > 0) {
      await this.handleDeliveryStatuses(statuses);
    }

    const firstMessage = value?.messages?.[0];
    if (firstMessage) {
      const messageText =
        firstMessage.text?.body ??
        firstMessage.interactive?.list_reply?.title ??
        firstMessage.interactive?.button_reply?.title ??
        "";
      this.logger.log(
        `[WhatsApp Webhook] Incoming message from ${maskPhone(firstMessage.from)} (len=${messageText.length}, id=${firstMessage.id}, type=${firstMessage.type})`
      );
    }

    const inbound = this.extractInboundMessage(body);
    if (!inbound) {
      // Statuses-only payload (or nothing actionable) — acknowledge with 200 so Meta
      // doesn't retry, per its webhook contract.
      res.status(HttpStatus.OK).send("EVENT_RECEIVED");
      return;
    }

    const { phone, text, messageId, templateButtonPayload, templateMessageId } = inbound;

    if (!phone) {
      res.status(HttpStatus.OK).send("EVENT_RECEIVED");
      return;
    }

    try {
      await this.auditHelper.record({
        actorId: "system",
        action: "WHATSAPP_INBOUND_MESSAGE",
        entityType: "WhatsAppMessage",
        entityId: messageId ?? `inbound-${Date.now()}`,
        metadata: {
          phoneMasked: maskPhone(phone),
          ...summarizeInboundMessageForAudit(text),
          type: firstMessage?.type,
          templateMessageId,
          hasButtonPayload: Boolean(templateButtonPayload),
        },
      });
    } catch {
      // Best-effort audit
    }

    // Dedup inbound webhook retries by Meta's `messages[].id` (a separate concern from
    // the per-mutating-action idempotency already implemented in
    // `WhatsAppSessionService.withIdempotency`, which is keyed per action, not per
    // inbound delivery).
    const handleInboundMessageStart = performance.now();

    const reply = messageId
      ? await this.sessionService.withIdempotency(
          `webhook-message:${messageId}`,
          () => this.router.handleInboundMessage(phone, text, { templateButtonPayload, templateMessageId })
        )
      : await this.router.handleInboundMessage(phone, text, { templateButtonPayload, templateMessageId });

    console.log(`[WhatsApp Webhook] handleInboundMessage took ${(performance.now() - handleInboundMessageStart).toFixed(2)}ms`);

    const sendReplyStart = performance.now();

    try {
      const sendResult = await this.sendAdapter.send(phone, reply);
      try {
        await this.auditHelper.record({
          actorId: "system",
          action: "WHATSAPP_BOT_REPLY",
          entityType: "WhatsAppMessage",
          entityId: sendResult.externalId || `reply-${Date.now()}`,
          metadata: {
            recipientPhoneMasked: maskPhone(phone),
            replyKind: reply.kind,
            provider: sendResult.provider,
            externalId: sendResult.externalId,
          },
        });
      } catch {
        // Best-effort audit
      }
    } catch (error) {
      this.logger.error(`Failed to send reply to ${maskPhone(phone)}`, error as Error);
      try {
        await this.auditHelper.record({
          actorId: "system",
          action: "WHATSAPP_BOT_REPLY_FAILED",
          entityType: "WhatsAppMessage",
          entityId: messageId ?? `reply-failed-${Date.now()}`,
          metadata: {
            recipientPhoneMasked: maskPhone(phone),
            error: (error as Error).message,
          },
        });
      } catch {
        // Best-effort audit
      }
    } finally {
      console.log(`[WhatsApp Webhook] sendReply took ${(performance.now() - sendReplyStart).toFixed(2)}ms`);
    }

    res.status(HttpStatus.OK).send("EVENT_RECEIVED");
  }


  private isValidSignature(rawBody: Buffer | undefined, signatureHeader: string | undefined, appSecret: string): boolean {
    if (!rawBody || !signatureHeader || !signatureHeader.startsWith("sha256=")) {
      return false;
    }

    const expectedSignature = createHmac("sha256", appSecret).update(rawBody).digest("hex");
    const providedSignature = signatureHeader.slice("sha256=".length);

    const expectedBuffer = Buffer.from(expectedSignature, "hex");
    const providedBuffer = Buffer.from(providedSignature, "hex");

    if (expectedBuffer.length !== providedBuffer.length) {
      return false;
    }

    return timingSafeEqual(expectedBuffer, providedBuffer);
  }

  private extractStatuses(body: MetaWebhookPayload): MetaWebhookStatus[] {
    const statuses: MetaWebhookStatus[] = [];
    for (const entry of body.entry ?? []) {
      for (const change of entry.changes ?? []) {
        if (change.value?.statuses) {
          statuses.push(...change.value.statuses);
        }
      }
    }
    return statuses;
  }

  private async handleDeliveryStatuses(statuses: MetaWebhookStatus[]): Promise<void> {
    for (const status of statuses) {
      try {
        await this.auditHelper.recordDeliveryStatus({
          actorId: "system",
          messageId: status.id,
          status: status.status,
          recipientPhone: status.recipient_id,
          timestamp: status.timestamp,
          errors: status.errors,
        });
      } catch {
        // Best-effort audit trail — never fail the webhook response over a logging issue.
      }
    }

    // Notification Engine (Phase 7): additionally reconcile against
    // WhatsAppMessageLog for sends originated by the new NotificationEngine
    // (WhatsappNotificationService) — separate concern from the AuditLog
    // trail above, never blocking/failing the webhook on error.
    try {
      await this.webhookStatusProcessor.processStatuses(statuses);
    } catch {
      // Best-effort — never fail the webhook response over a logging issue.
    }
  }

  private extractInboundMessage(
    body: MetaWebhookPayload
  ): { phone: string; text: string; messageId?: string; templateButtonPayload?: string; templateMessageId?: string } | null {
    for (const entry of body.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const message = change.value?.messages?.[0];
        if (message) {
          const text =
            message.text?.body ??
            message.interactive?.list_reply?.id ??
            message.interactive?.button_reply?.id ??
            message.button?.payload ??
            "";
          return {
            phone: message.from,
            text,
            messageId: message.id,
            // Only set for a quick-reply TEMPLATE button tap (message.type === "button")
            // — never for a menu-flow Reply Button/List tap, which already carries its own
            // routable `id` via `interactive.*_reply.id` above and has no originating
            // template message to correlate against.
            templateButtonPayload: message.type === "button" ? message.button?.payload : undefined,
            templateMessageId: message.type === "button" ? message.context?.id : undefined,
          };
        }
      }
    }

    // Fallback: simplified mock-friendly shape used in local/dev/test.
    const phone = body.phone ?? body.from;
    const text = body.text ?? body.message ?? "";
    if (phone) {
      return { phone, text };
    }

    return null;
  }
}
