import { prisma } from "@matsrc/db";
import { AdminAccessManager } from "@/components/admin/AdminAccessManager";
import { allMenus, requireMenu, type AdminMenu } from "@/lib/rbac";
import { redirect } from "next/navigation";

export default async function AccessControlPage() {
  const access = await requireMenu("access");
  if (access.role !== "SUPER_ADMIN") {
    redirect("/forbidden");
  }

  const users = await prisma.user.findMany({
    where: { role: { in: ["SUPER_ADMIN", "ADMIN"] } },
    include: {
      adminMenuPermissions: true,
      adminCredential: { select: { mfaEnrolledAt: true, totpEnabledAt: true } },
      adminPasskeys: { select: { id: true }, take: 1 },
    },
    orderBy: { createdAt: "asc" },
  });

  const pendingInvites = await prisma.adminInvite
    .findMany({
      where: { acceptedAt: null, revokedAt: null },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        name: true,
        email: true,
        expiresAt: true,
      },
    })
    .catch(() => []);

  const menus = allMenus();

  const payload = users.map((user: (typeof users)[number]) => ({
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role as "ADMIN" | "SUPER_ADMIN",
    mfaEnrolled:
      Boolean(user.adminCredential?.mfaEnrolledAt || user.adminCredential?.totpEnabledAt) ||
      user.adminPasskeys.length > 0,
    menus:
      user.role === "SUPER_ADMIN"
        ? menus
        : user.adminMenuPermissions
            .map((p: (typeof user.adminMenuPermissions)[number]) => p.menu)
            .filter((m: string): m is AdminMenu => menus.includes(m as AdminMenu)),
  }));

  const invitePayload = pendingInvites.map((inv: { id: string; name: string; email: string; expiresAt: Date }) => ({
    id: inv.id,
    name: inv.name,
    email: inv.email,
    expiresAt: inv.expiresAt.toISOString(),
  }));

  return <AdminAccessManager users={payload} pendingInvites={invitePayload} allMenus={menus} />;
}
