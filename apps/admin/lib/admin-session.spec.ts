import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ADMIN_SESSION_ABSOLUTE_TIMEOUT_SECONDS,
  ADMIN_SESSION_IDLE_TIMEOUT_SECONDS,
  createAdminSessionRecord,
  revokeAdminSessionById,
  revokeAllAdminSessions,
  rotateAdminSession,
  validateAndTouchAdminSession,
  type AdminSessionPrisma,
  type AdminSessionRecord,
} from "./admin-session";

function makeInMemorySessionPrisma() {
  const rows = new Map<string, AdminSessionRecord>();
  let seq = 0;
  const prisma: AdminSessionPrisma = {
    adminSession: {
      create: async ({ data }: any) => {
        seq += 1;
        const rec: AdminSessionRecord = {
          id: `sess-${seq}`,
          userId: data.userId,
          lastActivityAt: data.lastActivityAt,
          idleExpiresAt: data.idleExpiresAt,
          expiresAt: data.expiresAt,
          revokedAt: null,
        };
        rows.set(rec.id, rec);
        return rec;
      },
      findUnique: async ({ where }: any) => rows.get(where.id) ?? null,
      update: async ({ where, data }: any) => {
        const rec = rows.get(where.id)!;
        const updated = { ...rec, ...data };
        rows.set(rec.id, updated);
        return updated;
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const [id, rec] of rows.entries()) {
          const matchesId = !where.id || rec.id === where.id;
          const matchesUser = !where.userId || rec.userId === where.userId;
          const matchesRevoked = where.revokedAt === null ? rec.revokedAt === null : true;
          if (matchesId && matchesUser && matchesRevoked) {
            rows.set(id, { ...rec, ...data });
            count += 1;
          }
        }
        return { count };
      },
    },
  };
  return { prisma, rows };
}

describe("admin-session (revocable sessions, idle/absolute timeout, rotation)", () => {
  it("creates server-side sessions and rejects once idle or absolute timeout expires", async () => {
    const { prisma } = makeInMemorySessionPrisma();
    const start = 1_700_000_000_000;
    const created = await createAdminSessionRecord(prisma, { userId: "adm-1", now: start });

    assert.equal(created.sessionId, "sess-1");
    assert.equal(created.idleExpiresAt, start + ADMIN_SESSION_IDLE_TIMEOUT_SECONDS * 1000);
    assert.equal(created.absExpiresAt, start + ADMIN_SESSION_ABSOLUTE_TIMEOUT_SECONDS * 1000);

    // Valid after 2m -> touches and extends idle window
    const touched = await validateAndTouchAdminSession(prisma, created.sessionId, start + 2 * 60_000);
    assert.equal(touched.valid, true);
    if (touched.valid) {
      assert.equal(touched.idleExpiresAt, start + 2 * 60_000 + ADMIN_SESSION_IDLE_TIMEOUT_SECONDS * 1000);
    }

    // Idle expired 20m after last touch
    const idleExpired = await validateAndTouchAdminSession(
      prisma,
      created.sessionId,
      start + 2 * 60_000 + ADMIN_SESSION_IDLE_TIMEOUT_SECONDS * 1000 + 1
    );
    assert.deepEqual(idleExpired, { valid: false, reason: "Session idle timeout expired" });

    // Absolute timeout check even if continuously active
    const fresh = await createAdminSessionRecord(prisma, { userId: "adm-1", now: start });
    const absExpired = await validateAndTouchAdminSession(
      prisma,
      fresh.sessionId,
      start + ADMIN_SESSION_ABSOLUTE_TIMEOUT_SECONDS * 1000 + 1
    );
    assert.deepEqual(absExpired, { valid: false, reason: "Session absolute timeout expired" });
  });

  it("rotates sessions on privilege changes and revokes old IDs immediately", async () => {
    const { prisma } = makeInMemorySessionPrisma();
    const start = 1_700_000_000_000;
    const initial = await createAdminSessionRecord(prisma, { userId: "adm-1", now: start });

    const rotated = await rotateAdminSession(prisma, {
      oldSessionId: initial.sessionId,
      userId: "adm-1",
      reason: "PRIVILEGE_CHANGED",
      now: start + 1000,
    });
    assert.notEqual(rotated.sessionId, initial.sessionId);

    const oldValid = await validateAndTouchAdminSession(prisma, initial.sessionId, start + 2000);
    assert.deepEqual(oldValid, { valid: false, reason: "Session revoked" });

    const newValid = await validateAndTouchAdminSession(prisma, rotated.sessionId, start + 2000);
    assert.equal(newValid.valid, true);
  });

  it("revokes individual sessions on logout and all sessions on permission/offboarding changes", async () => {
    const { prisma } = makeInMemorySessionPrisma();
    const start = 1_700_000_000_000;
    const s1 = await createAdminSessionRecord(prisma, { userId: "adm-1", now: start });
    const s2 = await createAdminSessionRecord(prisma, { userId: "adm-1", now: start });

    await revokeAdminSessionById(prisma, s1.sessionId, "USER_LOGOUT", start + 500);
    assert.deepEqual(await validateAndTouchAdminSession(prisma, s1.sessionId, start + 1000), {
      valid: false,
      reason: "Session revoked",
    });
    assert.equal((await validateAndTouchAdminSession(prisma, s2.sessionId, start + 1000)).valid, true);

    await revokeAllAdminSessions(prisma, "adm-1", "PERMISSIONS_UPDATED", start + 1500);
    assert.deepEqual(await validateAndTouchAdminSession(prisma, s2.sessionId, start + 2000), {
      valid: false,
      reason: "Session revoked",
    });
  });
});

