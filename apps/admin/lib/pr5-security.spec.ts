import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildServiceAuthHeaders, verifyServiceRequestHeaders } from "@matsrc/db";
import {
  resolveInitialAdminAuthFlags,
  verifyAdminGoogleWorkspaceProfile,
} from "./admin-auth-hardening";
import { acceptAdminInvite, createAdminInvite, inspectAdminInvite } from "./admin-invites";
import { evaluateAdminRequest } from "./admin-middleware";
import { verifyNextStepUpAccess } from "./step-up";

describe("PR 5 Admin Security (Invites, Google Workspace SSO, MFA gating, Step-Up)", () => {
  it("supports single-use expiring admin invites and rejects replay or weak passwords", async () => {
    const users: any[] = [{ id: "sa-1", email: "boss@buildohub.in", role: "SUPER_ADMIN" }];
    const invites: any[] = [];

    const mockPrisma: any = {
      user: {
        findUnique: async ({ where }: any) => users.find((u) => u.email === where.email) ?? null,
        create: async ({ data }: any) => {
          const created = { id: `u-${users.length + 1}`, ...data };
          users.push(created);
          return created;
        },
      },
      adminInvite: {
        updateMany: async ({ where, data }: any) => {
          let count = 0;
          for (const inv of invites) {
            if (
              (where.id ? inv.id === where.id : true) &&
              (where.email ? inv.email === where.email : true) &&
              inv.acceptedAt === null &&
              inv.revokedAt === null
            ) {
              Object.assign(inv, data);
              count += 1;
            }
          }
          return { count };
        },
        create: async ({ data }: any) => {
          const rec = { id: `inv-${invites.length + 1}`, acceptedAt: null, revokedAt: null, ...data };
          invites.push(rec);
          return rec;
        },
        findUnique: async ({ where }: any) =>
          invites.find((i) => i.tokenHash === where.tokenHash) ?? null,
        findMany: async () => invites,
        update: async () => ({}),
      },
    };

    const nonSuper = await createAdminInvite(
      { prisma: mockPrisma, hashPassword: async (p) => `hash:${p}` },
      { sessionEmail: "nobody@buildohub.in", name: "Test", email: "newadmin@buildohub.in" }
    );
    assert.equal(nonSuper.status, 403);

    const created = await createAdminInvite(
      { prisma: mockPrisma, hashPassword: async (p) => `hash:${p}` },
      {
        sessionEmail: "boss@buildohub.in",
        name: "Ops Reviewer",
        email: "ops@buildohub.in",
        menus: ["vendors", "kyc"],
      }
    );
    assert.equal(created.status, 201);
    if (!("inviteUrl" in created.body)) return;

    const rawToken = new URL(created.body.inviteUrl).searchParams.get("token")!;
    const inspected = await inspectAdminInvite({ prisma: mockPrisma }, rawToken);
    assert.equal(inspected.ok, true);

    const weak = await acceptAdminInvite(
      {
        prisma: mockPrisma,
        hashPassword: async (p) => `hash:${p}`,
        checkBreachedPassword: async () => ({ safe: true }),
      },
      { token: rawToken, password: "short" }
    );
    assert.equal(weak.status, 400);

    const accepted = await acceptAdminInvite(
      {
        prisma: mockPrisma,
        hashPassword: async (p) => `hash:${p}`,
        checkBreachedPassword: async () => ({ safe: true }),
      },
      { token: rawToken, password: "Uniqu3#StrongAdminPass!2026" }
    );
    assert.equal(accepted.status, 201);

    const replayed = await acceptAdminInvite(
      {
        prisma: mockPrisma,
        hashPassword: async (p) => `hash:${p}`,
        checkBreachedPassword: async () => ({ safe: true }),
      },
      { token: rawToken, password: "Uniqu3#StrongAdminPass!2026" }
    );
    assert.equal(replayed.status, 410);
  });

  it("enforces Google Workspace hd + email_verified strictly", () => {
    assert.equal(
      verifyAdminGoogleWorkspaceProfile({
        profile: { email: "ops@gmail.com", email_verified: true, hd: "gmail.com" },
      }).ok,
      false
    );
    assert.equal(
      verifyAdminGoogleWorkspaceProfile({
        profile: { email: "ops@buildohub.in", email_verified: false, hd: "buildohub.in" },
      }).ok,
      false
    );
    assert.equal(
      verifyAdminGoogleWorkspaceProfile({
        profile: { email: "ops@buildohub.in", email_verified: true, hd: "buildohub.in" },
      }).ok,
      true
    );
  });

  it("gates mfaPending and mustRotatePassword sessions in evaluateAdminRequest", () => {
    assert.deepEqual(evaluateAdminRequest("/invite/accept", null), { action: "allow" });

    const pendingUnenrolled = {
      email: "ops@buildohub.in",
      role: "ADMIN",
      mfaEnrolled: false,
      mfaPending: true,
    };
    assert.deepEqual(evaluateAdminRequest("/vendors", pendingUnenrolled), {
      action: "redirect",
      pathname: "/mfa/setup",
    });
    assert.deepEqual(evaluateAdminRequest("/api/admin/vendors", pendingUnenrolled), {
      action: "json",
      status: 403,
      message: "MFA verification required",
      code: "MFA_REQUIRED",
    });
    assert.deepEqual(evaluateAdminRequest("/api/admin/mfa/totp/setup", pendingUnenrolled), {
      action: "allow",
    });

    const mustRotate = {
      email: "ops@buildohub.in",
      role: "ADMIN",
      mustRotatePassword: true,
    };
    assert.deepEqual(evaluateAdminRequest("/dashboard", mustRotate), {
      action: "redirect",
      pathname: "/change-password",
    });
    assert.deepEqual(evaluateAdminRequest("/api/admin/auth/change-password", mustRotate), {
      action: "allow",
    });
  });

  it("enforces 5-minute step-up freshness in Next routes and flags MFA state properly", async () => {
    const now = 1_700_000_000_000;
    const env = { NODE_ENV: "test", ADMIN_STEP_UP_ENFORCED: "true" } as NodeJS.ProcessEnv;

    const stale = await verifyNextStepUpAccess(
      { email: "ops@buildohub.in", role: "SUPER_ADMIN", stepUpVerifiedAt: now - 301_000 },
      { requireSuperAdmin: true, nowMs: now, env }
    );
    assert.equal(stale.ok, false);
    if (!stale.ok) assert.equal(stale.status, 403);

    const fresh = await verifyNextStepUpAccess(
      { email: "ops@buildohub.in", role: "SUPER_ADMIN", stepUpVerifiedAt: now - 60_000 },
      { requireSuperAdmin: true, nowMs: now, env }
    );
    assert.equal(fresh.ok, true);

    const flagsRequired = resolveInitialAdminAuthFlags({
      email: "breakglass@buildohub.in",
      mfaEnrolled: false,
      env: { ADMIN_MFA_ENFORCEMENT: "required", ADMIN_BREAKGLASS_EMAILS: "breakglass@buildohub.in" } as any,
    });
    assert.equal(flagsRequired.mfaPending, true);
    assert.equal(flagsRequired.isBreakGlass, true);

    // Non-admin service secrets can never inject stepUpVerifiedAt
    const testEnv = {
      NODE_ENV: "test",
      WEB_SERVICE_SECRET: "web-svc-sec",
      WEB_ASSERTION_SECRET: "web-asr-sec",
      ALLOW_SHARED_SERVICE_SECRETS: "false",
    } as NodeJS.ProcessEnv;
    const forgedHeaders = buildServiceAuthHeaders(
      "web",
      { id: "b1", email: "buyer@example.com", role: "BUILDER", stepUpVerifiedAt: now },
      { env: testEnv }
    );
    const verified = verifyServiceRequestHeaders(forgedHeaders, { env: testEnv });
    assert.equal(verified.ok, true);
    if (verified.ok) {
      assert.equal(verified.user.stepUpVerifiedAt, null);
    }
  });
});
