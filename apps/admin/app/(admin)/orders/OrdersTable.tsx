"use client";

import { useState } from "react";
import Link from "next/link";
import type { AdminOrderListItem } from "./page";

export default function OrdersTable({ orders }: { orders: AdminOrderListItem[] }) {
  const [isFullScreen, setIsFullScreen] = useState(false);

  const tableContent = (
    <div
      className={
        isFullScreen
          ? "fixed inset-0 z-50 flex flex-col bg-white p-4 sm:p-6 overflow-auto"
          : "overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm"
      }
    >
      <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50/70 px-4 py-2.5">
        <span className="text-xs font-semibold text-slate-600">
          {orders.length} {orders.length === 1 ? "Order" : "Orders"}
        </span>
        <button
          type="button"
          onClick={() => setIsFullScreen((prev) => !prev)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 shadow-sm transition hover:bg-slate-100"
          aria-label={isFullScreen ? "Exit full screen" : "Expand table to full screen"}
        >
          {isFullScreen ? (
            <>
              <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3" />
              </svg>
              Exit Full Screen
            </>
          ) : (
            <>
              <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
              </svg>
              Full Screen
            </>
          )}
        </button>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full table-fixed divide-y divide-slate-200 text-left text-xs sm:text-sm">
          <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            <tr>
              <th className="w-[16%] px-3 py-3">Reference #</th>
              <th className="w-[18%] px-3 py-3">Buyer</th>
              <th className="w-[24%] px-3 py-3">Items</th>
              <th className="w-[11%] px-3 py-3">Status</th>
              <th className="w-[17%] px-3 py-3">Supplier Quotations</th>
              <th className="w-[14%] px-3 py-3 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 bg-white">
            {orders.map((order) => (
              <tr key={order.id} className="hover:bg-slate-50/80 transition-colors align-top">
                <td className="px-3 py-3 font-mono font-bold text-slate-900 break-words whitespace-normal">
                  <div>
                    {order.enquiryId}
                    {order.orderNumber ? (
                      <span className="block text-[11px] font-normal text-slate-400 break-words">
                        Order: {order.orderNumber}
                      </span>
                    ) : null}
                    <span className="block text-[11px] font-normal text-slate-400">
                      {new Date(order.createdAt).toLocaleDateString("en-IN")}
                    </span>
                  </div>
                </td>
                <td className="px-3 py-3 break-words whitespace-normal">
                  <div className="font-medium text-slate-900">{order.builder?.name || "Builder"}</div>
                  <div className="text-xs text-slate-500 break-all">
                    {order.builder?.phone || order.builder?.email || "—"}
                  </div>
                </td>
                <td className="px-3 py-3 text-xs text-slate-600 break-words whitespace-normal">
                  <span className="font-semibold text-slate-800">{order.itemCount} item(s)</span>
                  <div className="mt-0.5 text-[11px] leading-snug text-slate-500 break-words whitespace-normal">
                    {order.items.map((i) => `${i.name} (${i.quantity} ${i.unit})`).join(", ")}
                  </div>
                </td>
                <td className="px-3 py-3 break-words whitespace-normal">
                  <span
                    className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                      order.status === "CANCELLED"
                        ? "bg-rose-100 text-rose-800"
                        : "bg-slate-100 text-slate-800"
                    }`}
                  >
                    {order.status}
                  </span>
                </td>
                <td className="px-3 py-3 break-words whitespace-normal">
                  {order.totalQuotesCount === 0 ? (
                    <span className="inline-flex items-center rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                      Awaiting Quotes
                    </span>
                  ) : order.pendingReviewCount > 0 ? (
                    <span className="inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800">
                      {order.sentToBuyerCount > 0
                        ? `${order.sentToBuyerCount} of ${order.totalQuotesCount} Sent (${order.pendingReviewCount} Pending Review)`
                        : `${order.pendingReviewCount} of ${order.totalQuotesCount} Pending Review`}
                    </span>
                  ) : order.sentToBuyerCount > 0 ? (
                    <span className="inline-flex items-center rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-800">
                      {order.sentToBuyerCount} of {order.totalQuotesCount} Sent to Buyer
                    </span>
                  ) : (
                    <span className="inline-flex items-center rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                      0 of {order.totalQuotesCount} Sent to Buyer
                    </span>
                  )}
                </td>
                <td className="px-3 py-3 text-right">
                  <Link
                    href={`/orders/${order.id}`}
                    className={`inline-flex items-center justify-center rounded-lg px-2.5 py-1.5 text-xs font-bold transition whitespace-nowrap ${
                      order.pendingReviewCount > 0
                        ? "bg-emerald-600 text-white shadow hover:bg-emerald-700"
                        : "bg-slate-900 text-white hover:bg-slate-800"
                    }`}
                  >
                    {order.pendingReviewCount > 0 ? "Review Quotes →" : "View Details →"}
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );

  return tableContent;
}

