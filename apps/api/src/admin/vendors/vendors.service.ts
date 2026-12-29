import { BadRequestException, Injectable, NotFoundException, Optional } from "@nestjs/common";
import {
  computeAdminSupplierOverallScore,
  getConsolidatedSupplierRating,
  getConsolidatedSupplierRatings,
  KycStatus,
  maskEmail,
  maskGst,
  maskPhone,
  Role,
  shouldDeactivateProductsForKycStatus,
} from "@matsrc/db";
import { PrismaService } from "src/prisma/prisma.service";
import { AdminContextService } from "src/admin/admin-context.service";
import { AuditService } from "src/admin/audit/audit.service";
import { CreateAdminSupplierReviewDto } from "./dto/create-admin-supplier-review.dto";

function normalizeTags(tags?: string[]): string[] {
  if (!Array.isArray(tags)) return [];
  return Array.from(
    new Set(
      tags
        .map((t) => String(t).trim())
        .filter((t) => t.length > 0)
        .slice(0, 12)
    )
  );
}

@Injectable()
export class VendorsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly adminContext: AdminContextService,
    @Optional() private readonly auditService?: AuditService
  ) {}

  async findAll() {
    const users = await this.prisma.user.findMany({
      where: { role: Role.SUPPLIER },
      include: {
        supplierProfile: true,
        kycDocuments: { orderBy: { createdAt: "desc" } },
      },
      orderBy: { updatedAt: "desc" },
    });

    const supplierIds = users
      .map((u) => u.supplierProfile?.id)
      .filter((id): id is string => Boolean(id));
    const ratingsBySupplier = await getConsolidatedSupplierRatings(this.prisma as any, supplierIds);

    const maskPii = process.env.ADMIN_PII_MASKING_ENFORCED === "true";
    return users.map((user) => ({
      id: user.id,
      supplierProfileId: user.supplierProfile?.id ?? null,
      name: user.name,
      email: maskPii ? maskEmail(user.email) : user.email,
      phone: maskPii ? maskPhone(user.phone) : user.phone,
      kycStatus: user.kycStatus,
      companyName: user.supplierProfile?.companyName || null,
      kycDocuments: user.kycDocuments.length,
      updatedAt: user.updatedAt,
      consolidatedRating: user.supplierProfile?.id
        ? (ratingsBySupplier.get(user.supplierProfile.id) ?? null)
        : null,
    }));
  }

  async findOne(id: string, actor?: { userId?: string; ip?: string | null; userAgent?: string | null }) {
    const user = await this.prisma.user.findFirst({
      where: {
        role: Role.SUPPLIER,
        OR: [{ id }, { supplierProfile: { id } }],
      },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        whatsappNumber: true,
        gstin: true,
        kycStatus: true,
        role: true,
        createdAt: true,
        updatedAt: true,
        supplierProfile: {
          select: {
            id: true,
            userId: true,
            companyName: true,
            bisLicenceNo: true,
            bisVerified: true,
            verifiedBadge: true,
            gstin: true,
            region: true,
            createdAt: true,
            updatedAt: true,
          },
        },
        kycDocuments: {
          select: {
            id: true,
            type: true,
            fileUrl: true,
            verified: true,
            createdAt: true,
          },
          orderBy: { createdAt: "desc" },
        },
      },
    });

    if (!user) throw new NotFoundException("Vendor not found");

    const maskPii = process.env.ADMIN_PII_MASKING_ENFORCED === "true";
    const safeUser = maskPii
      ? {
          ...user,
          email: maskEmail(user.email),
          phone: maskPhone(user.phone),
          whatsappNumber: user.whatsappNumber ? maskPhone(user.whatsappNumber) : null,
          gstin: user.gstin ? maskGst(user.gstin) : null,
          supplierProfile: user.supplierProfile
            ? {
                ...user.supplierProfile,
                gstin: user.supplierProfile.gstin ? maskGst(user.supplierProfile.gstin) : null,
              }
            : null,
          piiMasked: true,
        }
      : user;

    await this.auditService?.recordAudit({
      actorId: actor?.userId ?? "system",
      action: "ADMIN_VENDOR_DETAIL_VIEWED",
      entityType: "User",
      entityId: user.id,
      ip: actor?.ip ?? null,
      userAgent: actor?.userAgent ?? null,
      metadata: { piiMasked: maskPii },
    });

    const supplierId = user.supplierProfile?.id;
    if (!supplierId) {
      return {
        ...safeUser,
        consolidatedRating: null,
        buyerRatings: [],
        adminReviews: [],
        recentOrders: [],
      };
    }

    const [consolidatedRating, buyerRatings, adminReviews, recentOrders] = await Promise.all([
      getConsolidatedSupplierRating(this.prisma as any, supplierId),
      this.prisma.supplierRating.findMany({
        where: { supplierId },
        select: {
          id: true,
          orderId: true,
          deliveryRating: true,
          qualityRating: true,
          comment: true,
          receiptFileName: true,
          createdAt: true,
          updatedAt: true,
          builder: { select: { id: true, name: true, legalName: true, email: true } },
          order: { select: { id: true, enquiryId: true, orderNumber: true } },
        },
        orderBy: { createdAt: "desc" },
      }),
      this.prisma.adminSupplierReview.findMany({
        where: { supplierId },
        select: {
          id: true,
          orderId: true,
          deliveryServiceRating: true,
          productQualityRating: true,
          serviceConvenienceRating: true,
          overallScore: true,
          tags: true,
          comment: true,
          createdAt: true,
          adminUser: { select: { id: true, name: true, email: true } },
          order: { select: { id: true, enquiryId: true, orderNumber: true } },
        },
        orderBy: { createdAt: "desc" },
      }),
      this.prisma.order.findMany({
        where: {
          OR: [{ selectedSupplierId: supplierId }, { items: { some: { supplierId } } }],
          status: { in: ["PROCESSING", "DISPATCHED", "DELIVERED"] },
        },
        select: {
          id: true,
          enquiryId: true,
          orderNumber: true,
          status: true,
          createdAt: true,
        },
        orderBy: { createdAt: "desc" },
        take: 25,
      }),
    ]);

    return {
      ...safeUser,
      consolidatedRating,
      buyerRatings: buyerRatings.map((r) => ({
        ...r,
        hasReceipt: Boolean(r.receiptFileName),
      })),
      adminReviews: adminReviews.map((r) => ({
        ...r,
        overallScore: Number(r.overallScore),
      })),
      recentOrders,
    };
  }

  async createReview(
    vendorId: string,
    dto: CreateAdminSupplierReviewDto,
    actor: { userId: string; email?: string | null; name?: string | null }
  ) {
    const vendor = await this.prisma.user.findFirst({
      where: {
        role: Role.SUPPLIER,
        OR: [{ id: vendorId }, { supplierProfile: { id: vendorId } }],
      },
      include: { supplierProfile: true },
    });

    if (!vendor) throw new NotFoundException("Vendor not found");
    if (!vendor.supplierProfile) {
      throw new BadRequestException("Supplier profile has not been initialized for this vendor");
    }

    const supplierId = vendor.supplierProfile.id;
    let linkedOrderId: string | null = null;
    if (dto.orderId && dto.orderId.trim()) {
      const order = await this.prisma.order.findFirst({
        where: {
          id: dto.orderId.trim(),
          OR: [{ selectedSupplierId: supplierId }, { items: { some: { supplierId } } }],
        },
        select: { id: true },
      });
      if (!order) {
        throw new BadRequestException("Selected order does not belong to this supplier");
      }
      linkedOrderId = order.id;
    }

    const admin = await this.adminContext.resolveAdminActor(actor);
    const overallScore = computeAdminSupplierOverallScore(dto);
    const tags = normalizeTags(dto.tags);

    const created = await this.prisma.adminSupplierReview.create({
      data: {
        supplierId,
        orderId: linkedOrderId,
        adminUserId: admin.id,
        deliveryServiceRating: dto.deliveryServiceRating,
        productQualityRating: dto.productQualityRating,
        serviceConvenienceRating: dto.serviceConvenienceRating,
        overallScore,
        tags,
        comment: dto.comment?.trim() || null,
      },
      include: {
        adminUser: { select: { id: true, name: true, email: true } },
        order: { select: { id: true, enquiryId: true, orderNumber: true } },
      },
    });

    await this.prisma.auditLog.create({
      data: {
        actorId: admin.id,
        action: "ADMIN_SUPPLIER_REVIEW_CREATED",
        entityType: "AdminSupplierReview",
        entityId: created.id,
        metadata: {
          supplierId,
          orderId: linkedOrderId,
          overallScore,
        },
      },
    });

    const consolidatedRating = await getConsolidatedSupplierRating(this.prisma as any, supplierId);

    return {
      review: {
        ...created,
        overallScore: Number(created.overallScore),
      },
      consolidatedRating,
    };
  }

  async updateKyc(id: string, status: KycStatus, actorId: string, note?: string) {
    const vendor = await this.prisma.user.findFirst({ where: { id, role: Role.SUPPLIER } });
    if (!vendor) throw new NotFoundException("Vendor not found");

    const { updated, deactivatedCount } = await this.prisma.$transaction(async (tx) => {
      const updatedUser = await tx.user.update({
        where: { id },
        data: { kycStatus: status },
      });

      let deactivated = 0;
      if (shouldDeactivateProductsForKycStatus(status)) {
        const res = await tx.product.updateMany({
          where: { supplier: { userId: id }, isActive: true },
          data: { isActive: false },
        });
        deactivated = res.count;
      }

      await tx.auditLog.create({
        data: {
          actorId,
          action: "VENDOR_KYC_UPDATED",
          entityType: "User",
          entityId: id,
          metadata: { status, note: note || null, deactivatedProductsCount: deactivated },
        },
      });

      return { updated: updatedUser, deactivatedCount: deactivated };
    });

    return { id: updated.id, kycStatus: updated.kycStatus, deactivatedProductsCount: deactivatedCount };
  }
}
