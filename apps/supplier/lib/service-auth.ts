import { buildServiceAuthHeaders, type ServiceUserIdentity } from "@matsrc/db";

export function getBackendApiUrl(): string {
  const configured = process.env.BACKEND_API_URL || process.env.NEXT_PUBLIC_API_URL;
  if (configured) {
    return configured.replace(/\/$/, "");
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("BACKEND_API_URL must be configured in production");
  }
  return "http://localhost:4000/api";
}

export function getSupplierServiceHeaders(user: ServiceUserIdentity): Record<string, string> {
  if (!user?.email) {
    throw new Error("Authenticated supplier user with email is required");
  }
  return buildServiceAuthHeaders("supplier", {
    ...user,
    role: "SUPPLIER",
  });
}
