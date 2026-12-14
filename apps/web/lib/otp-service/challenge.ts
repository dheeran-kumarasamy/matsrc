import {
  OtpChannel,
  OtpPurpose,
  issueOtpChallenge as sharedIssueOtpChallenge,
  recordOtpDeliveryAttempt as sharedRecordOtpDeliveryAttempt,
  verifyOtpChallenge as sharedVerifyOtpChallenge,
  type IssueOtpChallengeResult,
  type VerifyOtpChallengeResult,
} from "@matsrc/db";
import { prisma } from "@/lib/builder-db";

// Thin Buyer-portal wrapper delegating all OTP lifecycle operations to the
// single shared implementation in @matsrc/db (packages/db/lib/otp-challenge.ts).
// Keeps the existing exported function signatures and types intact for C20/C37 callers.

export type ChallengeScope = {
  purpose: OtpPurpose;
  identifier: string;
  userId?: string | null;
  purchaseOrderId?: string | null;
  ipHash?: string | null;
};

export type IssueResult = IssueOtpChallengeResult;
export type VerifyResult = VerifyOtpChallengeResult;

export async function issueOtpChallenge(scope: ChallengeScope): Promise<IssueResult> {
  return sharedIssueOtpChallenge(
    prisma as any,
    scope,
    { channel: OtpChannel.EMAIL, provider: "pending" }
  );
}

export async function recordDeliveryAttempt(
  challengeId: string,
  result: {
    channel: string;
    provider: string;
    status: string;
    providerMessageId?: string | null;
    error?: string | null;
  }
): Promise<void> {
  return sharedRecordOtpDeliveryAttempt(prisma as any, challengeId, result);
}

export async function verifyOtpChallenge(scope: ChallengeScope, otp: string): Promise<VerifyResult> {
  return sharedVerifyOtpChallenge(prisma as any, scope, otp);
}
