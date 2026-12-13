import { Injectable, Optional } from "@nestjs/common";
import { consumeSlidingWindowRateLimit, runWithDistributedIdempotency } from "@matsrc/db/lib/redis-rate-limit";
import { PrismaService } from "src/prisma/prisma.service";
import {
  MAX_INVALID_RETRIES,
  MainFlow,
  SESSION_IDLE_TIMEOUT_MS,
  WhatsAppSession,
} from "./whatsapp.types";

/**
 * Server-side session/context store keyed by phone number (not by any WhatsApp-native
 * session concept). Also doubles as:
 *  - a short-lived idempotency cache for mutating actions (per action key), so duplicate
 *    webhook deliveries from WhatsApp retries don't double-apply a price change/decision/
 *    status update.
 *  - a simple per-supplier-per-minute rate limiter for price-update and enquiry-decision
 *    actions, guarding against fat-finger loops / accidental double submits.
 *  - persistent database backing via `AuditLog` so session state survives across
 *    serverless lambda cold starts and multi-instance deployments.
 */
@Injectable()
export class WhatsAppSessionService {
  private readonly sessions = new Map<string, WhatsAppSession>();

  private static readonly IDEMPOTENCY_TTL_MS = 5 * 60 * 1000;
  private static readonly RATE_LIMIT_WINDOW_MS = 60 * 1000;
  private static readonly RATE_LIMIT_MAX_ACTIONS = 5;

  constructor(@Optional() private readonly prisma?: PrismaService) {}

  cleanPhone(phone: string): string {
    return phone.replace(/^whatsapp:/, "").replace(/^\+/, "").replace(/\s+/g, "");
  }

  get(phone: string): WhatsAppSession | undefined {
    const clean = this.cleanPhone(phone);
    const session = this.sessions.get(clean) || this.sessions.get(phone);
    if (!session) return undefined;

    if (Date.now() - session.updatedAt > SESSION_IDLE_TIMEOUT_MS) {
      this.sessions.delete(clean);
      this.sessions.delete(phone);
      return undefined;
    }

    return session;
  }

  /**
   * Retrieves an active session from in-memory cache or restores it from persistent
   * database storage if running on a new/different serverless instance.
   */
  async getOrRestore(phone: string): Promise<WhatsAppSession | undefined> {
    const inMem = this.get(phone);
    if (inMem) return inMem;

    if (!this.prisma) return undefined;

    const clean = this.cleanPhone(phone);
    try {
      const row = await this.prisma.auditLog.findFirst({
        where: {
          action: "WHATSAPP_SESSION_STATE",
          entityType: "WhatsAppSession",
          OR: [{ entityId: clean }, { entityId: `+${clean}` }],
        },
        orderBy: { createdAt: "desc" },
      });

      if (!row || !row.metadata) return undefined;
      const session = row.metadata as unknown as WhatsAppSession;
      if (Date.now() - (session.updatedAt || 0) > SESSION_IDLE_TIMEOUT_MS) {
        return undefined;
      }

      this.sessions.set(clean, session);
      return session;
    } catch {
      return undefined;
    }
  }

  private persist(session: WhatsAppSession): void {
    if (!this.prisma) return;
    const clean = this.cleanPhone(session.phone);
    this.prisma.auditLog
      .create({
        data: {
          actorId: session.userId || "system",
          action: "WHATSAPP_SESSION_STATE",
          entityType: "WhatsAppSession",
          entityId: clean,
          metadata: session as any,
        },
      })
      .catch(() => {});
  }

  create(params: {
    phone: string;
    userId: string;
    email?: string | null;
    name?: string | null;
    supplierProfileId: string;
    language?: "en" | "regional";
  }): WhatsAppSession {
    const now = Date.now();
    const clean = this.cleanPhone(params.phone);
    const session: WhatsAppSession = {
      phone: clean,
      userId: params.userId,
      email: params.email ?? null,
      name: params.name ?? null,
      supplierProfileId: params.supplierProfileId,
      language: params.language ?? "en",
      flow: "MAIN",
      step: "MAIN_MENU",
      context: {},
      invalidCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.sessions.set(clean, session);
    this.persist(session);
    return session;
  }


  update(phone: string, patch: Partial<Pick<WhatsAppSession, "flow" | "step" | "context" | "invalidCount" | "language">>): WhatsAppSession | undefined {
    const clean = this.cleanPhone(phone);
    const session = this.get(clean);
    if (!session) return undefined;

    const updated: WhatsAppSession = {
      ...session,
      ...patch,
      context: patch.context ?? session.context,
      updatedAt: Date.now(),
    };
    this.sessions.set(clean, updated);
    this.persist(updated);
    return updated;
  }

  resetToMainMenu(phone: string): WhatsAppSession | undefined {
    return this.update(phone, { flow: "MAIN", step: "MAIN_MENU", context: {}, invalidCount: 0 });
  }

  setFlow(phone: string, flow: MainFlow, step: string, context: Record<string, unknown> = {}): WhatsAppSession | undefined {
    return this.update(phone, { flow, step, context, invalidCount: 0 });
  }

  incrementInvalid(phone: string): number {
    const session = this.get(phone);
    if (!session) return 0;
    const invalidCount = session.invalidCount + 1;
    this.update(phone, { invalidCount });
    return invalidCount;
  }

  hasExceededRetries(phone: string): boolean {
    const session = this.get(phone);
    return !!session && session.invalidCount >= MAX_INVALID_RETRIES;
  }

  destroy(phone: string): void {
    const clean = this.cleanPhone(phone);
    this.sessions.delete(clean);
    this.sessions.delete(phone);
  }

  // ─────────────────────────────────────────────
  // Idempotency (survive duplicate webhook deliveries across serverless instances)
  // ─────────────────────────────────────────────

  async withIdempotency<T>(key: string, fn: () => Promise<T>): Promise<T> {
    return runWithDistributedIdempotency(
      `wa:idemp:${key}`,
      WhatsAppSessionService.IDEMPOTENCY_TTL_MS,
      fn
    );
  }

  // ─────────────────────────────────────────────
  // Distributed Rate Limiting (Upstash Redis + memory fallback)
  // ─────────────────────────────────────────────

  async isRateLimited(phone: string): Promise<boolean> {
    const clean = this.cleanPhone(phone);
    const result = await consumeSlidingWindowRateLimit({
      key: `wa:action:${clean}`,
      limit: WhatsAppSessionService.RATE_LIMIT_MAX_ACTIONS,
      windowMs: WhatsAppSessionService.RATE_LIMIT_WINDOW_MS,
    });
    return !result.allowed;
  }
}
