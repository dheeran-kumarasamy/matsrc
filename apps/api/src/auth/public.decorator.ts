import { SetMetadata } from "@nestjs/common";

export const IS_PUBLIC_KEY = "isPublic";

/** Marks a NestJS controller or route handler as intentionally public (exempt from ServiceAuthGuard + RoleGuard). */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

