import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { ConfigModule } from "@nestjs/config";
import { ThrottlerModule } from "@nestjs/throttler";
import { RedisThrottlerStorage } from "./common/redis-throttler.storage";
import { PrismaModule } from "./prisma/prisma.module";
import { AuthModule } from "./auth/auth.module";
import { ServiceAuthGuard } from "./auth/service-auth.guard";
import { RoleGuard } from "./auth/role.guard";
import { StepUpGuard } from "./auth/step-up.guard";
import { ListingsModule } from "./supplier/listings/listings.module";
import { OrdersModule } from "./supplier/orders/orders.module";
import { RfqsModule } from "./supplier/rfqs/rfqs.module";
import { SupplierModule } from "./supplier/supplier.module";
import { BuilderModule } from "./builder/builder.module";
import { CartModule } from "./builder/cart/cart.module";
import { BuilderOrdersModule } from "./builder/orders/orders.module";
import { WatchlistModule } from "./builder/watchlist/watchlist.module";
import { BuilderRfqsModule } from "./builder/rfqs/rfqs.module";
import { CreditModule } from "./builder/credit/credit.module";
import { BuilderDisputesModule } from "./builder/disputes/disputes.module";
import { PurchaseOrdersModule } from "./builder/purchase-orders/purchase-orders.module";
import { AdminModule } from "./admin/admin.module";
import { AdminDashboardModule } from "./admin/dashboard/dashboard.module";
import { VendorsModule } from "./admin/vendors/vendors.module";
import { BuyersModule } from "./admin/buyers/buyers.module";
import { KycModule } from "./admin/kyc/kyc.module";
import { DisputesModule } from "./admin/disputes/disputes.module";
import { AuditModule } from "./admin/audit/audit.module";
import { WhatsAppEscalationsModule } from "./admin/whatsapp-escalations/whatsapp-escalations.module";
import { SupplierRejectionsModule } from "./admin/supplier-rejections/supplier-rejections.module";
import { CatalogModule } from "./admin/catalog/catalog.module";
import { MarkupModule } from "./admin/markup/markup.module";
import { GstModule } from "./admin/gst/gst.module";
import { PaymentsModule } from "./admin/payments/payments.module";
import { AdvancePaymentsModule } from "./admin/advance-payments/advance-payments.module";
import { InvoicesModule } from "./admin/invoices/invoices.module";
import { AdminRfqPdfModule } from "./admin/orders/rfq-pdf.module";
import { AdminReportsModule } from "./admin/reports/admin-reports.module";
import { SupplierInvoicesModule } from "./admin/supplier-invoices/supplier-invoices.module";
import { AdminRatingsModule } from "./admin/ratings/ratings.module";
import { AdminApprovalsModule } from "./admin/approvals/admin-approvals.module";
import { AdminOrdersModule } from "./admin/orders/admin-orders.module";
import { AdminInternalAuthModule } from "./admin/internal-auth/admin-internal-auth.module";
import { OtpModule } from "./otp/otp.module";

import { NotificationsModule } from "./notifications/notifications.module";
import { PublicInsightsModule } from "./public-insights/public-insights.module";
import { AggregationModule } from "./aggregation/aggregation.module";
import { BuilderAggregationModule } from "./builder/aggregation/aggregation.module";
import { SupplierAggregationModule } from "./supplier/aggregation/aggregation.module";
import { AdminAggregationModule } from "./admin/aggregation/aggregation.module";
import { SupplierReportsModule } from "./supplier/reports/reports.module";
import { WhatsAppModule } from "./whatsapp/whatsapp.module";
import { PricingModule } from "./pricing/pricing.module";
import { AdminPricingModule } from "./admin/pricing/admin-pricing.module";
import { NotificationEngineModule } from "./notification-engine/notification-engine.module";
import { AdminNotificationEngineModule } from "./notification-engine/admin/admin-notification-engine.module";


@Module({

  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ThrottlerModule.forRoot({
      throttlers: [{ name: "default", ttl: 60_000, limit: 60 }],
      storage: new RedisThrottlerStorage(),
    }),
    PrismaModule,
    AuthModule,
    SupplierModule,
    ListingsModule,
    OrdersModule,
    RfqsModule,
    BuilderModule,
    CartModule,
    BuilderOrdersModule,
    WatchlistModule,
    BuilderRfqsModule,
    CreditModule,
    BuilderDisputesModule,
    PurchaseOrdersModule,
    NotificationsModule,
    PublicInsightsModule,
    AggregationModule,
    BuilderAggregationModule,
    SupplierAggregationModule,
    AdminAggregationModule,
    AdminModule,

    AdminDashboardModule,
    VendorsModule,
    BuyersModule,
    KycModule,
    DisputesModule,
    AuditModule,
    WhatsAppEscalationsModule,
    SupplierRejectionsModule,
    SupplierReportsModule,
    CatalogModule,
    MarkupModule,
    GstModule,
    PaymentsModule,
    AdvancePaymentsModule,
    InvoicesModule,
    AdminRfqPdfModule,
    AdminReportsModule,
    SupplierInvoicesModule,
    AdminRatingsModule,
    AdminApprovalsModule,
    AdminOrdersModule,
    AdminInternalAuthModule,
    OtpModule,

    WhatsAppModule,
    PricingModule,
    AdminPricingModule,
    NotificationEngineModule,
    AdminNotificationEngineModule,
  ],

  providers: [
    RoleGuard,
    StepUpGuard,
    { provide: APP_GUARD, useClass: ServiceAuthGuard },
    { provide: APP_GUARD, useClass: RoleGuard },
    { provide: APP_GUARD, useClass: StepUpGuard },
  ],
})
export class AppModule {}
