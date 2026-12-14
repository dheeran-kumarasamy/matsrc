import { BadRequestException, Body, Controller, NotFoundException, Post, Req, UseGuards } from "@nestjs/common";
import { Role } from "@matsrc/db";
import { getTrustedClientIp } from "@matsrc/db/lib/client-ip";
import { AdminRoles } from "src/auth/admin-roles.decorator";
import { CurrentUser } from "src/auth/current-user.decorator";
import { RoleGuard } from "src/auth/role.guard";
import { Roles } from "src/auth/roles.decorator";
import { ServiceAuthGuard } from "src/auth/service-auth.guard";
import { RequireStepUp } from "src/auth/step-up.decorator";
import { PrismaService } from "src/prisma/prisma.service";
import { AuditService } from "./audit.service";

@Controller("admin/pii")
@UseGuards(ServiceAuthGuard, RoleGuard)
@Roles("ADMIN")
@AdminRoles("KYC_REVIEWER", "FINANCE", "OPS_MANAGER", "SUPER_ADMIN")
export class AdminPiiController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService
  ) {}

  @Post("reveal")
  @RequireStepUp(300)
  async revealPii(
    @CurrentUser() actor: any,
    @Req() req: any,
    @Body() body: { targetType?: "vendor" | "buyer"; targetId?: string; fields?: string[] }
  ) {
    const targetId = String(body?.targetId || "").trim();
    const targetType = body?.targetType;
    if (!targetId || (targetType !== "vendor" && targetType !== "buyer")) {
      throw new BadRequestException("Valid targetType ('vendor'|'buyer') and targetId are required");
    }

    const ip = getTrustedClientIp(req?.headers, req?.ip);
    const userAgent = typeof req?.headers?.["user-agent"] === "string" ? req.headers["user-agent"] : null;

    if (targetType === "vendor") {
      const vendor = await this.prisma.user.findFirst({
        where: { role: Role.SUPPLIER, OR: [{ id: targetId }, { supplierProfile: { id: targetId } }] },
        select: {
          id: true,
          email: true,
          phone: true,
          whatsappNumber: true,
          gstin: true,
          supplierProfile: {
            select: {
              id: true,
              gstin: true,
              bisLicenceNo: true,
            },
          },
        },
      });
      if (!vendor) throw new NotFoundException("Vendor not found");

      await this.auditService.recordAudit({
        actorId: actor.userId,
        action: "ADMIN_PII_REVEALED",
        entityType: "User",
        entityId: vendor.id,
        ip,
        userAgent,
        metadata: { targetType: "vendor", fields: Array.isArray(body?.fields) ? body.fields : ["all"] },
      });

      return {
        email: vendor.email,
        phone: vendor.phone,
        whatsappNumber: vendor.whatsappNumber,
        gstin: vendor.gstin ?? vendor.supplierProfile?.gstin ?? null,
        bisLicenceNo: vendor.supplierProfile?.bisLicenceNo ?? null,
      };
    }

    const buyer = await this.prisma.user.findFirst({
      where: { id: targetId, role: Role.BUILDER },
      select: { id: true, email: true, phone: true, whatsappNumber: true, gstin: true },
    });
    if (!buyer) throw new NotFoundException("Buyer not found");

    await this.auditService.recordAudit({
      actorId: actor.userId,
      action: "ADMIN_PII_REVEALED",
      entityType: "User",
      entityId: buyer.id,
      ip,
      userAgent,
      metadata: { targetType: "buyer", fields: Array.isArray(body?.fields) ? body.fields : ["all"] },
    });

    return {
      email: buyer.email,
      phone: buyer.phone,
      whatsappNumber: buyer.whatsappNumber,
      gstin: buyer.gstin,
    };
  }
}
