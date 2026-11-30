import { describe, expect, it } from "vitest";
import { isApprovedLegacyCheckout } from "../../supabase/functions/_shared/legacyCheckoutException";
import { depositRequiresStaffReview } from "../../supabase/functions/_shared/boundlesspayPolicy";

const resource = "checkout:chk_c5f9b35a359743e613754659";
const user = "5ce4daab-7026-4059-87e5-aef29fd7e8a4";
const profile = { kyc_status: "tier1", is_blocked: false };
const settings = { deposit_max_amount: 50000 };

describe("owner-approved ₦1,000 legacy checkout", () => {
  it("allows only the exact live checkout, recipient, original amount and currency", () => {
    expect(isApprovedLegacyCheckout("live", resource, user, 1000, "NGN")).toBe(true);
    for (const args of [
      ["sandbox", resource, user, 1000, "NGN"],
      ["live", "checkout:another", user, 1000, "NGN"],
      ["live", resource, "another-user", 1000, "NGN"],
      ["live", resource, user, 999, "NGN"],
      ["live", resource, user, 1000, "USD"],
    ] as const) expect(isApprovedLegacyCheckout(args[0], args[1], args[2], args[3], args[4])).toBe(false);
  });
  it("keeps other ₦1,000 payments blocked, even on staff review", () => {
    expect(depositRequiresStaffReview(profile, settings, 0.62, true, 1000, "NGN")).toBe(true);
    expect(depositRequiresStaffReview(profile, settings, 0.62, true, 1000, "NGN", isApprovedLegacyCheckout("live", resource, user, 1000, "NGN"))).toBe(false);
  });
  it("does not waive blocked-account, KYC or maximum checks", () => {
    expect(depositRequiresStaffReview({ ...profile, is_blocked: true }, settings, 0.62, true, 1000, "NGN", true)).toBe(true);
    expect(depositRequiresStaffReview({ ...profile, kyc_status: "pending" }, settings, 0.62, true, 1000, "NGN", true)).toBe(true);
    expect(depositRequiresStaffReview(profile, { deposit_max_amount: 0.5 }, 0.62, true, 1000, "NGN", true)).toBe(true);
  });
});