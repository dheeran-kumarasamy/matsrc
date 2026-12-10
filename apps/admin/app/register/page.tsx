import { redirect } from "next/navigation";
import { getCurrentAdminAccess } from "@/lib/rbac";

export const dynamic = "force-dynamic";

export default async function RegisterPage() {
  const access = await getCurrentAdminAccess();
  if (!access) {
    redirect("/sign-in");
  }
  if (access.role !== "SUPER_ADMIN") {
    redirect("/forbidden");
  }
  redirect("/access");
}
