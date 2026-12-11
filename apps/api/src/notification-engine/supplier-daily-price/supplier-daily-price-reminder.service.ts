import { Injectable, Logger } from "@nestjs/common";
import { PrismaService } from "src/prisma/prisma.service";
import { NotificationEngineService } from "../notification-engine.service";
import { SupplierDailyPriceCompletenessService } from "./supplier-daily-price-completeness.service";
import { buildDailyPriceDedupeKey, supplierPricingDeepLink } from "./supplier-daily-price.util";

/**
 * SupplierDailyPriceReminderService — Phase 11/12 orchestration.
 *
 * Algorithm (spec Phase 11):
 *   active suppliers -> products requiring daily price updates ->
 *   today's business date -> today's price observations ->
 *   missing products -> if none missing: no notification;
 *   if missing: create NotificationEvent SUPPLIER_DAILY_PRICE_UPDATE_REQUIRED
 *
 * Idempotency: dedupe key is
 * `SUPPLIER_DAILY_PRICE_UPDATE_REQUIRED:{supplierId}:{businessDate}` (spec
 * Phase 12), enforced at the database level via
 * `NotificationEvent.dedupeKey`'s unique constraint AND checked explicitly
 * by `NotificationPolicyService.evaluate()` before create, so at most one
 * WhatsApp reminder is ever sent per supplier per business date — this also
 * makes the scheduler safe to execute more than once for the same business
 * date (e.g. a retried/duplicate cron invocation): the second attempt's
 * `NotificationPolicyService.evaluate()` call sees the already-created
 * `NotificationEvent` row for the same dedupeKey and returns
 * `DUPLICATE_DEDUPE_KEY`, so `NotificationEngineService.dispatch()` never
 * reaches the Meta adapter a second time.
 *
 * Resolution: `resolveIfComplete()` is called after every listing price
 * update (see ListingsService hook) — once a supplier's daily list becomes
 * fully complete, the day's NotificationEvent is marked `resolved`, which
 * both surfaces correctly in Admin and prevents the *next* sweep run within
 * the same business date from re-evaluating/reminding (the dedupe key
 * already blocks a duplicate send regardless, but marking resolved keeps
 * the NotificationEvent's status accurate for reporting).
 *
 * Meta template contract (`supplier_price_update`, Meta Template ID
 * 1889118722523200, language "en", approved body: "Your Buildohub price
 * list is missing today's update for {{1}}."): the approved template has
 * EXACTLY ONE body variable. `parameters` below must therefore always be a
 * single-element array — the full, untruncated, comma-separated list of
 * missing product names (e.g. "TMT 10mm, TMT 12mm, M-Sand") — never one
 * parameter per product and never a second/third parameter.
 */
@Injectable()
export class SupplierDailyPriceReminderService {
  private readonly logger = new Logger(SupplierDailyPriceReminderService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly completeness: SupplierDailyPriceCompletenessService,
    private readonly engine: NotificationEngineService
  ) {}

  private dedupeKey(supplierId: string, businessDate: string): string {
    return buildDailyPriceDedupeKey(supplierId, businessDate);
  }

  async evaluateAndNotify(now: Date = new Date()): Promise<{ evaluated: number; notified: number; skippedComplete: number }> {
    const results = await this.completeness.evaluateAllActiveSuppliers(now);

    let notified = 0;
    let skippedComplete = 0;

    for (const result of results) {
      if (result.missingProducts.length === 0) {
        skippedComplete += 1;
        continue;
      }

      const dedupeKey = this.dedupeKey(result.supplierId, result.businessDate);

      const supplierProfile = await this.prisma.supplierProfile.findUnique({
        where: { id: result.supplierId },
        include: { user: true },
      });
      if (!supplierProfile) continue;

      const phone = supplierProfile.user.whatsappNumber?.trim() || supplierProfile.user.phone?.trim() || null;
      const missingNames = result.missingProducts.map((p) => p.name);
      const missingProductsList = missingNames.join(", ");
      const supplierName = supplierProfile.user.name || supplierProfile.companyName || "Supplier";

      const dispatchResult = await this.engine.dispatch(
        {
          eventType: "SUPPLIER_DAILY_PRICE_UPDATE_REQUIRED",
          recipientId: supplierProfile.userId,
          recipientType: "supplier",
          entityType: "SupplierProfile",
          entityId: result.supplierId,
          phone,
          parameters: [supplierName],
          deepLink: supplierPricingDeepLink(),
          title: "Weekly Price Update",
          body: `Good morning ${supplierName}! 👋\n\nYour listed products and current prices are available on Buildohub.\n\nIf any of your product prices have changed this week, you can review your products and update them here.\n\nNo price change? No action is required.\n\nYour existing prices will remain unchanged until you update them.\n\nThank you,\nTeam Buildohub`,
          dedupeKey,
          payload: {
            supplierId: result.supplierId,
            businessDate: result.businessDate,
            missingProducts: missingNames,
          },
        },
        "WHATSAPP"
      );

      // Logging (spec §19): every reminder attempt is traceable by
      // supplierId/businessDate/missingProducts/templateName/NotificationEvent
      // id/Meta message id/final status — never the access token/credentials.
      if (dispatchResult.allowed) {
        notified += 1;
        if (dispatchResult.sendResult?.success) {
          this.logger.log(
            `Daily price reminder sent: supplier=${result.supplierId} businessDate=${result.businessDate} ` +
              `missingProducts=[${missingProductsList}] eventId=${dispatchResult.eventId} ` +
              `metaMessageId=${dispatchResult.sendResult.externalId ?? "n/a"}`
          );
        } else {
          this.logger.warn(
            `Daily price reminder dispatch allowed but send failed: supplier=${result.supplierId} ` +
              `businessDate=${result.businessDate} eventId=${dispatchResult.eventId} ` +
              `error=${dispatchResult.sendResult?.error ?? "unknown"}`
          );
        }
      } else {
        this.logger.debug(
          `Reminder suppressed for supplier=${result.supplierId} businessDate=${result.businessDate} reason=${dispatchResult.reason}`
        );
      }
    }

    return { evaluated: results.length, notified, skippedComplete };
  }

  /**
   * Called after a supplier updates a listing price — checks whether the
   * supplier's daily list is now fully complete and, if so, resolves
   * today's reminder NotificationEvent (if one exists) so it no longer
   * shows as outstanding. Never throws — always best-effort.
   */
  async resolveIfComplete(supplierId: string, now: Date = new Date()): Promise<void> {
    try {
      const result = await this.completeness.evaluateSupplier(supplierId, now);
      if (result.missingProducts.length > 0) {
        return;
      }
      await this.engine.resolve(this.dedupeKey(supplierId, result.businessDate));
    } catch (error) {
      this.logger.warn(
        `resolveIfComplete failed for supplier ${supplierId}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }
}
