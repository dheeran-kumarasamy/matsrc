import { cache } from "react";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { prisma } from "@matsrc/db";

export type AuthenticatedSupplierSession = {
  email: string;
  user: {
    id: string;
    email: string;
    role: string;
    kycStatus: "PENDING" | "APPROVED" | "REJECTED";
    name: string | null;
    supplierProfile: { companyName: string } | null;
  };
};

/**
 * Resolves the current NextAuth session AND verifies a matching SUPPLIER User
 * exists in Postgres. Wrapped in React `cache()` so `(supplier)/layout.tsx` and
 * concurrent `(supplier)/**\/page.tsx` Server Components share a single DB lookup
 * per request.
 *
 * When a valid session cookie points to a missing/deleted User or a non-SUPPLIER
 * account, redirects to `/api/auth/clear-session` so stale cookies are cleared
 * instead of crashing Server Components with Prisma P2025.
 */
export const requireSupplierSession = cache(async (): Promise<AuthenticatedSupplierSession> => {
  const session = await auth();
  const sessionEmail = session?.user?.email?.trim();
  if (!sessionEmail) {
    redirect("/sign-in");
  }

  const user = await prisma.user.findFirst({
    where: {
      email: { equals: sessionEmail, mode: "insensitive" },
    },
    select: {
      id: true,
      email: true,
      role: true,
      kycStatus: true,
      name: true,
      supplierProfile: { select: { companyName: true } },
    },
  });

  if (!user || !user.email || user.role !== "SUPPLIER") {
    redirect("/api/auth/clear-session");
  }

  return {
    email: user.email,
    user: {
      id: user.id,
      email: user.email,
      role: user.role,
      kycStatus: (user.kycStatus ?? "PENDING") as "PENDING" | "APPROVED" | "REJECTED",
      name: user.name,
      supplierProfile: user.supplierProfile,
    },
  };
});

