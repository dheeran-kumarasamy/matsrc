import { Injectable } from "@nestjs/common";
import { hashAuditValue } from "@matsrc/db";
import { dispatchSecurityAlert } from "@matsrc/db/lib/security-alert-webhook";
import { incrementFixedWindowCounter } from "@matsrc/db/lib/redis-rate-limit";
import { PrismaService } from "src/prisma/prisma.service";

export type AuditLogEntry = {
  id: string;
  actorId: string;
  action: string;
  entityType: string;
  entityId: string;
  metadata: unknown;
  createdAt: Date;
};

export type AuditFilters = {
  limit?: number;
  category?: string;
  actorId?: string;
  action?: string;
  entityId?: string;
  from?: string;
  to?: string;
};

// Maps the spec's filter categories to entityType prefixes/values used across the AuditLog table.
const CATEGORY_ENTITY_TYPE_MAP: Record<string, string[]> = {
  Pricing: [
    "PricingCanonicalSku",
    "PricingSkuAlias",
    "PricingSource",
    "PricingSourceEndpoint",
    "PricingObservation",
    "PricingAnomaly",
    "PricingDistrictPriceDaily",
  ],
  Sources: ["PricingSource"],
  Endpoints: ["PricingSourceEndpoint"],
  Rollups: ["PricingDistrictPriceDaily", "PricingRollup"],
  Mappings: ["PricingCanonicalSku", "PricingSkuAlias"],
  Anomalies: ["PricingAnomaly"],
  Compliance: ["PricingSource"],
  Users: ["User"],
};

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  private buildWhere(filters: AuditFilters) {
    const where: Record<string, unknown> = {};

    if (filters.category && CATEGORY_ENTITY_TYPE_MAP[filters.category]) {
      where.entityType = { in: CATEGORY_ENTITY_TYPE_MAP[filters.category] };
    }
    if (filters.actorId) {
      where.actorId = { contains: filters.actorId, mode: "insensitive" };
    }
    if (filters.action) {
      where.action = { contains: filters.action, mode: "insensitive" };
    }
    if (filters.entityId) {
      where.entityId = filters.entityId;
    }
    if (filters.from || filters.to) {
      const createdAt: Record<string, Date> = {};
      if (filters.from) createdAt.gte = new Date(filters.from);
      if (filters.to) createdAt.lte = new Date(filters.to);
      where.createdAt = createdAt;
    }

    return where;
  }

  async findRecent(filters: AuditFilters = {}): Promise<AuditLogEntry[]> {
    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 500);
    const where = this.buildWhere(filters);

    const logs = await this.prisma.auditLog.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: limit,
    });

    return logs.map((log) => ({
      id: log.id,
      actorId: log.actorId,
      action: log.action,
      entityType: log.entityType,
      entityId: log.entityId,
      metadata: log.metadata,
      createdAt: log.createdAt,
    }));
  }

  async recordAudit(params: {
    actorId: string;
    action: string;
    entityType: string;
    entityId: string;
    beforeState?: unknown;
    afterState?: unknown;
    ip?: string | null;
    userAgent?: string | null;
    requestId?: string | null;
    metadata?: unknown;
  }): Promise<void> {
    try {
      await this.prisma.auditLog.create({
        data: {
          actorId: params.actorId || "system",
          action: params.action,
          entityType: params.entityType,
          entityId: params.entityId,
          beforeState: params.beforeState ?? undefined,
          afterState: params.afterState ?? undefined,
          ipHash: hashAuditValue(params.ip ?? null),
          userAgent: params.userAgent ? String(params.userAgent).slice(0, 256) : null,
          requestId: params.requestId ? String(params.requestId).slice(0, 128) : null,
          metadata: params.metadata ?? undefined,
        },
      });
      await this.evaluateSecurityAlertRules(params).catch(() => {});
    } catch {
      // Non-blocking audit emission fallback
    }
  }

  private getIstHour(date: Date = new Date()): number {
    const istMinutes = date.getUTCHours() * 60 + date.getUTCMinutes() + 330;
    return Math.floor(((istMinutes % 1440) + 1440) % 1440 / 60);
  }

  async evaluateSecurityAlertRules(params: {
    actorId: string;
    action: string;
    entityType: string;
    entityId: string;
    ip?: string | null;
  }): Promise<void> {
    const actor = params.actorId || "anonymous";
    const action = params.action;

    if (action === "ADMIN_LOGIN_FAILED" || action === "ADMIN_LOGIN_LOCKOUT") {
      const spikes = await incrementFixedWindowCounter("sec:admin-failed:5m", 5 * 60_000, process.env);
      if (spikes.totalHits === 10) {
        await dispatchSecurityAlert({
          source: "matsrc-api",
          severity: "P1",
          eventType: "ADMIN_FAILED_LOGIN_SPIKE",
          actorId: actor,
          ip: params.ip ?? null,
          details: { count5m: spikes.totalHits },
        });
      }
    }

    if (
      action === "ADMIN_VENDOR_DETAIL_VIEWED" ||
      action === "ADMIN_KYC_LIST_VIEWED" ||
      action === "ADMIN_PII_REVEALED"
    ) {
      const bulkKyc = await incrementFixedWindowCounter(`sec:kyc-view:5m:${actor}`, 5 * 60_000, process.env);
      if (bulkKyc.totalHits === 15) {
        await dispatchSecurityAlert({
          source: "matsrc-api",
          severity: "P1",
          eventType: "ADMIN_BULK_KYC_ACCESS_ALERT",
          actorId: actor,
          ip: params.ip ?? null,
          details: { count5m: bulkKyc.totalHits, action },
        });
      }
    }

    if (
      action === "ADMIN_BUYER_INVOICES_BULK_EXPORT" ||
      action === "ADMIN_SUPPLIER_INVOICES_BULK_EXPORT" ||
      action === "ADMIN_SUPPLIER_RATES_EXPORT" ||
      action === "ADMIN_ROLE_CHANGED" ||
      action === "ADMIN_INVITE_CREATED"
    ) {
      await dispatchSecurityAlert({
        source: "matsrc-api",
        severity: "P2",
        eventType: action,
        actorId: actor,
        ip: params.ip ?? null,
        details: { entityType: params.entityType, entityId: params.entityId },
      });
    }

    if (process.env.ADMIN_OFF_HOURS_ALERT === "true" && action.startsWith("ADMIN_")) {
      const istHour = this.getIstHour();
      if (istHour >= 22 || istHour < 6) {
        const oncePerHour = await incrementFixedWindowCounter(`sec:offhours:1h:${actor}`, 60 * 60_000, process.env);
        if (oncePerHour.totalHits === 1) {
          await dispatchSecurityAlert({
            source: "matsrc-api",
            severity: "P2",
            eventType: "ADMIN_OFF_HOURS_ACCESS",
            actorId: actor,
            ip: params.ip ?? null,
            details: { istHour, action },
          });
        }
      }
    }
  }
}
