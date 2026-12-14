import { Injectable, NotFoundException, Optional } from "@nestjs/common";
import { KycStatus, maskEmail } from "@matsrc/db";
import { AuditService } from "src/admin/audit/audit.service";
import { PrismaService } from "src/prisma/prisma.service";

@Injectable()
export class KycService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly auditService?: AuditService
  ) {}

  async findAllPending(actor?: { userId?: string; ip?: string | null; userAgent?: string | null }) {
    const docs = await this.prisma.kycDocument.findMany({
      where: { verified: false },
      include: {
        user: { select: { id: true, name: true, email: true } },
      },
      orderBy: { createdAt: "desc" },
    });

    await this.auditService?.recordAudit({
      actorId: actor?.userId ?? "system",
      action: "ADMIN_KYC_LIST_VIEWED",
      entityType: "KycDocument",
      entityId: "pending",
      ip: actor?.ip ?? null,
      userAgent: actor?.userAgent ?? null,
      metadata: { count: docs.length },
    });

    const maskPii = process.env.ADMIN_PII_MASKING_ENFORCED === "true";
    return docs.map((doc) => ({
      id: doc.id,
      userId: doc.userId,
      vendorName: doc.user.name,
      vendorEmail: maskPii ? maskEmail(doc.user.email) : doc.user.email,
      type: doc.type,
      fileUrl: doc.fileUrl,
      createdAt: doc.createdAt,
    }));
  }

  async review(
    documentId: string,
    verified: boolean,
    actorId: string,
    note?: string,
    meta?: { ip?: string | null; userAgent?: string | null }
  ) {
    const document = await this.prisma.kycDocument.findUnique({
      where: { id: documentId },
      include: { user: { select: { id: true, kycStatus: true } } },
    });

    if (!document) throw new NotFoundException("KYC document not found");
    const beforeState = { verified: document.verified, kycStatus: document.user.kycStatus };

    const updatedDoc = await this.prisma.kycDocument.update({
      where: { id: documentId },
      data: { verified },
    });

    let nextKycStatus: KycStatus;
    if (verified) {
      const unverifiedCount = await this.prisma.kycDocument.count({
        where: { userId: document.userId, verified: false },
      });
      nextKycStatus = unverifiedCount === 0 ? KycStatus.APPROVED : KycStatus.PENDING;
      await this.prisma.user.update({
        where: { id: document.userId },
        data: { kycStatus: nextKycStatus },
      });
    } else {
      nextKycStatus = KycStatus.REJECTED;
      await this.prisma.user.update({
        where: { id: document.userId },
        data: { kycStatus: KycStatus.REJECTED },
      });
    }

    await this.auditService?.recordAudit({
      actorId,
      action: "KYC_DOCUMENT_REVIEWED",
      entityType: "KycDocument",
      entityId: documentId,
      beforeState,
      afterState: { verified: updatedDoc.verified, kycStatus: nextKycStatus },
      ip: meta?.ip ?? null,
      userAgent: meta?.userAgent ?? null,
      metadata: { verified, note: note || null },
    });

    return { id: updatedDoc.id, verified: updatedDoc.verified };
  }
}
