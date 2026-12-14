import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Optional,
  Param,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import {
  AdminOrderCancellationError,
  cancelOrderByAdmin,
  notifyCustomerOrderStatusChanged,
  OrderStatus,
} from "@matsrc/db";
import { getTrustedClientIp } from "@matsrc/db/lib/client-ip";
import { AdminRoles } from "src/auth/admin-roles.decorator";
import { CurrentUser } from "src/auth/current-user.decorator";
import { RoleGuard } from "src/auth/role.guard";
import { Roles } from "src/auth/roles.decorator";
import { ServiceAuthGuard } from "src/auth/service-auth.guard";
import { RequireStepUp } from "src/auth/step-up.decorator";
import { AuditService } from "src/admin/audit/audit.service";
import { PrismaService } from "src/prisma/prisma.service";

@Controller("admin/orders")
@UseGuards(ServiceAuthGuard, RoleGuard)
@Roles("ADMIN")
@AdminRoles("SUPPORT", "OPS_MANAGER", "FINANCE", "DISPUTE_MANAGER", "SUPER_ADMIN")
export class AdminOrdersController {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly auditService?: AuditService
  ) {}

  @Get(":orderId/meta")
  async getOrderMeta(@Param("orderId") orderId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: {
        orderNumber: true,
        paymentStatus: true,
        purchaseOrders: { select: { poNumber: true, status: true }, orderBy: { version: "desc" } },
        invoice: { select: { invoiceNumber: true, status: true } },
      },
    });
    if (!order) {
      throw new NotFoundException("Order not found");
    }
    return order;
  }

  @Post(":orderId/cancel")
  @HttpCode(HttpStatus.OK)
  @RequireStepUp(300)
  @AdminRoles("OPS_MANAGER", "FINANCE", "SUPER_ADMIN")
  async cancelOrder(
    @Param("orderId") orderId: string,
    @Body()
    body: {
      reason?: any;
      otherDetail?: string;
      notes?: string;
      confirmText?: string;
      acknowledged?: boolean;
    },
    @CurrentUser() user: any,
    @Req() req: any
  ) {
    const adminUserId = user.userId || user.email;
    const adminLabel = user.name || user.email || "Admin";
    const ip = getTrustedClientIp(req?.headers, req?.ip);
    const userAgent = typeof req?.headers?.["user-agent"] === "string" ? req.headers["user-agent"] : null;

    let result;
    try {
      result = await cancelOrderByAdmin(this.prisma as any, {
        orderId,
        adminUserId,
        adminLabel,
        reason: body?.reason,
        otherDetail: body?.otherDetail,
        notes: body?.notes,
        confirmText: body?.confirmText,
        acknowledged: body?.acknowledged,
      });
    } catch (error) {
      if (error instanceof AdminOrderCancellationError) {
        throw new BadRequestException(error.message);
      }
      throw error;
    }

    await this.auditService?.recordAudit({
      actorId: adminUserId,
      action: "ADMIN_ORDER_CANCELLED",
      entityType: "Order",
      entityId: result.id,
      beforeState: { status: result.previousStatus },
      afterState: { status: result.status },
      ip,
      userAgent,
      metadata: {
        orderNumber: result.orderNumber,
        reason: body?.reason ?? null,
        cancelledPoNumbers: result.cancelledPoNumbers,
        cancelledInvoiceNumber: result.cancelledInvoiceNumber,
      },
    });

    try {
      await notifyCustomerOrderStatusChanged(this.prisma as any, {
        orderId: result.id,
        previousStatus: result.previousStatus,
        newStatus: result.status,
      });
    } catch {
      // Best-effort customer notification
    }

    return {
      id: result.id,
      status: result.status,
      orderNumber: result.orderNumber,
      enquiryId: result.enquiryId,
      cancelledPoNumbers: result.cancelledPoNumbers,
      cancelledInvoiceNumber: result.cancelledInvoiceNumber,
      releasedAdvanceAmount: result.releasedAdvanceAmount,
      requiresManualRefundReview: result.requiresManualRefundReview,
    };
  }

  @Post(":orderId/confirm-delivery")
  @HttpCode(HttpStatus.OK)
  @AdminRoles("OPS_MANAGER", "SUPPORT", "SUPER_ADMIN")
  async confirmDelivery(@Param("orderId") orderId: string, @CurrentUser() user: any, @Req() req: any) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        selectedSupplier: { select: { id: true, userId: true, companyName: true } },
      },
    });

    if (!order) {
      throw new NotFoundException("Order not found");
    }

    if (order.status !== OrderStatus.DISPATCHED) {
      throw new BadRequestException(
        `Cannot mark delivered: order is currently ${order.status}. Delivery confirmation is only valid for DISPATCHED orders.`
      );
    }

    const note = `Admin (${user.name || user.email}) marked order as DELIVERED on behalf of buyer (Admin override)`;

    const updated = await this.prisma.$transaction(async (tx) => {
      const delivered = await tx.order.update({
        where: { id: order.id },
        data: { status: OrderStatus.DELIVERED, deliveryDate: new Date() },
        select: { id: true, status: true, orderNumber: true, enquiryId: true },
      });

      await tx.orderTracking.create({
        data: { orderId: order.id, status: OrderStatus.DELIVERED, note },
      });

      return delivered;
    });

    await this.auditService?.recordAudit({
      actorId: user.userId || user.email || "admin",
      action: "ADMIN_ORDER_DELIVERY_CONFIRMED",
      entityType: "Order",
      entityId: order.id,
      beforeState: { status: order.status },
      afterState: { status: updated.status },
      ip: getTrustedClientIp(req?.headers, req?.ip),
      userAgent: typeof req?.headers?.["user-agent"] === "string" ? req.headers["user-agent"] : null,
      metadata: { orderNumber: updated.orderNumber ?? null },
    });

    try {
      await notifyCustomerOrderStatusChanged(this.prisma as any, {
        orderId: order.id,
        previousStatus: OrderStatus.DISPATCHED,
        newStatus: OrderStatus.DELIVERED,
      });
    } catch {
      // Best-effort buyer notification
    }

    if (order.selectedSupplier?.userId) {
      try {
        const orderRef = order.orderNumber || order.enquiryId || order.id.slice(0, 8);
        await this.prisma.notification.create({
          data: {
            userId: order.selectedSupplier.userId,
            audience: "supplier",
            channel: "IN_APP",
            title: `Delivery Confirmed: ${orderRef}`,
            body: `Admin confirmed delivery for Order ${orderRef} on behalf of buyer`,
            status: "delivered",
            read: false,
            variables: JSON.stringify({ orderId: order.id, status: OrderStatus.DELIVERED }),
          },
        });
      } catch {
        // Best-effort supplier notification
      }
    }

    return {
      success: true,
      id: updated.id,
      status: updated.status,
      orderNumber: updated.orderNumber,
      enquiryId: updated.enquiryId,
    };
  }
}

