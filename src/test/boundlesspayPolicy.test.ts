import { describe, expect, it } from "vitest";
import { cryptoDepositAmount, decimalAmount, paymentEnvironment, payoutState, verifyBoundlessPaySignature, withdrawalAmounts } from "../../supabase/functions/_shared/boundlesspayPolicy";
describe("BoundlessPay money rules", () => {
  it("preserves the 1% fee without changing gross debit", () => { expect(withdrawalAmounts(100, 1)).toEqual({ fee: 1, net: 99, payout: 99 }); });
  it("applies the Naira rate to the net withdrawal", () => { expect(withdrawalAmounts(100, 1, 1500).payout).toBe(148500); });
  it("keeps test and live environments distinct", () => { expect(paymentEnvironment(false)).toBe("sandbox"); expect(paymentEnvironment(true)).toBe("live"); expect(() => paymentEnvironment(undefined)).toThrow(); });
  it("rejects non-decimal payment amounts", () => { expect(decimalAmount("25.50")).toBe(25.5); for (const value of [25, "0", "-1", "NaN", "1e3"]) expect(() => decimalAmount(value)).toThrow(); });
  it("credits USDT BSC only after settlement", () => { const d = { asset: "USDT", network: "BSC", amount: "25.50", status: "confirmed", settlement: { status: "settled" } }; expect(cryptoDepositAmount(d)).toBe(25.5); expect(() => cryptoDepositAmount({ ...d, settlement: { status: "pending" } })).toThrow(); expect(() => cryptoDepositAmount({ ...d, network: "BASE" })).toThrow(); });
  it("does not interpret pending or unknown payouts as completed", () => { expect(payoutState("processing")).toBe("processing"); expect(payoutState("unknown")).toBe("processing"); expect(payoutState("completed")).toBe("completed"); });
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