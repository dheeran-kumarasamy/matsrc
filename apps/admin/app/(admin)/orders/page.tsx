import { adminApiGet } from "@/lib/api";
import { requireAdminAccess } from "@/lib/rbac";
import OrdersTable from "./OrdersTable";

export type AdminOrderListItem = {
  id: string;
  orderNumber: string | null;
  enquiryId: string;
  status: string;
  paymentStatus: string;
  createdAt: string;
  builder: { name: string | null; email: string | null; phone: string | null } | null;
  itemCount: number;
  items: Array<{ id: string; name: string; quantity: number; unit: string }>;
  totalQuotesCount: number;
  pendingReviewCount: number;
  sentToBuyerCount: number;
  isLocked: boolean;
};

export default async function AdminOrdersPage() {
  await requireAdminAccess();

  const orders = await adminApiGet<AdminOrderListItem[]>("/admin/orders").catch(() => []);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-950">Orders & Enquiries (RFQs)</h1>
          <p className="text-sm text-slate-500">
            Track customer enquiries, review incoming supplier quotations, adjust markups, and release curated offers to buyers.
          </p>
        </div>
        <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-700">
          {orders.length} Total Enquiries / Orders
        </span>
      </div>

      {orders.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-12 text-center text-slate-500">
          No orders or RFQs found.
        </div>
      ) : (
        <OrdersTable orders={orders} />
      )}
    </div>
  );
}

