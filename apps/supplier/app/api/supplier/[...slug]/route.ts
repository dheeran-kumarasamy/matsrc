import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import {
  createSupplierListing,
  createSupplierQuote,
  ensureSupplierContext,
  getSupplierListingById,
  getSupplierListings,
  getSupplierOrderDetail,
  getSupplierOrders,
  getSupplierRfqs,
  getEnquiryQuotationContext,
  updateSupplierListing,
  updateSupplierOrderStatus,
  updateSupplierProfile,
  getMarketScrollerData,
  getSupplierAggregationPools,
  forceLockAggregationPool,
  updateListingAggregationSettings,
  getSupplierDistrictPricing,
} from "@/lib/supplier-data";




import {
  acknowledgeSupplierPurchaseOrder,
  getSupplierPurchaseOrderDetail,
  getSupplierPurchaseOrders,
} from "@/lib/purchase-order-data";

async function requireEmail(req: NextRequest): Promise<string | null> {
  const session = await auth();
  return session?.user?.email ?? null;
}

export async function GET(req: NextRequest) {
  try {
    const email = await requireEmail(req);
    if (!email) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const path = req.nextUrl.pathname.replace("/api/supplier", "");

    if (path === "/listings") {
      const listings = await getSupplierListings(email);
      return NextResponse.json(listings);
    } else if (path === "/orders") {
      const orders = await getSupplierOrders(email);
      return NextResponse.json(orders);
    } else if (path === "/rfqs") {
      const rfqs = await getSupplierRfqs(email);
      return NextResponse.json(rfqs);
    } else if (path === "/market-scroll") {
      const items = await getMarketScrollerData(email);
      return NextResponse.json(items);
    } else if (path === "/purchase-orders") {
      const purchaseOrders = await getSupplierPurchaseOrders(email);
      return NextResponse.json(purchaseOrders);
    } else if (path === "/aggregation/pools") {
      const pools = await getSupplierAggregationPools(email);
      return NextResponse.json(pools);
    } else if (path === "/district-pricing") {
      const rows = await getSupplierDistrictPricing(email);
      return NextResponse.json(rows);
    } else {
      const poMatch = path.match(/^\/purchase-orders\/([^/]+)$/);

      if (poMatch) {
        const detail = await getSupplierPurchaseOrderDetail(poMatch[1], email);
        if (!detail) {
          return NextResponse.json({ message: "Purchase order not found" }, { status: 404 });
        }
        return NextResponse.json(detail);
      }

      // Used by the dashboard "View" overlay to fetch order details on demand.
      const orderMatch = path.match(/^\/orders\/([^/]+)$/);
      if (orderMatch) {
        const detail = await getSupplierOrderDetail(orderMatch[1], email);
        if (!detail) {
          return NextResponse.json({ message: "Order not found" }, { status: 404 });
        }
        return NextResponse.json(detail);
      }

      // Supplier RFQ Price Revision & GST-Inclusive Order Value: used by the
      // supplier's RFQ quotation form to fetch quotable line items
      // pre-populated with the applicable price + server-calculated GST
      // breakdown before the supplier edits/submits.
      const quotationMatch = path.match(/^\/rfqs\/([^/]+)\/quotation$/);
      if (quotationMatch) {
        const context = await getEnquiryQuotationContext(quotationMatch[1], email);
        if (!context) {
          return NextResponse.json({ message: "RFQ not found" }, { status: 404 });
        }
        return NextResponse.json(context);
      }

      // Used by the dashboard "View" overlay to fetch product/listing details on demand.
      const listingMatch = path.match(/^\/listings\/([^/]+)$/);
      if (listingMatch) {
        const detail = await getSupplierListingById(listingMatch[1], email);
        if (!detail) {
          return NextResponse.json({ message: "Listing not found" }, { status: 404 });
        }
        return NextResponse.json(detail);
      }

      return NextResponse.json({ message: "Not found" }, { status: 404 });
    }

  } catch (error: any) {
    if (error?.name === "SupplierUserNotFoundError" || error?.code === "P2025") {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }
    console.error("API Error:", error);
    return NextResponse.json({ message: error.message || "Internal server error" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const email = await requireEmail(req);
    if (!email) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const path = req.nextUrl.pathname.replace("/api/supplier", "");
    const body = await req.json().catch(() => ({}));

    if (path === "/listings") {
      const created = await createSupplierListing(body, email);
      return NextResponse.json(created, { status: 201 });
    }

    const quoteMatch = path.match(/^\/rfqs\/([^/]+)\/quote$/);
    if (quoteMatch) {
      const rfqId = quoteMatch[1];
      try {
        const created = await createSupplierQuote(rfqId, body, email);
        if (!created) {
          return NextResponse.json({ message: "RFQ not found" }, { status: 404 });
        }
        return NextResponse.json(created, { status: 201 });
      } catch (quoteError: any) {
        // Supplier RFQ Price Revision & GST-Inclusive Order Value: every
        // validation failure thrown by createEnquiryLineQuotesForSupplier
        // (invalid/negative price, unauthorized line item, RFQ no longer
        // quotable, missing line item) is a client error — return 400 with
        // the specific message rather than falling through to the generic
        // 500 handler below.
        const message = typeof quoteError?.message === "string" ? quoteError.message : "Invalid quotation submission";
        return NextResponse.json({ message }, { status: 400 });
      }
    }

    // Supplier-side: POST /supplier/purchase-orders/:id/acknowledge — confirm receipt in-app.
    const acknowledgeMatch = path.match(/^\/purchase-orders\/([^/]+)\/acknowledge$/);
    if (acknowledgeMatch) {
      const updated = await acknowledgeSupplierPurchaseOrder(acknowledgeMatch[1], email);
      return NextResponse.json(updated);
    }

    const forceLockMatch = path.match(/^\/aggregation\/pools\/([^/]+)\/force-lock$/);
    if (forceLockMatch) {
      const result = await forceLockAggregationPool(forceLockMatch[1], email);
      return NextResponse.json(result);
    }

    return NextResponse.json({ message: "Not found" }, { status: 404 });
  } catch (error: any) {
    if (error?.name === "SupplierUserNotFoundError" || error?.code === "P2025") {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }
    if (error?.name === "SupplierNotApprovedError") {
      return NextResponse.json({ message: error.message }, { status: 403 });
    }
    if (error?.name === "SupplierProfileValidationError") {
      const status = typeof error?.statusCode === "number" ? error.statusCode : 400;
      return NextResponse.json({ message: error.message }, { status });
    }
    console.error("API Error:", error);
    return NextResponse.json({ message: error.message || "Internal server error" }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const email = await requireEmail(req);
    if (!email) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const path = req.nextUrl.pathname.replace("/api/supplier", "");
    const body = await req.json();

    const aggregationSettingsMatch = path.match(/^\/listings\/([^/]+)\/aggregation-settings$/);
    if (aggregationSettingsMatch) {
      const listingId = aggregationSettingsMatch[1];
      const updated = await updateListingAggregationSettings(listingId, body, email);
      return NextResponse.json(updated);
    }

    const listingMatch = path.match(/^\/listings\/([^/]+)$/);
    if (listingMatch) {
      const listingId = listingMatch[1];
      const updated = await updateSupplierListing(listingId, body, email);
      if (!updated) {
        return NextResponse.json({ message: "Listing not found" }, { status: 404 });
      }
      return NextResponse.json(updated);
    }


    const orderMatch = path.match(/^\/orders\/([^/]+)$/);
    if (orderMatch) {
      const orderId = orderMatch[1];
      const { supplierProfile } = await ensureSupplierContext(email);
      try {
        const updated = await updateSupplierOrderStatus(
          orderId,
          body.status,
          supplierProfile.id,
          typeof body.reason === "string" ? body.reason : undefined
        );
        return NextResponse.json(updated);
      } catch (transitionError: any) {
        // Reject invalid state transitions (e.g. dispatching before
        // acceptance, confirming an already-accepted enquiry) with 400
        // rather than falling through to the generic 500 handler below —
        // this is a client error (stale UI / direct API call), not a
        // server fault. See lib/order-status-transitions.ts and
        // updateSupplierOrderStatus's guard in lib/supplier-data.ts.
        if (typeof transitionError?.message === "string" && transitionError.message.startsWith("Invalid order status transition")) {
          return NextResponse.json({ message: transitionError.message }, { status: 400 });
        }
        // C34: payment-before-delivery business-rule rejection (see
        // updateSupplierOrderStatus's guard in lib/supplier-data.ts) is also
        // a client error (attempting a disallowed transition), not a server
        // fault — return 400 with the same safe, non-internal message
        // rather than falling through to the generic 500 handler below.
        if (
          typeof transitionError?.message === "string" &&
          transitionError.message === "This order cannot be marked as delivered until payment has been confirmed."
        ) {
          return NextResponse.json({ message: transitionError.message }, { status: 400 });
        }
        // Duplicate supplier-action fix: rejecting a direct "Confirm Enquiry"
        // call against a genuine competing-supplier RFQ (see
        // updateSupplierOrderStatus's guard in lib/supplier-data.ts) is also
        // a client error (stale UI / a direct API call bypassing the
        // quotation requirement), not a server fault.
        if (
          typeof transitionError?.message === "string" &&
          transitionError.message.includes("submit a quotation instead of confirming directly")
        ) {
          return NextResponse.json({ message: transitionError.message }, { status: 400 });
        }
        if (transitionError?.name === "SupplierNotApprovedError") {
          return NextResponse.json({ message: transitionError.message }, { status: 403 });
        }
        if (transitionError?.message === "Order not found") {
          return NextResponse.json({ message: "Order not found" }, { status: 404 });
        }
        // Product-Level GST: confirming an enquiry whose product(s) have no
        // valid effective GST rate configured at any tier (PRODUCT/CATEGORY/
        // GLOBAL) is a configuration/client error — the admin must configure
        // a rate before this order can be confirmed — not a server fault.
        // Mirrors apps/api's identical handling of the same
        // resolveOrderConfirmationSnapshot failure in
        // OrdersService.updateStatus (400) and
        // BestPriceSelectionService.selectAndFinalizeIfEligible (422). See
        // updateSupplierOrderStatus's guard in lib/supplier-data.ts.
        if (
          typeof transitionError?.message === "string" &&
          transitionError.message.startsWith(
            "Cannot confirm this enquiry: one or more products have no valid effective GST rate configured."
          )
        ) {
          return NextResponse.json({ message: transitionError.message }, { status: 400 });
        }
        throw transitionError;
      }
    }


    if (path === "/profile") {
      const updated = await updateSupplierProfile(body, email);
      return NextResponse.json(updated);
    }

    return NextResponse.json({ message: "Not found" }, { status: 404 });
  } catch (error: any) {
    if (error?.name === "SupplierUserNotFoundError" || error?.code === "P2025") {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }
    if (error?.name === "SupplierNotApprovedError") {
      return NextResponse.json({ message: error.message }, { status: 403 });
    }
    if (error?.name === "SupplierProfileValidationError") {
      const status = typeof error?.statusCode === "number" ? error.statusCode : 400;
      return NextResponse.json({ message: error.message }, { status });
    }
    console.error("API Error:", error);
    return NextResponse.json({ message: error.message || "Internal server error" }, { status: 500 });
  }
}
