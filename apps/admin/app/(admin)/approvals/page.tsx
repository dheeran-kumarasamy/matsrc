import { AdminApprovalsBoard, type AdminApprovalItem } from "@/components/admin/AdminApprovalsBoard";
import { adminApiGet } from "@/lib/api";
import { requireMenu } from "@/lib/rbac";

export default async function AdminApprovalsPage() {
  const access = await requireMenu("approvals");
  const approvals = await adminApiGet<AdminApprovalItem[]>("/admin/approvals").catch(() => []);

  return <AdminApprovalsBoard initialApprovals={approvals} currentAdminId={access.id} />;
}

