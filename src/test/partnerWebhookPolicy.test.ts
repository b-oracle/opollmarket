import { describe, expect, it } from "vitest";
import { partnerMayReceiveEvent } from "../../supabase/functions/_shared/partnerWebhookPolicy";

function database(marketKey: string | null, transactionKey: string | null = null) {
  return { from(table: string) {
    const filters: Record<string, unknown> = {};
    const query = {
      select: () => query,
      eq: (field: string, value: unknown) => { filters[field] = value; return query; },
      maybeSingle: async () => ({ error: null, data: table === "markets"
        ? (filters.id === "market-id" ? { api_key_id: marketKey } : null)
        : filters.nowpayments_payment_id === "payment-id" && filters.api_key_id === transactionKey && filters.type === "deposit" ? { id: "transaction-id" } : null }),
    };
    return query;
  } };
}

describe("partner notification privacy", () => {
  it("only sends market activity to that market's saved partner", async () => {
    const payload = { market_id: "market-id", data: {} };
    expect(await partnerMayReceiveEvent(database("owner-key"), "attacker-key", "market.resolved", payload)).toBe(false);
    expect(await partnerMayReceiveEvent(database("owner-key"), "owner-key", "market.resolved", payload)).toBe(true);
  });
  it("requires a saved deposit belonging to the receiving partner", async () => {
    const payload = { data: { payment_id: "payment-id", api_key_id: "attacker-key" } };
    expect(await partnerMayReceiveEvent(database(null, "owner-key"), "attacker-key", "deposit.awaiting_topup", payload)).toBe(false);
    expect(await partnerMayReceiveEvent(database(null, "owner-key"), "owner-key", "deposit.awaiting_topup", payload)).toBe(true);
  });
  it("rejects unknown, missing, and unscoped activity", async () => {
    expect(await partnerMayReceiveEvent(database(null), "key", "market.resolved", { market_id: "market-id" })).toBe(false);
    expect(await partnerMayReceiveEvent(database("key"), "key", "platform.activity", {})).toBe(false);
    expect(await partnerMayReceiveEvent(database("key"), "key", "market.resolved", null)).toBe(false);
  });
});