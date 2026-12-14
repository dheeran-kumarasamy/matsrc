import { Injectable, Logger } from "@nestjs/common";
import { maskPhone } from "@matsrc/db";
import { WhatsAppAuthService } from "./whatsapp-auth.service";
import { WhatsAppSessionService } from "./whatsapp-session.service";
import { WhatsAppAuditHelper } from "./whatsapp-audit.helper";
import { PriceUpdateFlow } from "./flows/price-update.flow";
import { EnquiryDecisionFlow } from "./flows/enquiry-decision.flow";
import { OrderStatusFlow } from "./flows/order-status.flow";
import { DailyReportFlow } from "./flows/daily-report.flow";
import { SupplierDailyPriceReplyFlow } from "./flows/supplier-daily-price-reply.flow";
import { InboundTemplateReplyFlow } from "./flows/inbound-template-reply.flow";

import {
  BotMessage,
  GLOBAL_RESET_KEYWORDS,
  HUMAN_HANDOFF_KEYWORDS,
  MainFlow,
  MENU_FOOTER,
  WhatsAppSession,
} from "./whatsapp.types";
import { isSameKeyword, parseSelectedSerials, parseSerialPriceInput } from "./whatsapp.utils";

const MAIN_MENU_ROWS: Array<{ id: MainFlow; title: string; description: string }> = [
  { id: "PRICE_UPDATE", title: "Update Product Price", description: "Change price of an active listing" },
  { id: "ENQUIRY_DECISION", title: "Accept/Reject Enquiry", description: "Action pending buyer enquiries" },
  { id: "ORDER_STATUS", title: "Order Status", description: "View orders & confirm delivery" },
  { id: "DAILY_REPORT", title: "Daily Report", description: "See your performance numbers" },
];

/**
 * Numeric free-text fallback for the main menu (in addition to matching the row `id`
 * directly, which is how a native WhatsApp Interactive List Message tap arrives —
 * `interactive.list_reply.id` is forwarded as inbound `text` by the controllers).
 * WhatsApp list rows are already visually numbered/ordered by the client itself, so row
 * `title`s must NOT also carry a manual "N. " prefix — that was the source of the
 * previous duplicate-numbering bug ("1. 1. Update Product Price") once flattened to
 * plain text by a text-only send adapter.
 */
const MAIN_MENU_NUMERIC_FALLBACK: Record<string, MainFlow> = {
  "1": "PRICE_UPDATE",
  "2": "ENQUIRY_DECISION",
  "3": "ORDER_STATUS",
  "4": "DAILY_REPORT",
};


/**
 * Top-level message router for the Supplier WhatsApp bot (spec §3 — Main menu &
 * navigation rules).
 *
 * Responsibilities:
 *  - Auth gate: verified-number lookup before granting any menu access.
 *  - Global keyword interception (MENU/HI/HELLO/START resets to main menu; AGENT/HELP
 *    hands off to a human agent) — takes priority over whatever flow/step the session is
 *    currently in, per spec.
 *  - Main-menu dispatch to the 4 flow classes.
 *  - 3-strikes-invalid escalation to human handoff (delegates to session service's
 *    invalid-attempt counter, which each flow also increments on its own invalid input).
 */
@Injectable()
export class WhatsAppRouterService {
  private readonly logger = new Logger(WhatsAppRouterService.name);

  constructor(
    private readonly authService: WhatsAppAuthService,
    private readonly sessionService: WhatsAppSessionService,
    private readonly auditHelper: WhatsAppAuditHelper,
    private readonly priceUpdateFlow: PriceUpdateFlow,
    private readonly enquiryDecisionFlow: EnquiryDecisionFlow,
    private readonly orderStatusFlow: OrderStatusFlow,
    private readonly dailyReportFlow: DailyReportFlow,
    private readonly dailyPriceReplyFlow: SupplierDailyPriceReplyFlow,
    private readonly inboundTemplateReplyFlow: InboundTemplateReplyFlow
  ) {}

  async handleInboundMessage(
    phone: string,
    rawText: string,
    templateContext?: { templateButtonPayload?: string; templateMessageId?: string }
  ): Promise<BotMessage> {
    const text = (rawText ?? "").trim();
    const upper = text.toUpperCase();

    // Quick-reply TEMPLATE button tap (C41 — see InboundTemplateReplyFlow's
    // doc comment for the full correlation/authorization contract).
    // Intercepted FIRST, before any menu/keyword/session handling, because
    // it is correlated by Meta's `context.id` (the wamid of the originating
    // template message) rather than by session state or text content — a
    // button's label text (e.g. "Review RFQ") could otherwise coincidentally
    // collide with a menu keyword. `tryHandle` is a safe no-op (returns
    // null) whenever this isn't actually a template button tap, the
    // originating send can't be correlated, or the caller can't be safely
    // re-authorized against the NotificationEvent's recipient — in every
    // such case this falls through to the existing handling below unchanged.
    if (templateContext?.templateMessageId) {
      const templateReply = await this.inboundTemplateReplyFlow.tryHandle(phone, templateContext);
      if (templateReply) {
        return templateReply;
      }
    }

    let session = await this.sessionService.getOrRestore(phone);

    if (HUMAN_HANDOFF_KEYWORDS.has(upper)) {
      if (session) this.sessionService.update(phone, { flow: "HUMAN_HANDOFF", step: "WAITING_FOR_AGENT" });
      await this.recordEscalation(session, phone, text);
      return this.humanHandoffMessage();
    }

    if (upper === "UPDATE PRICES" || upper === "UPDATE PRICE" || upper === "PRICES") {
      if (!session) {
        session = await this.authenticate(phone);
        if (!session) return this.registrationRequiredMessage();
      }
      return this.priceUpdateFlow.start(session);
    }

    // Direct supplier price update action: serial number selection (e.g. "4,5"),
    // price overrides (e.g. "4 - 295, 5 - 295"), or SAME.
    // Seamlessly handles replies even if serverless instance restarted or session timed out.
    if (!session || session.flow === "MAIN" || session.flow === "PRICE_UPDATE") {
      const selectedSerials = parseSelectedSerials(text);
      const isPriceEntries = parseSerialPriceInput(text).length > 0;
      const isSame = isSameKeyword(text);
      const isMainMenuNumeric = session?.flow === "MAIN" && /^[1-4]$/.test(text.trim());

      if ((selectedSerials.length > 0 && !isMainMenuNumeric) || isPriceEntries || isSame) {
        if (!session) {
          session = await this.authenticate(phone);
        }
        if (session) {
          await this.priceUpdateFlow.ensureCatalogueSession(session);
          return this.priceUpdateFlow.handle(session, text);
        }
      }
    }

    // Supplier Daily Price Update reply (Phase 1) — a SEPARATE inbound
    // workflow from the interactive menu flows below (spec §21: "Keep the
    // two concerns separate").
    if (!session || session.flow === "MAIN") {
      const dailyPriceReply = await this.dailyPriceReplyFlow.tryHandle(phone, text, session);
      if (dailyPriceReply) {
        return dailyPriceReply;
      }
    }

    if (GLOBAL_RESET_KEYWORDS.has(upper)) {
      if (session) {
        this.sessionService.resetToMainMenu(phone);
      } else {
        session = await this.authenticate(phone);
        if (!session) return this.registrationRequiredMessage();
      }
      return this.mainMenuMessage();
    }

    if (!session) {
      session = await this.authenticate(phone);
      if (!session) return this.registrationRequiredMessage();
      return this.mainMenuMessage();
    }

    if (session.flow === "HUMAN_HANDOFF") {
      // Once a human agent has taken over, the bot stays silent except for the global
      // reset keywords handled above, so it doesn't talk over the agent.
      return { kind: "text", text: "An agent has been notified and will assist you shortly. Reply MENU to return to the automated menu." };
    }

    if (session.flow === "MAIN") {
      return this.handleMainMenuSelection(session, text);
    }

    const flow = this.resolveFlow(session.flow);
    const reply = await flow.handle(session, text);

    if (this.sessionService.hasExceededRetries(phone)) {
      this.sessionService.update(phone, { flow: "HUMAN_HANDOFF", step: "WAITING_FOR_AGENT", invalidCount: 0 });
      await this.recordEscalation(session, phone, text);
      return this.humanHandoffMessage();
    }

    return reply;
  }

  private async handleMainMenuSelection(session: WhatsAppSession, text: string): Promise<BotMessage> {
    const choice = this.matchMainMenuChoice(text);
    if (!choice) {
      const invalidCount = this.sessionService.incrementInvalid(session.phone);
      if (invalidCount >= 3) {
        this.sessionService.update(session.phone, { flow: "HUMAN_HANDOFF", step: "WAITING_FOR_AGENT", invalidCount: 0 });
        await this.recordEscalation(session, session.phone, text);
        return this.humanHandoffMessage();
      }
      return { kind: "text", text: "Please select a valid option from the menu, or reply MENU to see it again." };
    }

    return this.resolveFlow(choice).start(session);
  }

  /**
   * Persists an AGENT/HELP (or 3-strikes) human-handoff escalation into the existing
   * `AuditLog` table (via `WhatsAppAuditHelper.recordEscalation`) so ops staff can see it
   * from the Admin portal's "WhatsApp Escalations" list — reusing the same
   * access-control pattern as `admin/disputes` rather than building a new inbox UI.
   */
  private async recordEscalation(session: WhatsAppSession | undefined, phone: string, lastMessage: string): Promise<void> {
    try {
      await this.auditHelper.recordEscalation({
        actorId: session?.userId ?? "system",
        phone,
        lastMessage,
      });
    } catch (error) {
      this.logger.error(`Failed to record WhatsApp escalation for ${maskPhone(phone)}`, error as Error);
    }
  }


  private matchMainMenuChoice(text: string): MainFlow | null {
    const trimmed = text.trim();
    const upper = trimmed.toUpperCase();

    if (upper === "UPDATE PRICES" || upper === "UPDATE PRICE" || upper === "PRICES") {
      return "PRICE_UPDATE";
    }

    // Path 1: a tapped Interactive List Message row arrives as its `id` (e.g.
    // "PRICE_UPDATE") via `interactive.list_reply.id`.
    const byId = MAIN_MENU_ROWS.find((row) => row.id === upper);
    if (byId) return byId.id;

    // Path 2: numeric free-text fallback for users who type instead of tapping.
    // Both paths converge on the same `resolveFlow(choice).start(session)` call below.
    return MAIN_MENU_NUMERIC_FALLBACK[trimmed] ?? null;
  }


  private resolveFlow(flow: MainFlow) {
    switch (flow) {
      case "PRICE_UPDATE":
        return this.priceUpdateFlow;
      case "ENQUIRY_DECISION":
        return this.enquiryDecisionFlow;
      case "ORDER_STATUS":
        return this.orderStatusFlow;
      case "DAILY_REPORT":
        return this.dailyReportFlow;
      default:
        throw new Error(`No flow handler registered for "${flow}"`);
    }
  }

  private async authenticate(phone: string): Promise<WhatsAppSession | undefined> {
    const identity = await this.authService.resolveByVerifiedNumber(phone);
    if (!identity) return undefined;

    return this.sessionService.create({
      phone,
      userId: identity.userId,
      email: identity.email,
      name: identity.name,
      supplierProfileId: identity.supplierProfileId,
      language: identity.language,
    });
  }

  private mainMenuMessage(): BotMessage {
    return {
      kind: "list",
      header: "Buildohub Supplier Bot",
      body: "How can I help you today?",
      buttonLabel: "View Options",
      rows: MAIN_MENU_ROWS.map((row) => ({ id: row.id, title: row.title, description: row.description })),
    };
  }


  private registrationRequiredMessage(): BotMessage {
    return {
      kind: "text",
      text: `We couldn't find a Buildohub supplier account linked to this WhatsApp number.\nRegister or update your contact number here: ${this.authService.getRegistrationLink()}`,
    };
  }

  private humanHandoffMessage(): BotMessage {
    return {
      kind: "text",
      text: `You're being connected to a human agent — they'll respond here shortly.\n\n${MENU_FOOTER}`,
    };
  }
}
