export const dynamic = "force-dynamic";

import Link from "next/link";
import { requireSupplierSession } from "@/lib/supplier-session";
import { getSupplierListings } from "@/lib/supplier-data";

export default async function SupplierListingsPage() {
  const { email, user } = await requireSupplierSession();
  const isApproved = user.kycStatus === "APPROVED";
  const listings = await getSupplierListings(email);

  return (
    <section className="panel overflow-hidden">
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
        <div>
          <h3 className="text-xl font-extrabold text-slate-900">Your Listings</h3>
          <p className="text-sm text-slate-600">Manage price visibility, MOQ, and dispatch city per SKU.</p>
        </div>
        {isApproved ? (
          <Link href="/listings/new" className="rounded-lg bg-blue-700 px-3 py-2 text-sm font-bold text-white">
            New Listing
          </Link>
        ) : (
          <span
            aria-disabled="true"
            className="cursor-not-allowed rounded-lg bg-slate-200 px-3 py-2 text-sm font-bold text-slate-500"
          >
            New Listing (Approval Required)
          </span>
        )}
      </div>

      <div className="overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead className="bg-slate-50 text-left text-slate-500">
            <tr>
              <th className="px-4 py-3 font-semibold">Material</th>
              <th className="px-4 py-3 font-semibold">Category</th>
              <th className="px-4 py-3 font-semibold">Grade</th>
              <th className="px-4 py-3 font-semibold">Price</th>
              <th className="px-4 py-3 font-semibold">Stock</th>
              <th className="px-4 py-3 font-semibold">Action</th>
            </tr>
          </thead>
          <tbody>
            {listings.map((row: { id: string; name: string; description?: string | null; category: string; grade: string; price: string; stock: string; active: boolean }) => (
              <tr key={row.id} className="border-t border-slate-100">
                <td className="px-4 py-3 font-semibold text-slate-800">
                  <Link
                    href={`/listings/${row.id}`}
                    className="font-semibold text-blue-700 underline decoration-dotted hover:text-blue-900"
                  >
                    {row.name}
                  </Link>
                  {row.description ? (
                    <p className="mt-0.5 max-w-xs truncate text-xs font-normal text-slate-500">
                      {row.description}
                    </p>
                  ) : null}
                </td>
                <td className="px-4 py-3 text-slate-700">{row.category}</td>
                <td className="px-4 py-3 text-slate-700">{row.grade}</td>
                <td className="px-4 py-3 text-slate-700">{row.price}</td>
                <td className="px-4 py-3 text-slate-700">{row.stock}</td>
                <td className="px-4 py-3">
                  {isApproved ? (
                    <Link href={`/listings/${row.id}/edit`} className="rounded-md border border-slate-300 px-3 py-1 text-xs font-semibold text-slate-700">
                      Edit
                    </Link>
                  ) : (
                    <span className="inline-block rounded-md border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-semibold text-slate-400">
                      Inactive
                    </span>
                  )}
                </td>
              </tr>
            ))}
            {listings.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-sm text-slate-500">
                  No listings yet. Create your first product listing to appear in builder discovery.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </section>
  );
}