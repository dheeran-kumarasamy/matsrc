/**
 * Feature flag controlling whether Buyer Purchase Order approval/issuance
 * requires a 6-digit OTP challenge (C37).
 *
 * Currently disabled (`false` by default): buyers confirm PO issuance by
 * entering the approving person's name and designation. Set
 * `NEXT_PUBLIC_REQUIRE_PO_APPROVAL_OTP=true` (or change the default return
 * value) to re-enable OTP verification at a later point without rewriting code.
 */
export function isPoApprovalOtpRequired(): boolean {
  return process.env.NEXT_PUBLIC_REQUIRE_PO_APPROVAL_OTP === "true";
}
