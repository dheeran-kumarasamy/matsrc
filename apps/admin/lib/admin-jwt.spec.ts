import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ADMIN_ROLE_REFRESH_INTERVAL_MS,
  refreshAdminJwtToken,
  type AdminJwtPrisma,
} from "./admin-jwt";

function makePrisma(row: {
  id: string;
  email: string | null;
  name: string | null;
  role: string;
  adminMenuPermissions: Array<{ menu: string }>;
} | null) {
  let calls = 0;
  const prisma: AdminJwtPrisma = {
    user: {
      findUnique: async () => {
        calls += 1;
        return row;
      },
    },
  };
  return { prisma, getCalls: () => calls };
}

describe("refreshAdminJwtToken (Admin role/menu periodic refresh)", () => {
  it("stamps refreshedAt on initial sign-in without an extra DB lookup", async () => {
    const { prisma, getCalls } = makePrisma(null);
    const now = 1_700_000_000_000;
    const token = await refreshAdminJwtToken(
      { prisma },
      {
        token: {},
        user: {
          id: "adm-1",
          email: "ops@buildohub.in",
          name: "Ops",
          role: "ADMIN",
          menus: ["dashboard", "orders"],
        },
        now,
      }
    );

    assert.equal(getCalls(), 0);
    assert.equal(token?.role, "ADMIN");
    assert.deepEqual(token?.menus, ["dashboard", "orders"]);
    assert.equal(token?.refreshedAt, now);
  });

  it("skips DB query when refresh interval has not yet elapsed", async () => {
    const { prisma, getCalls } = makePrisma(null);
    const base = 1_700_000_000_000;
    const token = await refreshAdminJwtToken(
      { prisma },
      {
        token: {
          id: "adm-1",
          email: "ops@buildohub.in",
          role: "ADMIN",
          menus: ["dashboard"],
          refreshedAt: base,
        },
        now: base + ADMIN_ROLE_REFRESH_INTERVAL_MS - 1,
      }
    );

    assert.equal(getCalls(), 0);
    assert.equal(token?.role, "ADMIN");
  });

  it("reloads updated role and menus from DB once the refresh interval elapses", async () => {
    const { prisma, getCalls } = makePrisma({
      id: "adm-1",
      email: "ops@buildohub.in",
      name: "Ops",
      role: "ADMIN",
      adminMenuPermissions: [{ menu: "vendors" }, { menu: "kyc" }],
    });
    const base = 1_700_000_000_000;

    const token = await refreshAdminJwtToken(
      { prisma },
      {
        token: {
          id: "adm-1",
          email: "ops@buildohub.in",
          role: "SUPER_ADMIN",
          menus: ["dashboard", "access"],
          refreshedAt: base,
        },
        now: base + ADMIN_ROLE_REFRESH_INTERVAL_MS,
      }
    );

    assert.equal(getCalls(), 1);
    assert.equal(token?.role, "ADMIN");
    assert.deepEqual(token?.menus, ["vendors", "kyc"]);
    assert.equal(token?.refreshedAt, base + ADMIN_ROLE_REFRESH_INTERVAL_MS);
  });

  it("returns null to invalidate the session when an admin is demoted to non-admin or deleted", async () => {
    const demoted = makePrisma({
      id: "adm-1",
      email: "ops@buildohub.in",
      name: "Ops",
      role: "BUILDER",
      adminMenuPermissions: [],
    });
    const res1 = await refreshAdminJwtToken(
      { prisma: demoted.prisma },
      {
        token: { id: "adm-1", email: "ops@buildohub.in", role: "ADMIN", refreshedAt: 0 },
        now: ADMIN_ROLE_REFRESH_INTERVAL_MS + 1,
      }
    );
    assert.equal(res1, null);

    const deleted = makePrisma(null);
    const res2 = await refreshAdminJwtToken(
      { prisma: deleted.prisma },
      {
        token: { id: "adm-1", email: "ops@buildohub.in", role: "SUPER_ADMIN", refreshedAt: 0 },
        trigger: "update",
        now: 1000,
      }
    );
    assert.equal(res2, null);
  });

  it("rotates sessionId when menus/role change and returns null when server session is revoked or idle expired", async () => {
    const { prisma } = makePrisma({
      id: "adm-1",
      email: "ops@buildohub.in",
      name: "Ops",
      role: "ADMIN",
      adminMenuPermissions: [{ menu: "vendors" }, { menu: "kyc" }],
    });
    const base = 1_700_000_000_000;
    let rotatedCalls = 0;

    const rotated = await refreshAdminJwtToken(
      {
        prisma,
        sessionOps: {
          validateAndTouch: async () => ({
            valid: true,
            idleExpiresAt: base + 20 * 60_000,
            absExpiresAt: base + 8 * 60 * 60_000,
          }),
          rotate: async () => {
            rotatedCalls += 1;
            return {
              sessionId: "sess-rotated-2",
              idleExpiresAt: base + 25 * 60_000,
              absExpiresAt: base + 8 * 60 * 60_000,
            };
          },
          revokeAll: async () => {},
        },
      },
      {
        token: {
          id: "adm-1",
          email: "ops@buildohub.in",
          role: "ADMIN",
          menus: ["dashboard"],
          sessionId: "sess-1",
          refreshedAt: base,
        },
        now: base + ADMIN_ROLE_REFRESH_INTERVAL_MS,
      }
    );

    assert.equal(rotatedCalls, 1);
    assert.equal(rotated?.sessionId, "sess-rotated-2");

    const revoked = await refreshAdminJwtToken(
      {
        prisma,
        sessionOps: {
          validateAndTouch: async () => ({ valid: false, reason: "Session revoked" }),
          rotate: async () => ({ sessionId: "x", idleExpiresAt: 0, absExpiresAt: 0 }),
          revokeAll: async () => {},
        },
      },
      {
        token: {
          id: "adm-1",
          email: "ops@buildohub.in",
          role: "ADMIN",
          menus: ["vendors", "kyc"],
          sessionId: "sess-1",
          refreshedAt: base,
        },
        now: base + 1000,
      }
    );
    assert.equal(revoked, null);
  });
});

