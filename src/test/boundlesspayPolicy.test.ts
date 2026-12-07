import { describe, expect, it } from "vitest";
import { cryptoDepositAmount, decimalAmount, depositRequiresStaffReview, paymentEnvironment, payoutState, verifyBoundlessPaySignature, withdrawalAmounts } from "../../supabase/functions/_shared/boundlesspayPolicy";
describe("BoundlessPay money rules", () => {
  it("preserves the 1% fee without changing gross debit", () => { expect(withdrawalAmounts(100, 1)).toEqual({ fee: 1, net: 99, payout: 99 }); });
  it("applies the Naira rate to the net withdrawal", () => { expect(withdrawalAmounts(100, 1, 1500).payout).toBe(148500); });
  it("keeps test and live environments distinct", () => { expect(paymentEnvironment(false)).toBe("sandbox"); expect(paymentEnvironment(true)).toBe("live"); expect(() => paymentEnvironment(undefined)).toThrow(); });
  it("rejects non-decimal payment amounts", () => { expect(decimalAmount("25.50")).toBe(25.5); for (const value of [25, "0", "-1", "NaN", "1e3"]) expect(() => decimalAmount(value)).toThrow(); });
  it("credits USDT BSC only after settlement", () => { const d = { asset: "USDT", network: "BSC", amount: "25.50", status: "confirmed", settlement: { status: "settled" } }; expect(cryptoDepositAmount(d)).toBe(25.5); expect(() => cryptoDepositAmount({ ...d, settlement: { status: "pending" } })).toThrow(); expect(() => cryptoDepositAmount({ ...d, network: "BASE" })).toThrow(); });
  it("does not interpret pending or unknown payouts as completed", () => { expect(payoutState("processing")).toBe("processing"); expect(payoutState("unknown")).toBe("processing"); expect(payoutState("completed")).toBe("completed"); });
  it("rejects deposits below $2 even during staff re-check", () => {
    const profile = { kyc_status: "tier2", is_blocked: false };
    const settings = { deposit_min_amount: 1, deposit_max_amount: 50000 };
    expect(depositRequiresStaffReview(profile, settings, 0.62)).toBe(true);
    expect(depositRequiresStaffReview(profile, settings, 0.62, true)).toBe(true);
    expect(depositRequiresStaffReview(profile, settings, 1.99)).toBe(true);
    expect(depositRequiresStaffReview(profile, settings, 2)).toBe(false);
  });
  it("uses a ₦2,000 native floor, not a converted $2 floor", () => {
    const profile = { kyc_status: "tier2", is_blocked: false };
    const settings = { deposit_min_amount: 2, deposit_max_amount: 50000 };
    expect(depositRequiresStaffReview(profile, settings, 1.25, true, 1999.99, "NGN")).toBe(true);
    expect(depositRequiresStaffReview(profile, settings, 1.25, false, 2000, "NGN")).toBe(false);
  });
  it("never lets a staff re-check waive block, KYC, the maximum or a bad amount", () => {
    const settings = { deposit_min_amount: 1, deposit_max_amount: 50000 };
    expect(depositRequiresStaffReview({ kyc_status: "tier2", is_blocked: true }, settings, 0.62, true)).toBe(true);
    expect(depositRequiresStaffReview({ kyc_status: "unverified", is_blocked: false }, settings, 0.62, true)).toBe(true);
    expect(depositRequiresStaffReview({ kyc_status: "tier1", is_blocked: false }, settings, 60000, true)).toBe(true);
    expect(depositRequiresStaffReview({ kyc_status: "tier1", is_blocked: false }, settings, 0, true)).toBe(true);
    expect(depositRequiresStaffReview({ kyc_status: "tier1", is_blocked: false }, settings, 50000, true)).toBe(false);
  });
  it("rejects stale and tampered webhook deliveries", async () => {
    const raw = '{"id":"evt_test"}', timestamp = 1000, secret = "test-only-signature-fixture";
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${raw}`)));
    const hex = Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
    expect(await verifyBoundlessPaySignature(raw, `t=${timestamp},v1=${hex}`, secret, 1000)).toBe(true);
    expect(await verifyBoundlessPaySignature(raw, `t=${timestamp},v1=${hex}`, secret, 1301)).toBe(false);
    expect(await verifyBoundlessPaySignature(raw + " ", `t=${timestamp},v1=${hex}`, secret, 1000)).toBe(false);
  });
});
import { isTerminalPayoutRefusal } from "../../supabase/functions/_shared/boundlesspayPolicy";
describe("isTerminalPayoutRefusal", () => {
  it("treats a compliance refusal of a new payout as terminal", () => expect(isTerminalPayoutRefusal("COMPLIANCE_BLOCKED", 403, false)).toBe(true));
  it("never refunds once the provider created the payout", () => expect(isTerminalPayoutRefusal("COMPLIANCE_BLOCKED", 403, true)).toBe(false));
  it("keeps server errors and other codes unknown", () => {
    expect(isTerminalPayoutRefusal("COMPLIANCE_BLOCKED", 502, false)).toBe(false);
    expect(isTerminalPayoutRefusal("INSUFFICIENT_BALANCE", 400, false)).toBe(false);
    expect(isTerminalPayoutRefusal(undefined, 400, false)).toBe(false);
  });
});
