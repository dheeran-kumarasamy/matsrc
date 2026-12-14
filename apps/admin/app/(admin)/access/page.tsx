import { AdminAccessManager } from "@/components/admin/AdminAccessManager";
import { adminApiGet } from "@/lib/api";
import { allMenus, requireMenu, type AdminFunctionalRole, ADMIN_FUNCTIONAL_ROLES, type AdminMenu } from "@/lib/rbac";
import { redirect } from "next/navigation";

type AccessOverviewResponse = {
  users: Array<{
    id: string;
    name: string | null;
    email: string | null;
    role: "ADMIN" | "SUPER_ADMIN";
    mfaEnrolled?: boolean;
    menus: string[];
    adminRoles?: string[];
  }>;
  pendingInvites: Array<{
    id: string;
    name: string;
    email: string;
    expiresAt: string;
  }>;
};

export default async function AccessControlPage() {
  const access = await requireMenu("access");
  if (access.role !== "SUPER_ADMIN") {
    redirect("/forbidden");
  }

  const overview = await adminApiGet<AccessOverviewResponse>("/admin/internal-auth/access-overview");
  const menus = allMenus();
  const roleSet = new Set<string>(ADMIN_FUNCTIONAL_ROLES);

  const payload = overview.users.map((user) => ({
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    mfaEnrolled: Boolean(user.mfaEnrolled),
    menus:
      user.role === "SUPER_ADMIN"
        ? menus
        : user.menus.filter((m): m is AdminMenu => menus.includes(m as AdminMenu)),
    adminRoles: (user.adminRoles ?? []).filter((r): r is AdminFunctionalRole => roleSet.has(r)),
  }));

  return (
    <AdminAccessManager
      users={payload}
      pendingInvites={overview.pendingInvites}
      allMenus={menus}
    />
  );
}
