import { describe, expect, it } from "vitest";
import { meetsDepositMinimum } from "../../supabase/functions/_shared/depositMinimums";

describe("deposit currency minimums", () => {
  it("rejects every Naira amount below ₦2,000 and accepts ₦2,000", () => {
    for (const amount of [0, 1000, 1999, 1999.99, NaN, Infinity]) expect(meetsDepositMinimum(amount, "NGN")).toBe(false);
    expect(meetsDepositMinimum(2000, "NGN")).toBe(true);
  });
  it("rejects dollar and stablecoin deposits below $2 and accepts $2", () => {
    for (const currency of ["USD", "USDT", "USDC"]) {
      for (const amount of [0, 1, 1.99, NaN, Infinity]) expect(meetsDepositMinimum(amount, currency)).toBe(false);
      expect(meetsDepositMinimum(2, currency)).toBe(true);
    }
  });
});