import { SetMetadata } from "@nestjs/common";

export const ADMIN_ROLES_KEY = "adminFunctionalRoles";

/**
 * Functional admin roles evaluated when `ADMIN_FUNCTIONAL_RBAC_ENFORCED === "true"`.
 * One admin user may hold multiple roles via `AdminRoleAssignment`.
 */
export const AdminRoles = (...roles: string[]) => SetMetadata(ADMIN_ROLES_KEY, roles);

