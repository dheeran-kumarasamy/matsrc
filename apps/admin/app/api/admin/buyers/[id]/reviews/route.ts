import { NextRequest } from "next/server";
import { proxyAdminPost } from "@/lib/review-proxy";

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  return proxyAdminPost(request, `/admin/buyers/${encodeURIComponent(params.id)}/reviews`);
}
