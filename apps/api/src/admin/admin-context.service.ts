import { Injectable } from "@nestjs/common";
import { Role } from "@matsrc/db";
import { PrismaService } from "src/prisma/prisma.service";

@Injectable()
export class AdminContextService {
  constructor(private readonly prisma: PrismaService) {}

  async getOrCreateAdmin(userId: string, email: string, name?: string) {
    const displayName = name?.trim() || email.split("@")[0];

    return this.prisma.user.upsert({
      where: { email },
      update: { role: Role.ADMIN, name: displayName },
      create: {
        id: userId,
        email,
        name: displayName,
        role: Role.ADMIN,
      },
    });
  }

  /**
   * Resolves an existing ADMIN / SUPER_ADMIN User.id for audit/review FKs
   * without ever downgrading SUPER_ADMIN to ADMIN.
   */
  async resolveAdminActor(actor: { userId: string; email?: string | null; name?: string | null }) {
    const cleanEmail = actor.email?.trim();
    const existing = await this.prisma.user.findFirst({
      where: {
        OR: [{ id: actor.userId }, ...(cleanEmail ? [{ email: cleanEmail }] : [])],
        role: { in: [Role.ADMIN, Role.SUPER_ADMIN] },
      },
      select: { id: true, email: true, name: true, role: true },
    });

    if (existing) {
      return existing;
    }

    const fallbackEmail = cleanEmail || `${actor.userId}@admin.buildohub.in`;
    return this.getOrCreateAdmin(actor.userId, fallbackEmail, actor.name ?? undefined);
  }
}
