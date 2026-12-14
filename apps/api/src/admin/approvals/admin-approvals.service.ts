import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import { AdminApprovalStatus } from "@matsrc/db";
import { AuditService } from "src/admin/audit/audit.service";
import { PrismaService } from "src/prisma/prisma.service";

@Injectable()
export class AdminApprovalsService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly auditService?: AuditService
  ) {}

  async list(status?: AdminApprovalStatus) {
    return this.prisma.pendingAdminApproval.findMany({
      where: status ? { status } : undefined,
      include: {
        requestedBy: { select: { id: true, name: true, email: true } },
        approvedBy: { select: { id: true, name: true, email: true } },
        rejectedBy: { select: { id: true, name: true, email: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
  }

  async createRequest(params: {
    action: string;
    entityType: string;
    entityId: string;
    amountInr?: number | null;
    payload: unknown;
    requestedById: string;
    reason?: string | null;
  }) {
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const created = await this.prisma.pendingAdminApproval.create({
      data: {
        action: params.action,
        entityType: params.entityType,
        entityId: params.entityId,
        amountInr: params.amountInr ?? null,
        payload: (params.payload ?? {}) as any,
        requestedById: params.requestedById,
        reason: params.reason ?? null,
        expiresAt,
      },
    });

    await this.auditService?.recordAudit({
      actorId: params.requestedById,
      action: "FOUR_EYES_APPROVAL_REQUESTED",
      entityType: params.entityType,
      entityId: params.entityId,
      metadata: { approvalId: created.id, approvalAction: params.action, amountInr: params.amountInr ?? null },
    });

    return created;
  }

  async approve(approvalId: string, approverId: string, meta?: { ip?: string | null; userAgent?: string | null }) {
    const now = new Date();
    const existing = await this.prisma.pendingAdminApproval.findUnique({
      where: { id: approvalId },
    });
    if (!existing) {
      throw new NotFoundException("Approval request not found");
    }
    if (existing.requestedById === approverId) {
      throw new ConflictException({
        code: "FOUR_EYES_SELF_APPROVAL_FORBIDDEN",
        message: "Four-eyes policy forbids approving your own request",
      });
    }
    if (existing.status !== "PENDING") {
      throw new BadRequestException(`Approval request is already ${existing.status}`);
    }
    if (existing.expiresAt.getTime() <= now.getTime()) {
      await this.prisma.pendingAdminApproval.update({
        where: { id: approvalId },
        data: { status: "EXPIRED", decidedAt: now },
      });
      throw new BadRequestException("Approval request has expired");
    }

    const updated = await this.prisma.pendingAdminApproval.updateMany({
      where: {
        id: approvalId,
        status: "PENDING",
        requestedById: { not: approverId },
        expiresAt: { gt: now },
      },
      data: {
        status: "APPROVED",
        approvedById: approverId,
        decidedAt: now,
      },
    });

    if (updated.count !== 1) {
      throw new ConflictException("Approval request could not be transitioned cleanly");
    }

    await this.auditService?.recordAudit({
      actorId: approverId,
      action: "FOUR_EYES_APPROVAL_APPROVED",
      entityType: existing.entityType,
      entityId: existing.entityId,
      ip: meta?.ip ?? null,
      userAgent: meta?.userAgent ?? null,
      metadata: { approvalId, requestedById: existing.requestedById, action: existing.action },
    });

    return this.prisma.pendingAdminApproval.findUnique({ where: { id: approvalId } });
  }

  async reject(
    approvalId: string,
    actorId: string,
    reason?: string,
    meta?: { ip?: string | null; userAgent?: string | null }
  ) {
    const now = new Date();
    const existing = await this.prisma.pendingAdminApproval.findUnique({
      where: { id: approvalId },
    });
    if (!existing) throw new NotFoundException("Approval request not found");
    if (existing.status !== "PENDING") {
      throw new BadRequestException(`Approval request is already ${existing.status}`);
    }

    await this.prisma.pendingAdminApproval.update({
      where: { id: approvalId },
      data: {
        status: "REJECTED",
        rejectedById: actorId,
        reason: reason?.trim() || existing.reason,
        decidedAt: now,
      },
    });

    await this.auditService?.recordAudit({
      actorId,
      action: "FOUR_EYES_APPROVAL_REJECTED",
      entityType: existing.entityType,
      entityId: existing.entityId,
      ip: meta?.ip ?? null,
      userAgent: meta?.userAgent ?? null,
      metadata: { approvalId, reason: reason?.trim() || null },
    });

    return { ok: true, id: approvalId, status: "REJECTED" };
  }
}

