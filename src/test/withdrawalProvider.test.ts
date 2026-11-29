import { describe, expect, it } from "vitest";
import { withdrawalProvider } from "../lib/withdrawalProvider";

const live = { environment: "live", connection_verified: true, webhook_verified: true, sandbox_verified: true, crypto_withdrawal: true, fiat_withdrawal: true };
describe("Withdrawal provider selection", () => {
  it("uses BoundlessPay for both crypto and Naira withdrawals", () => {
    expect(withdrawalProvider(live, "crypto", false)).toBe("boundlesspay");
    expect(withdrawalProvider(live, "fiat", false)).toBe("boundlesspay");
  });
  it("keeps legacy crypto and Naira providers as explicit fallback", () => {
    expect(withdrawalProvider({ ...live, crypto_withdrawal: false }, "crypto", false)).toBe("legacy");
    expect(withdrawalProvider({ ...live, fiat_withdrawal: false }, "fiat", false)).toBe("legacy");
  });
  it("never falls back because configuration is missing or failed", () => {
    expect(withdrawalProvider(undefined, "crypto", false)).toBe("unavailable");
    expect(withdrawalProvider(live, "fiat", false, true)).toBe("unavailable");
  });
  it("does not bypass live verification through a fallback", () => {
    expect(withdrawalProvider({ ...live, webhook_verified: false }, "fiat", false)).toBe("unavailable");
  });
  it("never sends an attempted BoundlessPay withdrawal through a legacy provider", () => {
    expect(withdrawalProvider({ ...live, fiat_withdrawal: false }, "fiat", false, false, true)).toBe("unavailable");
  });
  it("keeps ordinary users on legacy providers in sandbox", () => {
    expect(withdrawalProvider({ ...live, environment: "sandbox" }, "crypto", false)).toBe("legacy");
    expect(withdrawalProvider({ ...live, environment: "sandbox" }, "crypto", true)).toBe("boundlesspay");
  });
});