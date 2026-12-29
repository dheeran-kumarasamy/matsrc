import { NextResponse } from "next/server";

import { APPROVED_SUPPLIER_PRODUCT_WHERE } from "@matsrc/db";
import { getOrCreateBuilder, getUserCtx, prisma } from "@/lib/builder-db";
import { createOrdersFromCart } from "@/lib/order-checkout";
import { getSupplierDisplayName } from "@/lib/supplier-display";
import {
  getRecommendations,
  getSession,
  markSessionConfirmed,
  recordToolInvocation,
} from "@/lib/sourcing/session-store";

export const dynamic = "force-dynamic";

// THE HUMAN-APPROVAL BOUNDARY (§14).
//
//   AI recommends -> CUSTOMER APPROVES -> system performs the action
//
// This is the ONLY sourcing route that writes anything consequential, and it
// runs exclusively in response to an explicit customer action (the "Proceed"
// button). Notably:
//   - the AI cannot reach it: it is not in the tool set the model influences,
//     and the turn pipeline never invokes it
//   - the customer must name the exact recommendation they approved; the server
//     will not "pick the best one" on their behalf
//   - an already-CONFIRMED session cannot be re-confirmed (no duplicate
//     enquiries from a double-click or a replayed request)
//   - it creates an ENQUIRY through the existing shared checkout pipeline
//     (createOrdersFromCart). It does not place a purchase, move money, alter
//     supplier records or change pricing.

export async function POST(request: Request, { params }: { params: { id: string } }) {
  try {
    const ctx = getUserCtx(request);
    const user = await getOrCreateBuilder(ctx.userId, ctx.email, ctx.name);

    const session = await getSession(user.id, params.id);
    if (!session) {
      return NextResponse.json({ message: "Sourcing session not found" }, { status: 404 });
    }

    // Idempotency: never create a second enquiry for an already-approved session.
    if (session.status === "CONFIRMED") {
      return NextResponse.json(
        {
          message: "This sourcing request has already been confirmed.",
          orderId: session.confirmedOrderId,
        },
        { status: 409 }
      );
    }

    const body = (await request.json().catch(() => ({}))) as {
      recommendationId?: unknown;
      recommendationIds?: unknown;
      siteId?: unknown;
    };

    const rawIds: string[] = Array.isArray(body.recommendationIds)
      ? Array.from(
          new Set(
            body.recommendationIds
              .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
              .map((id) => id.trim())
          )
        )
      : [];

    const recommendationId =
      rawIds[0] ??
      (typeof body.recommendationId === "string" && body.recommendationId.trim()
        ? body.recommendationId.trim()
        : null);

    // EXPLICIT APPROVAL REQUIRED: without a named recommendation there is no
    // approval, and therefore no action.
    if (!recommendationId) {
      return NextResponse.json(
        { message: "Select the supplier you want to proceed with." },
        { status: 400 }
      );
    }

    const selectedIds = rawIds.length > 0 ? rawIds : [recommendationId];

    // Every recommendation must belong to THIS session, which belongs to THIS
    // user — so a caller cannot approve a recommendation from another session.
    const recommendations = await getRecommendations(user.id, session.id);
    const approvedList = selectedIds
      .map((id) => recommendations.find((row) => row.id === id))
      .filter((row): row is ApprovedRecommendation => Boolean(row));

    if (approvedList.length !== selectedIds.length) {
      return NextResponse.json({ message: "Recommendation not found" }, { status: 404 });
    }

    for (const approved of approvedList) {
      if (approved.estimatedLandedCost === null) {
        // Refuse to commit the customer to an option with no verified cost.
        return NextResponse.json(
          {
            message:
              "I don't have verified pricing for this supplier yet, so I can't proceed. I can request a fresh quotation instead.",
          },
          { status: 409 }
        );
      }

      if (!approved.productId) {
        return NextResponse.json(
          { message: "This recommendation is no longer linked to a live product." },
          { status: 409 }
        );
      }
    }

    // Re-verify every selected product is still active at approval time.
    const productIds = approvedList.map((row) => row.productId as string);
    const activeProducts = await prisma.product.findMany({
      where: { id: { in: productIds }, isActive: true, ...APPROVED_SUPPLIER_PRODUCT_WHERE },
      select: { id: true },
    });
    const activeSet = new Set(activeProducts.map((p) => p.id));
    if (productIds.some((id) => !activeSet.has(id))) {
      return NextResponse.json(
        { message: "That product is no longer available. Please run the search again." },
        { status: 409 }
      );
    }

    const requestedSiteId = typeof body.siteId === "string" && body.siteId.trim() ? body.siteId.trim() : null;
    const siteId = session.siteId || requestedSiteId;

    if (!siteId) {
      return NextResponse.json(
        { message: "Please select a site this order is for before confirming." },
        { status: 400 }
      );
    }

    return await performApprovedSourcing({
      userId: user.id,
      sessionId: session.id,
      siteId,
      recommendationId,
      approved: approvedList[0],
      approvedList,
    });
  } catch (error) {
    if (error instanceof Error && error.message === "UNAUTHENTICATED") {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }
    console.error("[sourcing] confirm failed:", error);
    return NextResponse.json(
      { message: "I couldn't submit that request. Please try again." },
      { status: 500 }
    );
  }
}

type ApprovedRecommendation = Awaited<ReturnType<typeof getRecommendations>>[number];

/**
 * Performs the approved action. Split out purely for readability — it is only
 * ever reached after every ownership, idempotency, pricing and availability
 * check above has passed.
 */
async function performApprovedSourcing(params: {
  userId: string;
  sessionId: string;
  siteId: string;
  recommendationId: string;
  approved: ApprovedRecommendation;
  approvedList: ApprovedRecommendation[];
}): Promise<NextResponse> {
  const { userId, sessionId, recommendationId, approved, approvedList, siteId } = params;
  const started = Date.now();

  const totalEstimatedLandedCost = approvedList.reduce(
    (sum, item) => sum + Number(item.estimatedLandedCost ?? 0),
    0
  );

  // Record the approval BEFORE acting, so the audit trail always shows the
  // customer's consent preceding the consequential action.
  await recordToolInvocation({
    userId,
    sessionId,
    tool: "confirm_recommendation",
    input: {
      recommendationId,
      recommendationIds: approvedList.map((item) => item.id),
      supplierId: approved.supplierId,
      productIds: approvedList.map((item) => item.productId),
      quantities: approvedList.map((item) => item.quantity),
    },
    resultSummary: { estimatedLandedCost: totalEstimatedLandedCost },
    status: "OK",
    approvalStatus: "APPROVED",
  });

  // Reuse the EXISTING enquiry pipeline: stage every approved line as a cart item,
  // then submit through createOrdersFromCart — the same path cart checkout and
  // Quick Material Request use. No forked order-creation logic.
  const existingMax = await prisma.cartItem
    .aggregate({ where: { userId }, _max: { sortOrder: true } })
    .catch(() => null);
  let nextSortOrder =
    typeof existingMax?._max?.sortOrder === "number" ? existingMax._max.sortOrder + 1 : 0;

  for (const item of approvedList) {
    const existingCartItem = await prisma.cartItem.findUnique({
      where: { userId_productId: { userId, productId: item.productId as string } },
      select: { id: true },
    });
    if (existingCartItem) {
      await prisma.cartItem.update({
        where: { id: existingCartItem.id },
        data: { quantity: item.quantity },
      });
    } else {
      await prisma.cartItem.create({
        data: {
          userId,
          productId: item.productId as string,
          quantity: item.quantity,
          sortOrder: nextSortOrder++,
        },
      });
    }
  }

  // §8: requireSiteId enforces the same server-side validation as cart
  // checkout — siteId must belong to this builder and be ACTIVE, or order
  // creation is refused outright (never created with a null/invalid site).
  const result = await createOrdersFromCart(userId, { siteId, requireSiteId: true });

  if (!result.ok) {
    await recordToolInvocation({
      userId,
      sessionId,
      tool: "confirm_recommendation",
      input: { recommendationId, recommendationIds: approvedList.map((item) => item.id) },
      resultSummary: { error: result.error },
      status: "ERROR",
      approvalStatus: "APPROVED",
      latencyMs: Date.now() - started,
    });
    return NextResponse.json({ message: result.error }, { status: result.status });
  }

  const orderId = result.orders[0]?.id ?? null;
  await markSessionConfirmed(userId, sessionId, recommendationId, orderId);

  const uniqueSuppliers = Array.from(
    new Set(approvedList.map((item) => getSupplierDisplayName(item.supplier.companyName, item.supplierId)))
  );

  console.log(
    `[sourcing] confirmed sessionId=${sessionId} recommendationIds=${approvedList.map((i) => i.id).join(",")} orders=${result.orders.length} latencyMs=${Date.now() - started}`
  );

  return NextResponse.json(
    {
      message:
        approvedList.length > 1
          ? `Enquiry submitted for ${approvedList.length} items to ${uniqueSuppliers.join(", ")}.`
          : "Enquiry submitted to the selected supplier.",
      orders: result.orders,
      supplierName: uniqueSuppliers.join(", "),
    },
    { status: 201 }
  );
}
