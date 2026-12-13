import { createHmac } from "crypto";
import {
  ADMIN_SESSION_ABSOLUTE_TIMEOUT_SECONDS,
  ADMIN_SESSION_IDLE_TIMEOUT_SECONDS,
} from "./admin-session-constants";

export {
  ADMIN_SESSION_ABSOLUTE_TIMEOUT_SECONDS,
  ADMIN_SESSION_IDLE_TIMEOUT_SECONDS,
};
const SESSION_TOUCH_DEBOUNCE_MS = 60 * 1000;

let warnedMissingSessionTable = false;

export function getAdminIdleTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const parsed = Number(env.ADMIN_SESSION_IDLE_TIMEOUT_SECONDS);
  if (Number.isFinite(parsed) && parsed >= 60 && parsed <= 3600) {
    return parsed * 1000;
  }
  return ADMIN_SESSION_IDLE_TIMEOUT_SECONDS * 1000;
}

export function getAdminAbsoluteTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const parsed = Number(env.ADMIN_SESSION_MAX_AGE_SECONDS);
  if (Number.isFinite(parsed) && parsed >= 300 && parsed <= 24 * 3600) {
    return parsed * 1000;
  }
  return ADMIN_SESSION_ABSOLUTE_TIMEOUT_SECONDS * 1000;
}

export function hashSessionContextValue(
  raw: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env
): string | null {
  if (!raw || !raw.trim()) return null;
  const salt =
    env.AUDIT_LOG_SALT?.trim() ||
    env.NEXTAUTH_SECRET?.trim() ||
    env.AUTH_SECRET?.trim() ||
    "matsrc-admin-session-hash";
  return createHmac("sha256", salt).update(raw.trim()).digest("hex");
}

function isMissingSessionTableError(error: unknown): boolean {
  const code = (error as { code?: string })?.code;
  const msg = (error as { message?: string })?.message ?? "";
  return (
    code === "P2021" ||
    code === "42P01" ||
    msg.includes("AdminSession") && msg.includes("does not exist")
  );
}

function handleMissingSessionTable(error: unknown, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!isMissingSessionTableError(error)) {
    return false;
  }
  if (env.ADMIN_REVOCABLE_SESSIONS === "true") {
    return false;
  }
  if (!warnedMissingSessionTable) {
    warnedMissingSessionTable = true;
    console.warn(
      "[admin-session] AdminSession table not migrated yet; falling back until migration runs or ADMIN_REVOCABLE_SESSIONS=true."
    );
  }
  return true;
}

export type AdminSessionRecord = {
  id: string;
  userId: string;
  ipHash?: string | null;
  userAgentHash?: string | null;
  mfaVerifiedAt?: Date | null;
  lastStepUpAt?: Date | null;
  lastActivityAt: Date;
  idleExpiresAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
};

export type AdminSessionPrisma = {
  adminSession?: {
    create: (args: any) => Promise<AdminSessionRecord>;
    findUnique: (args: any) => Promise<AdminSessionRecord | null>;
    findFirst?: (args: any) => Promise<{ id: string } | null>;
    count?: (args: any) => Promise<number>;
    update: (args: any) => Promise<AdminSessionRecord>;
    updateMany: (args: any) => Promise<{ count: number }>;
  };
};

function toNullableDate(value: number | Date | null | undefined): Date | null {
  if (value instanceof Date) return value;
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value);
  return null;
}

export async function isUnseenAdminDevice(
  prisma: AdminSessionPrisma,
  params: {
    userId: string;
    ip?: string | null;
    userAgent?: string | null;
    env?: NodeJS.ProcessEnv;
  }
): Promise<boolean> {
  if (!prisma.adminSession?.count || !prisma.adminSession?.findFirst) return false;
  const env = params.env ?? process.env;
  const ipHash = hashSessionContextValue(params.ip, env);
  const userAgentHash = hashSessionContextValue(params.userAgent, env);
  if (!ipHash && !userAgentHash) return false;

  try {
    const priorCount = await prisma.adminSession.count({
      where: { userId: params.userId },
    });
    if (priorCount === 0) return false;

    const match = await prisma.adminSession.findFirst({
      where: {
        userId: params.userId,
        ...(ipHash ? { ipHash } : {}),
        ...(userAgentHash ? { userAgentHash } : {}),
      },
      select: { id: true },
    });
    return !match;
  } catch {
    return false;
  }
}

export async function createAdminSessionRecord(
  prisma: AdminSessionPrisma,
  params: {
    userId: string;
    ip?: string | null;
    userAgent?: string | null;
    rotatedFromId?: string | null;
    mfaVerifiedAt?: number | Date | null;
    lastStepUpAt?: number | Date | null;
    now?: number;
    env?: NodeJS.ProcessEnv;
  }
): Promise<{ sessionId: string | null; idleExpiresAt: number; absExpiresAt: number }> {
  const now = params.now ?? Date.now();
  const env = params.env ?? process.env;
  const idleMs = getAdminIdleTimeoutMs(env);
  const absMs = getAdminAbsoluteTimeoutMs(env);
  const absExpiresAt = now + absMs;
  const idleExpiresAt = Math.min(absExpiresAt, now + idleMs);

  if (!prisma.adminSession) {
    return { sessionId: null, idleExpiresAt, absExpiresAt };
  }

  try {
    const created = await prisma.adminSession.create({
      data: {
        userId: params.userId,
        ipHash: hashSessionContextValue(params.ip, env),
        userAgentHash: hashSessionContextValue(params.userAgent, env),
        mfaVerifiedAt: toNullableDate(params.mfaVerifiedAt),
        lastStepUpAt: toNullableDate(params.lastStepUpAt),
        lastActivityAt: new Date(now),
        idleExpiresAt: new Date(idleExpiresAt),
        expiresAt: new Date(absExpiresAt),
        rotatedFromId: params.rotatedFromId ?? null,
      },
    });
    return { sessionId: created.id, idleExpiresAt, absExpiresAt };
  } catch (error) {
    if (handleMissingSessionTable(error, env)) {
      return { sessionId: null, idleExpiresAt, absExpiresAt };
    }
    throw error;
  }
}

export async function validateAndTouchAdminSession(
  prisma: AdminSessionPrisma,
  sessionId: string | null | undefined,
  now = Date.now(),
  env: NodeJS.ProcessEnv = process.env
): Promise<
  | {
      valid: true;
      idleExpiresAt: number;
      absExpiresAt: number;
      mfaVerifiedAt: number | null;
      lastStepUpAt: number | null;
    }
  | { valid: false; reason: string }
> {
  if (!sessionId) {
    if (env.ADMIN_REVOCABLE_SESSIONS === "true") {
      return { valid: false, reason: "Missing server session ID" };
    }
    const idleMs = getAdminIdleTimeoutMs(env);
    const absMs = getAdminAbsoluteTimeoutMs(env);
    return {
      valid: true,
      idleExpiresAt: now + idleMs,
      absExpiresAt: now + absMs,
      mfaVerifiedAt: null,
      lastStepUpAt: null,
    };
  }

  if (!prisma.adminSession) {
    return env.ADMIN_REVOCABLE_SESSIONS === "true"
      ? { valid: false, reason: "AdminSession delegate missing" }
      : {
          valid: true,
          idleExpiresAt: now + getAdminIdleTimeoutMs(env),
          absExpiresAt: now + getAdminAbsoluteTimeoutMs(env),
          mfaVerifiedAt: null,
          lastStepUpAt: null,
        };
  }

  let record: AdminSessionRecord | null = null;
  try {
    record = await prisma.adminSession.findUnique({
      where: { id: sessionId },
      select: {
        id: true,
        userId: true,
        mfaVerifiedAt: true,
        lastStepUpAt: true,
        lastActivityAt: true,
        idleExpiresAt: true,
        expiresAt: true,
        revokedAt: true,
      },
    });
  } catch (error) {
    if (handleMissingSessionTable(error, env)) {
      return {
        valid: true,
        idleExpiresAt: now + getAdminIdleTimeoutMs(env),
        absExpiresAt: now + getAdminAbsoluteTimeoutMs(env),
        mfaVerifiedAt: null,
        lastStepUpAt: null,
      };
    }
    throw error;
  }

  if (!record) {
    return { valid: false, reason: "Session not found" };
  }
  if (record.revokedAt) {
    return { valid: false, reason: "Session revoked" };
  }
  if (now >= record.expiresAt.getTime()) {
    return { valid: false, reason: "Session absolute timeout expired" };
  }
  if (now >= record.idleExpiresAt.getTime()) {
    return { valid: false, reason: "Session idle timeout expired" };
  }

  const idleMs = getAdminIdleTimeoutMs(env);
  const absExpiresAt = record.expiresAt.getTime();
  const nextIdleExpiresAt = Math.min(absExpiresAt, now + idleMs);

  if (now - record.lastActivityAt.getTime() >= SESSION_TOUCH_DEBOUNCE_MS) {
    await prisma.adminSession
      .update({
        where: { id: record.id },
        data: {
          lastActivityAt: new Date(now),
          idleExpiresAt: new Date(nextIdleExpiresAt),
        },
      })
      .catch(() => {});
  }

  return {
    valid: true,
    idleExpiresAt: nextIdleExpiresAt,
    absExpiresAt,
    mfaVerifiedAt: record.mfaVerifiedAt ? record.mfaVerifiedAt.getTime() : null,
    lastStepUpAt: record.lastStepUpAt ? record.lastStepUpAt.getTime() : null,
  };
}

export async function rotateAdminSession(
  prisma: AdminSessionPrisma,
  params: {
    oldSessionId?: string | null;
    userId: string;
    reason: string;
    ip?: string | null;
    userAgent?: string | null;
    mfaVerifiedAt?: number | Date | null;
    lastStepUpAt?: number | Date | null;
    now?: number;
    env?: NodeJS.ProcessEnv;
  }
): Promise<{ sessionId: string | null; idleExpiresAt: number; absExpiresAt: number }> {
  const now = params.now ?? Date.now();
  const env = params.env ?? process.env;
  let inheritedMfaAt: Date | null | undefined = toNullableDate(params.mfaVerifiedAt);
  let inheritedStepUpAt: Date | null | undefined = toNullableDate(params.lastStepUpAt);

  if (params.oldSessionId && prisma.adminSession) {
    if (params.mfaVerifiedAt === undefined || params.lastStepUpAt === undefined) {
      const prev = await prisma.adminSession
        .findUnique({
          where: { id: params.oldSessionId },
          select: { mfaVerifiedAt: true, lastStepUpAt: true },
        })
        .catch(() => null);
      if (params.mfaVerifiedAt === undefined) inheritedMfaAt = prev?.mfaVerifiedAt ?? null;
      if (params.lastStepUpAt === undefined) inheritedStepUpAt = prev?.lastStepUpAt ?? null;
    }
    await revokeAdminSessionById(prisma, params.oldSessionId, params.reason, now, env);
  }

  return createAdminSessionRecord(prisma, {
    userId: params.userId,
    ip: params.ip,
    userAgent: params.userAgent,
    rotatedFromId: params.oldSessionId ?? null,
    mfaVerifiedAt: inheritedMfaAt,
    lastStepUpAt: inheritedStepUpAt,
    now,
    env,
  });
}

export async function revokeAdminSessionById(
  prisma: AdminSessionPrisma,
  sessionId: string | null | undefined,
  reason: string,
  now = Date.now(),
  env: NodeJS.ProcessEnv = process.env
): Promise<void> {
  if (!sessionId || !prisma.adminSession) return;
  try {
    await prisma.adminSession.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: new Date(now), revokeReason: reason },
    });
  } catch (error) {
    if (!handleMissingSessionTable(error, env)) {
      throw error;
    }
  }
}

export async function revokeAllAdminSessions(
  prisma: AdminSessionPrisma,
  userId: string,
  reason: string,
  now = Date.now(),
  env: NodeJS.ProcessEnv = process.env
): Promise<void> {
  if (!userId || !prisma.adminSession) return;
  try {
    await prisma.adminSession.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date(now), revokeReason: reason },
    });
  } catch (error) {
    if (!handleMissingSessionTable(error, env)) {
      throw error;
    }
  }
}
