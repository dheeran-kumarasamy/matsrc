import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { registerAdminUser } from "./admin-register";
import { DEFAULT_ADMIN_MENUS } from "./rbac-shared";

function makeDeps(users: Array<{ id: string; email: string; name?: string; role: string }> = []) {
  const createdCalls: any[] = [];
  const deps = {
    prisma: {
      user: {
        findUnique: async ({ where }: { where: { email: string } }) =>
          users.find((u) => u.email.toLowerCase() === where.email.toLowerCase()) ?? null,
        create: async (args: any) => {
          createdCalls.push(args);
          return {
            id: "admin-new-1",
            name: args.data.name,
            email: args.data.email,
            role: args.data.role,
          };
        },
      },
    },
    hashPassword: async (pw: string) => `hashed:${pw}`,
  };
  return { deps, createdCalls };
}

describe("registerAdminUser (SUPER_ADMIN gated)", () => {
  it("returns 401 when unauthenticated even if no SUPER_ADMIN exists yet", async () => {
    const { deps, createdCalls } = makeDeps([]);

    const res = await registerAdminUser(deps, {
      sessionEmail: null,
      name: "Attacker",
      email: "attacker@example.com",
      password: "password123",
    });

    assert.equal(res.status, 401);
    assert.deepEqual(res.body, { message: "Unauthorized" });
    assert.equal(createdCalls.length, 0);
  });

  it("returns 403 when authenticated user is ADMIN, BUILDER, or SUPPLIER (not SUPER_ADMIN)", async () => {
    for (const role of ["ADMIN", "BUILDER", "SUPPLIER"]) {
      const { deps, createdCalls } = makeDeps([{ id: "u-1", email: "user@example.com", role }]);

      const res = await registerAdminUser(deps, {
        sessionEmail: "user@example.com",
        name: "New Admin",
        email: "newadmin@example.com",
        password: "password123",
      });

      assert.equal(res.status, 403);
      assert.equal(createdCalls.length, 0);
    }
  });

  it("returns 400 when name, valid email, or 8+ char password is missing", async () => {
    const { deps, createdCalls } = makeDeps([
      { id: "sa-1", email: "super@buildohub.in", role: "SUPER_ADMIN" },
    ]);

    const res = await registerAdminUser(deps, {
      sessionEmail: "super@buildohub.in",
      name: "Admin",
      email: "invalid-email",
      password: "short",
    });

    assert.equal(res.status, 400);
    assert.equal(createdCalls.length, 0);
  });

  it("returns 409 when target email already exists", async () => {
    const { deps, createdCalls } = makeDeps([
      { id: "sa-1", email: "super@buildohub.in", role: "SUPER_ADMIN" },
      { id: "u-2", email: "existing@buildohub.in", role: "ADMIN" },
    ]);

    const res = await registerAdminUser(deps, {
      sessionEmail: "super@buildohub.in",
      name: "Existing",
      email: "EXISTING@buildohub.in",
      password: "password123",
    });

    assert.equal(res.status, 409);
    assert.deepEqual(res.body, { message: "Account already exists" });
    assert.equal(createdCalls.length, 0);
  });

  it("allows SUPER_ADMIN to create an ADMIN user with DEFAULT_ADMIN_MENUS (never SUPER_ADMIN)", async () => {
    const { deps, createdCalls } = makeDeps([
      { id: "sa-1", email: "super@buildohub.in", role: "SUPER_ADMIN" },
    ]);

    const res = await registerAdminUser(deps, {
      sessionEmail: "Super@buildohub.in",
      name: "Ops Manager",
      email: "ops@buildohub.in",
      password: "password123",
    });

    assert.equal(res.status, 201);
    assert.equal(createdCalls.length, 1);
    assert.equal(createdCalls[0].data.role, "ADMIN");
    assert.equal(createdCalls[0].data.email, "ops@buildohub.in");
    assert.equal(createdCalls[0].data.adminCredential.create.passwordHash, "hashed:password123");
    assert.deepEqual(
      createdCalls[0].data.adminMenuPermissions.create,
      DEFAULT_ADMIN_MENUS.map((menu) => ({ menu }))
    );
    assert.deepEqual(res.body, {
      ok: true,
      role: "ADMIN",
      user: {
        id: "admin-new-1",
        name: "Ops Manager",
        email: "ops@buildohub.in",
        role: "ADMIN",
        menus: [...DEFAULT_ADMIN_MENUS],
      },
    });
  });
});

