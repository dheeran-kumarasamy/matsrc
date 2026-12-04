import { Role } from "@matsrc/db";
import { describe, expect, it, vi } from "vitest";
import { AdminContextService } from "./admin-context.service";

describe("AdminContextService.resolveAdminActor", () => {
  it("preserves SUPER_ADMIN role when actor already exists instead of downgrading to ADMIN", async () => {
    const prisma: any = {
      user: {
        findFirst: vi.fn().mockResolvedValue({
          id: "super-1",
          email: "founder@buildohub.in",
          name: "Founder",
          role: Role.SUPER_ADMIN,
        }),
        upsert: vi.fn(),
      },
    };

    const service = new AdminContextService(prisma);
    const actor = await service.resolveAdminActor({
      userId: "super-1",
      email: "founder@buildohub.in",
      name: "Founder",
    });

    expect(actor.role).toBe(Role.SUPER_ADMIN);
    expect(prisma.user.upsert).not.toHaveBeenCalled();
  });

  it("creates or upserts an ADMIN user when no matching admin record exists", async () => {
    const prisma: any = {
      user: {
        findFirst: vi.fn().mockResolvedValue(null),
        upsert: vi.fn().mockResolvedValue({
          id: "ops-2",
          email: "ops2@buildohub.in",
          name: "Ops Two",
          role: Role.ADMIN,
        }),
      },
    };

    const service = new AdminContextService(prisma);
    const actor = await service.resolveAdminActor({
      userId: "ops-2",
      email: "ops2@buildohub.in",
      name: "Ops Two",
    });

    expect(prisma.user.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { email: "ops2@buildohub.in" },
        create: expect.objectContaining({ id: "ops-2", role: Role.ADMIN }),
      })
    );
    expect(actor.role).toBe(Role.ADMIN);
  });
});
